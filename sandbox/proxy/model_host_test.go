package main

import (
	"io"
	"strings"
	"testing"
	"time"
)

var modelProvider = []Provider{{ID: "corp", BaseURL: "https://api.model.example:8443/v1"}}

// answerNext answers the next question and reports whether it was a model-host question.
func answerNext(t *testing.T, state *State, allow bool) <-chan bool {
	t.Helper()
	model := make(chan bool, 1)
	// Only questions asked from now on: earlier ones are already answered.
	var seq int64
	if events, _ := state.EventsAfter(0); len(events) > 0 {
		seq = events[len(events)-1].Seq
	}
	go func() {
		deadline := time.After(5 * time.Second)
		for {
			events, changed := state.EventsAfter(seq)
			for _, event := range events {
				seq = event.Seq
				if event.Kind == "ask" {
					state.Answer(event.ID, allow)
					model <- event.Model
					return
				}
			}
			select {
			case <-changed:
			case <-deadline:
				close(model)
				return
			}
		}
	}()
	return model
}

func lastBlock(state *State) Event {
	events, _ := state.EventsAfter(0)
	for i := len(events) - 1; i >= 0; i-- {
		if events[i].Kind == "block" {
			return events[i]
		}
	}
	return Event{}
}

func TestModelHostIgnoresAllowRulesWithoutDirectAccess(t *testing.T) {
	h := newHarness(t, hello())
	// Neither the exact host nor a wildcard opens the provider host while direct access is off.
	for _, rule := range []Rule{{Host: "api.model.example", Private: true}, {Host: "*.model.example", Private: true}} {
		h.state.SetPolicy(&Policy{Allow: []Rule{rule}, Providers: modelProvider})
		if got := h.connect(t, "api.model.example"); !strings.HasPrefix(got, "403") {
			t.Fatalf("CONNECT with %+v answered %q", rule, got)
		}
		response, err := h.get("api.model.example")
		if err != nil {
			t.Fatal(err)
		}
		if response.StatusCode != 403 {
			t.Fatalf("plain HTTP with %+v answered %d", rule, response.StatusCode)
		}
		if block := lastBlock(h.state); !block.Model || block.Reason != "model host: only through the broker" {
			t.Fatalf("block event %+v", block)
		}
	}
	// Other hosts the same rule covers are unaffected.
	if got := h.connect(t, "pkg.model.example"); got != "hello" {
		t.Fatalf("other host answered %q", got)
	}
}

func TestModelHostAsksAsModelQuestionEvenWithAllowRule(t *testing.T) {
	h := newHarness(t, hello())
	h.state.SetPolicy(&Policy{Allow: []Rule{{Host: "api.model.example", Private: true}}, Providers: modelProvider, AskSeconds: 5})
	model := answerNext(t, h.state, false)
	if got := h.connect(t, "api.model.example"); !strings.HasPrefix(got, "403") {
		t.Fatalf("refused model question answered %q", got)
	}
	if !<-model {
		t.Fatal("the question was not marked as a model-host question")
	}
	// An ordinary question stays ordinary.
	model = answerNext(t, h.state, false)
	if got := h.connect(t, "other.example"); !strings.HasPrefix(got, "403") {
		t.Fatalf("ordinary question answered %q", got)
	}
	if <-model {
		t.Fatal("an ordinary host was marked as a model host")
	}
}

func TestDenyRuleStillWinsForModelHost(t *testing.T) {
	h := newHarness(t, hello())
	h.state.SetPolicy(&Policy{Deny: []Rule{{Host: "api.model.example"}}, Providers: modelProvider, AskSeconds: 5})
	if got := h.connect(t, "api.model.example"); !strings.HasPrefix(got, "403") {
		t.Fatalf("CONNECT answered %q", got)
	}
	if block := lastBlock(h.state); block.Reason != "denied by a rule" {
		t.Fatalf("block event %+v", block)
	}
}

func TestDirectModelAccessLetsRulesDecide(t *testing.T) {
	h := newHarness(t, hello())
	h.state.SetPolicy(&Policy{Allow: []Rule{{Host: "api.model.example", Private: true}}, Providers: modelProvider, DirectModelAccess: true})
	if got := h.connect(t, "api.model.example"); got != "hello" {
		t.Fatalf("CONNECT answered %q", got)
	}
	response, err := h.get("api.model.example")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(response.Body)
	if string(body) != "hello" {
		t.Fatalf("plain HTTP answered %q", body)
	}
	// With access on, an unknown provider host is an ordinary question.
	h.state.SetPolicy(&Policy{Providers: modelProvider, DirectModelAccess: true, AskSeconds: 5})
	model := answerNext(t, h.state, false)
	h.connect(t, "api.model.example")
	if <-model {
		t.Fatal("still a model-host question with direct access on")
	}
}

func TestProviderEditMovesTheReservation(t *testing.T) {
	h := newHarness(t, hello())
	rules := []Rule{{Host: "api.model.example", Private: true}, {Host: "new.model.example", Private: true}}
	h.state.SetPolicy(&Policy{Allow: rules, Providers: []Provider{{ID: "corp", BaseURL: "https://new.model.example/v1"}}})
	if got := h.connect(t, "api.model.example"); got != "hello" {
		t.Fatalf("former provider host answered %q", got)
	}
	if got := h.connect(t, "new.model.example"); !strings.HasPrefix(got, "403") {
		t.Fatalf("new provider host answered %q", got)
	}
}

func TestDirectModelAccessOnKeepsGrantsOffRevokes(t *testing.T) {
	base := Policy{Allow: []Rule{{Host: "pkg.example"}}, Providers: modelProvider}
	on := base
	on.DirectModelAccess = true
	if !onlyAddsPermissions(base, on) {
		t.Fatal("turning direct model access on was treated as restrictive")
	}
	if onlyAddsPermissions(on, base) {
		t.Fatal("turning direct model access off kept existing connections")
	}
}
