# Native XMPP client (slixmpp) used by the tests: connects over TCP (STARTTLS or direct TLS),
# sends a message, waits for one, and prints what happened as JSON lines.
import asyncio, json, sys, ssl
import slixmpp

jid, password, host, port, mode, peer, text, wait_for = sys.argv[1:9]

class C(slixmpp.ClientXMPP):
    def __init__(self):
        super().__init__(jid, password)
        self.register_plugin('xep_0030')
        self.register_plugin('xep_0199')
        self.add_event_handler('session_start', self.start)
        self.add_event_handler('message', self.on_message)
        self.add_event_handler('failed_auth', lambda e: (print(json.dumps({'event': 'failed_auth'}), flush=True), self.disconnect()))
        self.got = asyncio.get_event_loop().create_future()

    async def start(self, e):
        self.send_presence()
        await self.get_roster()
        print(json.dumps({'event': 'session', 'jid': str(self.boundjid), 'tls': self.is_secure if hasattr(self, 'is_secure') else None}), flush=True)
        if peer != '-':
            self.send_message(mto=peer, mbody=text, mtype='chat')
            print(json.dumps({'event': 'sent'}), flush=True)
        if wait_for == '-':
            self.disconnect()

    def on_message(self, m):
        if m['type'] in ('chat', 'normal') and m['body']:
            print(json.dumps({'event': 'message', 'from': str(m['from'].bare), 'body': m['body']}), flush=True)
            if wait_for != '-' and wait_for in m['body']:
                self.disconnect()

c = C()
c.ssl_context.check_hostname = False
c.ssl_context.verify_mode = ssl.CERT_NONE
if mode == 'direct':
    c.enable_direct_tls = True
    c.enable_starttls = False
c.connect(host, int(port))
asyncio.get_event_loop().run_until_complete(c.disconnected)
