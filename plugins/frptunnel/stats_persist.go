package frptunnel

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const statsKeep = 14 * 24 * time.Hour

func statsFile() string { return filepath.Join(DataDir(), "stats", "calls.jsonl") }

// LoadPersisted reads the last 14 days of CallStat lines written by persistCall
// into the ring (called when the plugin applies, once per process).
func (s *Stats) LoadPersisted() {
	b, err := os.ReadFile(statsFile())
	if err != nil {
		return
	}
	cutoff := time.Now().Add(-statsKeep)
	loaded := make([]CallStat, 0, 256)
	for _, line := range strings.Split(string(b), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var c CallStat
		if json.Unmarshal([]byte(line), &c) != nil || c.Time.Before(cutoff) {
			continue
		}
		loaded = append(loaded, c)
	}
	if len(loaded) == 0 {
		return
	}
	s.mu.Lock()
	if len(s.calls) == 0 {
		s.calls = loaded
		for _, c := range loaded {
			if c.ID > s.next {
				s.next = c.ID
			}
		}
	}
	s.mu.Unlock()
}

// persistCall appends one call line to the stats file (0600). Errors are
// irrelevant to the request path and are dropped.
func persistCall(c CallStat) {
	p := statsFile()
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		return
	}
	f, err := os.OpenFile(p, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	defer f.Close()
	b, err := json.Marshal(c)
	if err != nil {
		return
	}
	_, _ = f.Write(append(b, '\n'))
}
