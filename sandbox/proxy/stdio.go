package main

import (
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"sync"
	"time"
)

// stdio is standard input and output as one connection. MDE starts these two roles with `docker run` or
// `docker exec` and talks to them through the pipe, so nothing of a sandbox listens on this computer.
type stdio struct {
	closed chan struct{}
	once   sync.Once
}

func newStdio() *stdio { return &stdio{closed: make(chan struct{})} }

func (s *stdio) Read(p []byte) (int, error) {
	n, err := os.Stdin.Read(p)
	if err != nil {
		s.Close()
	}
	return n, err
}

func (s *stdio) Write(p []byte) (int, error) {
	n, err := os.Stdout.Write(p)
	if err != nil {
		s.Close()
	}
	return n, err
}

func (s *stdio) Close() error                     { s.once.Do(func() { close(s.closed) }); return nil }
func (s *stdio) LocalAddr() net.Addr              { return stdioAddr{} }
func (s *stdio) RemoteAddr() net.Addr             { return stdioAddr{} }
func (s *stdio) SetDeadline(time.Time) error      { return nil }
func (s *stdio) SetReadDeadline(time.Time) error  { return nil }
func (s *stdio) SetWriteDeadline(time.Time) error { return nil }

type stdioAddr struct{}

func (stdioAddr) Network() string { return "stdio" }
func (stdioAddr) String() string  { return "stdio" }

// runLink joins MDE's pipe to the gate's control socket.
func runLink() error {
	// The gate may have started a moment ago.
	var conn net.Conn
	var err error
	for range 50 {
		if conn, err = net.Dial("unix", controlSocket); err == nil {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if err != nil {
		return err
	}
	// Whichever side ends first ends the link: a read of standard input could otherwise wait for ever.
	done := make(chan struct{}, 2)
	pipe := newStdio()
	go func() { _, _ = io.Copy(conn, pipe); done <- struct{}{} }()
	go func() { _, _ = io.Copy(pipe, conn); done <- struct{}{} }()
	<-done
	return nil
}

const readyPath = "/.mde/ready"
const unreachableHeader = "Mde-Unreachable"

// runChat serves HTTP/2 on the pipe and passes the requests to the agent's OpenCode server. It runs in the web
// helper's container, which shares the agent's network and nothing else with it.
func runChat() error {
	conn := newStdio()
	protocols := new(http.Protocols)
	protocols.SetUnencryptedHTTP2(true)
	server := &http.Server{
		Handler:   chatHandler(agentAddress, webAddress, modelAddress),
		Protocols: protocols,
		HTTP2:     &http.HTTP2Config{MaxConcurrentStreams: 1000, MaxReceiveBufferPerStream: 4 << 20, MaxReceiveBufferPerConnection: 16 << 20},
	}
	go func() { _ = server.Serve(&oneConn{conn: conn, closed: conn.closed}) }()
	<-conn.closed
	return nil
}

// oneConn is a listener with a single connection.
type oneConn struct {
	conn   net.Conn
	given  bool
	closed <-chan struct{}
}

func (l *oneConn) Accept() (net.Conn, error) {
	if !l.given {
		l.given = true
		return l.conn, nil
	}
	<-l.closed
	return nil, io.EOF
}
func (l *oneConn) Close() error   { return nil }
func (l *oneConn) Addr() net.Addr { return stdioAddr{} }

var networkIsEmpty = onlyLoopback // tests run on computers with a network

// onlyLoopback reports whether the network this runs in, which is the agent's, leads nowhere. It is asked at every
// start, before the agent runs.
func onlyLoopback() bool {
	interfaces, err := net.Interfaces()
	if err != nil {
		return false
	}
	for _, device := range interfaces {
		if device.Flags&net.FlagUp != 0 && device.Flags&net.FlagLoopback == 0 {
			return false
		}
	}
	return true
}

func chatHandler(agent string, helpers ...string) http.Handler {
	proxy := &httputil.ReverseProxy{
		Rewrite: func(request *httputil.ProxyRequest) {
			request.SetURL(&url.URL{Scheme: "http", Host: agent})
			request.Out.Host = agent
		},
		Transport:     &http.Transport{MaxIdleConnsPerHost: 16, IdleConnTimeout: 30 * time.Second},
		FlushInterval: -1,
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
			// Told apart from an answer of OpenCode's own.
			w.Header().Set(unreachableHeader, "1")
			w.WriteHeader(http.StatusBadGateway)
		},
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != readyPath {
			proxy.ServeHTTP(w, r)
			return
		}
		if !networkIsEmpty() {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		// The helpers hold their ports before the agent starts, so it cannot take their place.
		for _, address := range helpers {
			conn, err := net.DialTimeout("tcp", address, time.Second)
			if err != nil {
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			}
			conn.Close()
		}
		w.WriteHeader(http.StatusNoContent)
	})
}
