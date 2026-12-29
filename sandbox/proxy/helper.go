package main

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

// The gate's socket files, each in a folder of its own that is mounted only into the container that may use it.
const (
	socketRoot    = "/run/mde"
	webSocket     = socketRoot + "/web/gate.sock"
	modelSocket   = socketRoot + "/model/gate.sock"
	controlSocket = socketRoot + "/control/gate.sock"
)

// The helpers' ports on the sandbox's own loopback, the only network it has.
const (
	webAddress   = "127.0.0.1:3128"
	modelAddress = "127.0.0.1:18032"
	agentAddress = "127.0.0.1:4096"
)

// Open asks the gate for one connection. It waits as long as the gate does, which may be asking the person.
type Open func(ctx context.Context, request OpenRequest) (net.Conn, error)

// gateAt opens connections through a gate's socket file.
func gateAt(path string) Open {
	return func(ctx context.Context, request OpenRequest) (net.Conn, error) {
		var dialer net.Dialer
		conn, err := dialer.DialContext(ctx, "unix", path)
		if err != nil {
			return nil, errors.New("the sandbox's gate is not running")
		}
		return handshake(ctx, conn, request)
	}
}

func handshake(ctx context.Context, conn net.Conn, request OpenRequest) (net.Conn, error) {
	// Leaving while the gate still thinks closes the socket, which takes the question back.
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	err := request.message().send(conn)
	var kind byte
	var r *reader
	if err == nil {
		kind, r, err = receive(conn)
	}
	if !stop() {
		conn.Close()
		return nil, ctx.Err()
	}
	if err != nil {
		conn.Close()
		return nil, errors.New("the sandbox's gate did not answer")
	}
	if kind == msgOpened && r.end() {
		return conn, nil
	}
	conn.Close()
	refused := &Refused{Reason: Reason(r.u8()), Detail: r.u16()}
	if kind != msgRefused || !r.end() {
		return nil, errMessage
	}
	return nil, refused
}

// refuse answers a request the gate did not open a connection for.
func refuse(w http.ResponseWriter, err error) {
	status := http.StatusBadGateway
	var refused *Refused
	if errors.As(err, &refused) && !refused.unreachable() {
		status = http.StatusForbidden
	}
	http.Error(w, "Blocked by the MDE sandbox: "+err.Error(), status)
}

func serveHTTP(address string, handler http.Handler) error {
	listener, err := net.Listen("tcp", address)
	if err != nil {
		return err
	}
	server := &http.Server{Handler: handler, ReadHeaderTimeout: 30 * time.Second}
	return server.Serve(listener)
}

func runWeb() error { return serveHTTP(webAddress, &Forwarder{Open: gateAt(webSocket)}) }

func runModel() error {
	broker := &Broker{Open: gateAt(modelSocket)}
	listener, err := listenUnix(configSocket)
	if err != nil {
		return err
	}
	errs := make(chan error, 2)
	go func() { errs <- acceptAll(listener, broker.serveConfig) }()
	go func() { errs <- serveHTTP(modelAddress, broker) }()
	return <-errs
}

func listenUnix(path string) (net.Listener, error) {
	// One left by an earlier run would be refused; only this process writes in the folder.
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	listener, err := net.Listen("unix", path)
	if err != nil {
		return nil, err
	}
	return listener, os.Chmod(path, 0o600)
}

func acceptAll(listener net.Listener, handle func(net.Conn)) error {
	for {
		conn, err := listener.Accept()
		if err != nil {
			return err
		}
		go handle(conn)
	}
}

// pipe copies both ways until either side is done, then closes both.
func pipe(client net.Conn, clientReader io.Reader, remote net.Conn) {
	var once sync.Once
	closeBoth := func() { client.Close(); remote.Close() }
	done := make(chan struct{}, 2)
	go func() { _, _ = io.Copy(remote, clientReader); once.Do(closeBoth); done <- struct{}{} }()
	go func() { _, _ = io.Copy(client, remote); once.Do(closeBoth); done <- struct{}{} }()
	<-done
	<-done
}

var hostLabel = regexp.MustCompile(`^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?$`)

// NormalizeHost lowercases a host and strips one trailing dot; it returns "" for something that is not a host. The
// gate only takes hosts that are already written this way.
func NormalizeHost(host string) string {
	host = strings.TrimSuffix(strings.ToLower(strings.TrimSpace(host)), ".")
	if host == "" || len(host) > 253 {
		return ""
	}
	if ip := net.ParseIP(strings.Trim(host, "[]")); ip != nil {
		return ip.String()
	}
	for _, label := range strings.Split(host, ".") {
		if !hostLabel.MatchString(label) {
			return ""
		}
	}
	return host
}
