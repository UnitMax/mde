package main

import (
	"encoding/pem"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"sync/atomic"
	"testing"
)

func TestBrokerUpstreamAuthentication(t *testing.T) {
	for _, tc := range []struct {
		name        string
		tls, bypass bool
	}{
		{"HTTP", false, false}, {"HTTPS", true, false}, {"direct HTTP", false, true}, {"direct HTTPS", true, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			origin := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "Bearer model-key" || r.Header.Get("Proxy-Authorization") != "" {
					t.Error("model endpoint received incorrect credentials")
				}
				io.WriteString(w, "models")
			}))
			defer origin.Close()
			var ca string
			if tc.tls {
				origin.StartTLS()
				ca = string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: origin.Certificate().Raw}))
			} else {
				origin.Start()
			}
			target, _ := url.Parse(origin.URL)
			forward := httputil.NewSingleHostReverseProxy(target)
			forward.Transport = &http.Transport{DisableKeepAlives: true}
			var contacted atomic.Bool
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				contacted.Store(true)
				if r.Header.Get("Proxy-Authorization") != "Basic dTpw" {
					w.WriteHeader(http.StatusProxyAuthRequired)
					return
				}
				if !tc.tls {
					forward.ServeHTTP(w, r)
					return
				}
				if r.Method != "CONNECT" || r.Host != target.Host || r.Header.Get("Authorization") != "" {
					t.Error("unexpected tunnel request")
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				remote, err := net.Dial("tcp", target.Host)
				if err != nil {
					t.Error(err)
					return
				}
				client, buf, err := w.(http.Hijacker).Hijack()
				if err != nil {
					remote.Close()
					t.Error(err)
					return
				}
				io.WriteString(client, "HTTP/1.1 200 OK\r\n\r\n")
				pipe(client, buf.Reader, remote)
			}))
			defer upstream.Close()
			proxy := &Upstream{URL: upstream.URL, Username: "u", Password: "p"}
			if tc.bypass {
				proxy.Bypass = []string{target.Hostname()}
			}
			s := NewState()
			s.SetPolicy(&Policy{Providers: []Provider{{ID: "models", BaseURL: origin.URL, APIKey: "model-key"}}, CA: ca, Upstream: proxy})
			var dialer net.Dialer
			broker := Broker{State: s, Dial: dialer.DialContext, Resolve: systemResolver}
			req := httptest.NewRequest("GET", "/models/models", nil)
			req.Header.Set("Proxy-Authorization", "Basic untrusted")
			w := httptest.NewRecorder()
			broker.ServeHTTP(w, req)
			if w.Code != 200 || w.Body.String() != "models" || contacted.Load() == tc.bypass {
				t.Fatalf("status %d, contacted upstream %v", w.Code, contacted.Load())
			}
		})
	}
}
