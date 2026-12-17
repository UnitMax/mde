package main

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"net"
	"reflect"
	"slices"
	"sync"
	"sync/atomic"
	"time"
)

// Event is one line of the sandbox's network log, read by MDE through the control API.
type Event struct {
	ExpiresAt int64  `json:"expiresAt,omitempty"`
	Seq       int64  `json:"seq"`
	Time      int64  `json:"time"`
	Kind      string `json:"kind"` // allow, block, ask, end, limit
	ID        string `json:"id"`
	Host      string `json:"host,omitempty"`
	Port      int    `json:"port,omitempty"`
	// Via is connect (HTTPS tunnel), http (plain HTTP), broker (inference endpoint) or reviewer (MDE's tool
	// reviewer, sent from outside the sandbox and only to a model endpoint).
	Via      string `json:"via,omitempty"`
	Provider string `json:"provider,omitempty"`
	Reason   string `json:"reason,omitempty"`
	// Method and Path name a broker request that is not inference: the API call the key would be used for.
	Method string `json:"method,omitempty"`
	Path   string `json:"path,omitempty"`
	// Model marks a direct connection to a provider host, which bypasses the broker.
	Model    bool  `json:"model,omitempty"`
	Sent     int64 `json:"sent,omitempty"`
	Received int64 `json:"received,omitempty"`
}

const maxEvents = 2000
const policyLease = 30 * time.Second

type pendingQuestion struct {
	Event
	ctx      context.Context
	deadline time.Time
	answer   chan bool
}

func (q pendingQuestion) waiting(now time.Time) bool {
	return q.ctx.Err() == nil && now.Before(q.deadline)
}

// State holds the current policy, the event log and the pending questions.
type State struct {
	runID    string
	mu       sync.Mutex
	policy   *Policy
	revision string
	lease    *time.Timer
	sockets  map[*outboundConn]struct{}
	events   []Event
	seq      int64
	changed  chan struct{}
	asks     map[string]pendingQuestion
	uploaded atomic.Int64
	reserved int64 // bytes promised to in-flight socket writes, protected by mu
	limited  bool
	now      func() time.Time
}

func NewState() *State {
	return &State{runID: newID(), policy: &Policy{}, revision: newID(), sockets: map[*outboundConn]struct{}{}, changed: make(chan struct{}), asks: map[string]pendingQuestion{}, now: time.Now}
}

func (s *State) Policy() *Policy {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.policy
}

func (s *State) Revision() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.revision
}

// An approval may add an allow rule while the original request is waiting for its answer.
// Only retain existing grants when every previous permission still applies.
func onlyAddsPermissions(old, next Policy) bool {
	before, after := old.Allow, next.Allow
	old.Allow, next.Allow = nil, nil
	// Turning direct model access on only adds permissions; turning it off takes them away.
	if next.DirectModelAccess {
		old.DirectModelAccess = true
	}
	if !reflect.DeepEqual(old, next) || len(before) > len(after) {
		return false
	}
	for i, rule := range before {
		// The first matching rule supplies Private. A new pattern before a private
		// grant can shadow it even if the old rule is still in the list.
		if rule.Private && !slices.Equal(before[:i+1], after[:i+1]) {
			return false
		}
		if !slices.Contains(after, rule) {
			return false
		}
	}
	return true
}

// Apply compares revisions under the same lock as revocation. A timed-out PUT cannot undo a later change.
func (s *State) Apply(previous, revision string, policy *Policy) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if previous != s.revision || revision == "" || revision == previous {
		return false
	}
	if policy.UploadLimit != s.policy.UploadLimit {
		s.limited = false
	}
	policy.epoch = s.policy.epoch
	if !onlyAddsPermissions(*s.policy, *policy) {
		s.revokeLocked()
		policy.epoch = s.policy.epoch
	}
	s.policy, s.revision = policy, revision
	s.armLocked(policyLease)
	return true
}

func (s *State) Renew(revision string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.lease == nil || revision != s.revision {
		return false
	}
	s.armLocked(policyLease)
	return true
}

func (s *State) armLocked(duration time.Duration) {
	if s.lease != nil {
		s.lease.Stop()
	}
	var timer *time.Timer
	timer = time.AfterFunc(duration, func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if timer == s.lease {
			s.revokeLocked()
		}
	})
	s.lease = timer
}

func (s *State) Block() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.revokeLocked()
}

func (s *State) revokeLocked() {
	if s.lease != nil {
		s.lease.Stop()
		s.lease = nil
	}
	s.policy = &Policy{epoch: s.policy.epoch + 1}
	s.revision = newID()
	for conn := range s.sockets {
		_ = conn.Conn.Close()
		delete(s.sockets, conn)
	}
	for id, q := range s.asks {
		delete(s.asks, id)
		q.answer <- false
	}
}

type outboundConn struct {
	net.Conn
	state *State
}

func (c *outboundConn) Close() error {
	err := c.Conn.Close()
	c.state.mu.Lock()
	delete(c.state.sockets, c)
	c.state.mu.Unlock()
	return err
}

// Track the underlying TCP socket, including upstream handshakes and broker connections.
func (s *State) DialFor(policy *Policy, dial Dialer) Dialer {
	return func(ctx context.Context, network, address string) (net.Conn, error) {
		if policy.epoch != s.Policy().epoch {
			return nil, errors.New("network policy changed")
		}
		conn, err := dial(ctx, network, address)
		if err != nil {
			return nil, err
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		if policy.epoch != s.policy.epoch {
			_ = conn.Close()
			return nil, errors.New("network policy changed")
		}
		tracked := &outboundConn{Conn: conn, state: s}
		s.sockets[tracked] = struct{}{}
		return tracked, nil
	}
}

// Emit appends an event and wakes everyone waiting for new ones.
func (s *State) Emit(event Event) Event {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.emitLocked(event)
}

func (s *State) emitLocked(event Event) Event {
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

// A question can outlive its entry in the bounded log. Return the live requests
// separately, in arrival order, with the deadlines fixed at registration.
func (s *State) Pending() []Event {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	pending := make([]Event, 0, len(s.asks))
	for _, q := range s.asks {
		if q.waiting(now) {
			pending = append(pending, q.Event)
		}
	}
	slices.SortFunc(pending, func(a, b Event) int { return cmp.Compare(a.Seq, b.Seq) })
	return pending
}

func (s *State) ask(ctx context.Context, policy *Policy, event Event) pendingQuestion {
	s.mu.Lock()
	defer s.mu.Unlock()
	deadline := s.now().Add(time.Duration(policy.AskSeconds) * time.Second)
	event.Kind, event.ExpiresAt = "ask", deadline.UnixMilli()
	q := pendingQuestion{Event: event, ctx: ctx, deadline: deadline, answer: make(chan bool, 1)}
	if policy.epoch != s.policy.epoch {
		q.answer <- false
		return q
	}
	q.Event = s.emitLocked(event)
	s.asks[event.ID] = q
	return q
}

// AskAndWait asks the person through MDE about the request the event describes and holds it until the answer,
// the policy's time limit or the client leaving. Every refusal is logged as a block with the same fields.
func (s *State) AskAndWait(ctx context.Context, policy *Policy, question Event) error {
	q := s.ask(ctx, policy, question)
	refuse := func(reason string, err error) error {
		block := question
		block.Kind, block.Reason = "block", reason
		s.Emit(block)
		return err
	}
	timer := time.NewTimer(q.deadline.Sub(s.now()))
	defer timer.Stop()
	select {
	case allow := <-q.answer:
		if allow {
			return nil
		}
		return refuse("denied", errors.New("denied"))
	case <-timer.C:
	case <-ctx.Done():
	}
	// A decision accepted just before timeout owns the result even if the
	// scheduler selected the timer first.
	s.mu.Lock()
	_, waiting := s.asks[question.ID]
	delete(s.asks, question.ID)
	s.mu.Unlock()
	if !waiting {
		if <-q.answer {
			return nil
		}
		return refuse("denied", errors.New("denied"))
	}
	if ctx.Err() != nil {
		return refuse("client left", ctx.Err())
	}
	return refuse("no answer", errors.New("no answer"))
}

// Answer checks the deadline even if the timer goroutine has not run yet.
func (s *State) Answer(id string, allow bool) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	q, ok := s.asks[id]
	if !ok || !q.waiting(s.now()) {
		return false
	}
	delete(s.asks, id)
	q.answer <- allow
	close(s.changed)
	s.changed = make(chan struct{})
	return true
}

// Reserve before writing so concurrent sockets cannot spend the same bytes. Never
// hold the policy lock during I/O. Reviewer requests must fit in full.
func (s *State) reserveUpload(n int64, whole bool) int64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	if limit := s.policy.UploadLimit; limit > 0 {
		left := limit - s.uploaded.Load() - s.reserved
		if whole && n > left {
			return 0
		}
		n = min(n, max(left, 0))
	}
	s.reserved += n
	return n
}

// Charge only bytes accepted by the socket, releasing unused space after short writes.
func (s *State) finishUpload(reserved, sent int64) {
	s.mu.Lock()
	s.reserved -= reserved
	total := s.uploaded.Add(sent)
	limit := s.policy.UploadLimit
	reached := limit > 0 && total >= limit && !s.limited
	if reached {
		s.limited = true
	}
	s.mu.Unlock()
	if reached {
		s.Emit(Event{Kind: "limit", ID: newID(), Reason: "upload limit reached", Sent: total})
	}
}

// SendExternal is asked by MDE before it sends something on the sandbox's behalf from outside it (the tool
// reviewer). It refuses unless the destination is one of the policy's provider hosts, which the sandbox reaches
// anyway, and unless the bytes fit the upload limit. What it allows is counted and logged like any connection.
func (s *State) SendExternal(via, host string, port int, sent int64) (bool, string) {
	id := newID()
	policy := s.Policy()
	refuse := func(reason string) (bool, string) {
		s.Emit(Event{Kind: "block", ID: id, Host: host, Port: port, Via: via, Reason: reason})
		return false, reason
	}
	if !policy.IsProviderHost(host) {
		return refuse("not a model endpoint of this sandbox")
	}
	if s.reserveUpload(sent, true) != sent {
		return refuse("upload limit reached")
	}
	s.finishUpload(sent, sent)
	s.Emit(Event{Kind: "allow", ID: id, Host: host, Port: port, Via: via})
	s.Emit(Event{Kind: "end", ID: id, Host: host, Port: port, Via: via, Sent: sent})
	return true, ""
}

// OverLimit reports whether the upload limit has been reached.
func (s *State) OverLimit() bool {
	limit := s.Policy().UploadLimit
	return limit > 0 && s.uploaded.Load() >= limit
}

func newID() string {
	var raw [8]byte
	_, _ = rand.Read(raw[:])
	return "c" + hex.EncodeToString(raw[:])
}
