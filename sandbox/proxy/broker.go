package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"
)

// Broker is the model helper: it forwards the agent's inference requests to the configured endpoints. The agent only
// ever holds a placeholder key: the broker drops whatever credentials arrive and adds the real ones, so a request
// can only reach the person's own endpoints with the person's own key. It has no network; the gate connects it, and
// only to those endpoints.
type Broker struct {
	Open Open

	mu     sync.Mutex
	config *modelConfig
}

// Provider is an inference endpoint the broker forwards to, adding the key itself.
type Provider struct {
	ID      string            `json:"id"`
	BaseURL string            `json:"baseURL"`
	APIKey  string            `json:"apiKey,omitempty"`
	Headers map[string]string `json:"headers,omitempty"`
}

// modelConfig is what MDE hands the model helper. It is kept in memory only.
type modelConfig struct {
	Providers []Provider `json:"providers"`
	// CA is the PEM certificates trusted for the endpoints' TLS.
	CA string `json:"ca"`

	raw   string
	roots *x509.CertPool
	// used ends with this configuration, and its requests with it.
	used context.Context
	end  context.CancelFunc
}

// The model helper takes its configuration through a socket file in its own container's memory. A name in the shared
// network's "abstract" socket space would be open to the agent.
const configSocket = "/private/config.sock"
const maxConfigBytes = 4 << 20

var providerID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)
var headerName = regexp.MustCompile(`^[A-Za-z0-9-]{1,64}$`)

func validHeaderName(name string) bool {
	if !headerName.MatchString(name) {
		return false
	}
	switch strings.ToLower(name) {
	case "host", "content-length", "transfer-encoding", "connection", "upgrade", "te", "trailer", "proxy-authorization", "proxy-connection", "keep-alive":
		return false
	}
	return true
}

func (p *Provider) validate() error {
	if !providerID.MatchString(p.ID) {
		return fmt.Errorf("invalid provider id %q", p.ID)
	}
	parsed, err := url.Parse(p.BaseURL)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" || NormalizeHost(parsed.Hostname()) == "" {
		return fmt.Errorf("invalid base URL for provider %q", p.ID)
	}
	for name := range p.Headers {
		if !validHeaderName(name) {
			return fmt.Errorf("invalid header %q for provider %q", name, p.ID)
		}
	}
	return nil
}

// Configure replaces the endpoints and keys. Requests under different earlier ones end.
func (b *Broker) Configure(raw []byte) error {
	next := &modelConfig{raw: string(raw)}
	decoder := json.NewDecoder(strings.NewReader(next.raw))
	decoder.DisallowUnknownFields()
	if decoder.Decode(next) != nil || decoder.Decode(new(any)) != io.EOF {
		return errors.New("invalid model configuration")
	}
	seen := map[string]bool{}
	for _, provider := range next.Providers {
		if err := provider.validate(); err != nil {
			return err
		}
		if seen[provider.ID] {
			return fmt.Errorf("provider %q is there twice", provider.ID)
		}
		seen[provider.ID] = true
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.config != nil {
		if b.config.raw == next.raw {
			return nil
		}
		b.config.end()
	}
	next.roots = x509.NewCertPool()
	next.roots.AppendCertsFromPEM([]byte(next.CA))
	next.used, next.end = context.WithCancel(context.Background())
	b.config = next
	return nil
}

// serveConfig takes one configuration: everything until the sender is done, answered with "ok" or what is wrong.
func (b *Broker) serveConfig(conn net.Conn) {
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(30 * time.Second))
	raw, err := io.ReadAll(io.LimitReader(conn, maxConfigBytes+1))
	if err == nil && len(raw) > maxConfigBytes {
		err = errors.New("the model configuration is too large")
	}
	if err == nil {
		err = b.Configure(raw)
	}
	if err != nil {
		_, _ = io.WriteString(conn, err.Error())
		return
	}
	_, _ = io.WriteString(conn, "ok")
}

// runConfigure hands a configuration from standard input to the model helper in the same container.
func runConfigure(input io.Reader) error {
	conn, err := net.Dial("unix", configSocket)
	if err != nil {
		return err
	}
	defer conn.Close()
	if _, err := io.Copy(conn, input); err != nil {
		return err
	}
	if err := conn.(*net.UnixConn).CloseWrite(); err != nil {
		return err
	}
	answer, err := io.ReadAll(io.LimitReader(conn, 1024))
	if err != nil {
		return err
	}
	if string(answer) != "ok" {
		return fmt.Errorf("the model helper refused: %s", answer)
	}
	return nil
}

var credentialHeaders = []string{"Authorization", "Api-Key", "X-Api-Key", "Proxy-Authorization", "Cookie"}

func (b *Broker) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	id, path, _ := strings.Cut(strings.TrimPrefix(r.URL.Path, "/"), "/")
	b.mu.Lock()
	config := b.config
	b.mu.Unlock()
	var provider *Provider
	if config != nil {
		for i := range config.Providers {
			if config.Providers[i].ID == id {
				provider = &config.Providers[i]
			}
		}
	}
	if provider == nil {
		http.Error(w, "Unknown inference endpoint.", http.StatusNotFound)
		return
	}
	target, _ := url.Parse(provider.BaseURL)
	if problem := brokerPathProblem(path); problem != "" {
		http.Error(w, "Blocked by the MDE sandbox: "+problem, http.StatusForbidden)
		return
	}
	open := OpenRequest{Via: viaBroker, Provider: id}
	// Only inference passes on its own. Any other use of the person's key (files, batches, key management, admin
	// routes of a gateway) is asked about first. Nothing of it is sent before the gate has the person's yes, and the
	// log names it by method and path.
	if !isInferenceCall(r.Method, path) {
		open.Ask, open.Method, open.Path = true, shortMethod(r.Method), shortPath(path)
	}
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	defer context.AfterFunc(config.used, cancel)()
	transport := &http.Transport{
		TLSClientConfig:   &tls.Config{RootCAs: config.roots, MinVersion: tls.VersionTLS12},
		ForceAttemptHTTP2: true,
		// Each request has its own connection, so one yes never carries another request.
		DisableKeepAlives:     true,
		TLSHandshakeTimeout:   15 * time.Second,
		ResponseHeaderTimeout: 10 * time.Minute,
		DialContext: func(ctx context.Context, _, address string) (net.Conn, error) {
			host, port, err := splitTarget(address, 0)
			if err != nil {
				return nil, err
			}
			open.Host, open.Port = host, port
			return b.Open(ctx, open)
		},
	}
	defer transport.CloseIdleConnections()
	proxy := &httputil.ReverseProxy{
		Rewrite: func(request *httputil.ProxyRequest) {
			request.Out.URL.Scheme = target.Scheme
			request.Out.URL.Host = target.Host
			request.Out.URL.Path = strings.TrimSuffix(target.Path, "/") + "/" + path
			request.Out.URL.RawPath = ""
			request.Out.URL.RawQuery = r.URL.RawQuery
			request.Out.Host = target.Host
			for _, name := range credentialHeaders {
				request.Out.Header.Del(name)
			}
			request.Out.Header.Del("X-Forwarded-For")
			for name, value := range provider.Headers {
				request.Out.Header.Set(name, value)
			}
			if provider.APIKey != "" {
				request.Out.Header.Set("Authorization", "Bearer "+provider.APIKey)
			}
		},
		Transport:     transport,
		FlushInterval: -1,
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, err error) {
			var refused *Refused
			if errors.As(err, &refused) && !refused.unreachable() {
				refuse(w, refused)
				return
			}
			http.Error(w, "The inference endpoint could not be reached: "+err.Error(), http.StatusBadGateway)
		},
	}
	// Otherwise Go closes the request's body when the answer begins. The transport may still be about to look for the
	// body's end then, and would take a good answer for a failed request.
	_ = http.NewResponseController(w).EnableFullDuplex()
	proxy.ServeHTTP(w, r.WithContext(ctx))
}

// inferenceCalls are the requests that pass the broker without a question: everything an OpenAI-compatible
// client sends for model work, so OpenCode is never held up (the live test checks what it really sends).
var inferenceCalls = map[string]string{
	"chat/completions": http.MethodPost,
	"completions":      http.MethodPost,
	"responses":        http.MethodPost,
	"embeddings":       http.MethodPost,
	"models":           http.MethodGet,
}

func isInferenceCall(method, path string) bool {
	if expected, ok := inferenceCalls[path]; ok {
		return method == expected
	}
	// One model's details: models/<id>.
	id, found := strings.CutPrefix(path, "models/")
	return found && method == http.MethodGet && id != "" && !strings.Contains(id, "/")
}

// brokerPathProblem refuses paths that would reach somewhere other than what the question shows: dot segments,
// empty segments, backslashes and control characters. The path is already decoded, and it is sent re-encoded.
func brokerPathProblem(path string) string {
	if strings.ContainsAny(path, "\\") {
		return "invalid API path"
	}
	for _, char := range path {
		if char < 0x20 || char == 0x7f {
			return "invalid API path"
		}
	}
	segments := strings.Split(strings.TrimSuffix(path, "/"), "/")
	for i, segment := range segments {
		if segment == "." || segment == ".." || (segment == "" && !(i == 0 && len(segments) == 1)) {
			return "invalid API path"
		}
	}
	return ""
}

// shortPath is the path as a question shows it, with a leading slash and at most 200 characters.
func shortPath(path string) string {
	if len(path) > 200 {
		path = strings.ToValidUTF8(path[:200], "") + "…"
	}
	return "/" + path
}

// shortMethod is the method as a question shows it. One too long to show is left out, and the card says so.
func shortMethod(method string) string {
	if len(method) > 64 {
		return ""
	}
	return method
}
