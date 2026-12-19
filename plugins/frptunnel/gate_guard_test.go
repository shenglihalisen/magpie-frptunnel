package frptunnel

import "testing"

func TestGateInvalidAuthLimiter(t *testing.T) {
	st := newGateState()
	n := 0
	for i := 0; i < 200; i++ {
		if st.allowInvalid() {
			n++
		}
	}
	if n < int(badBurst)-5 || n > int(badBurst)+5 {
		t.Fatalf("allowInvalid allowed %d, want about %d", n, int(badBurst))
	}
	if st.allowInvalid() {
		t.Fatal("bucket not exhausted")
	}
}

func TestGateGlobalFlightCap(t *testing.T) {
	st := newGateState()
	st.total = globalMaxFlight
	if st.acquire("k", 999) {
		t.Fatal("global cap not enforced")
	}
	st.total = 0
	if !st.acquire("k", 1) || st.acquire("k", 1) {
		t.Fatal("per-key cap")
	}
	st.release("k")
	if st.total != 0 || st.activeCount() != 0 {
		t.Fatal("release")
	}
}
