package main

import (
	"encoding/hex"
	"encoding/json"
	"net"
	"os"
	"testing"
	"time"
)

// link is MDE's end of a control connection.
type link struct {
	net.Conn
	t *testing.T
}

func openLink(t *testing.T, control *Control) *link {
	t.Helper()
	mine, theirs := net.Pipe()
	t.Cleanup(func() { mine.Close() })
	go control.Serve(theirs)
	l := &link{mine, t}
	l.SetDeadline(time.Now().Add(5 * time.Second))
	if r := l.expect(msgHello); r.u8() != protocolVersion || r.u64() != control.State.run || !r.end() {
		t.Fatal("bad hello")
	}
	return l
}

func (l *link) send(w *writer) {
	l.t.Helper()
	if err := w.send(l.Conn); err != nil {
		l.t.Fatal(err)
	}
}

func (l *link) expect(want byte) *reader {
	l.t.Helper()
	kind, r, err := receive(l.Conn)
	if err != nil || kind != want {
		l.t.Fatalf("got message %#x, %v; want %#x", kind, err, want)
	}
	return r
}

func (l *link) rules(revision uint64, ask uint16, rules ...*writer) {
	l.t.Helper()
	l.send(message(msgRulesBegin).u64(revision))
	for _, rule := range rules {
		l.send(rule)
	}
	l.send(message(msgRulesEnd).u64(revision).u16(ask).u8(0).u64(0))
}

func rule(list, flags uint8, host string, port uint16) *writer {
	return message(msgRule).u8(list).u8(flags).u16(port).str(host)
}

func TestControlSetsRulesAndRenewsThem(t *testing.T) {
	control := &Control{State: NewState()}
	l := openLink(t, control)
	state := func(want uint64) {
		t.Helper()
		if r := l.expect(msgState); r.u64() != want || r.u64() != 0 || !r.end() {
			t.Fatalf("not at revision %d", want)
		}
	}
	l.send(message(msgAlive).u64(5))
	state(0)
	l.rules(5, 30, rule(listAllow, flagPrivate, "pkg.example", 443), rule(listDeny, 0, "*.bad.example", 0),
		rule(listModel, 0, "llm.example", 443), rule(listBypass, 0, "local.example", 0),
		message(msgUpstream).u16(3128).str("proxy.example").long("Basic dTpw"))
	state(5)
	got := control.State.rules
	if got.Allow[0] != (Rule{"pkg.example", 443, true}) || got.Deny[0].Host != "*.bad.example" || got.Models[0] != (Endpoint{"llm.example", 443}) ||
		got.Bypass[0] != "local.example" || *got.Upstream != (Upstream{Endpoint{"proxy.example", 3128}, "Basic dTpw"}) || got.AskSeconds != 30 {
		t.Fatalf("rules %+v", got)
	}
	l.send(message(msgAlive).u64(5))
	state(5)
	// Rules the gate cannot take end the old ones too.
	l.rules(6, 30, rule(listAllow, 0, "*", 0))
	if r := l.expect(msgRejected); r.u64() != 6 || r.str() == "" {
		t.Fatal("bad rejection")
	}
	l.send(message(msgAlive).u64(5))
	state(0)
	l.rules(7, 30)
	state(7)
	l.send(message(msgBlock))
	state(0)
}

func TestControlReplaysTheLogAndTheOpenQuestions(t *testing.T) {
	control := &Control{State: NewState()}
	s := control.State
	s.SetPolicy(&Rules{AskSeconds: 30, Models: oneModel})
	s.ask(s.epoch, Event{ID: 41, OpenRequest: OpenRequest{Via: viaBroker, Host: "llm.example", Port: 443, Provider: "models", Method: "POST", Path: "/files"}})
	s.ask(s.epoch, Event{ID: 42, Model: true, OpenRequest: OpenRequest{Host: "two.example", Port: 443}})
	first := openLink(t, control)
	for range 2 { // each link gets all of it, also after another
		l := openLink(t, control)
		for seq := range uint64(2) {
			r := l.expect(msgEvent)
			if got, _, id, kind := r.u64(), r.u64(), r.u64(), r.u8(); got != seq+1 || id != 41+seq || kind != eventAsk {
				t.Fatalf("event %d id %d kind %d", got, id, kind)
			}
		}
		r := l.expect(msgQuestion)
		id, left, via, flags, port := r.u64(), r.u32(), r.u8(), r.u8(), r.u16()
		if id != 41 || left < 29_000 || left > 30_000 || via != viaBroker || flags != 0 || port != 443 ||
			r.str() != "llm.example" || r.str() != "models" || r.str() != "POST" || r.str() != "/files" || !r.end() {
			t.Fatalf("question %d, %d ms left", id, left)
		}
		if r = l.expect(msgQuestion); r.u64() != 42 {
			t.Fatal("the second question is missing")
		}
	}
	if _, err := first.Read(make([]byte, 1)); err == nil {
		// The first link had bytes on the way; it ends after them.
		for err == nil {
			_, err = first.Read(make([]byte, 256))
		}
	}
}

func TestControlTakesAnswersAndReviewerRequests(t *testing.T) {
	control := &Control{State: NewState()}
	control.State.SetPolicy(&Rules{AskSeconds: 30, Models: oneModel})
	l := openLink(t, control)
	q := control.State.ask(control.State.epoch, Event{ID: 9})
	l.expect(msgEvent)
	l.expect(msgQuestion)
	l.send(message(msgAnswer).u64(9).u8(1))
	seen := map[byte]bool{}
	for range 2 { // in either order
		kind, r, err := receive(l.Conn)
		if err != nil || r.u64() != 9 || kind == msgAnswerResult && r.u8() != 1 {
			t.Fatalf("message %#x, %v", kind, err)
		}
		seen[kind] = true
	}
	if !seen[msgAnswerResult] || !seen[msgQuestionGone] || <-q.answer != reasonNone {
		t.Fatalf("messages %v", seen)
	}
	l.send(message(msgAnswer).u64(9).u8(1))
	if r := l.expect(msgAnswerResult); r.u64() != 9 || r.u8() != 0 {
		t.Fatal("an answer was taken twice")
	}
	l.send(message(msgExternal).u32(3).u16(443).u64(5).str("Bad Host"))
	if r := l.expect(msgExternalResult); r.u32() != 3 || Reason(r.u8()) != reasonInvalid {
		t.Fatal("took a bad host")
	}
	l.send(message(msgExternal).u32(4).u16(443).u64(5).str("api.model.example"))
	for {
		kind, r, err := receive(l.Conn)
		if err != nil {
			t.Fatal(err)
		}
		if kind == msgExternalResult {
			if r.u32() != 4 || Reason(r.u8()) != reasonNone || control.State.sent() != 5 {
				t.Fatal("refused the reviewer")
			}
			break
		}
	}
}

func TestControlEndsOnNonsense(t *testing.T) {
	for name, raw := range map[string]*writer{
		"unknown message":     message(0x70),
		"a helper's message":  OpenRequest{Host: "pkg.example", Port: 443}.message(),
		"rule without rules":  rule(listAllow, 0, "pkg.example", 443),
		"end without rules":   message(msgRulesEnd).u64(1).u16(0).u8(0).u64(0),
		"text past its end":   message(msgExternal).u32(1).u16(1).u64(1).u8(200),
		"bytes after the end": message(msgBlock).u8(1),
	} {
		control := &Control{State: NewState()}
		l := openLink(t, control)
		l.send(raw)
		for {
			kind, _, err := receive(l.Conn)
			if err != nil {
				break
			}
			if kind != msgState {
				t.Errorf("%s: answered %#x", name, kind)
			}
		}
		if control.State.rules != nil {
			t.Errorf("%s: changed the rules", name)
		}
	}
}

// The same file checks src/main/sandbox/gate-wire.ts, so both ends mean the same bytes.
func TestWireExamples(t *testing.T) {
	raw, err := os.ReadFile("testdata/wire.json")
	if err != nil {
		t.Fatal(err)
	}
	var examples map[string]string
	if err := json.Unmarshal(raw, &examples); err != nil {
		t.Fatal(err)
	}
	control := &Control{State: NewState()}
	now := time.Unix(2000, 0)
	control.State.now = func() time.Time { return now }
	control.State.uploaded = 1234
	call := OpenRequest{Via: viaBroker, Host: "llm.example", Port: 443, Provider: "models", Method: "POST", Path: "/files"}
	event := Event{Seq: 3, At: now.Add(-1500 * time.Millisecond), Kind: eventEnd, ID: 7, OpenRequest: call, Model: true, Reason: reasonUpstream, Detail: 403, Sent: 10, Received: 20}
	for name, w := range map[string]*writer{
		"rulesBegin":     message(msgRulesBegin).u64(0x0102030405060708),
		"allow":          rule(listAllow, flagPrivate, "*.pypi.org", 443),
		"deny":           rule(listDeny, 0, "bad.example", 0),
		"model":          rule(listModel, 0, "llm.example", 8443),
		"bypass":         rule(listBypass, 0, "local.example", 0),
		"upstream":       message(msgUpstream).u16(3128).str("proxy.example").long("Basic dTpw"),
		"rulesEnd":       message(msgRulesEnd).u64(0x0102030405060708).u16(60).u8(flagDirect).u64(1048576),
		"alive":          message(msgAlive).u64(0x0102030405060708),
		"block":          message(msgBlock),
		"answer":         message(msgAnswer).u64(7).u8(1),
		"external":       message(msgExternal).u32(5).u16(443).u64(512).str("llm.example"),
		"hello":          message(msgHello).u8(protocolVersion).u64(0x0a0b0c0d0e0f0001),
		"state":          message(msgState).u64(0x0102030405060708).u64(1234),
		"rejected":       message(msgRejected).u64(0x0102030405060708).str("too many rules"),
		"event":          control.event(event),
		"question":       control.question(question{Event: event, deadline: now.Add(5 * time.Second)}),
		"questionGone":   message(msgQuestionGone).u64(7),
		"answerResult":   message(msgAnswerResult).u64(7).u8(1),
		"externalResult": message(msgExternalResult).u32(5).u8(uint8(reasonNotModel)),
	} {
		got, err := w.done()
		if err != nil || hex.EncodeToString(got) != examples[name] {
			t.Errorf("%q: %q, // %v", name, hex.EncodeToString(got), err)
		}
		delete(examples, name)
	}
	if len(examples) != 0 {
		t.Errorf("examples nobody checks: %v", examples)
	}
}
