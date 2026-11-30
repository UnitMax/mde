package main

import (
	"crypto/subtle"
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"time"
)

// Control is the API MDE uses to set the policy, read the network log and answer questions.
// It listens only on the address the host can reach, never on the sandbox network.
type Control struct {
	State *State
	Token string
}

const maxPolicyBytes = 4 << 20

func (c *Control) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	given := []byte(r.Header.Get("Authorization"))
	expected := []byte("Bearer " + c.Token)
	if c.Token == "" || subtle.ConstantTimeCompare(given, expected) != 1 {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	switch {
	case r.URL.Path == "/health" && r.Method == http.MethodGet:
		writeJSON(w, map[string]any{"ok": true})
	case r.URL.Path == "/policy" && r.Method == http.MethodPut:
		c.putPolicy(w, r)
	case r.URL.Path == "/events" && r.Method == http.MethodGet:
		c.events(w, r)
	case r.URL.Path == "/decide" && r.Method == http.MethodPost:
		c.decide(w, r)
	default:
		http.Error(w, "not found", http.StatusNotFound)
	}
}

func (c *Control) putPolicy(w http.ResponseWriter, r *http.Request) {
	var policy Policy
	decoder := json.NewDecoder(io.LimitReader(r.Body, maxPolicyBytes))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&policy); err != nil {
		http.Error(w, "invalid policy", http.StatusBadRequest)
		return
	}
	for i := range policy.Allow {
		policy.Allow[i].Host = NormalizeWildcard(policy.Allow[i].Host)
	}
	for i := range policy.Deny {
		policy.Deny[i].Host = NormalizeWildcard(policy.Deny[i].Host)
	}
	if err := policy.Validate(); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	c.State.SetPolicy(&policy)
	writeJSON(w, map[string]any{"ok": true})
}

// NormalizeWildcard lowercases a rule's host pattern.
func NormalizeWildcard(pattern string) string {
	if len(pattern) > 2 && pattern[:2] == "*." {
		return "*." + NormalizeHost(pattern[2:])
	}
	return NormalizeHost(pattern)
}

// events answers at once when there are events after `after`, else waits up to `wait` seconds.
func (c *Control) events(w http.ResponseWriter, r *http.Request) {
	after, _ := strconv.ParseInt(r.URL.Query().Get("after"), 10, 64)
	wait, _ := strconv.Atoi(r.URL.Query().Get("wait"))
	if wait < 0 || wait > 30 {
		wait = 30
	}
	events, changed := c.State.EventsAfter(after)
	if len(events) == 0 && wait > 0 {
		timer := time.NewTimer(time.Duration(wait) * time.Second)
		defer timer.Stop()
		select {
		case <-changed:
			events, _ = c.State.EventsAfter(after)
		case <-timer.C:
		case <-r.Context().Done():
			return
		}
	}
	if events == nil {
		events = []Event{}
	}
	writeJSON(w, map[string]any{"events": events, "uploaded": c.State.uploaded.Load()})
}

func (c *Control) decide(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID    string `json:"id"`
		Allow bool   `json:"allow"`
	}
	decoder := json.NewDecoder(io.LimitReader(r.Body, 4096))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&body); err != nil || body.ID == "" {
		http.Error(w, "invalid decision", http.StatusBadRequest)
		return
	}
	writeJSON(w, map[string]any{"pending": c.State.Answer(body.ID, body.Allow)})
}

func writeJSON(w http.ResponseWriter, value any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(value)
}
