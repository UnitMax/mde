package main

import (
	"cmp"
	"math/rand/v2"
	"net"
	"slices"
	"sync"
	"time"
)

// Event is one line of the sandbox's network log.
type Event struct {
	Seq  uint64
	At   time.Time
	Kind uint8
	// ID names the request; its question, start and end carry the same one.
	ID uint64
	OpenRequest
	Model          bool
	Reason         Reason
	Detail         uint16
	Sent, Received uint64
}

// Zero is no kind: an event that is not in the log yet.
const (
	eventAllow = 1
	eventBlock = 2
	eventAsk   = 3
	eventEnd   = 4
	eventLimit = 5
)

const (
	maxEvents = 2048
	// Refused requests stop filling the log at half of it, so that what was opened always finds room, and nothing
	// new is opened while MDE is that far behind.
	maxUnread      = maxEvents / 2
	maxConnections = 256
	// lease is how long rules hold without a sign of life from MDE.
	lease = 30 * time.Second
)

type question struct {
	Event
	deadline time.Time
	answer   chan Reason
}

// State holds the rules in force, the open connections, the questions and the log. Everything that decides happens
// under its one lock, so a decision and what it counts cannot be separated.
type State struct {
	run uint64

	mu    sync.Mutex
	rules *Rules // nil while nothing is permitted
	// epoch changes whenever a permission is taken away. A request from an earlier one opens nothing.
	epoch    uint64
	expires  time.Time
	timer    *time.Timer
	conns    map[*outbound]struct{}
	active   int
	events   []Event
	seq      uint64
	read     uint64 // the last event MDE was sent
	lastID   uint64
	asks     map[uint64]*question
	uploaded uint64
	reserved uint64 // bytes promised to writes in progress
	limited  bool
	changed  chan struct{}
	now      func() time.Time
}

func NewState() *State {
	return &State{
		run: rand.Uint64(), conns: map[*outbound]struct{}{}, asks: map[uint64]*question{},
		changed: make(chan struct{}), now: time.Now,
	}
}

func (s *State) wakeLocked() {
	close(s.changed)
	s.changed = make(chan struct{})
}

// permitted returns the rules in force, or nil when there are none or MDE has been silent too long.
func (s *State) permittedLocked() *Rules {
	if s.rules == nil || !s.now().Before(s.expires) {
		return nil
	}
	return s.rules
}

// Apply puts new rules in force. Connections stay open only when the new rules permit everything the old ones did.
func (s *State) Apply(rules *Rules) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.rules == nil || s.permittedLocked() == nil || !onlyAdds(s.rules, rules) {
		s.revokeLocked()
	}
	if limit := rules.UploadLimit; limit == 0 || s.uploaded < limit {
		s.limited = false
	}
	s.rules = rules
	s.renewLocked()
}

// Alive renews the rules when they are the ones MDE means, and reports the revision in force (0 for none).
func (s *State) Alive(revision uint64) uint64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	rules := s.permittedLocked()
	if rules == nil {
		return 0
	}
	if rules.Revision == revision {
		s.renewLocked()
	}
	return rules.Revision
}

func (s *State) renewLocked() {
	s.expires = s.now().Add(lease)
	if s.timer != nil {
		s.timer.Stop()
	}
	var timer *time.Timer
	timer = time.AfterFunc(lease, func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if timer == s.timer {
			s.revokeLocked()
		}
	})
	s.timer = timer
}

func (s *State) Block() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.revokeLocked()
}

// revoke takes every permission away: it cuts all connections and answers all questions with no.
func (s *State) revokeLocked() {
	if s.timer != nil {
		s.timer.Stop()
		s.timer = nil
	}
	s.rules = nil
	s.epoch++
	for conn := range s.conns {
		conn.cut()
	}
	clear(s.conns)
	for id, q := range s.asks {
		delete(s.asks, id)
		q.answer <- reasonRulesChanged
	}
	s.wakeLocked()
}

// status is the revision in force and the bytes sent so far.
func (s *State) status() (uint64, uint64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if rules := s.permittedLocked(); rules != nil {
		return rules.Revision, s.uploaded
	}
	return 0, s.uploaded
}

// ------------------------------------------------------------------ log

func (s *State) logLocked(event Event) Event {
	s.seq++
	event.Seq, event.At = s.seq, s.now()
	s.events = append(s.events, event)
	if len(s.events) > maxEvents {
		s.events = append(make([]Event, 0, maxEvents+1), s.events[len(s.events)-maxEvents:]...)
	}
	s.wakeLocked()
	return event
}

func (s *State) refusedLocked(event Event) {
	if s.seq-s.read < maxUnread {
		event.Kind = eventBlock
		s.logLocked(event)
	}
}

func (s *State) refused(event Event) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.refusedLocked(event)
}

// EventsAfter returns the events after seq, the open questions in the order they were asked, and a channel that is
// closed when either changes.
func (s *State) EventsAfter(seq uint64) ([]Event, []question, <-chan struct{}) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var events []Event
	for _, event := range s.events {
		if event.Seq > seq {
			events = append(events, event)
		}
	}
	now := s.now()
	var open []question
	for _, q := range s.asks {
		if now.Before(q.deadline) {
			open = append(open, *q)
		}
	}
	slices.SortFunc(open, func(a, b question) int { return cmp.Compare(a.Seq, b.Seq) })
	return events, open, s.changed
}

// Delivered records that MDE was sent the log up to seq.
func (s *State) Delivered(seq uint64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.read = max(s.read, seq)
}

// ------------------------------------------------------------------ requests

// enter admits one more request, or reports that there are too many. leave must follow an admitted one.
func (s *State) enter() (uint64, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.lastID++
	if s.active >= maxConnections {
		return s.lastID, false
	}
	s.active++
	return s.lastID, true
}

func (s *State) leave() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.active--
}

// check decides about a request with the rules in force right now.
func (s *State) check(source Source, request OpenRequest, answered bool) (*Rules, uint64, Decision) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rules := s.permittedLocked()
	if rules == nil {
		return nil, s.epoch, Decision{Reason: reasonPaused}
	}
	if s.seq-s.read >= maxUnread {
		return rules, s.epoch, Decision{Reason: reasonLogFull}
	}
	if rules.UploadLimit > 0 && s.uploaded >= rules.UploadLimit {
		return rules, s.epoch, Decision{Reason: reasonUploadLimit}
	}
	return rules, s.epoch, rules.Decide(source, request.Host, request.Port, request.Ask, answered)
}

// ask registers a question for MDE. The channel gets reasonNone for a yes, else why not.
func (s *State) ask(epoch uint64, event Event) *question {
	s.mu.Lock()
	defer s.mu.Unlock()
	q := &question{Event: event, answer: make(chan Reason, 1)}
	if epoch != s.epoch || s.rules == nil {
		q.answer <- reasonRulesChanged
		return q
	}
	q.Kind = eventAsk
	q.deadline = s.now().Add(time.Duration(s.rules.AskSeconds) * time.Second)
	q.Event = s.logLocked(q.Event)
	s.asks[event.ID] = q
	return q
}

// withdraw takes a question back. A decision that came just before owns the result.
func (s *State) withdraw(q *question, reason Reason) Reason {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, waiting := s.asks[q.ID]; waiting {
		delete(s.asks, q.ID)
		s.wakeLocked()
		return reason
	}
	return <-q.answer
}

// Answer passes the person's answer on. It reports false when nobody is waiting for it, also when only the clock
// has noticed so far.
func (s *State) Answer(id uint64, allow bool) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	q, ok := s.asks[id]
	if !ok || !s.now().Before(q.deadline) || s.permittedLocked() == nil {
		return false
	}
	delete(s.asks, id)
	if allow {
		q.answer <- reasonNone
	} else {
		q.answer <- reasonDenied
	}
	s.wakeLocked()
	return true
}

// ------------------------------------------------------------------ connections

// outbound is one connection to the outside. Every byte sent is counted here, whatever it is part of.
type outbound struct {
	net.Conn
	state          *State
	epoch          uint64
	sent, received uint64 // protected by the state's lock
}

// begin records a permitted connection in the log, before anything is sent for it.
func (s *State) begin(epoch uint64, event Event) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if epoch != s.epoch || s.permittedLocked() == nil {
		return false
	}
	event.Kind = eventAllow
	s.logLocked(event)
	return true
}

// track takes a new connection in, so that revoking cuts it. It closes one whose permission is already gone.
func (s *State) track(epoch uint64, conn net.Conn) *outbound {
	s.mu.Lock()
	defer s.mu.Unlock()
	tracked := &outbound{Conn: conn, state: s, epoch: epoch}
	if epoch != s.epoch || s.permittedLocked() == nil {
		tracked.cut()
		return nil
	}
	s.conns[tracked] = struct{}{}
	return tracked
}

// cut closes the connection hard: what the kernel has not sent yet is thrown away.
func (o *outbound) cut() {
	if tcp, ok := o.Conn.(interface{ SetLinger(int) error }); ok {
		_ = tcp.SetLinger(0)
	}
	_ = o.Conn.Close()
}

func (o *outbound) Close() error {
	o.state.mu.Lock()
	delete(o.state.conns, o)
	o.state.mu.Unlock()
	return o.Conn.Close()
}

func (o *outbound) counts() (uint64, uint64) {
	o.state.mu.Lock()
	defer o.state.mu.Unlock()
	return o.sent, o.received
}

func (o *outbound) Read(p []byte) (int, error) {
	n, err := o.Conn.Read(p)
	o.state.mu.Lock()
	o.received += uint64(n)
	o.state.mu.Unlock()
	return n, err
}

// Write sends what is permitted right now and fits the upload limit; anything less than all of it is an error.
func (o *outbound) Write(p []byte) (int, error) {
	allowed, reason := o.state.reserve(o.epoch, uint64(len(p)))
	if reason != reasonNone && allowed == 0 {
		return 0, &Refused{Reason: reason}
	}
	n, err := o.Conn.Write(p[:allowed])
	o.state.settle(o, allowed, uint64(n))
	if err == nil && reason != reasonNone {
		err = &Refused{Reason: reason}
	}
	return n, err
}

// reserve sets bytes aside before a write, so that writes at the same time cannot spend the same ones. It never
// holds the lock while bytes are sent. The reason says why not all of them were given.
func (s *State) reserve(epoch, size uint64) (uint64, Reason) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rules := s.permittedLocked()
	if rules == nil || epoch != s.epoch {
		return 0, reasonRulesChanged
	}
	reason := reasonNone
	if limit := rules.UploadLimit; limit > 0 {
		if left := limit - min(limit, s.uploaded+s.reserved); size > left {
			size, reason = left, reasonUploadLimit
		}
	}
	s.reserved += size
	return size, reason
}

// settle counts the bytes really sent and frees the rest.
func (s *State) settle(o *outbound, reserved, sent uint64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.reserved -= reserved
	o.sent += sent
	s.countLocked(sent)
}

func (s *State) countLocked(sent uint64) {
	s.uploaded += sent
	if s.rules != nil && s.rules.UploadLimit > 0 && s.uploaded >= s.rules.UploadLimit && !s.limited {
		s.limited = true
		s.lastID++
		s.logLocked(Event{Kind: eventLimit, ID: s.lastID, Reason: reasonUploadLimit, Sent: s.uploaded})
	}
}

func (s *State) end(event Event) {
	s.mu.Lock()
	defer s.mu.Unlock()
	event.Kind = eventEnd
	s.logLocked(event)
}

// External is MDE asking to send something for the sandbox from outside it (the tool reviewer). It must go to one of
// the sandbox's model hosts and fit the upload limit as a whole. Deciding and counting are one step.
func (s *State) External(host string, port uint16, size uint64) Reason {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.lastID++
	event := Event{ID: s.lastID, OpenRequest: OpenRequest{Via: viaReviewer, Host: host, Port: port}}
	refuse := func(reason Reason) Reason {
		event.Reason = reason
		s.refusedLocked(event)
		return reason
	}
	rules := s.permittedLocked()
	if rules == nil {
		return refuse(reasonPaused)
	}
	if _, denied := matching(rules.Deny, host, port); denied {
		return refuse(reasonDenyRule)
	}
	if !rules.IsModelHost(host) {
		return refuse(reasonNotModel)
	}
	if limit := rules.UploadLimit; limit > 0 && size > limit-min(limit, s.uploaded+s.reserved) {
		return refuse(reasonUploadLimit)
	}
	event.Kind = eventAllow
	s.logLocked(event)
	event.Kind, event.Sent = eventEnd, size
	s.logLocked(event)
	s.countLocked(size)
	return reasonNone
}
