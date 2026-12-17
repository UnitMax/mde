package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSendExternalOnlyToModelEndpointsWithinTheLimit(t *testing.T) {
	state := NewState()
	state.SetPolicy(&Policy{Providers: modelProvider, UploadLimit: 1000})
	if ok, reason := state.SendExternal("reviewer", "other.example", 443, 10); ok || reason != "not a model endpoint of this sandbox" {
		t.Fatalf("other host: %v %q", ok, reason)
	}
	if ok, _ := state.SendExternal("reviewer", "api.model.example", 443, 600); !ok {
		t.Fatal("refused a call within the limit")
	}
	if ok, reason := state.SendExternal("reviewer", "api.model.example", 443, 600); ok || reason != "upload limit reached" {
		t.Fatalf("over the limit: %v %q", ok, reason)
	}
	if got := state.uploaded.Load(); got != 600 {
		t.Fatalf("counted %d bytes", got)
	}
	events, _ := state.EventsAfter(0)
	var kinds []string
	for _, event := range events {
		if event.Via != "reviewer" {
			t.Fatalf("event %+v", event)
		}
		kinds = append(kinds, event.Kind)
	}
	if strings.Join(kinds, ",") != "block,allow,end,block" || events[2].Sent != 600 {
		t.Fatalf("events %+v", events)
	}
	// A revoked policy has no providers left, so nothing is sent.
	state.Block()
	if ok, _ := state.SendExternal("reviewer", "api.model.example", 443, 1); ok {
		t.Fatal("sent under a revoked policy")
	}
}

func TestControlExternalValidates(t *testing.T) {
	state := NewState()
	state.SetPolicy(&Policy{Providers: modelProvider})
	server := httptest.NewServer(&Control{State: state, Token: "t"})
	defer server.Close()
	post := func(body string) (int, string) {
		request, _ := http.NewRequest(http.MethodPost, server.URL+"/external", strings.NewReader(body))
		request.Header.Set("Authorization", "Bearer t")
		response, err := http.DefaultClient.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		var text strings.Builder
		buffer := make([]byte, 512)
		n, _ := response.Body.Read(buffer)
		text.Write(buffer[:n])
		return response.StatusCode, text.String()
	}
	for _, body := range []string{`{"via":"agent","host":"api.model.example","port":443,"sent":1}`, `{"via":"reviewer","host":"a b","port":443,"sent":1}`, `{"via":"reviewer","host":"api.model.example","port":0,"sent":1}`, `{"via":"reviewer","host":"api.model.example","port":443,"sent":-1}`, `{"via":"reviewer","host":"api.model.example","port":443,"sent":1,"x":1}`} {
		if status, _ := post(body); status != http.StatusBadRequest {
			t.Fatalf("%s answered %d", body, status)
		}
	}
	if status, text := post(`{"via":"reviewer","host":"API.model.example","port":443,"sent":5}`); status != 200 || !strings.Contains(text, `"ok":true`) {
		t.Fatalf("answered %d %s", status, text)
	}
}
