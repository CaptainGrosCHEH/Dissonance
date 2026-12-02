package main

import (
	"sync"
	"testing"
)

func TestSMCounting(t *testing.T) {
	for x, want := range map[string]bool{
		"<message to='a'/>": true, "<presence/>": true, "<iq id='1'>": true,
		"<r xmlns='urn:xmpp:sm:3'/>": false, "<messages/>": false, "<iqx/>": false, "</stream:stream>": false,
	} {
		if isStanza(x) != want {
			t.Errorf("isStanza(%q) = %v", x, !want)
		}
	}
	s := &Session{}
	s.qcond = sync.NewCond(&s.qmu)
	s.sm = smState{enabled: true, acked: 4294967294} // counters wrap at 2^32
	s.sm.unacked = []string{"a", "b", "c", "d"}
	s.smAck(1) // 4294967294 + 3 wraps to 1
	if len(s.sm.unacked) != 1 || s.sm.unacked[0] != "d" || s.sm.acked != 1 {
		t.Fatalf("après accusé : %v %d", s.sm.unacked, s.sm.acked)
	}
	s.smAck(50) // more than sent: everything acknowledged, nothing breaks
	if len(s.sm.unacked) != 0 {
		t.Fatal(s.sm.unacked)
	}
}
