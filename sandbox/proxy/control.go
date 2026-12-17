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
		writeJSON(w, map[string]any{"ok": true, "revision": c.State.Revision()})
	case r.URL.Path == "/policy" && r.Method == http.MethodPut:
		c.putPolicy(w, r)
	case r.URL.Path == "/renew" && r.Method == http.MethodPost:
		var body struct{ Revision string }
		if json.NewDecoder(io.LimitReader(r.Body, 512)).Decode(&body) != nil || !c.State.Renew(body.Revision) {
			http.Error(w, "policy expired or changed", http.StatusConflict)
			return
		}
		writeJSON(w, map[string]any{"ok": true, "revision": body.Revision})
	case r.URL.Path == "/block" && r.Method == http.MethodPost:
		c.State.Block()
		writeJSON(w, map[string]any{"blocked": true})
	case r.URL.Path == "/events" && r.Method == http.MethodGet:
		c.events(w, r)
	case r.URL.Path == "/decide" && r.Method == http.MethodPost:
		c.decide(w, r)
	case r.URL.Path == "/external" && r.Method == http.MethodPost:
		c.external(w, r)
	default:
		http.Error(w, "not found", http.StatusNotFound)
	}
}

func (c *Control) putPolicy(w http.ResponseWriter, r *http.Request) {
	var update struct {
		Previous string  `json:"previous"`
		Revision string  `json:"revision"`
		Policy   *Policy `json:"policy"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxPolicyBytes))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&update) != nil || decoder.Decode(new(any)) != io.EOF || update.Policy == nil || update.Revision == "" {
		http.Error(w, "invalid policy", http.StatusBadRequest)
		return
	}
	policy := update.Policy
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
	if !c.State.Apply(update.Previous, update.Revision, policy) {
		http.Error(w, "policy changed", http.StatusConflict)
		return
	}
	writeJSON(w, map[string]any{"ok": true, "revision": update.Revision})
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
	// Sequence numbers are local to one process. Report a restart even if its log is empty.
	if run := r.URL.Query().Get("runId"); run != "" && run != c.State.runID {
		after, wait = 0, 0
	}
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
	writeJSON(w, map[string]any{"runId": c.State.runID, "events": events, "pending": c.State.Pending(), "uploaded": c.State.uploaded.Load()})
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

// external is MDE asking to send data for the sandbox from outside it; see State.SendExternal.
func (c *Control) external(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Via  string `json:"via"`
		Host string `json:"host"`
		Port int    `json:"port"`
		Sent int64  `json:"sent"`
	}
	decoder := json.NewDecoder(io.LimitReader(r.Body, 4096))
	decoder.DisallowUnknownFields()
	host := ""
	if decoder.Decode(&body) == nil {
		host = NormalizeHost(body.Host)
	}
	if body.Via != "reviewer" || host == "" || body.Port < 1 || body.Port > 65535 || body.Sent < 0 || body.Sent > 64<<20 {
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}
	ok, reason := c.State.SendExternal(body.Via, host, body.Port, body.Sent)
	writeJSON(w, map[string]any{"ok": ok, "reason": reason})
}

func writeJSON(w http.ResponseWriter, value any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(value)
}
