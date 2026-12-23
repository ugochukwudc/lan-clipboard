import atexit
import json
import os
import shutil
import signal
import socket
import re
import subprocess
import sys
import uuid
from datetime import datetime
from pathlib import Path

import uvicorn
from fastapi import FastAPI, File, Form, Query, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi import HTTPException
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

app = FastAPI()

UPLOAD_DIR = Path("uploads")
UPLOAD_DIR.mkdir(exist_ok=True)
MAX_ENTRIES = 100
PORT = int(os.environ.get("PORT", "8080"))
BASE_DIR = Path(__file__).resolve().parent

entries: list[dict] = []

UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


def _client_ip(request: Request) -> str:
    return request.client.host if request.client else "Unknown"


def _meta_path(file_id: str) -> Path:
    return UPLOAD_DIR / f"{file_id}.meta.json"


def _remove_files(file_id: str):
    """Delete an upload (and its metadata sidecar) from disk."""
    (UPLOAD_DIR / file_id).unlink(missing_ok=True)
    _meta_path(file_id).unlink(missing_ok=True)


def _sniff_type(path: Path) -> str:
    """Best-effort content type for legacy uploads that have no metadata."""
    with path.open("rb") as f:
        head = f.read(16)
    if head.startswith(b"\x89PNG"):
        return "image/png"
    if head.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if head.startswith(b"GIF8"):
        return "image/gif"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "image/webp"
    if head.startswith(b"%PDF"):
        return "application/pdf"
    return "application/octet-stream"


def _history_record(file_id: str) -> dict | None:
    path = UPLOAD_DIR / file_id
    if not UUID_RE.match(file_id) or not path.is_file():
        return None
    st = path.stat()
    meta = {}
    if _meta_path(file_id).exists():
        try:
            meta = json.loads(_meta_path(file_id).read_text())
        except Exception:
            meta = {}
    ct = meta.get("content_type") or _sniff_type(path)
    return {
        "id": file_id,
        "type": "image" if ct.startswith("image/") else "file",
        "filename": meta.get("filename") or f"Unnamed upload {file_id[:8]}",
        "size": st.st_size,
        "content_type": ct,
        "device": meta.get("device", "Unknown"),
        "source_ip": meta.get("source_ip"),
        "timestamp": meta.get("timestamp") or datetime.fromtimestamp(st.st_mtime).isoformat(),
        "legacy": not meta,
        "in_clipboard": any(e["id"] == file_id for e in entries),
    }


class ConnectionManager:
    def __init__(self):
        self._connections: list[WebSocket] = []

    async def connect(self, ws: WebSocket):
        await ws.accept()
        self._connections.append(ws)

    def disconnect(self, ws: WebSocket):
        self._connections.discard(ws) if hasattr(self._connections, "discard") else None
        if ws in self._connections:
            self._connections.remove(ws)

    async def broadcast(self, msg: dict):
        payload = json.dumps(msg, ensure_ascii=False)
        stale = []
        for ws in list(self._connections):
            try:
                await ws.send_text(payload)
            except Exception:
                stale.append(ws)
        for ws in stale:
            if ws in self._connections:
                self._connections.remove(ws)


manager = ConnectionManager()


@app.middleware("http")
async def no_cache_static(request: Request, call_next):
    response = await call_next(request)
    p = request.url.path
    if not p.startswith(("/api", "/download")):
        response.headers["Cache-Control"] = "no-cache"
    return response


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    await manager.connect(websocket)
    try:
        await websocket.send_text(json.dumps({"type": "init", "entries": entries}))
        while True:
            await websocket.receive_text()  # keep-alive; clients send pings
    except WebSocketDisconnect:
        manager.disconnect(websocket)


@app.post("/api/text")
async def add_text(request: Request):
    body = await request.json()
    content = body.get("content", "").strip()
    if not content:
        return JSONResponse({"error": "empty content"}, status_code=400)
    entry = {
        "id": str(uuid.uuid4()),
        "type": "text",
        "content": content,
        "device": body.get("device") or _client_ip(request),
        "source_ip": _client_ip(request),
        "timestamp": datetime.now().isoformat(),
    }
    _push(entry)
    await manager.broadcast({"type": "add", "entry": entry})
    return entry


@app.post("/api/upload")
async def upload_file(
    request: Request,
    file: UploadFile = File(...),
    device: str | None = Form(None),  # sent by the web UI as a form field
    device_q: str | None = Query(None, alias="device"),  # ?device= for curl/agents
):
    file_id = str(uuid.uuid4())
    data = await file.read()
    (UPLOAD_DIR / file_id).write_bytes(data)

    # Detect if it's an image for inline preview
    ct = file.content_type or "application/octet-stream"
    entry = {
        "id": file_id,
        "type": "image" if ct.startswith("image/") else "file",
        "filename": file.filename,
        "size": len(data),
        "content_type": ct,
        "device": device or device_q or _client_ip(request),
        "source_ip": _client_ip(request),
        "timestamp": datetime.now().isoformat(),
    }
    _meta_path(file_id).write_text(json.dumps(entry))
    _push(entry)
    await manager.broadcast({"type": "add", "entry": entry})
    return entry


@app.get("/api/history")
async def history():
    """All uploads currently on disk, newest first (survives server restarts)."""
    records = [r for p in UPLOAD_DIR.iterdir() if (r := _history_record(p.name))]
    records.sort(key=lambda r: r["timestamp"], reverse=True)
    return records


@app.delete("/api/history/{file_id}")
async def delete_history_item(file_id: str):
    if not UUID_RE.match(file_id):
        raise HTTPException(status_code=400, detail="invalid id")
    _drop_entry(file_id)
    _remove_files(file_id)
    await manager.broadcast({"type": "delete", "id": file_id})
    return {"ok": True}


@app.delete("/api/history")
async def delete_history_bulk(date: str | None = None, all: bool = False):
    """Delete uploads from disk: ?date=YYYY-MM-DD for one day, or ?all=true for everything."""
    if not all and not (date and re.match(r"^\d{4}-\d{2}-\d{2}$", date)):
        raise HTTPException(status_code=400, detail="pass ?date=YYYY-MM-DD or ?all=true")
    deleted = []
    for p in list(UPLOAD_DIR.iterdir()):
        r = _history_record(p.name)
        if r and (all or r["timestamp"].startswith(date)):
            _drop_entry(r["id"])
            _remove_files(r["id"])
            deleted.append(r["id"])
    for fid in deleted:
        await manager.broadcast({"type": "delete", "id": fid})
    return {"ok": True, "deleted": len(deleted)}


def _drop_entry(file_id: str):
    entries[:] = [e for e in entries if e["id"] != file_id]


@app.delete("/api/entries/{entry_id}")
async def delete_entry(entry_id: str):
    global entries
    for e in list(entries):
        if e["id"] == entry_id:
            if e["type"] in ("file", "image"):
                _remove_files(entry_id)
            entries.remove(e)
            break
    await manager.broadcast({"type": "delete", "id": entry_id})
    return {"ok": True}


@app.delete("/api/entries")
async def clear_all():
    global entries
    for e in entries:
        if e["type"] in ("file", "image"):
            _remove_files(e["id"])
    entries.clear()
    await manager.broadcast({"type": "clear"})
    return {"ok": True}


@app.get("/download/{entry_id}")
async def download(entry_id: str):
    for e in entries:
        if e["id"] == entry_id:
            path = UPLOAD_DIR / entry_id
            if not path.exists():
                return JSONResponse({"error": "file missing"}, status_code=404)
            return FileResponse(
                path,
                filename=e.get("filename", entry_id),
                media_type=e.get("content_type", "application/octet-stream"),
            )
    rec = _history_record(entry_id)
    if rec:
        return FileResponse(
            UPLOAD_DIR / entry_id, filename=rec["filename"], media_type=rec["content_type"]
        )
    return JSONResponse({"error": "not found"}, status_code=404)


def _push(entry: dict):
    entries.insert(0, entry)
    # Evict oldest entry if over limit (clean up files too)
    while len(entries) > MAX_ENTRIES:
        old = entries.pop()
        if old["type"] in ("file", "image"):
            _remove_files(old["id"])


@app.get("/help.md")
async def help_markdown():
    """Raw README, so agents can fetch usage instructions: curl http://<host>/help.md"""
    return FileResponse(BASE_DIR / "README.md", media_type="text/markdown; charset=utf-8")


@app.get("/history")
async def history_page():
    return FileResponse(BASE_DIR / "static" / "history.html")


@app.get("/help")
async def help_page():
    return FileResponse(BASE_DIR / "static" / "help.html")


app.mount("/", StaticFiles(directory="static", html=True), name="static")


MDNS_NAME = os.environ.get("MDNS_NAME", "lanclipboard")


def _lan_ip() -> str:
    """LAN IP of the interface used for outbound traffic (no packets are sent)."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))
        return s.getsockname()[0]
    except Exception:
        try:
            return socket.gethostbyname(socket.gethostname())
        except Exception:
            return "127.0.0.1"
    finally:
        s.close()


def start_mdns(ip: str, port: int, name: str = MDNS_NAME) -> str | None:
    """Advertise <name>.local on the LAN. Registers cleanup via atexit.

    Prefers the `zeroconf` package if installed, else falls back to `dns-sd`
    (macOS) or `avahi-publish` (Linux). Returns the method used, or None.
    """
    host = f"{name}.local"

    try:
        from zeroconf import ServiceInfo, Zeroconf

        zc = Zeroconf()
        info = ServiceInfo(
            "_http._tcp.local.",
            f"{name}._http._tcp.local.",
            addresses=[socket.inet_aton(ip)],
            port=port,
            server=f"{host}.",
        )
        zc.register_service(info)

        def _cleanup():
            zc.unregister_service(info)
            zc.close()

        atexit.register(_cleanup)
        return "zeroconf"
    except ImportError:
        pass
    except Exception as e:
        print(f"  mDNS: zeroconf registration failed ({e}); trying native tools")

    if sys.platform == "darwin" and shutil.which("dns-sd"):
        cmd = ["dns-sd", "-P", name, "_http._tcp", "local", str(port), host, ip]
        method = "dns-sd"
    elif sys.platform.startswith("linux") and shutil.which("avahi-publish"):
        cmd = ["avahi-publish", "-a", "-R", host, ip]
        method = "avahi-publish"
    else:
        return None

    proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    atexit.register(proc.terminate)
    return method


if __name__ == "__main__":
    lan_ip = _lan_ip()
    mdns_method = start_mdns(lan_ip, PORT)

    print()
    print("  ╔══════════════════════════════════════╗")
    print("  ║        LAN Clipboard  📋              ║")
    print("  ╚══════════════════════════════════════╝")
    print()
    print(f"  Local :  http://127.0.0.1:{PORT}")
    print(f"  LAN   :  http://{lan_ip}:{PORT}")
    if mdns_method:
        print(f"  Name  :  http://{MDNS_NAME}.local:{PORT}   (mDNS via {mdns_method})")
    else:
        print("  Name  :  mDNS not advertised (install `zeroconf`, or dns-sd / avahi-publish)")
    print()
    print(f"  Help  :  http://{lan_ip}:{PORT}/help   (raw: /help.md)")
    print()
    print("  Open either URL on any device on your network.")
    print("  Press Ctrl+C to stop.")
    print()

    # uvicorn re-raises SIGTERM with the original handler after shutdown; make that a
    # normal exit so atexit hooks (mDNS cleanup) still run.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    uvicorn.run(app, host="0.0.0.0", port=PORT, log_level="warning")
