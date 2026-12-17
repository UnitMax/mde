package main

import (
	"context"
	"errors"
	"net"
	"sync"
	"sync/atomic"
)

// Count socket bytes below TLS and upstream proxy negotiation on every route.
type traffic struct {
	sent, received atomic.Int64
	mu             sync.Mutex
	closed         bool
	sockets        []net.Conn
	active         sync.WaitGroup
}

func (t *traffic) dial(state *State, policy *Policy, dial Dialer) Dialer {
	tracked := state.DialFor(policy, dial)
	return func(ctx context.Context, network, address string) (net.Conn, error) {
		conn, err := tracked(ctx, network, address)
		if err != nil {
			return nil, err
		}
		t.mu.Lock()
		defer t.mu.Unlock()
		if t.closed {
			conn.Close()
			return nil, net.ErrClosed
		}
		t.sockets = append(t.sockets, conn)
		return &countingConn{Conn: conn, state: state, traffic: t}, nil
	}
}

// The HTTP transport can still be writing TLS shutdown records when ServeHTTP
// returns. Stop new I/O, unblock pending operations and wait for their counts.
func (t *traffic) close() {
	t.mu.Lock()
	t.closed = true
	t.mu.Unlock()
	for _, conn := range t.sockets {
		conn.Close()
	}
	t.active.Wait()
}

func (t *traffic) begin() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.closed {
		return false
	}
	t.active.Add(1)
	return true
}

type countingConn struct {
	net.Conn
	state   *State
	traffic *traffic
}

var errUploadLimit = errors.New("upload limit reached")

func (c *countingConn) Write(p []byte) (int, error) {
	if !c.traffic.begin() {
		return 0, net.ErrClosed
	}
	defer c.traffic.active.Done()
	size := int64(len(p))
	allowed := c.state.reserveUpload(size, false)
	if allowed == 0 && size != 0 {
		return 0, errUploadLimit
	}
	n, err := c.Conn.Write(p[:allowed])
	c.traffic.sent.Add(int64(n))
	c.state.finishUpload(allowed, int64(n))
	if allowed < size && err == nil {
		err = errUploadLimit
	}
	return n, err
}

func (c *countingConn) Read(p []byte) (int, error) {
	if !c.traffic.begin() {
		return 0, net.ErrClosed
	}
	defer c.traffic.active.Done()
	n, err := c.Conn.Read(p)
	c.traffic.received.Add(int64(n))
	return n, err
}
