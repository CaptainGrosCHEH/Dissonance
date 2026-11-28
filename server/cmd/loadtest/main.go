// Load test for the Dissonance server: simulates many users connected at the same time, as the web
// app does (WebSocket, login, contacts, every public room joined, messages in rooms and in private).
//
//	go run ./cmd/loadtest -url ws://localhost:5280/xmpp-websocket -domain localhost -users 1000
//
// Accounts loadNNNN are registered on first use (in-band registration must be open). Prints login
// times, message delivery delays (sent → received by another simulated user) and errors.
package main

import (
	"bufio"
	"crypto/rand"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"flag"
	"fmt"
	"io"
	"math"
	mrand "math/rand"
	"net"
	"net/url"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

var (
	wsURL     = flag.String("url", "ws://localhost:5280/xmpp-websocket", "WebSocket du serveur")
	domain    = flag.String("domain", "localhost", "domaine XMPP")
	nUsers    = flag.Int("users", 500, "nombre d'utilisateurs simultanés")
	nRooms    = flag.Int("rooms", 5, "salons publics (chacun est rejoint par tout le monde)")
	ramp      = flag.Duration("ramp", 60*time.Second, "durée de montée en charge (connexions étalées)")
	duration  = flag.Duration("duration", 60*time.Second, "durée de la phase d'échanges")
	roomEvery = flag.Duration("room-every", 60*time.Second, "chaque utilisateur écrit dans un salon toutes les …")
	dmEvery   = flag.Duration("dm-every", 30*time.Second, "chaque utilisateur envoie un message privé toutes les …")
	prefix    = flag.String("prefix", "load", "préfixe des comptes de test")
	setup     = flag.Bool("setup", true, "créer les comptes, les salons et les amitiés au besoin")
)

// ---------- minimal WebSocket client (RFC 6455) ----------

type ws struct {
	c  net.Conn
	r  *bufio.Reader
	mu sync.Mutex
}

func dialWS(raw string) (*ws, error) {
	u, err := url.Parse(raw)
	if err != nil {
		return nil, err
	}
	host := u.Host
	if !strings.Contains(host, ":") {
		host += ":80"
	}
	c, err := net.DialTimeout("tcp", host, 10*time.Second)
	if err != nil {
		return nil, err
	}
	key := make([]byte, 16)
	rand.Read(key)
	k := base64.StdEncoding.EncodeToString(key)
	fmt.Fprintf(c, "GET %s HTTP/1.1\r\nHost: %s\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: xmpp\r\n\r\n", u.RequestURI(), u.Host, k)
	r := bufio.NewReaderSize(c, 64<<10)
	status, err := r.ReadString('\n')
	if err != nil || !strings.Contains(status, "101") {
		c.Close()
		return nil, fmt.Errorf("poignée de main : %q %v", status, err)
	}
	for {
		l, err := r.ReadString('\n')
		if err != nil {
			c.Close()
			return nil, err
		}
		if l == "\r\n" {
			break
		}
	}
	return &ws{c: c, r: r}, nil
}

func (w *ws) send(s string) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	p := []byte(s)
	hdr := []byte{0x81}
	switch n := len(p); {
	case n < 126:
		hdr = append(hdr, byte(n)|0x80)
	case n < 65536:
		hdr = append(hdr, 126|0x80, byte(n>>8), byte(n))
	default:
		hdr = append(hdr, 127|0x80)
		hdr = binary.BigEndian.AppendUint64(hdr, uint64(n))
	}
	mask := make([]byte, 4)
	rand.Read(mask)
	hdr = append(hdr, mask...)
	out := make([]byte, len(p))
	for i := range p {
		out[i] = p[i] ^ mask[i%4]
	}
	w.c.SetWriteDeadline(time.Now().Add(20 * time.Second))
	_, err := w.c.Write(append(hdr, out...))
	return err
}

func (w *ws) read() (string, error) {
	var msg []byte
	for {
		h := make([]byte, 2)
		if _, err := io.ReadFull(w.r, h); err != nil {
			return "", err
		}
		n := uint64(h[1] & 0x7f)
		if n == 126 {
			b := make([]byte, 2)
			io.ReadFull(w.r, b)
			n = uint64(binary.BigEndian.Uint16(b))
		} else if n == 127 {
			b := make([]byte, 8)
			io.ReadFull(w.r, b)
			n = binary.BigEndian.Uint64(b)
		}
		p := make([]byte, n)
		if _, err := io.ReadFull(w.r, p); err != nil {
			return "", err
		}
		op := h[0] & 0x0f
		if op == 8 {
			return "", errors.New("fermé par le serveur")
		}
		if op == 9 || op == 10 {
			continue
		}
		msg = append(msg, p...)
		if h[0]&0x80 != 0 {
			return string(msg), nil
		}
	}
}

// ---------- simulated user ----------

type stats struct {
	mu        sync.Mutex
	login     []time.Duration
	roomLat   []time.Duration
	dmLat     []time.Duration
	errors    map[string]int
	sentRoom  atomic.Int64
	sentDM    atomic.Int64
	recvRoom  atomic.Int64
	recvDM    atomic.Int64
	received  atomic.Int64
	bytesIn   atomic.Int64
	connected atomic.Int64
}

func (s *stats) err(what string) {
	s.mu.Lock()
	s.errors[what]++
	s.mu.Unlock()
}

var st = &stats{errors: map[string]int{}}

var reStamp = regexp.MustCompile(`LT(\d{16,19})`)

type user struct {
	name string
	w    *ws
	wait chan string // replies to the login sequence
}

func (u *user) expect(substr string, timeout time.Duration) (string, error) {
	t := time.After(timeout)
	for {
		select {
		case m, ok := <-u.wait:
			if !ok {
				return "", errors.New("connexion fermée")
			}
			if strings.Contains(m, substr) {
				return m, nil
			}
			if strings.Contains(m, "<failure") || strings.Contains(m, `type="error"`) && strings.Contains(m, "<iq") {
				return m, fmt.Errorf("refus : %.200s", m)
			}
		case <-t:
			return "", fmt.Errorf("délai dépassé en attendant %q", substr)
		}
	}
}

func (u *user) reader(loggedIn *atomic.Bool) {
	defer close(u.wait)
	for {
		m, err := u.w.read()
		if err != nil {
			if loggedIn.Load() {
				st.err("déconnexion : " + err.Error())
				st.connected.Add(-1)
			}
			return
		}
		st.received.Add(1)
		st.bytesIn.Add(int64(len(m)))
		if loggedIn.Load() && strings.HasPrefix(m, "<message") {
			if sm := reStamp.FindStringSubmatch(m); sm != nil {
				ns, _ := strconv.ParseInt(sm[1], 10, 64)
				lat := time.Since(time.Unix(0, ns))
				st.mu.Lock()
				if strings.Contains(m, `type="groupchat"`) {
					st.roomLat = append(st.roomLat, lat)
					st.recvRoom.Add(1)
				} else {
					st.dmLat = append(st.dmLat, lat)
					st.recvDM.Add(1)
				}
				st.mu.Unlock()
			}
			continue
		}
		if !loggedIn.Load() || strings.HasPrefix(m, "<iq") {
			select {
			case u.wait <- m:
			default:
			}
		}
	}
}

func roomJID(i int) string  { return fmt.Sprintf("%s-salon-%d@conference.%s", *prefix, i, *domain) }
func userName(i int) string { return fmt.Sprintf("%s%04d", *prefix, i) }

// connect logs in (registering the account first if needed) and joins the rooms.
func connect(i int, register bool) (*user, error) {
	u := &user{name: userName(i), wait: make(chan string, 256)}
	start := time.Now()
	w, err := dialWS(*wsURL)
	if err != nil {
		return nil, err
	}
	u.w = w
	var loggedIn atomic.Bool
	go u.reader(&loggedIn)
	open := fmt.Sprintf(`<open xmlns="urn:ietf:params:xml:ns:xmpp-framing" to="%s" version="1.0"/>`, *domain)
	w.send(open)
	if _, err := u.expect("mechanisms", 15*time.Second); err != nil {
		w.c.Close()
		return nil, fmt.Errorf("ouverture : %v", err)
	}
	pw := "secret-" + u.name
	if register {
		w.send(fmt.Sprintf(`<iq type="set" id="reg" xmlns="jabber:client"><query xmlns="jabber:iq:register"><username>%s</username><password>%s</password></query></iq>`, u.name, pw))
		if m, err := u.expect(`id="reg"`, 20*time.Second); err != nil || strings.Contains(m, `type="error"`) && !strings.Contains(m, "conflict") {
			w.c.Close()
			return nil, fmt.Errorf("inscription : %v %.100s", err, m)
		}
	}
	auth := base64.StdEncoding.EncodeToString([]byte("\x00" + u.name + "\x00" + pw))
	w.send(`<auth xmlns="urn:ietf:params:xml:ns:xmpp-sasl" mechanism="PLAIN">` + auth + `</auth>`)
	if _, err := u.expect("<success", 20*time.Second); err != nil {
		w.c.Close()
		return nil, fmt.Errorf("authentification : %v", err)
	}
	w.send(open)
	u.expect("bind", 15*time.Second)
	w.send(fmt.Sprintf(`<iq type="set" id="bind" xmlns="jabber:client"><bind xmlns="urn:ietf:params:xml:ns:xmpp-bind"><resource>charge-%d</resource></bind></iq>`, time.Now().UnixNano()))
	if _, err := u.expect(`id="bind"`, 15*time.Second); err != nil {
		w.c.Close()
		return nil, fmt.Errorf("bind : %v", err)
	}
	w.send(`<iq type="get" id="roster" xmlns="jabber:client"><query xmlns="jabber:iq:roster"/></iq>`)
	u.expect(`id="roster"`, 15*time.Second)
	w.send(`<presence xmlns="jabber:client"/>`)
	for r := 0; r < *nRooms; r++ {
		w.send(fmt.Sprintf(`<presence xmlns="jabber:client" to="%s/%s"><x xmlns="http://jabber.org/protocol/muc"><history maxstanzas="0"/></x></presence>`, roomJID(r), u.name))
	}
	loggedIn.Store(true)
	st.connected.Add(1)
	st.mu.Lock()
	st.login = append(st.login, time.Since(start))
	st.mu.Unlock()
	return u, nil
}

func pct(d []time.Duration, p float64) time.Duration {
	if len(d) == 0 {
		return 0
	}
	sort.Slice(d, func(i, j int) bool { return d[i] < d[j] })
	return d[int(math.Min(float64(len(d)-1), p*float64(len(d))))]
}

func procStats(pid int) string {
	if pid == 0 {
		return ""
	}
	b, err := os.ReadFile(fmt.Sprintf("/proc/%d/status", pid))
	if err != nil {
		return ""
	}
	for _, l := range strings.Split(string(b), "\n") {
		if strings.HasPrefix(l, "VmRSS:") {
			return "mémoire du serveur " + strings.TrimSpace(strings.TrimPrefix(l, "VmRSS:"))
		}
	}
	return ""
}

func cpuTicks(pid int) int64 {
	b, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
	if err != nil {
		return 0
	}
	f := strings.Fields(string(b)[strings.LastIndexByte(string(b), ')')+2:])
	ut, _ := strconv.ParseInt(f[11], 10, 64)
	stt, _ := strconv.ParseInt(f[12], 10, 64)
	return ut + stt
}

func main() {
	pid := flag.Int("pid", 0, "pid du serveur (pour mesurer sa mémoire et son processeur)")
	flag.Parse()

	if *setup {
		// the first user creates the public rooms
		u, err := connect(0, true)
		if err != nil {
			fmt.Println("utilisateur 0 :", err)
			os.Exit(1)
		}
		time.Sleep(500 * time.Millisecond)
		for r := 0; r < *nRooms; r++ {
			u.w.send(fmt.Sprintf(`<iq xmlns="jabber:client" type="set" id="cfg%d" to="%s"><query xmlns="http://jabber.org/protocol/muc#owner"><x xmlns="jabber:x:data" type="submit"><field var="FORM_TYPE"><value>http://jabber.org/protocol/muc#roomconfig</value></field><field var="muc#roomconfig_roomname"><value>Salon %d</value></field><field var="muc#roomconfig_persistentroom"><value>1</value></field><field var="muc#roomconfig_publicroom"><value>1</value></field></x></query></iq>`, r, roomJID(r), r))
		}
		time.Sleep(time.Second)
		u.w.c.Close()
		st.connected.Add(-1)
		st.login = nil
	}

	fmt.Printf("montée en charge : %d utilisateurs en %s, %d salons publics rejoints par chacun\n", *nUsers, *ramp, *nRooms)
	users := make([]*user, *nUsers)
	var wg sync.WaitGroup
	cpu0 := cpuTicks(*pid)
	t0 := time.Now()
	for i := 0; i < *nUsers; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			time.Sleep(time.Duration(float64(*ramp) * float64(i) / float64(*nUsers)))
			u, err := connect(i, *setup)
			if err != nil {
				st.err("connexion : " + strings.SplitN(err.Error(), ":", 2)[0])
				return
			}
			users[i] = u
		}(i)
	}
	wg.Wait()
	rampTime := time.Since(t0)
	fmt.Printf("connectés : %d/%d en %s — connexion p50 %s, p95 %s, max %s — %s\n", st.connected.Load(), *nUsers, rampTime.Round(time.Millisecond),
		pct(st.login, .5).Round(time.Millisecond), pct(st.login, .95).Round(time.Millisecond), pct(st.login, 1).Round(time.Millisecond), procStats(*pid))
	time.Sleep(3 * time.Second)

	// exchange phase
	fmt.Printf("échanges pendant %s : un message de salon toutes les %s et un message privé toutes les %s par utilisateur\n", *duration, *roomEvery, *dmEvery)
	cpu1 := cpuTicks(*pid)
	t1 := time.Now()
	stop := time.After(*duration)
	done := make(chan struct{})
	for i, u := range users {
		if u == nil {
			continue
		}
		go func(i int, u *user) {
			rnd := mrand.New(mrand.NewSource(int64(i)))
			nextRoom := time.Now().Add(time.Duration(rnd.Int63n(int64(*roomEvery))))
			nextDM := time.Now().Add(time.Duration(rnd.Int63n(int64(*dmEvery))))
			tick := time.NewTicker(200 * time.Millisecond)
			defer tick.Stop()
			for {
				select {
				case <-done:
					return
				case now := <-tick.C:
					if now.After(nextRoom) {
						nextRoom = now.Add(*roomEvery)
						if u.w.send(fmt.Sprintf(`<message xmlns="jabber:client" type="groupchat" to="%s" id="r%d"><body>Message de salon LT%d</body></message>`, roomJID(rnd.Intn(*nRooms)), now.UnixNano(), time.Now().UnixNano())) == nil {
							st.sentRoom.Add(1)
						}
					}
					if now.After(nextDM) {
						nextDM = now.Add(*dmEvery)
						to := userName(rnd.Intn(*nUsers))
						if u.w.send(fmt.Sprintf(`<message xmlns="jabber:client" type="chat" to="%s@%s" id="d%d"><body>Message privé LT%d</body></message>`, to, *domain, now.UnixNano(), time.Now().UnixNano())) == nil {
							st.sentDM.Add(1)
						}
					}
				}
			}
		}(i, u)
	}
	<-stop
	close(done)
	time.Sleep(3 * time.Second)
	el := time.Since(t1)
	cpu := float64(cpuTicks(*pid)-cpu1) / 100 / el.Seconds() * 100
	rampCPU := float64(cpu1-cpu0) / 100 / rampTime.Seconds() * 100

	fmt.Println("---- résultats ----")
	fmt.Printf("utilisateurs connectés à la fin : %d/%d\n", st.connected.Load(), *nUsers)
	fmt.Printf("messages de salon envoyés : %d (%.1f/s) → reçus %d (attendu ≈ %d) — délai p50 %s, p95 %s, p99 %s, max %s\n",
		st.sentRoom.Load(), float64(st.sentRoom.Load())/el.Seconds(), st.recvRoom.Load(), st.sentRoom.Load()*st.connected.Load(),
		pct(st.roomLat, .5).Round(time.Millisecond), pct(st.roomLat, .95).Round(time.Millisecond), pct(st.roomLat, .99).Round(time.Millisecond), pct(st.roomLat, 1).Round(time.Millisecond))
	fmt.Printf("messages privés envoyés : %d → reçus %d — délai p50 %s, p95 %s, max %s\n", st.sentDM.Load(), st.recvDM.Load(),
		pct(st.dmLat, .5).Round(time.Millisecond), pct(st.dmLat, .95).Round(time.Millisecond), pct(st.dmLat, 1).Round(time.Millisecond))
	fmt.Printf("trafic reçu : %d stanzas, %.1f Mo — %s\n", st.received.Load(), float64(st.bytesIn.Load())/1e6, procStats(*pid))
	if *pid != 0 {
		fmt.Printf("processeur du serveur : %.0f %% d'un cœur pendant la montée en charge, %.0f %% pendant les échanges\n", rampCPU, cpu)
	}
	if len(st.errors) > 0 {
		fmt.Println("erreurs :")
		for k, v := range st.errors {
			fmt.Printf("  %5d × %s\n", v, k)
		}
	}
}
