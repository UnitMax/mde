package main

import (
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"io"
	"os"
	"testing"
)

// The messages between MDE and the gate, which the tests speak in MDE's place.
const (
	// MDE to the gate, over the control socket.
	msgRulesBegin = 0x01
	msgRule       = 0x02
	msgUpstream   = 0x03
	msgRulesEnd   = 0x04
	msgAlive      = 0x05
	msgBlock      = 0x06
	msgAnswer     = 0x07
	msgExternal   = 0x08
	// The gate to MDE.
	msgHello          = 0x41
	msgState          = 0x42
	msgRejected       = 0x43
	msgEvent          = 0x44
	msgQuestion       = 0x45
	msgQuestionGone   = 0x46
	msgAnswerResult   = 0x47
	msgExternalResult = 0x48
)

const protocolVersion = 1

// Lists a rule message can add to.
const (
	listAllow  = 0
	listDeny   = 1
	listModel  = 2
	listBypass = 3
)

const (
	flagPrivate = 1 // of a rule
	flagDirect  = 1 // of the end of the rules
	flagModel   = 1 // of an event or question: a direct connection to a model host
)

const viaReviewer = 3 // what MDE itself sends, see msgExternal

const (
	eventAllow = 1
	eventBlock = 2
	eventAsk   = 3
	eventEnd   = 4
	eventLimit = 5
)

// Event is one line of the sandbox's network log.
type Event struct {
	Seq uint64
	Age uint64 // milliseconds
	// ID names the request; its question, start and end carry the same one.
	ID   uint64
	Kind uint8
	OpenRequest
	Model                    bool
	Reason                   Reason
	Detail                   uint16
	Sent, Received, Uploaded uint64
}

func (e Event) message() *writer {
	return message(msgEvent).u64(e.Seq).u64(e.Age).u64(e.ID).u8(e.Kind).u8(e.Via).flag(e.Model, flagModel).
		u8(uint8(e.Reason)).u16(e.Detail).u16(e.Port).u64(e.Sent).u64(e.Received).u64(e.Uploaded).
		str(e.Host).str(e.Provider).str(e.Method).str(e.Path)
}

func readEvent(r *reader) Event {
	e := Event{Seq: r.u64(), Age: r.u64(), ID: r.u64(), Kind: r.u8()}
	e.Via, e.Model, e.Reason, e.Detail, e.Port = r.u8(), r.u8() == flagModel, Reason(r.u8()), r.u16(), r.u16()
	e.Sent, e.Received, e.Uploaded = r.u64(), r.u64(), r.u64()
	e.Host, e.Provider, e.Method, e.Path = r.str(), r.str(), r.str(), r.str()
	return e
}

type question struct {
	ID   uint64
	Left uint32 // milliseconds
	OpenRequest
	Model bool
}

func (q question) message() *writer {
	return message(msgQuestion).u64(q.ID).u32(q.Left).u8(q.Via).flag(q.Model, flagModel).u16(q.Port).
		str(q.Host).str(q.Provider).str(q.Method).str(q.Path)
}

func readQuestion(r *reader) question {
	q := question{ID: r.u64(), Left: r.u32()}
	q.Via, q.Model, q.Port = r.u8(), r.u8() == flagModel, r.u16()
	q.Host, q.Provider, q.Method, q.Path = r.str(), r.str(), r.str(), r.str()
	return q
}

func (w *writer) u32(value uint32) *writer {
	w.bytes = binary.BigEndian.AppendUint32(w.bytes, value)
	return w
}
func (w *writer) u64(value uint64) *writer {
	w.bytes = binary.BigEndian.AppendUint64(w.bytes, value)
	return w
}

func (w *writer) long(value string) *writer {
	if len(value) > maxMessage {
		w.bad = true
		return w
	}
	w.bytes = append(binary.BigEndian.AppendUint16(w.bytes, uint16(len(value))), value...)
	return w
}

func (r *reader) u32() uint32 { return binary.BigEndian.Uint32(r.take(4)) }
func (r *reader) u64() uint64 { return binary.BigEndian.Uint64(r.take(8)) }

func (r *reader) long() string { return r.text(int(r.u16())) }

func readOpen(from io.Reader) (OpenRequest, error) {
	kind, r, err := receive(from)
	if err != nil {
		return OpenRequest{}, err
	}
	via, flags := r.u8(), r.u8()
	request := OpenRequest{Via: via, Ask: flags&flagAsk != 0, Port: r.u16(), Host: r.str(), Provider: r.str(), Method: r.str(), Path: r.str()}
	if kind != msgOpen || flags&^flagAsk != 0 || !r.end() {
		return OpenRequest{}, errMessage
	}
	return request, nil
}

func rule(list, flags uint8, host string, port uint16) *writer {
	return message(msgRule).u8(list).u8(flags).u16(port).str(host)
}

// The same file checks src/main/sandbox/gate-wire.ts, and the other tests here use these functions with the gate itself,
// so all three mean the same bytes.
func TestWireExamples(t *testing.T) {
	raw, err := os.ReadFile("testdata/wire.json")
	if err != nil {
		t.Fatal(err)
	}
	var examples map[string]string
	if err := json.Unmarshal(raw, &examples); err != nil {
		t.Fatal(err)
	}
	call := OpenRequest{Via: viaBroker, Host: "llm.example", Port: 443, Provider: "models", Method: "POST", Path: "/files"}
	event := Event{Seq: 3, Age: 1500, ID: 7, Kind: eventEnd, OpenRequest: call, Model: true, Reason: reasonUpstream, Detail: 403, Sent: 10, Received: 20, Uploaded: 1234}
	asked := question{ID: 7, Left: 5000, OpenRequest: call, Model: true}
	for name, same := range map[string]func(*reader) bool{
		"event":    func(r *reader) bool { return readEvent(r) == event },
		"question": func(r *reader) bool { return readQuestion(r) == asked },
	} {
		example, _ := hex.DecodeString(examples[name])
		if r := (&reader{bytes: example[3:]}); !same(r) || !r.end() {
			t.Errorf("%s was read wrongly", name)
		}
	}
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
		"event":          event.message(),
		"question":       asked.message(),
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
