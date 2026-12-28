package main

import (
	"context"
	"errors"
	"net"
	"net/http"
	"time"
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
