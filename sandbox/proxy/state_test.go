package main

import (
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestBothRoutesStopAtExactBudget(t *testing.T) {
	for _, via := range []string{"broker", "http"} {
		t.Run(via, func(t *testing.T) {
			h := newHarness(t, http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Error("request reached handler") }))
			rules := &Rules{UploadLimit: 10, Allow: []Rule{{Host: "pkg.example", Private: true}}}
			call := func() int {
				response, err := h.get("pkg.example")
				if err != nil {
					t.Fatal(err)
				}
				return response.StatusCode
			}
			if via == "broker" {
				rules.Models = []Endpoint{{"127.0.0.1", h.port}}
				broker := newBroker(t, h.model, modelConfig{Providers: []Provider{{ID: "models", BaseURL: h.target.URL}}})
				call = func() int {
					w := httptest.NewRecorder()
					broker.ServeHTTP(w, httptest.NewRequest("GET", "/models/models", nil))
					return w.Code
				}
			}
			h.state.SetPolicy(rules)
			call()
			if status := call(); status != 403 || h.state.sent() != 10 {
				t.Fatalf("status %d uploaded %d", status, h.state.sent())
			}
			var limits int
			var sent uint64
			for _, event := range h.state.wait(t, 4) {
				if event.Kind == eventLimit {
					limits++
				}
				if event.Kind == eventEnd {
					sent += event.Sent
				}
			}
			if limits != 1 || sent != 10 {
				t.Fatalf("%d limit events, %d bytes", limits, sent)
			}
		})
	}
}

type shortConn struct{ net.Conn }

func (shortConn) Write(p []byte) (int, error) { return 3, io.ErrUnexpectedEOF }
func (shortConn) Close() error                { return nil }

type sinkConn struct{ net.Conn }

func (sinkConn) Write(p []byte) (int, error) { return len(p), nil }
func (sinkConn) Close() error                { return nil }

var oneModel = []Endpoint{{"api.model.example", 8443}}

func TestShortWriteReleasesUnusedBudget(t *testing.T) {
	s := NewState()
	s.SetPolicy(&Rules{UploadLimit: 10, Models: oneModel})
	conn := s.track(s.epoch, shortConn{})
	if n, err := conn.Write(make([]byte, 10)); n != 3 || !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatal(n, err)
	}
	if sent, _ := conn.counts(); s.sent() != 3 || sent != 3 {
		t.Fatal("charged unwritten bytes")
	}
	if reason := s.External("api.model.example", 443, 7); reason != reasonNone || s.sent() != 10 {
		t.Fatalf("unused bytes unavailable: %v", reason)
	}
	s.SetPolicy(&Rules{UploadLimit: 20, Models: oneModel})
	if reason := s.External("api.model.example", 443, 10); reason != reasonNone || s.sent() != 20 {
		t.Fatal("incorrect total after a new limit")
	}
}

func TestConcurrentUploadsShareBudget(t *testing.T) {
	s := NewState()
	s.SetPolicy(&Rules{UploadLimit: 101, Models: oneModel})
	var total atomic.Uint64
	var wg sync.WaitGroup
	for i := range 64 {
		conn := s.track(s.epoch, sinkConn{})
		wg.Add(1)
		go func() {
			defer wg.Done()
			if i%2 == 0 {
				if s.External("api.model.example", 443, 7) == reasonNone {
					total.Add(7)
				}
			} else {
				n, _ := conn.Write(make([]byte, 7))
				total.Add(uint64(n))
			}
		}()
	}
	wg.Wait()
	if total.Load() != 101 || s.sent() != 101 {
		t.Fatal(total.Load(), s.sent())
	}
}

func TestExternalOnlyToModelHostsWithinTheLimit(t *testing.T) {
	s := NewState()
	s.SetPolicy(&Rules{Models: append(oneModel, Endpoint{"off.example", 443}), Deny: []Rule{{Host: "off.example"}}, UploadLimit: 1000})
	for _, c := range []struct {
		host string
		size uint64
		want Reason
	}{
		{"other.example", 10, reasonNotModel},
		{"off.example", 10, reasonDenyRule},
		{"api.model.example", 600, reasonNone},
		{"api.model.example", 600, reasonUploadLimit},
	} {
		if got := s.External(c.host, 443, c.size); got != c.want {
			t.Errorf("%s %d: %v", c.host, c.size, got)
		}
	}
	events := s.wait(t, 5)
	if s.sent() != 600 || summary(events) != "block:other.example:not a model endpoint of this sandbox, block:off.example:denied by a rule, allow:api.model.example, end:api.model.example, block:api.model.example:upload limit reached" || events[3].Sent != 600 || events[3].Via != viaReviewer {
		t.Fatalf("%d bytes, %s", s.sent(), summary(events))
	}
	s.Block()
	if s.External("api.model.example", 443, 1) != reasonPaused {
		t.Fatal("sent under revoked rules")
	}
}

// Block and the reviewer's request at the same moment: approved bytes never pass the limit of the rules in force.
func TestExternalIsOneStepWithItsLimit(t *testing.T) {
	for range 2000 {
		s := NewState()
		s.SetPolicy(&Rules{UploadLimit: 10, Models: oneModel})
		var wg sync.WaitGroup
		var approved atomic.Uint64
		wg.Add(2)
		go func() {
			defer wg.Done()
			s.Block()
			s.SetPolicy(&Rules{UploadLimit: 5, Models: oneModel})
		}()
		go func() {
			defer wg.Done()
			for range 2 {
				if s.External("api.model.example", 443, 6) == reasonNone {
					approved.Add(6)
				}
			}
		}()
		wg.Wait()
		if approved.Load() > 10 || s.sent() != approved.Load() {
			t.Fatalf("approved %d bytes", approved.Load())
		}
	}
}

func TestQuestionKeepsItsDeadline(t *testing.T) {
	s := NewState()
	now := time.Unix(1000, 0)
	s.now = func() time.Time { return now }
	s.SetPolicy(&Rules{Revision: 1, AskSeconds: 25})
	s.ask(s.epoch, Event{ID: 1})
	now = now.Add(20 * time.Second)
	// More permissions and more log lines leave it alone.
	s.SetPolicy(&Rules{Revision: 2, AskSeconds: 25, Allow: []Rule{{Host: "pkg.example"}}})
	for range maxEvents {
		s.end(Event{})
	}
	_, open, _ := s.EventsAfter(0)
	if len(open) != 1 || open[0].ID != 1 || !open[0].deadline.Equal(time.Unix(1025, 0)) {
		t.Fatalf("lost or extended a question: %+v", open)
	}
	now = time.Unix(1025, 0)
	if _, open, _ := s.EventsAfter(0); len(open) != 0 || s.Answer(1, true) {
		t.Fatal("accepted a late answer")
	}
	s.ask(s.epoch, Event{ID: 2})
	s.SetPolicy(&Rules{Revision: 3, AskSeconds: 60})
	if _, open, _ := s.EventsAfter(0); len(open) != 0 || s.Answer(2, true) {
		t.Fatal("a question outlived its rules")
	}
}

func TestAnAnswerCountsOnce(t *testing.T) {
	s := NewState()
	s.SetPolicy(&Rules{AskSeconds: 30})
	q := s.ask(s.epoch, Event{ID: 1})
	if !s.Answer(1, true) || s.Answer(1, true) || s.Answer(2, true) {
		t.Fatal("an answer was not taken exactly once")
	}
	// One that came just before the time ran out still counts.
	if s.withdraw(q, reasonNoAnswer) != reasonNone {
		t.Fatal("lost a decision")
	}
}

// Nothing leaves unseen: with a log MDE does not read, nothing new is opened, and refusals cannot push out what was.
func TestFullLogOpensNothing(t *testing.T) {
	h := newHarness(t, hello())
	h.state.SetPolicy(&Rules{Allow: []Rule{{Host: "pkg.example", Private: true}}})
	if got := h.connect(t, "pkg.example"); got != "hello" {
		t.Fatal(got)
	}
	h.state.wait(t, 2)
	for range 2 * maxEvents {
		h.state.refused(Event{Reason: reasonNotAllowed})
	}
	if got := h.connect(t, "pkg.example"); !strings.HasPrefix(got, "403") {
		t.Fatalf("CONNECT answered %q", got)
	}
	events, _, _ := h.state.EventsAfter(0)
	if len(events) != maxUnread || events[0].Kind != eventAllow {
		t.Fatalf("%d events, first %+v", len(events), events[0])
	}
	h.state.Delivered(events[len(events)-1].Seq)
	if got := h.connect(t, "pkg.example"); got != "hello" {
		t.Fatalf("CONNECT after MDE read the log answered %q", got)
	}
}
