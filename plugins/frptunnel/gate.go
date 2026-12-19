package frptunnel

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"path"
	"strings"
	"sync"

	"github.com/yetone/magpie/internal/access"
	"github.com/yetone/magpie/internal/gateway"
)

// gateState is the per-process gate state: the per-key concurrency counts.
type gateState struct {
	mu     sync.Mutex
	flight map[string]int
}

func newGateState() *gateState { return &gateState{flight: map[string]int{}} }

func (g *gateState) acquire(id string, max int) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	if max > 0 && g.flight[id] >= max {
		return false
	}
	g.flight[id]++
	return true
}

func (g *gateState) release(id string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.flight[id] > 0 {
		g.flight[id]--
	}
}

// newGatewayHandler makes the dedicated API gateway: the main gateway's
// whole Handler (its routes and protocol adapters) behind the plugin gate.
// gateway.New().Handler() is the same chain 127.0.0.1:3425 serves, minus
// lanGuard, so no gateway key is involved.
func newGatewayHandler(st *gateState, maxBody int64) http.Handler {
	next := gateway.New().Handler()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		serveGate(w, r, next, st, maxBody)
	})
}

func bad(w http.ResponseWriter, status int, typ, code, msg string) {
	writeJSONStatus(w, status, map[string]any{"error": map[string]any{"message": msg, "type": typ, "code": code}})
}

func writeJSONStatus(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// gateSecret reads the plugin key from the request headers only.
func gateSecret(r *http.Request) string {
	a := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(a) >= 7 && strings.EqualFold(a[:7], "Bearer ") {
		a = strings.TrimSpace(a[7:])
	} else if strings.EqualFold(a, "Bearer") {
		a = ""
	}
	if a != "" {
		return a
	}
	if k := strings.TrimSpace(r.Header.Get("x-api-key")); k != "" {
		return k
	}
	return ""
}

// tunnelPathAllowed is the model-route whitelist, in the same shapes as the
// gateway's routes. Everything else is not the tunnel's.
func tunnelPathAllowed(method, p string) bool {
	if p == "" || p[0] != '/' || path.Clean(p) != p {
		return false
	}
	switch method {
	case http.MethodGet:
		switch {
		case p == "/v1/models", strings.HasPrefix(p, "/v1/models/"):
			return true
		case strings.HasPrefix(p, "/v1/videos/"):
			return true
		case p == "/v1/magpie/limit", p == "/v1beta/models", p == "/v1/realtime":
			return true
		}
	case http.MethodPost:
		switch p {
		case "/v1/chat/completions", "/v1/responses", "/v1/responses/compact",
			"/v1/messages", "/v1/messages/count_tokens",
			"/v1/embeddings", "/v1/rerank",
			"/v1/images/generations", "/v1/images/edits",
			"/v1/audio/transcriptions", "/v1/audio/translations", "/v1/audio/speech",
			"/v1/videos":
			return true
		}
		if strings.HasPrefix(p, "/v1beta/models/") {
			return true
		}
	}
	return false
}

// serveGate is the plugin-owned gate: route whitelist -> independent API key
// -> model whitelist -> quota -> concurrency -> the main gateway Handler.
func serveGate(w http.ResponseWriter, r *http.Request, next http.Handler, st *gateState, maxBody int64) {
	// browser pages are not tunnel clients
	if r.Header.Get("Origin") != "" || r.Header.Get("Sec-Fetch-Site") != "" || r.Header.Get("Sec-Fetch-Mode") != "" {
		bad(w, http.StatusForbidden, "permission_error", "browser_refused", "the tunnel API serves server-side clients only")
		return
	}
	if r.URL.RawPath != "" {
		bad(w, http.StatusBadRequest, "invalid_request_error", "tunnel_bad_path", "plain paths only")
		return
	}
	if r.URL.Query().Has("key") {
		bad(w, http.StatusBadRequest, "invalid_request_error", "tunnel_key_in_query", "send the key as Authorization: Bearer <key> or x-api-key, not in the URL")
		return
	}
	if !tunnelPathAllowed(r.Method, r.URL.Path) {
		bad(w, http.StatusNotFound, "not_found_error", "tunnel_route_not_found", "the tunnel API serves only the model routes")
		return
	}
	secret := gateSecret(r)
	if secret == "" {
		bad(w, http.StatusUnauthorized, "authentication_error", "tunnel_key_required", "no API key was sent: send a plugin key (sk-frp-...) as Authorization: Bearer <key> or x-api-key")
		return
	}
	key, ok := FindKeyBySecret(secret)
	if !ok {
		bad(w, http.StatusUnauthorized, "authentication_error", "invalid_api_key", "the API key is not an enabled tunnel key")
		return
	}
	if !key.Enabled || KeyExpired(key) {
		bad(w, http.StatusUnauthorized, "authentication_error", "invalid_api_key", "the API key is disabled or expired")
		return
	}

	// Model whitelist: read the JSON body's model field.
	var body []byte
	if r.Method == http.MethodPost {
		if r.Body != nil {
			body = readLimited(w, r, maxBody)
			if body == nil {
				return
			}
		}
		model, ok := bodyModel(body)
		if !ok {
			bad(w, http.StatusBadRequest, "invalid_request_error", "model_required", "send a JSON body with a model field")
			return
		}
		if !ModelAllowed(key.Models, model) {
			bad(w, http.StatusForbidden, "permission_error", "model_not_allowed", fmt.Sprintf("the tunnel key %q may not use model %q", key.Name, model))
			return
		}
	}

	if msg := KeyLimitExceeded(&key); msg != "" {
		bad(w, http.StatusTooManyRequests, "rate_limit_error", "quota_exhausted", msg)
		return
	}
	if !st.acquire(key.ID, key.MaxConcurrency) {
		bad(w, http.StatusTooManyRequests, "rate_limit_error", "concurrency_limit", "too many requests in flight for this key")
		return
	}
	defer st.release(key.ID)

	who := access.Identity{KeyID: "frp:" + key.ID, KeyName: key.Name, Models: key.Models}
	if r.Method != http.MethodPost && body == nil {
		// restore nothing: GET had no body
	}
	r = r.WithContext(access.WithIdentity(r.Context(), who))
	if body != nil {
		r.Body = io.NopCloser(bytes.NewReader(body))
		r.ContentLength = int64(len(body))
	}

	cw := &captureWriter{ResponseWriter: w, status: 200}
	next.ServeHTTP(cw, r)
	if tok, cost := usageFromResponse(cw.buf.Bytes()); tok > 0 || cost > 0 {
		RecordUsage(key.ID, tok, cost)
	} else {
		RecordUsage(key.ID, 0, 0)
	}
}

func readLimited(w http.ResponseWriter, r *http.Request, max int64) []byte {
	if max <= 0 {
		max = 64 << 20
	}
	r.Body = http.MaxBytesReader(w, r.Body, max)
	b, err := io.ReadAll(r.Body)
	if err != nil {
		bad(w, http.StatusRequestEntityTooLarge, "invalid_request_error", "request_too_large", "the request body is too large")
		return nil
	}
	return b
}

// bodyModel reads the "model" field from a JSON request body.
func bodyModel(b []byte) (string, bool) {
	var v struct {
		Model string `json:"model"`
	}
	if err := json.Unmarshal(b, &v); err != nil || strings.TrimSpace(v.Model) == "" {
		return "", false
	}
	return v.Model, true
}

type captureWriter struct {
	http.ResponseWriter
	status int
	buf    bytes.Buffer
}

func (c *captureWriter) WriteHeader(s int) { c.status = s; c.ResponseWriter.WriteHeader(s) }
func (c *captureWriter) Write(p []byte) (int, error) {
	if c.buf.Len() < 1<<20 {
		c.buf.Write(p)
	}
	return c.ResponseWriter.Write(p)
}
func (c *captureWriter) Flush() {
	if f, ok := c.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}
func (c *captureWriter) Unwrap() http.ResponseWriter { return c.ResponseWriter }

// usageFromResponse reads token usage out of a JSON reply or the last SSE
// data event with one. Cost is 0 unless a numeric cost field is there.
func usageFromResponse(b []byte) (tokens int, cost float64) {
	try := func(x []byte) {
		var m map[string]any
		if json.Unmarshal(x, &m) != nil {
			return
		}
		if u, ok := m["usage"].(map[string]any); ok {
			if n := intOf(u["prompt_tokens"]) + intOf(u["completion_tokens"]); n > 0 {
				tokens = n
			}
			if n := intOf(u["input_tokens"]) + intOf(u["output_tokens"]); n > 0 {
				tokens = n
			}
			if c := floatOf(u["cost"]); c > 0 {
				cost = c
			}
		}
		if c := floatOf(m["cost"]); c > 0 {
			cost = c
		}
	}
	try(b)
	for _, line := range strings.Split(string(b), "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "data:") {
			try([]byte(strings.TrimSpace(strings.TrimPrefix(line, "data:"))))
		}
	}
	return
}

func intOf(v any) int {
	if f, ok := v.(float64); ok {
		return int(f)
	}
	return 0
}
func floatOf(v any) float64 {
	if f, ok := v.(float64); ok {
		return f
	}
	return 0
}
