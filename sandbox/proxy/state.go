package main

import (
	"crypto/rand"
	"encoding/hex"
	"sync"
	"sync/atomic"
	"time"
)

// Event is one line of the sandbox's network log, read by MDE through the control API.
type Event struct {
	Seq  int64  `json:"seq"`
	Time int64  `json:"time"`
	Kind string `json:"kind"` // allow, block, ask, end, limit
	ID   string `json:"id"`
	Host string `json:"host,omitempty"`
	Port int    `json:"port,omitempty"`
	// Via is connect (HTTPS tunnel), http (plain HTTP) or broker (inference endpoint).
	Via      string `json:"via,omitempty"`
	Provider string `json:"provider,omitempty"`
	Reason   string `json:"reason,omitempty"`
	Sent     int64  `json:"sent,omitempty"`
	Received int64  `json:"received,omitempty"`
}

const maxEvents = 2000

// State holds the current policy, the event log and the pending questions.
type State struct {
	mu       sync.Mutex
	policy   *Policy
	events   []Event
	seq      int64
	changed  chan struct{}
	asks     map[string]chan bool
	uploaded atomic.Int64
	limited  atomic.Bool
	now      func() time.Time
}

func NewState() *State {
	return &State{policy: &Policy{}, changed: make(chan struct{}), asks: map[string]chan bool{}, now: time.Now}
}

func (s *State) Policy() *Policy {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.policy
}

func (s *State) SetPolicy(policy *Policy) {
	s.mu.Lock()
	s.policy = policy
	s.mu.Unlock()
}

// Emit appends an event and wakes everyone waiting for new ones.
func (s *State) Emit(event Event) Event {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.seq++
	event.Seq = s.seq
	event.Time = s.now().UnixMilli()
	s.events = append(s.events, event)
	if len(s.events) > maxEvents {
		s.events = append([]Event(nil), s.events[len(s.events)-maxEvents:]...)
	}
	close(s.changed)
	s.changed = make(chan struct{})
	return event
}

// EventsAfter returns the events after seq and a channel closed when more arrive.
func (s *State) EventsAfter(seq int64) ([]Event, <-chan struct{}) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []Event
	for _, event := range s.events {
		if event.Seq > seq {
			out = append(out, event)
		}
	}
	return out, s.changed
}

// Ask registers a question and returns its channel; Answer delivers the decision.
func (s *State) Ask(id string) chan bool {
	answer := make(chan bool, 1)
	s.mu.Lock()
	s.asks[id] = answer
	s.mu.Unlock()
	return answer
}

func (s *State) Forget(id string) {
	s.mu.Lock()
	delete(s.asks, id)
	s.mu.Unlock()
}

// Answer decides a pending question; it reports false when there is none with that id.
func (s *State) Answer(id string, allow bool) bool {
	s.mu.Lock()
	answer, ok := s.asks[id]
	delete(s.asks, id)
	s.mu.Unlock()
	if ok {
		answer <- allow
	}
	return ok
}

// AddUpload counts bytes sent out and reports whether the sandbox is still within its limit.
func (s *State) AddUpload(n int64) bool {
	total := s.uploaded.Add(n)
	limit := s.Policy().UploadLimit
	if limit > 0 && total > limit {
		if s.limited.CompareAndSwap(false, true) {
			s.Emit(Event{Kind: "limit", ID: newID(), Reason: "upload limit reached", Sent: total})
		}
		return false
	}
	return true
}

// OverLimit reports whether the upload limit has already been passed.
func (s *State) OverLimit() bool {
	limit := s.Policy().UploadLimit
	return limit > 0 && s.uploaded.Load() > limit
}

func newID() string {
	var raw [8]byte
	_, _ = rand.Read(raw[:])
	return "c" + hex.EncodeToString(raw[:])
}
