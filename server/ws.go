package main

// Minimal RFC 6455 WebSocket server implementation (standard library only).

import (
	"bufio"
	"crypto/sha1"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

const wsGUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
const wsMaxMessage = 1 << 20 // 1 MiB per XMPP stanza

type WSConn struct {
	LastOpcode  byte          // opcode of the last message returned by ReadMessage (1 text, 2 binary)
	MaxMessage  int           // 0 = wsMaxMessage
	ReadTimeout time.Duration // per frame; 0 = none (KeepAlive makes the browser answer regularly)
	c           net.Conn
	br          *bufio.Reader
	wmu         sync.Mutex
	wbuf        []byte // reused by WriteTexts (guarded by wmu)
	closeOnce   sync.Once
}

func headerHasToken(h, tok string) bool {
	for _, p := range strings.Split(h, ",") {
		if strings.EqualFold(strings.TrimSpace(p), tok) {
			return true
		}
	}
	return false
}

func upgradeWS(w http.ResponseWriter, r *http.Request, proto string) (*WSConn, error) {
	if !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") || !headerHasToken(r.Header.Get("Connection"), "upgrade") {
		http.Error(w, "websocket upgrade required", http.StatusBadRequest)
		return nil, errors.New("not a websocket request")
	}
	key := r.Header.Get("Sec-WebSocket-Key")
	if key == "" {
		http.Error(w, "missing Sec-WebSocket-Key", http.StatusBadRequest)
		return nil, errors.New("missing key")
	}
	if !headerHasToken(r.Header.Get("Sec-WebSocket-Protocol"), proto) {
		http.Error(w, "subprotocol "+proto+" required", http.StatusBadRequest)
		return nil, errors.New("missing subprotocol")
	}
	hj, ok := w.(http.Hijacker)
	if !ok {
		http.Error(w, "hijack unsupported", http.StatusInternalServerError)
		return nil, errors.New("hijack unsupported")
	}
	conn, brw, err := hj.Hijack()
	if err != nil {
		return nil, err
	}
	conn.SetDeadline(time.Time{}) // the deadlines of the HTTP server no longer apply
	sum := sha1.Sum([]byte(key + wsGUID))
	resp := "HTTP/1.1 101 Switching Protocols\r\n" +
		"Upgrade: websocket\r\nConnection: Upgrade\r\n" +
		"Sec-WebSocket-Accept: " + base64.StdEncoding.EncodeToString(sum[:]) + "\r\n" +
		"Sec-WebSocket-Protocol: " + proto + "\r\n\r\n"
	if _, err := conn.Write([]byte(resp)); err != nil {
		conn.Close()
		return nil, err
	}
	return &WSConn{c: conn, br: brw.Reader}, nil
}

func (ws *WSConn) writeFrame(opcode byte, payload []byte) error {
	ws.wmu.Lock()
	defer ws.wmu.Unlock()
	hdr := []byte{0x80 | opcode}
	n := len(payload)
	switch {
	case n < 126:
		hdr = append(hdr, byte(n))
	case n <= 0xFFFF:
		hdr = append(hdr, 126, byte(n>>8), byte(n))
	default:
		hdr = append(hdr, 127)
		var b [8]byte
		binary.BigEndian.PutUint64(b[:], uint64(n))
		hdr = append(hdr, b[:]...)
	}
	ws.c.SetWriteDeadline(time.Now().Add(30 * time.Second))
	if _, err := ws.c.Write(append(hdr, payload...)); err != nil {
		return err
	}
	return nil
}

func (ws *WSConn) WriteText(s string) error { return ws.writeFrame(0x1, []byte(s)) }

// WriteTexts sends several text frames with as few system calls as possible.
func (ws *WSConn) WriteTexts(msgs []string) error {
	ws.wmu.Lock()
	defer ws.wmu.Unlock()
	buf := ws.wbuf[:0]
	if buf == nil {
		buf = make([]byte, 0, 16<<10)
	}
	defer func() {
		if cap(buf) <= 32<<10 {
			ws.wbuf = buf[:0] // keep a moderate buffer for the next batch
		} else {
			ws.wbuf = nil
		}
	}()
	flush := func() error {
		if len(buf) == 0 {
			return nil
		}
		ws.c.SetWriteDeadline(time.Now().Add(30 * time.Second))
		_, err := ws.c.Write(buf)
		buf = buf[:0]
		return err
	}
	for _, m := range msgs {
		n := len(m)
		buf = append(buf, 0x81)
		switch {
		case n < 126:
			buf = append(buf, byte(n))
		case n <= 0xFFFF:
			buf = append(buf, 126, byte(n>>8), byte(n))
		default:
			buf = append(buf, 127)
			buf = binary.BigEndian.AppendUint64(buf, uint64(n))
		}
		buf = append(buf, m...)
		if len(buf) >= 256<<10 {
			if err := flush(); err != nil {
				return err
			}
		}
	}
	return flush()
}

func (ws *WSConn) WriteBinary(b []byte) error { return ws.writeFrame(0x2, b) }

// ReadMessage returns the next complete text/binary message.
func (ws *WSConn) ReadMessage() ([]byte, error) {
	var msg []byte
	started := false
	for {
		if ws.ReadTimeout > 0 {
			ws.c.SetReadDeadline(time.Now().Add(ws.ReadTimeout))
		}
		var h [2]byte
		if _, err := io.ReadFull(ws.br, h[:]); err != nil {
			return nil, err
		}
		fin := h[0]&0x80 != 0
		opcode := h[0] & 0x0F
		masked := h[1]&0x80 != 0
		length := uint64(h[1] & 0x7F)
		switch length {
		case 126:
			var b [2]byte
			if _, err := io.ReadFull(ws.br, b[:]); err != nil {
				return nil, err
			}
			length = uint64(binary.BigEndian.Uint16(b[:]))
		case 127:
			var b [8]byte
			if _, err := io.ReadFull(ws.br, b[:]); err != nil {
				return nil, err
			}
			length = binary.BigEndian.Uint64(b[:])
		}
		if !masked {
			return nil, errors.New("client frames must be masked")
		}
		limit := uint64(wsMaxMessage)
		if ws.MaxMessage > 0 {
			limit = uint64(ws.MaxMessage)
		}
		if length > limit || uint64(len(msg))+length > limit {
			ws.writeFrame(0x8, []byte{0x03, 0xF1}) // 1009 message too big
			return nil, errors.New("message too big")
		}
		var mask [4]byte
		if _, err := io.ReadFull(ws.br, mask[:]); err != nil {
			return nil, err
		}
		payload := make([]byte, length)
		if _, err := io.ReadFull(ws.br, payload); err != nil {
			return nil, err
		}
		for i := range payload {
			payload[i] ^= mask[i%4]
		}
		if opcode >= 0x8 && (length > 125 || !fin) {
			return nil, errors.New("invalid control frame") // RFC 6455 §5.5
		}
		switch opcode {
		case 0x8: // close
			ws.writeFrame(0x8, nil)
			return nil, io.EOF
		case 0x9: // ping
			ws.writeFrame(0xA, payload)
			continue
		case 0xA: // pong
			continue
		case 0x1, 0x2:
			if started {
				return nil, errors.New("unexpected new data frame")
			}
			started = true
			ws.LastOpcode = opcode
			msg = append(msg, payload...)
		case 0x0:
			if !started {
				return nil, errors.New("unexpected continuation")
			}
			msg = append(msg, payload...)
		default:
			return nil, errors.New("unknown opcode")
		}
		if fin && started {
			return msg, nil
		}
	}
}

func (ws *WSConn) Close() {
	ws.closeOnce.Do(func() {
		ws.writeFrame(0x8, []byte{0x03, 0xE8})
		ws.c.Close()
	})
}

// KeepAlive pings the other side every `every` until stop is closed: browsers answer by
// themselves, which keeps a ReadTimeout from closing quiet but healthy connections.
func (ws *WSConn) KeepAlive(every time.Duration, stop <-chan struct{}) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-stop:
			return
		case <-t.C:
			if ws.writeFrame(0x9, nil) != nil {
				return
			}
		}
	}
}
