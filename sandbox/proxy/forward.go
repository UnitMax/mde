package main

import (
	"bufio"
	"errors"
	"io"
	"net"
	"net/http"
	"strconv"
)

// Forwarder is the web helper: the HTTP proxy the agent uses for everything except its model. It has no network and
// decides nothing; the gate does.
type Forwarder struct {
	Open Open
}

var hopHeaders = []string{"Connection", "Proxy-Connection", "Keep-Alive", "Proxy-Authenticate", "Proxy-Authorization", "Te", "Trailer", "Transfer-Encoding", "Upgrade"}

// splitTarget turns "host:port" into a normalized host and a port.
func splitTarget(target string, defaultPort uint16) (string, uint16, error) {
	host, portText, err := net.SplitHostPort(target)
	if err != nil {
		host, portText = target, strconv.Itoa(int(defaultPort))
	}
	port, err := strconv.ParseUint(portText, 10, 16)
	if err != nil || port == 0 {
		return "", 0, errors.New("invalid port")
	}
	normalized := NormalizeHost(host)
	if normalized == "" {
		return "", 0, errors.New("invalid host")
	}
	return normalized, uint16(port), nil
}

func (f *Forwarder) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodConnect {
		f.tunnel(w, r)
		return
	}
	if r.URL.IsAbs() && r.URL.Scheme == "http" {
		f.plain(w, r)
		return
	}
	http.Error(w, "This is the sandbox's egress proxy. Use it as an HTTP proxy.", http.StatusBadRequest)
}

func (f *Forwarder) tunnel(w http.ResponseWriter, r *http.Request) {
	host, port, err := splitTarget(r.Host, 443)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	remote, err := f.Open(r.Context(), OpenRequest{Via: viaConnect, Host: host, Port: port})
	if err != nil {
		refuse(w, err)
		return
	}
	hijacker, ok := w.(http.Hijacker)
	if !ok {
		remote.Close()
		http.Error(w, "tunnelling unsupported", http.StatusInternalServerError)
		return
	}
	client, buffered, err := hijacker.Hijack()
	if err != nil {
		remote.Close()
		return
	}
	_, _ = io.WriteString(client, "HTTP/1.1 200 Connection established\r\n\r\n")
	pipe(client, buffered.Reader, remote)
}

func (f *Forwarder) plain(w http.ResponseWriter, r *http.Request) {
	host, port, err := splitTarget(r.URL.Host, 80)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	conn, err := f.Open(r.Context(), OpenRequest{Via: viaHTTP, Host: host, Port: port})
	if err != nil {
		refuse(w, err)
		return
	}
	defer conn.Close()
	outgoing := r.Clone(r.Context())
	outgoing.RequestURI = ""
	outgoing.Close = true
	for _, name := range hopHeaders {
		outgoing.Header.Del(name)
	}
	if err := outgoing.Write(conn); err != nil {
		http.Error(w, "Upstream write failed", http.StatusBadGateway)
		return
	}
	response, err := http.ReadResponse(bufio.NewReader(conn), outgoing)
	if err != nil {
		http.Error(w, "Upstream read failed", http.StatusBadGateway)
		return
	}
	defer response.Body.Close()
	for _, name := range hopHeaders {
		response.Header.Del(name)
	}
	for name, values := range response.Header {
		for _, value := range values {
			w.Header().Add(name, value)
		}
	}
	w.WriteHeader(response.StatusCode)
	stream := flusher{w, http.NewResponseController(w)}
	_ = stream.control.Flush()
	_, _ = io.Copy(stream, response.Body)
}

// flusher passes every piece of an answer on as it comes. Without it a slow stream would wait until 4 KB are there.
type flusher struct {
	to      io.Writer
	control *http.ResponseController
}

func (f flusher) Write(p []byte) (int, error) {
	n, err := f.to.Write(p)
	if err == nil {
		err = f.control.Flush()
	}
	return n, err
}
