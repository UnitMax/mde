package main

import (
	"net"
	"sync"
	"time"
)

// Control serves MDE's link: rules and answers come in, the log and the questions go out. The socket file is
// mounted only into the control link's container, so nothing in the sandbox can reach it. The newest link replaces
// an older one, which can only be a leftover of an MDE that is gone.
type Control struct {
	State *State

	mu      sync.Mutex
	current net.Conn
}

func (c *Control) Serve(conn net.Conn) {
	c.mu.Lock()
	if c.current != nil {
		c.current.Close()
	}
	c.current = conn
	c.mu.Unlock()
	defer conn.Close()

	replies := make(chan *writer, 16)
	gone := make(chan struct{})
	go func() {
		defer conn.Close()
		c.send(conn, replies, gone)
	}()
	defer close(gone)
	reply := func(w *writer) { // the sender drains them until gone
		select {
		case replies <- w:
		case <-time.After(lease):
			conn.Close()
		}
	}

	var next *Rules // the rules being received
	for {
		kind, r, err := receive(conn)
		if err != nil {
			return
		}
		switch kind {
		case msgRulesBegin:
			next = &Rules{Revision: r.u64()}
		case msgRule:
			if next == nil {
				return
			}
			list, flags := r.u8(), r.u8()
			rule := Rule{Port: r.u16(), Host: r.str(), Private: flags&flagPrivate != 0}
			switch list {
			case listAllow:
				next.Allow = append(next.Allow, rule)
			case listDeny:
				next.Deny = append(next.Deny, rule)
			case listModel:
				next.Models = append(next.Models, Endpoint{rule.Host, rule.Port})
			case listBypass:
				next.Bypass = append(next.Bypass, rule.Host)
			default:
				return
			}
			if len(next.Allow)+len(next.Deny)+len(next.Models)+len(next.Bypass) > 2*maxRules+maxModels+maxBypass {
				return
			}
		case msgUpstream:
			if next == nil {
				return
			}
			next.Upstream = &Upstream{Endpoint: Endpoint{Port: r.u16(), Host: r.str()}, Auth: r.long()}
		case msgRulesEnd:
			if next == nil {
				return
			}
			revision := r.u64()
			next.AskSeconds, next.Direct, next.UploadLimit = r.u16(), r.u8()&flagDirect != 0, r.u64()
			if !r.end() || revision != next.Revision || revision == 0 {
				return
			}
			if err := next.Validate(); err != nil {
				// Rules the gate cannot take are not a reason to go on with the old ones.
				c.State.Block()
				text := err.Error()
				reply(message(msgRejected).u64(revision).str(text[:min(len(text), 255)]))
			} else {
				c.State.Apply(next)
				reply(c.state())
			}
			next = nil
		case msgAlive:
			c.State.Alive(r.u64())
			reply(c.state())
		case msgBlock:
			c.State.Block()
			reply(c.state())
		case msgAnswer:
			id, allow := r.u64(), r.u8() == 1
			if !r.end() {
				return
			}
			taken := uint8(0)
			if c.State.Answer(id, allow) {
				taken = 1
			}
			reply(message(msgAnswerResult).u64(id).u8(taken))
		case msgExternal:
			request, port, size, host := r.u32(), r.u16(), r.u64(), r.str()
			if !r.end() {
				return
			}
			reason := reasonInvalid
			if port != 0 && host != "" && NormalizeHost(host) == host && size <= 64<<20 {
				reason = c.State.External(host, port, size)
			}
			reply(message(msgExternalResult).u32(request).u8(uint8(reason)))
		default:
			return
		}
		if !r.end() {
			return
		}
	}
}

func (c *Control) state() *writer {
	revision, uploaded := c.State.status()
	return message(msgState).u64(revision).u64(uploaded)
}

// send writes the whole log and the open questions, then what is new, and the replies in between.
func (c *Control) send(conn net.Conn, replies <-chan *writer, gone <-chan struct{}) {
	if message(msgHello).u8(protocolVersion).u64(c.State.run).send(conn) != nil {
		return
	}
	var seq uint64
	shown := map[uint64]bool{}
	for {
		events, open, changed := c.State.EventsAfter(seq)
		for _, event := range events {
			if c.event(event).send(conn) != nil {
				return
			}
			seq = event.Seq
			c.State.Delivered(seq)
		}
		waiting := map[uint64]bool{}
		for _, q := range open {
			waiting[q.ID] = true
			if !shown[q.ID] && c.question(q).send(conn) != nil {
				return
			}
		}
		for id := range shown {
			if !waiting[id] && message(msgQuestionGone).u64(id).send(conn) != nil {
				return
			}
		}
		shown = waiting
		select {
		case reply := <-replies:
			if reply.send(conn) != nil {
				return
			}
		case <-changed:
		case <-gone:
			return
		}
	}
}

// Times go out as how long ago or how much longer, so the two sides need not agree on the time of day.
func (c *Control) event(e Event) *writer {
	_, uploaded := c.State.status()
	age := max(0, c.State.now().Sub(e.At).Milliseconds())
	return message(msgEvent).u64(e.Seq).u64(uint64(age)).u64(e.ID).u8(e.Kind).u8(e.Via).flag(e.Model, flagModel).
		u8(uint8(e.Reason)).u16(e.Detail).u16(e.Port).u64(e.Sent).u64(e.Received).u64(uploaded).
		str(e.Host).str(e.Provider).str(e.Method).str(e.Path)
}

func (c *Control) question(q question) *writer {
	left := max(0, q.deadline.Sub(c.State.now()).Milliseconds())
	return message(msgQuestion).u64(q.ID).u32(uint32(left)).u8(q.Via).flag(q.Model, flagModel).u16(q.Port).
		str(q.Host).str(q.Provider).str(q.Method).str(q.Path)
}
