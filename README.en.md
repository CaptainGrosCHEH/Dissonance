# Dissonance

*[Version française](README.md)*

**Messaging, text and voice rooms, audio/video calls — self-hosted, end-to-end encrypted, and
compatible with the whole XMPP ecosystem.**

[![build](https://github.com/CaptainGrosCHEH/Dissonance/actions/workflows/release.yml/badge.svg)](https://github.com/CaptainGrosCHEH/Dissonance/actions/workflows/release.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE)
![Go](https://img.shields.io/badge/server-Go-00ADD8)
![XMPP](https://img.shields.io/badge/protocol-XMPP-1d76db)

Dissonance is **a single file to run** (Windows or Linux) that contains both an XMPP server and an
installable web app (PWA) for desktop and mobile. No database to install, no dependencies: start
it, open your browser, create your account.

Because it speaks the open **XMPP** protocol, your users can also log in with Conversations,
Gajim, Dino, Monal…, chat with people on other XMPP servers (Prosody, ejabberd, jabber.org…) and
encrypt their messages with **OMEMO**.

![The interface in English](docs/captures/en-salon.png)

| Voice room | Thread and poll | Administration |
|---|---|---|
| ![Voice room](docs/captures/vocal-2-connectes.png) | ![Poll](docs/captures/community-2-poll.png) | ![Dashboard](docs/captures/admin-1-tableau-de-bord.png) |

*(The interface is available in English and French; some screenshots show the French version.)*

## Features

**Chat**
- Direct messages, invitation-only private groups, public rooms (all listed automatically), room
  categories, server-side history, search (accent-insensitive).
- **Invitation links** (`/invite/CODE`, adjustable duration and uses), right-click menus on rooms
  and on the server, opens on the welcome room and then where you left off.
- Quoted replies, edit, delete for everyone, @mentions, reactions, custom emojis, stickers, GIFs,
  threads, pinned messages, polls.
- “is typing…”, “Seen by” and “Read” (each user can turn them off).
- Files, images and videos (drag and drop, paste), with a per-account quota.
- **Link previews** (title, description, picture) fetched by the server, so readers do not reveal
  their address to the site; never for encrypted messages; can be turned off.
- **Webhooks** (a program posts into a room) and **bots** with `/weather`-style commands (HMAC-signed
  request to your program, its answer shown in the room).

**Voice and video**
- Persistent voice rooms: click and talk; everyone sees who is connected.
- Relay built into the server (dozens of participants) or automatic peer-to-peer.
- 1-to-1 audio/video calls, screen sharing, push-to-talk, noise suppression, per-person volume,
  rooms where only members may speak.
- **Stage rooms**: raise your hand, a moderator gives (and takes back) the floor.
- Text rooms stay text-only: voice is for voice rooms and private groups.

**Security and privacy**
- **OMEMO 2 and OMEMO 0.3** end-to-end encryption (messages and files), fingerprints to verify,
  multiple devices.
- Two-factor authentication (authenticator app), app passwords, password reset by e-mail, export
  of one's data.
- For OMEMO conversations the server only stores encrypted data.

**Administration** (inside the app)
- Dashboard, accounts, connections, reports, rooms, invitations, announcements.
- Custom roles (e.g. a moderator who is not an administrator), file quotas and cleanup, audit log,
  backup.
- **First-run assistant** in the browser: administrator account, sign-ups, e-mail, security —
  protected by a code printed in the server's console.
- Anti-abuse: sign-ups open / with a question / by invitation / closed, **e-mail address
  confirmation** (optionally restricted to some domains), per-IP limits, anti-flood, bans, blocked
  federated servers.
- Configurable **password policy**: length, kinds of characters, common passwords, data breaches
  (Have I Been Pwned, k-anonymity).
- **Automatic moderation**: banned words (accents and disguised digits ignored, wildcards), link
  and mention limits, no links for new accounts, repeated messages, penalty (block or mute),
  **anti-raid** (sign-ups suspended during a rush).
- Monitoring: **Prometheus** metrics (`/metrics`) and status page (`/status`).

**Desktop application** (Windows, Linux) — [desktop/](desktop/README.md)
- Its own window, notification-area icon with unread count, start with the system, **global
  push-to-talk** (works while gaming), screen picker.

**Languages**
- Interface in **English** and **French**; everyone picks their own (settings or login page), the
  administrator sets the default (or follows the browser's language).
- **Add a language** without programming: fill in a JSON file and import it from the
  administration ([translation guide](docs/TRADUIRE.md#translating-dissonance-english)).

**Operations**
- SQLite (default), MariaDB/MySQL or a JSON file; migration between them.
- Automatic **Let's Encrypt** certificate, encrypted push notifications, `dissonance.ini`
  configuration file.
- Tested for 500 to 1000 simultaneous users on 2 CPU cores.

## Compatibility

| | |
|---|---|
| **Server** | Windows 10/11 64-bit, Linux x86-64 and ARM64 (Raspberry Pi 4/5) — static binaries; macOS by building from source |
| **Desktop app** | Windows 10/11 64-bit, Linux x86-64 (AppImage, .deb, .tar.gz) — Electron |
| **Web app** | recent browsers: Chrome, Edge, Firefox, Safari; installable on Windows, macOS, Linux, Android, iOS (16.4+ for notifications). Automated tests run on Chromium |
| **XMPP apps** | Conversations, Monal, Gajim, Dino, Siskin, Cheogram… (ports 5222 STARTTLS / 5223 TLS) |
| **Other servers** | federation with Prosody, ejabberd, Openfire… (tested with Prosody 0.12) |
| **Encryption** | OMEMO 2 (Gajim, Dino 0.5, Kaidan) and OMEMO 0.3 (Conversations, Monal); tested against python-twomemo and python-oldmemo |
| **Calls** | Jingle (Conversations, Dino, Movim, Monal); TURN/STUN (coturn) |
| **Storage** | SQLite 3, MariaDB 10.11 and 11 (MySQL should work, untested), JSON |

<details>
<summary>Supported XMPP standards</summary>

RFC 6120/6121/7395 (XMPP, WebSocket), SASL SCRAM-SHA-256/SHA-1, XEP-0030, 0045 (rooms), 0066,
0077 (registration), 0084 (avatars), 0085 (typing), 0156, 0163 (PEP), 0166/0167/0176/
0320/0338/0339/0353 (Jingle calls), 0184 (delivery receipts), 0198 (stream resumption), 0199, 0201 (threads),
0203, 0215 (STUN/TURN), 0220 (Dialback), 0280 (carbons), 0308 (correction), 0313 (archive), 0333
(read markers), 0357 (push notifications for XMPP apps), 0359, 0363 (file upload), 0384 (OMEMO 0.3 and 2), 0402 (bookmarks), 0420 (SCE),
0421, 0424/0425 (retraction, moderation), 0444 (reactions), 0454 (encrypted files), 0461 (replies).
</details>

## Installation

### Try it in one minute

1. Download the binary from the [latest release](../../releases/latest):
   `dissonance-windows-amd64.exe`, `dissonance-linux-amd64` or `dissonance-linux-arm64`.
2. Run it (double-click on Windows; `chmod +x dissonance-linux-amd64 && ./dissonance-linux-amd64`
   on Linux).
3. The browser opens (on Windows) on the **first-run assistant**; otherwise open the address
   printed in the console (`http://localhost:5280/?setup=CODE`). The setup code printed in the
   console protects the assistant: only whoever started the server can create the administrator
   account (with `setup = non`, the first account created becomes administrator, as before). Pick “English” in the language menu at the bottom of the login page (or set
   the default language in Administration → Languages).

On first start, a commented `dissonance.ini` file is created next to the program: every option is
explained there (comments are in French). Data goes into `data/`.

### In production (with a domain name)

Requirements: a server with a domain name (e.g. `chat.example.org`) pointing to it.

**Option A — Dissonance handles HTTPS itself** (ports 80 and 443 open):

```ini
# dissonance.ini
domain = chat.example.org
listen = :443
acme = oui
acme-email = you@example.org
```

**Option B — behind a reverse proxy** (Caddy, nginx): keep `listen = 127.0.0.1:5280` and set
`public-url = https://chat.example.org`.

```caddyfile
chat.example.org {
    reverse_proxy 127.0.0.1:5280
}
```

```nginx
server {
    server_name chat.example.org;
    listen 443 ssl http2;          # + your ssl_certificate lines
    client_max_body_size 110m;     # at least max-upload-mb
    location / {
        proxy_pass http://127.0.0.1:5280;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 1h;
    }
}
```

The `X-Real-IP` / `X-Forwarded-For` headers are **required**: without them, per-IP limits
(sign-ups, connections, failed logins) do not work.

**Ports**: 443 (or 5280 behind the proxy) for the web; 5222 and 5223 for XMPP apps; 5269 for
federation (`federation = oui`). Recommended DNS records:

```
_xmpp-client._tcp.chat.example.org.  SRV 0 5 5222 chat.example.org.
_xmpps-client._tcp.chat.example.org. SRV 0 5 5223 chat.example.org.
_xmpp-server._tcp.chat.example.org.  SRV 0 5 5269 chat.example.org.
```

**systemd service** (Linux):

```ini
# /etc/systemd/system/dissonance.service
[Unit]
Description=Dissonance (XMPP)
After=network-online.target
Wants=network-online.target

[Service]
User=dissonance
WorkingDirectory=/var/lib/dissonance
ExecStart=/usr/local/bin/dissonance -config /etc/dissonance/dissonance.ini
Restart=on-failure
LimitNOFILE=65536
AmbientCapabilities=CAP_NET_BIND_SERVICE
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=/var/lib/dissonance

[Install]
WantedBy=multi-user.target
```

```sh
sudo useradd --system --home /var/lib/dissonance --create-home dissonance
sudo systemctl enable --now dissonance
```

**First settings** (Administration, the shield in the left bar): sign-ups (open, by
invitation…), mandatory two-factor authentication for administrators, e-mail (SMTP) for “forgot
password”, a TURN server for calls behind strict firewalls, the default language.

**Updating**: stop the service, replace the binary, start again (the database is migrated
automatically). **Backup**: the `data/` folder (or Administration → Backup; with MariaDB, also
`mariadb-dump`).

### Building from source

Go ≥ 1.24, Node.js 22 and [Bun](https://bun.sh):

```sh
git clone https://github.com/CaptainGrosCHEH/Dissonance.git && cd dissonance
cd client && npm install && node build.mjs && cd ..   # web app → server/web
./scripts/build-release.sh                            # binaries (SQLite and MariaDB included) in build/
```

`scripts/build-release.ps1` does the same on Windows. Details (SQL drivers, cross-compilation) in
the [guide](docs/GUIDE.md#compiler) (in French).

## Documentation

The detailed documentation is in French; translations are welcome.

- [Full guide](docs/GUIDE.md): all features, configuration, database, federation, OMEMO,
  capacity, tests.
- [Translating the interface](docs/TRADUIRE.md#translating-dissonance-english)
- [Changelog](CHANGELOG.md)
- [Security policy](SECURITY.md) and [latest audit](docs/AUDIT-SECURITE.md)
- [Contributing](CONTRIBUTING.md) — issues and pull requests in English or French.

## Tests

```sh
cd server && go test ./...
npm i -D playwright && npx playwright install chromium
node --test --test-concurrency=1 tests/*.test.mjs
```

More than 150 end-to-end tests drive real browsers against a real server (JSON, SQLite and
MariaDB), including interoperability with Prosody, slixmpp, python-oldmemo / twomemo and Pebble
(Let's Encrypt).

## License

[GNU AGPL-3.0](LICENSE). You may use, modify and redistribute Dissonance; if you run a **modified
version** that others can reach over a network, you must offer them its source code (the
`source-url` option, shown in the app's settings).

Dissonance is not affiliated with any other messaging service.
