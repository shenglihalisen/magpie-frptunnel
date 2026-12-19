package frptunnel

import (
	"sync"
	"time"
)

// CallStat is one request the frptunnel gate served (or refused).
// It is the only thing the dashboard reads: no bodies, no prompts.
type CallStat struct {
	ID               uint64    `json:"id"`
	Time             time.Time `json:"time"`
	Method           string    `json:"method"`
	Path             string    `json:"path"`
	Model            string    `json:"model,omitempty"`
	KeyID            string    `json:"keyId,omitempty"`
	KeyName          string    `json:"keyName,omitempty"`
	Status           int       `json:"status"`
	LatencyMS        int       `json:"latencyMs"`
	PromptTokens     int       `json:"promptTokens"`
	CompletionTokens int       `json:"completionTokens"`
	CostUSD          float64   `json:"costUSD"`
	Stream           bool      `json:"stream"`
	ErrorCode        string    `json:"errorCode,omitempty"`
}

// Stats is the in-memory call ring (last max entries) the dashboard aggregates.
type Stats struct {
	mu    sync.Mutex
	next  uint64
	calls []CallStat
	max   int
}

func NewStats() *Stats { return &Stats{max: 5000} }

// defaultStats is the process-wide ring the gate appends to.
var defaultStats = NewStats()

// Add appends a call with the next id and drops the oldest over max.
func (s *Stats) Add(c CallStat) CallStat {
	s.mu.Lock()
	defer s.mu.Unlock()
	if c.Time.IsZero() {
		c.Time = time.Now()
	}
	s.next++
	c.ID = s.next
	s.calls = append(s.calls, c)
	if s.max > 0 && len(s.calls) > s.max {
		s.calls = s.calls[len(s.calls)-s.max:]
	}
	return c
}

// Snapshot returns a copy of the ring, oldest first.
func (s *Stats) Snapshot() []CallStat {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]CallStat, len(s.calls))
	copy(out, s.calls)
	return out
}

// Reset empties the ring (tests / explicit reset).
func (s *Stats) Reset() {
	s.mu.Lock()
	s.next, s.calls = 0, nil
	s.mu.Unlock()
}

// Len is how many calls are kept.
func (s *Stats) Len() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.calls)
}
