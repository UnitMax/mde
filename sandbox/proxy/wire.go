package main

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
)

// The gate's messages. Every message is a two-byte length followed by that many bytes, the first of which is the
// message's type. Numbers are big-endian. The format is small on purpose: the gate has no JSON or HTTP to read.
// src/main/sandbox/gate-wire.ts is the other end of the control messages; testdata/wire.json holds both to the same
// bytes.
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
	// A helper to the gate: one per connection, first and only.
	msgOpen = 0x21
	// The gate to MDE.
	msgHello          = 0x41
	msgState          = 0x42
	msgRejected       = 0x43
	msgEvent          = 0x44
	msgQuestion       = 0x45
	msgQuestionGone   = 0x46
	msgAnswerResult   = 0x47
	msgExternalResult = 0x48
	// The gate to a helper, once; after msgOpened the socket carries only the connection's own bytes.
	msgOpened  = 0x61
	msgRefused = 0x62
)

const protocolVersion = 1
const maxMessage = 16384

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
	flagAsk     = 1 // of an open request: ask the person even if the endpoint is allowed
	flagModel   = 1 // of an event or question: a direct connection to a model host
)

// Reason says why something was refused or ended. The gate only ever sends the number.
type Reason uint8

const (
	reasonNone Reason = iota
	reasonDenyRule
	reasonNotAllowed
	reasonModelHost
	reasonUploadLimit
	reasonDenied
	reasonNoAnswer
	reasonClientLeft
	reasonLocalAddress
	reasonLookup
	reasonConnect
	reasonUpstream
	reasonPaused
	reasonNotModel
	reasonNotInference
	reasonInvalid
	reasonBusy
	reasonRulesChanged
	reasonLogFull
)

var reasonTexts = map[Reason]string{
	reasonDenyRule:     "denied by a rule",
	reasonNotAllowed:   "not allowed",
	reasonModelHost:    "model host: only through the broker",
	reasonUploadLimit:  "upload limit reached",
	reasonDenied:       "denied",
	reasonNoAnswer:     "no answer",
	reasonClientLeft:   "client left",
	reasonLocalAddress: "the destination resolves to a local or private address",
	reasonLookup:       "the destination's address could not be looked up",
	reasonConnect:      "the destination could not be reached",
	reasonUpstream:     "the upstream proxy did not open a tunnel",
	reasonPaused:       "network access is paused until MDE confirms the rules",
	reasonNotModel:     "not a model endpoint of this sandbox",
	reasonNotInference: "not an inference request",
	reasonInvalid:      "invalid request",
	reasonBusy:         "too many connections",
	reasonRulesChanged: "the network rules changed",
	reasonLogFull:      "the network log is full until MDE has read it",
}

func (r Reason) text(detail uint16) string {
	text, ok := reasonTexts[r]
	if !ok {
		return "refused"
	}
	if r == reasonUpstream && detail != 0 {
		return fmt.Sprintf("%s (it answered %d)", text, detail)
	}
	return text
}

// Ways a connection was asked for, as the log names them.
const (
	viaConnect  = 0
	viaHTTP     = 1
	viaBroker   = 2
	viaReviewer = 3
)

var errMessage = errors.New("malformed message")

type writer struct {
	bytes []byte
	bad   bool
}

func message(kind byte) *writer { return &writer{bytes: []byte{0, 0, kind}} }

func (w *writer) u8(value uint8) *writer { w.bytes = append(w.bytes, value); return w }
func (w *writer) u16(value uint16) *writer {
	w.bytes = binary.BigEndian.AppendUint16(w.bytes, value)
	return w
}
func (w *writer) u32(value uint32) *writer {
	w.bytes = binary.BigEndian.AppendUint32(w.bytes, value)
	return w
}
func (w *writer) u64(value uint64) *writer {
	w.bytes = binary.BigEndian.AppendUint64(w.bytes, value)
	return w
}

func (w *writer) str(value string) *writer {
	if len(value) > 255 {
		w.bad = true
		return w
	}
	w.bytes = append(append(w.bytes, uint8(len(value))), value...)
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

func (w *writer) flag(set bool, bit uint8) *writer {
	if set {
		return w.u8(bit)
	}
	return w.u8(0)
}

func (w *writer) done() ([]byte, error) {
	size := len(w.bytes) - 2
	if w.bad || size > maxMessage {
		return nil, errMessage
	}
	binary.BigEndian.PutUint16(w.bytes, uint16(size))
	return w.bytes, nil
}

// send writes the message in one call.
func (w *writer) send(to io.Writer) error {
	raw, err := w.done()
	if err != nil {
		return err
	}
	_, err = to.Write(raw)
	return err
}

type reader struct {
	bytes []byte
	bad   bool
}

// receive reads one message and returns its type and a reader for the rest.
func receive(from io.Reader) (byte, *reader, error) {
	var size [2]byte
	if _, err := io.ReadFull(from, size[:]); err != nil {
		return 0, nil, err
	}
	length := binary.BigEndian.Uint16(size[:])
	if length == 0 || length > maxMessage {
		return 0, nil, errMessage
	}
	raw := make([]byte, length)
	if _, err := io.ReadFull(from, raw); err != nil {
		return 0, nil, err
	}
	return raw[0], &reader{bytes: raw[1:]}, nil
}

func (r *reader) take(count int) []byte {
	if r.bad || len(r.bytes) < count {
		r.bad = true
		return make([]byte, count)
	}
	taken := r.bytes[:count]
	r.bytes = r.bytes[count:]
	return taken
}

func (r *reader) u8() uint8   { return r.take(1)[0] }
func (r *reader) u16() uint16 { return binary.BigEndian.Uint16(r.take(2)) }
func (r *reader) u32() uint32 { return binary.BigEndian.Uint32(r.take(4)) }
func (r *reader) u64() uint64 { return binary.BigEndian.Uint64(r.take(8)) }

// str is empty when the text runs past the message.
func (r *reader) str() string  { return r.text(int(r.u8())) }
func (r *reader) long() string { return r.text(int(r.u16())) }
func (r *reader) text(count int) string {
	if r.bad || len(r.bytes) < count {
		r.bad = true
		return ""
	}
	return string(r.take(count))
}

// end reports whether the message was read exactly to its end.
func (r *reader) end() bool { return !r.bad && len(r.bytes) == 0 }

// OpenRequest is a helper asking for one connection.
type OpenRequest struct {
	Via  uint8
	Ask  bool
	Host string
	Port uint16
	// What a question about a model helper's request shows. The helper's word, for display only.
	Provider, Method, Path string
}

func (o OpenRequest) message() *writer {
	return message(msgOpen).u8(o.Via).flag(o.Ask, flagAsk).u16(o.Port).str(o.Host).str(o.Provider).str(o.Method).str(o.Path)
}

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

// Refused is the gate's no, as a helper gets it.
type Refused struct {
	Reason Reason
	Detail uint16
}

func (e *Refused) Error() string { return e.Reason.text(e.Detail) }

// unreachable tells a refusal by the rules from a permitted connection that could not be made.
func (e *Refused) unreachable() bool {
	switch e.Reason {
	case reasonLocalAddress, reasonLookup, reasonConnect, reasonUpstream:
		return true
	}
	return false
}
