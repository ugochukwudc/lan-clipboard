# LAN Clipboard

A local-area-network clipboard that lets you instantly share text, images, and files between any devices on the same Wi-Fi or network — no cloud, no accounts, no installation on other devices.

Open the URL in a browser on each device and everything is synced in real time.

---

## Features

- **Instant real-time sync** — WebSocket push means every connected device sees new entries immediately, with no refresh
- **Text sharing** — press `Ctrl+V` / `Cmd+V` anywhere on the page to push your clipboard to all devices
- **File & image sharing** — drag and drop onto the page, or use the file picker
- **Copy back** — click any text card to copy it to the local clipboard; click a file/image card to download
- **Per-device labels** — each card shows which device it came from
- **Auto-reconnect** — clients reconnect automatically if the server restarts
- **Upload history** — a separate page at `/history` (**History** link in the header) lists every file still on disk, grouped by day, with download and delete (per file, per day, or all at once)
- **Dark mode** — follows system preference
- **Built-in help** — this document is served by the app itself at `/help` (rendered) and `/help.md` (raw, for agents)

---

## Quick start

```bash
# 1. Install dependencies (once)
python3 -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r requirements.txt

# 2. Run
python server.py
```

The server prints the LAN URL on startup:

```
  ╔══════════════════════════════════════╗
  ║        LAN Clipboard  📋              ║
  ╚══════════════════════════════════════╝

  Local :  http://127.0.0.1:8080
  LAN   :  http://192.168.1.42:8080
  Name  :  http://lanclipboard.local:8080   (mDNS via zeroconf)

  Open either URL on any device on your network.
```

Open `http://<LAN IP>:8080` in a browser on any device connected to the same network.

### Friendly name (`lanclipboard.local`)

The server advertises itself over mDNS, so you can use `http://lanclipboard.local:8080` instead of remembering the IP. Clients need nothing installed; only the machine running the server does.

**Runners: please install `zeroconf`.** It's optional but recommended, since it works the same on macOS, Linux and Windows and cleans up after itself.

```bash
pip install zeroconf
```

Without it, the server falls back to `dns-sd` (macOS, built in) or `avahi-publish` (Linux, from `avahi-utils`). If none are available, the name isn't advertised and the IP URL still works. On Stripe's network, `zeroconf` must first be approved at https://amp.corp.stripe.com/artifact-review/.

Set `MDNS_NAME` to change the name (default `lanclipboard`). Type the full `lanclipboard.local`, because a bare `lanclipboard` is treated as a search by browsers.

---

## How to use

### Pushing content to the clipboard

| Action | What happens |
|---|---|
| `Ctrl+V` / `Cmd+V` on the page | Reads your local clipboard and pushes it to all devices |
| Drag a file onto the page | Uploads the file and shares it instantly |
| Click **pick a file** | File picker, same result |

### Receiving content

| Action | What happens |
|---|---|
| Click a text card | Copies the text to your local clipboard |
| Click an image or file card | Downloads the file |
| Click the trash icon | Removes that entry from all devices |
| **Clear all** (top right) | Wipes the entire clipboard |
| Click **History** (header) or open `/history` | Lists files persisted in `uploads/`, grouped by date. Download, delete one file, or delete a whole day from disk |

---

## For agents and scripts (HTTP API)

You do not need a browser. Everything the UI does is a plain HTTP call, so any agent or script on the network can read and write the clipboard. Replace `$HOST` with the server address, e.g. `http://192.168.1.42:8080`. This page is available as raw markdown at `$HOST/help.md`.

| Goal | Request |
|---|---|
| Push text | `curl -X POST $HOST/api/text -H 'Content-Type: application/json' -d '{"content":"hello","device":"my-agent"}'` |
| Push a file or image | `curl -X POST "$HOST/api/upload?device=my-agent" -F file=@./report.pdf` |
| List entries (newest first) | Open a WebSocket to `$HOST/ws`; the first message is `{"type":"init","entries":[...]}` |
| Download a file or image | `curl -OJ $HOST/download/<entry id>` |
| Delete one entry | `curl -X DELETE $HOST/api/entries/<entry id>` |
| List files on disk (history) | `curl $HOST/api/history` returns JSON, newest first, with `filename`, `size`, `device`, `timestamp`, `in_clipboard` |
| Delete a file from disk | `curl -X DELETE $HOST/api/history/<id>` |
| Delete all uploads from disk | `curl -X DELETE "$HOST/api/history?all=true"` |
| Delete a day's uploads | `curl -X DELETE "$HOST/api/history?date=YYYY-MM-DD"` |
| Clear everything | `curl -X DELETE $HOST/api/entries` |

Notes:

- `device` is a free-form label shown on the card (query param `?device=` or form field). If omitted, the client's IP is used. The client IP is always recorded as `source_ip`.
- Text is trimmed; empty text returns `400`.
- Both push endpoints return the created entry as JSON: `{"id", "type": "text"|"image"|"file", "content" or "filename"/"size"/"content_type", "device", "timestamp"}`. Keep the `id` to download or delete it later.
- There is no plain REST "list" endpoint. To read current entries, connect to `/ws` and read the `init` message, for example with Python `websockets` or `websocat $HOST/ws`. Live changes arrive as `{"type":"add","entry":...}`, `{"type":"delete","id":...}` and `{"type":"clear"}`.
- Only the 100 newest entries are kept; older ones (and their files) are evicted.
- There is no authentication. Do not expose the server beyond a trusted network.

---

## Stack

| Layer | Technology |
|---|---|
| Server | Python 3.11+ · FastAPI · Uvicorn |
| Real-time | WebSockets (native FastAPI) |
| Frontend | Vanilla JS + CSS (no framework, no build step) |
| File storage | Local `uploads/` directory (in-memory index, up to 100 entries) |

---

## Notes

- **LAN only** — the server binds to `0.0.0.0:8080` (override with `PORT`) (all interfaces). It is not secured for public internet exposure.
- **In-memory** — clipboard cards are lost when the server restarts. Files in `uploads/` persist on disk, with a `<id>.meta.json` sidecar holding filename, device and time. They stay reachable through **Upload history**. Files uploaded before sidecars existed show as "Unnamed upload" dated by file modification time.
- **Clipboard API** — browsers require a user gesture to read the clipboard. The `paste` event fired by `Ctrl+V` satisfies this requirement on all major browsers. On iOS Safari, clipboard read may require an explicit user permission prompt.
- **Port conflict** — if 8080 is in use, set the `PORT` env var: `PORT=9000 python server.py`.
