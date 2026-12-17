package main

import (
	"context"
	"encoding/pem"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

// Observe the socket independently of the proxy's counters, below TLS.
type observedConn struct {
	net.Conn
	written *atomic.Int64
}

func (c observedConn) Write(p []byte) (int, error) {
	n, err := c.Conn.Write(p)
	c.written.Add(int64(n))
	return n, err
}

func TestUploadCountsSocketBytes(t *testing.T) {
	endpoint := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(strings.Repeat("x", 32000)))
	}))
	defer endpoint.Close()
	ca := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: endpoint.Certificate().Raw})
	s := NewState()
	s.SetPolicy(&Policy{Providers: []Provider{{ID: "models", BaseURL: endpoint.URL}}, CA: string(ca)})
	var written atomic.Int64
	dial := func(ctx context.Context, network, addr string) (net.Conn, error) {
		conn, err := new(net.Dialer).DialContext(ctx, network, addr)
		if err != nil {
			return nil, err
		}
		return observedConn{conn, &written}, nil
	}
	b := Broker{State: s, Dial: dial, Resolve: systemResolver}
	w := httptest.NewRecorder()
	b.ServeHTTP(w, httptest.NewRequest("GET", "/models/models", nil))
	if w.Code != 200 {
		t.Fatal(w.Code)
	}
	events, _ := s.EventsAfter(0)
	end := events[len(events)-1]
	if end.Kind != "end" || end.Sent != written.Load() || end.Sent != s.uploaded.Load() || end.Sent < 500 || end.Received < 32000 {
		t.Fatalf("end %+v, socket %d, total %d", end, written.Load(), s.uploaded.Load())
	}
}

func TestBothRoutesStopAtExactBudget(t *testing.T) {
	endpoint := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { t.Error("request reached handler") }))
	defer endpoint.Close()
	for _, via := range []string{"broker", "http"} {
		t.Run(via, func(t *testing.T) {
			s := NewState()
			policy := &Policy{UploadLimit: 10, Allow: []Rule{{Host: "127.0.0.1", Private: true}}}
			if via == "broker" {
				policy.Providers = []Provider{{ID: "models", BaseURL: endpoint.URL}}
			}
			s.SetPolicy(policy)
			var dialer net.Dialer
			var handler http.Handler = &Broker{State: s, Dial: dialer.DialContext}
			target := "/models/models"
			if via == "http" {
				handler = &Forwarder{State: s, Dial: dialer.DialContext}
				target = endpoint.URL
			}
			handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", target, nil))
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, httptest.NewRequest("GET", target, nil))
			if w.Code != 403 || s.uploaded.Load() != 10 {
				t.Fatalf("status %d uploaded %d", w.Code, s.uploaded.Load())
			}
			events, _ := s.EventsAfter(0)
			var limits int
			var sent int64
			for _, event := range events {
				if event.Kind == "limit" {
					limits++
				}
				if event.Kind == "end" {
					sent += event.Sent
				}
			}
			if limits != 1 || sent != 10 {
				t.Fatalf("events %+v", events)
			}
		})
	}
}

type shortConn struct{ net.Conn }

func (shortConn) Write(p []byte) (int, error) { return 3, io.ErrUnexpectedEOF }

func TestShortWriteReleasesUnusedBudget(t *testing.T) {
	s := NewState()
	s.SetPolicy(&Policy{UploadLimit: 10, Providers: modelProvider})
	c := countingConn{Conn: shortConn{}, state: s, traffic: &traffic{}}
	if n, err := c.Write(make([]byte, 10)); n != 3 || !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatal(n, err)
	}
	if s.uploaded.Load() != 3 || c.traffic.sent.Load() != 3 {
		t.Fatal("charged unwritten bytes")
	}
	if ok, _ := s.SendExternal("reviewer", "api.model.example", 443, 7); !ok || !s.OverLimit() {
		t.Fatal("unused bytes unavailable")
	}
	s.SetPolicy(&Policy{UploadLimit: 20})
	if s.uploaded.Load() != 10 || s.OverLimit() {
		t.Fatal("incorrect total after policy edit")
	}
	if NewState().uploaded.Load() != 0 {
		t.Fatal("new run inherited uploads")
	}
}

type sinkConn struct{ net.Conn }

func (sinkConn) Write(p []byte) (int, error) { return len(p), nil }

func TestConcurrentUploadsShareBudget(t *testing.T) {
	s := NewState()
	s.SetPolicy(&Policy{UploadLimit: 101, Providers: modelProvider})
	var total atomic.Int64
	var wg sync.WaitGroup
	for i := range 64 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if i%2 == 0 {
				if ok, _ := s.SendExternal("reviewer", "api.model.example", 443, 7); ok {
					total.Add(7)
				}
			} else {
				c := countingConn{Conn: sinkConn{}, state: s, traffic: &traffic{}}
				n, _ := c.Write(make([]byte, 7))
				total.Add(int64(n))
			}
		}()
	}
	wg.Wait()
	if total.Load() != 101 || s.uploaded.Load() != 101 {
		t.Fatal(total.Load(), s.uploaded.Load())
	}
}

func TestRefusedUpstreamTunnelCountsHandshake(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusForbidden)
	}))
	defer upstream.Close()
	state := NewState()
	state.SetPolicy(&Policy{Allow: []Rule{{Host: "pkg.example"}}, Upstream: &Upstream{URL: upstream.URL}})
	var dialer net.Dialer
	forward := Forwarder{State: state, Dial: dialer.DialContext}
	forward.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("CONNECT", "pkg.example:443", nil))
	events, _ := state.EventsAfter(0)
	want := int64(len("CONNECT pkg.example:443 HTTP/1.1\r\nHost: pkg.example:443\r\n\r\n"))
	if state.uploaded.Load() != want || len(events) != 1 || events[0].Kind != "block" || events[0].Sent != want {
		t.Fatalf("uploaded %d, events %+v", state.uploaded.Load(), events)
	}
}
