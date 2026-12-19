package frptunnel

import (
	"fmt"
	"sort"
	"time"
)

// DashboardKPI is the top row of the dashboard.
type DashboardKPI struct {
	Requests          int      `json:"requests"`
	SuccessRate       *float64 `json:"successRate"`
	Tokens            int      `json:"tokens"`
	CostUSD           float64  `json:"costUSD"`
	ActiveConcurrency int      `json:"activeConcurrency"`
	MaxConcurrency    int      `json:"maxConcurrency"`
	P95Ms             int      `json:"p95Ms"`
	AvgMs             int      `json:"avgMs"`
	P50Ms             int      `json:"p50Ms"`
	MaxMs             int      `json:"maxMs"`
}

// SeriesPoint is one bucket of the traffic chart.
type SeriesPoint struct {
	T        string  `json:"t"`
	Requests int     `json:"requests"`
	Tokens   int     `json:"tokens"`
	CostUSD  float64 `json:"costUSD"`
	Errors   int     `json:"errors"`
	AvgMs    int     `json:"avgMs,omitempty"`
}

type ModelStat struct {
	Model    string  `json:"model"`
	Requests int     `json:"requests"`
	Tokens   int     `json:"tokens"`
	CostUSD  float64 `json:"costUSD"`
}

type KeyStat struct {
	ID       string  `json:"id"`
	Name     string  `json:"name"`
	Requests int     `json:"requests"`
	Tokens   int     `json:"tokens"`
	CostUSD  float64 `json:"costUSD"`
}

type TunnelInfo struct {
	Name       string `json:"name"`
	Type       string `json:"type"`
	LocalIP    string `json:"localIP,omitempty"`
	LocalPort  int    `json:"localPort"`
	RemotePort int    `json:"remotePort,omitempty"`
}

// DashboardResponse is GET /api/frptunnel/dashboard.
type DashboardResponse struct {
	When         string         `json:"when"`
	Range        string         `json:"range"`
	Status       string         `json:"status"`
	ServerAddr   string         `json:"serverAddr,omitempty"`
	ServerPort   int            `json:"serverPort,omitempty"`
	KPI          DashboardKPI   `json:"kpi"`
	Series       []SeriesPoint  `json:"series"`
	ByModel      []ModelStat    `json:"byModel"`
	ByKey        []KeyStat      `json:"byKey"`
	Tunnels      []TunnelInfo   `json:"tunnels"`
	StatusCounts map[string]int `json:"statusCounts"`
	UpdatedAt    string         `json:"updatedAt"`
}

func rangeSpec(rng string) (time.Duration, time.Duration, error) {
	switch rng {
	case "", "24h":
		return 24 * time.Hour, 24 * time.Minute, nil // 60 points
	case "7d":
		return 7 * 24 * time.Hour, time.Hour, nil // 168 points
	default:
		return 0, 0, fmt.Errorf("invalid range %q", rng)
	}
}

// BuildDashboard aggregates the call ring over a range. now is passed in for
// deterministic tests; the HTTP handler calls it with time.Now().
func BuildDashboard(rng string, now time.Time) (DashboardResponse, error) {
	dur, bucket, err := rangeSpec(rng)
	if err != nil {
		return DashboardResponse{}, err
	}
	if rng == "" {
		rng = "24h"
	}
	out := DashboardResponse{When: now.Format(time.RFC3339), Range: rng, UpdatedAt: now.Format(time.RFC3339)}
	out.Status = currentTunnelStatus()
	out.KPI = DashboardKPI{ActiveConcurrency: currentActiveConcurrency(), MaxConcurrency: currentMaxConcurrency()}

	calls := defaultStats.Snapshot()
	start := now.Add(-dur)
	ins := make([]CallStat, 0, len(calls))
	for _, c := range calls {
		if !c.Time.Before(start) && !c.Time.After(now) {
			ins = append(ins, c)
		}
	}
	if len(ins) == 0 {
		out.Series = makeSeries(now, start, dur, bucket, nil)
		out.ByModel = []ModelStat{}
		out.ByKey = []KeyStat{}
	} else {
		out.Series = makeSeries(now, start, dur, bucket, ins)
		out.ByModel, out.ByKey = collectBy(ins)
	}

	total, success, tokens, cost := 0, 0, 0, 0.0
	durs := make([]int, 0, len(ins))
	statusCounts := map[string]int{"2xx": 0, "3xx": 0, "4xx": 0, "5xx": 0}
	for _, c := range ins {
		total++
		if c.Status < 400 {
			success++
		}
		tokens += c.PromptTokens + c.CompletionTokens
		cost += c.CostUSD
		durs = append(durs, c.LatencyMS)
		switch {
		case c.Status >= 500:
			statusCounts["5xx"]++
		case c.Status >= 400:
			statusCounts["4xx"]++
		case c.Status >= 300:
			statusCounts["3xx"]++
		default:
			statusCounts["2xx"]++
		}
	}
	out.StatusCounts = statusCounts
	out.KPI.Requests, out.KPI.Tokens, out.KPI.CostUSD = total, tokens, cost
	if total > 0 {
		sr := float64(success) / float64(total)
		out.KPI.SuccessRate = &sr
		out.KPI.P95Ms = p95(durs)
		sum := 0
		for _, d := range durs {
			sum += d
		}
		out.KPI.AvgMs = sum / total
		out.KPI.P50Ms = p50(durs)
		out.KPI.MaxMs = maxInt(durs)
	}
	out.Tunnels = tunnelInfos()
	if st, err := ReadState(); err == nil && st.Current != "" {
		if text, err := ReadConfig(st.Current); err == nil {
			if c, err := ParseConfig(text); err == nil {
				out.ServerAddr, out.ServerPort = c.ServerAddr, c.ServerPort
			}
		}
	}
	return out, nil
}

func makeSeries(now, start time.Time, dur, bucket time.Duration, calls []CallStat) []SeriesPoint {
	n := int(dur / bucket)
	if n <= 0 {
		return []SeriesPoint{}
	}
	out := make([]SeriesPoint, n)
	latSum := make([]int, n)
	latN := make([]int, n)
	for i := range out {
		out[i].T = start.Add(time.Duration(i) * bucket).Format(time.RFC3339)
	}
	for _, c := range calls {
		i := int(c.Time.Sub(start) / bucket)
		if i < 0 {
			i = 0
		}
		if i >= n {
			i = n - 1
		}
		out[i].Requests++
		out[i].Tokens += c.PromptTokens + c.CompletionTokens
		out[i].CostUSD += c.CostUSD
		latSum[i] += c.LatencyMS
		latN[i]++
		if c.Status >= 400 {
			out[i].Errors++
		}
	}
	for i := range out {
		if latN[i] > 0 {
			out[i].AvgMs = latSum[i] / latN[i]
		}
	}
	return out
}

func collectBy(ins []CallStat) ([]ModelStat, []KeyStat) {
	mm := map[string]*ModelStat{}
	km := map[string]*KeyStat{}
	for _, c := range ins {
		if c.Model != "" {
			m := mm[c.Model]
			if m == nil {
				m = &ModelStat{Model: c.Model}
				mm[c.Model] = m
			}
			m.Requests++
			m.Tokens += c.PromptTokens + c.CompletionTokens
			m.CostUSD += c.CostUSD
		}
		if c.KeyID != "" {
			k := km[c.KeyID]
			if k == nil {
				k = &KeyStat{ID: c.KeyID, Name: c.KeyName}
				km[c.KeyID] = k
			}
			k.Requests++
			k.Tokens += c.PromptTokens + c.CompletionTokens
			k.CostUSD += c.CostUSD
		}
	}
	ms := make([]ModelStat, 0, len(mm))
	for _, v := range mm {
		ms = append(ms, *v)
	}
	sort.Slice(ms, func(i, j int) bool {
		if ms[i].Requests != ms[j].Requests {
			return ms[i].Requests > ms[j].Requests
		}
		return ms[i].Model < ms[j].Model
	})
	ks := make([]KeyStat, 0, len(km))
	for _, v := range km {
		ks = append(ks, *v)
	}
	sort.Slice(ks, func(i, j int) bool {
		if ks[i].Requests != ks[j].Requests {
			return ks[i].Requests > ks[j].Requests
		}
		return ks[i].Name < ks[j].Name
	})
	return ms, ks
}

func p95(d []int) int {
	if len(d) == 0 {
		return 0
	}
	sort.Ints(d)
	i := (95*len(d)+99)/100 - 1
	if i < 0 {
		i = 0
	}
	if i >= len(d) {
		i = len(d) - 1
	}
	return d[i]
}

func p50(d []int) int {
	if len(d) == 0 {
		return 0
	}
	sort.Ints(d)
	return d[(len(d)-1)/2]
}

func maxInt(d []int) int {
	m := 0
	for _, v := range d {
		if v > m {
			m = v
		}
	}
	return m
}

func currentTunnelStatus() string {
	st, _ := ReadState()
	s := Default()
	s.mu.Lock()
	running := s.running
	s.mu.Unlock()
	if running {
		return "running"
	}
	if st.Enabled && st.Current != "" {
		return "failed"
	}
	return "stopped"
}

func currentActiveConcurrency() int { return defaultService.gate.activeCount() }

func currentMaxConcurrency() int {
	ks, _ := LoadKeys()
	n := 0
	for _, k := range ks {
		if k.Enabled && !KeyExpired(k) && k.MaxConcurrency > 0 {
			n += k.MaxConcurrency
		}
	}
	return n
}

func tunnelInfos() []TunnelInfo {
	out := []TunnelInfo{}
	text, err := CurrentConfig()
	if err != nil {
		return out
	}
	c, err := ParseConfig(text)
	if err != nil {
		return out
	}
	for _, p := range c.Proxies {
		out = append(out, TunnelInfo{Name: p.Name, Type: p.Type, LocalIP: p.LocalIP, LocalPort: p.LocalPort, RemotePort: p.RemotePort})
	}
	return out
}

// CallsPage returns newest-first calls, at most limit, with id < before when
// before > 0. nextBefore is the id to ask next (0 when there are no more).
func CallsPage(limit int, before uint64) ([]CallStat, uint64) {
	if limit <= 0 {
		limit = 50
	}
	if limit > 200 {
		limit = 200
	}
	all := defaultStats.Snapshot()
	sort.Slice(all, func(i, j int) bool { return all[i].ID > all[j].ID })
	out := make([]CallStat, 0, limit)
	for _, c := range all {
		if before > 0 && c.ID >= before {
			continue
		}
		out = append(out, c)
		if len(out) >= limit {
			break
		}
	}
	if len(out) == 0 || len(out) < limit {
		return out, 0
	}
	return out, out[len(out)-1].ID
}

func callByID(id uint64) (CallStat, bool) {
	for _, c := range defaultStats.Snapshot() {
		if c.ID == id {
			return c, true
		}
	}
	return CallStat{}, false
}
