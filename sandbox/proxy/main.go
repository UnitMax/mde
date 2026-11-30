// Command mde-sandbox-proxy is the only way out of an MDE sandbox.
//
// It runs in its own container, attached to the sandbox's internal network (where the agent
// container lives and which has no route out) and to an egress network. On the internal side it
// offers an HTTP proxy (CONNECT and plain HTTP) and the inference broker; both apply the policy
// MDE sets. On the egress side, which only the host reaches through ports published on
// 127.0.0.1, it offers the control API and a plain TCP forward to the agent's OpenCode server.
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"time"
)

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func run() error {
	token := os.Getenv("MDE_PROXY_TOKEN")
	if len(token) < 32 {
		return errors.New("MDE_PROXY_TOKEN must be set")
	}
	_, internal, err := net.ParseCIDR(os.Getenv("MDE_INTERNAL_SUBNET"))
	if err != nil {
		return fmt.Errorf("MDE_INTERNAL_SUBNET: %w", err)
	}
	agent := os.Getenv("MDE_AGENT_ADDRESS")
	if _, _, err := net.SplitHostPort(agent); err != nil {
		return fmt.Errorf("MDE_AGENT_ADDRESS: %w", err)
	}
	inside, outside, err := addresses(internal)
	if err != nil {
		return err
	}
	// The token is only needed by the control API; nothing else should be able to read it later.
	os.Unsetenv("MDE_PROXY_TOKEN")

	state := NewState()
	dialer := &net.Dialer{Timeout: 15 * time.Second, KeepAlive: 30 * time.Second}
	forwarder := &Forwarder{State: state, Resolve: systemResolver, Dial: dialer.DialContext}
	broker := &Broker{State: state, Resolve: systemResolver, Dial: dialer.DialContext}
	control := &Control{State: state, Token: token}

	errs := make(chan error, 4)
	serve := func(address string, handler http.Handler) {
		server := &http.Server{Addr: address, Handler: handler, ReadHeaderTimeout: 30 * time.Second}
		errs <- server.ListenAndServe()
	}
	go serve(net.JoinHostPort(inside, "3128"), forwarder)
	go serve(net.JoinHostPort(inside, "8081"), broker)
	go serve(net.JoinHostPort(outside, "9001"), control)
	go func() { errs <- forwardTCP(net.JoinHostPort(outside, "9000"), agent) }()
	log.Printf("sandbox proxy ready: proxy and broker on %s, control on %s", inside, outside)
	return <-errs
}

// addresses finds this container's address on the internal network and one on any other network.
func addresses(internal *net.IPNet) (string, string, error) {
	found, err := net.InterfaceAddrs()
	if err != nil {
		return "", "", err
	}
	var inside, outside string
	for _, address := range found {
		ipNet, ok := address.(*net.IPNet)
		if !ok || ipNet.IP.IsLoopback() || ipNet.IP.To4() == nil {
			continue
		}
		if internal.Contains(ipNet.IP) {
			inside = ipNet.IP.String()
		} else if outside == "" {
			outside = ipNet.IP.String()
		}
	}
	if inside == "" || outside == "" {
		return "", "", errors.New("the proxy needs one address on the sandbox network and one outside it")
	}
	return inside, outside, nil
}

// forwardTCP passes connections from the host to the agent's OpenCode server unchanged.
func forwardTCP(listen, target string) error {
	listener, err := net.Listen("tcp", listen)
	if err != nil {
		return err
	}
	for {
		client, err := listener.Accept()
		if err != nil {
			return err
		}
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			var dialer net.Dialer
			remote, err := dialer.DialContext(ctx, "tcp", target)
			if err != nil {
				client.Close()
				return
			}
			done := make(chan struct{}, 2)
			go func() { _, _ = io.Copy(remote, client); remote.Close(); done <- struct{}{} }()
			go func() { _, _ = io.Copy(client, remote); client.Close(); done <- struct{}{} }()
			<-done
			<-done
		}()
	}
}
