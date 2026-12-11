import json
import os
import socket
import uuid
from datetime import datetime
from pathlib import Path

import uvicorn
from fastapi import FastAPI, File, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

app = FastAPI()

UPLOAD_DIR = Path("uploads")
UPLOAD_DIR.mkdir(exist_ok=True)
MAX_ENTRIES = 100
PORT = int(os.environ.get("PORT", "8080"))
BASE_DIR = Path(__file__).resolve().parent

entries: list[dict] = []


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
        "device": body.get("device", "Unknown"),
        "timestamp": datetime.now().isoformat(),
    }
    _push(entry)
    await manager.broadcast({"type": "add", "entry": entry})
    return entry


@app.post("/api/upload")
async def upload_file(file: UploadFile = File(...), device: str = "Unknown"):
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
        "device": device,
        "timestamp": datetime.now().isoformat(),
    }
    _push(entry)
    await manager.broadcast({"type": "add", "entry": entry})
    return entry


@app.delete("/api/entries/{entry_id}")
async def delete_entry(entry_id: str):
    global entries
    for e in list(entries):
        if e["id"] == entry_id:
            if e["type"] in ("file", "image"):
                (UPLOAD_DIR / entry_id).unlink(missing_ok=True)
            entries.remove(e)
            break
    await manager.broadcast({"type": "delete", "id": entry_id})
    return {"ok": True}


@app.delete("/api/entries")
async def clear_all():
    global entries
    for e in entries:
        if e["type"] in ("file", "image"):
            (UPLOAD_DIR / e["id"]).unlink(missing_ok=True)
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
    return JSONResponse({"error": "not found"}, status_code=404)


def _push(entry: dict):
    entries.insert(0, entry)
    # Evict oldest entry if over limit (clean up files too)
    while len(entries) > MAX_ENTRIES:
        old = entries.pop()
        if old["type"] in ("file", "image"):
            (UPLOAD_DIR / old["id"]).unlink(missing_ok=True)


@app.get("/help.md")
async def help_markdown():
    """Raw README, so agents can fetch usage instructions: curl http://<host>/help.md"""
    return FileResponse(BASE_DIR / "README.md", media_type="text/markdown; charset=utf-8")


@app.get("/help")
async def help_page():
    return FileResponse(BASE_DIR / "static" / "help.html")


app.mount("/", StaticFiles(directory="static", html=True), name="static")


if __name__ == "__main__":
    hostname = socket.gethostname()
    try:
        lan_ip = socket.gethostbyname(hostname)
    except Exception:
        lan_ip = "127.0.0.1"

    print()
    print("  ╔══════════════════════════════════════╗")
    print("  ║        LAN Clipboard  📋              ║")
    print("  ╚══════════════════════════════════════╝")
    print()
    print(f"  Local :  http://127.0.0.1:{PORT}")
    print(f"  LAN   :  http://{lan_ip}:{PORT}")
    print()
    print(f"  Help  :  http://{lan_ip}:{PORT}/help   (raw: /help.md)")
    print()
    print("  Open either URL on any device on your network.")
    print("  Press Ctrl+C to stop.")
    print()

    uvicorn.run(app, host="0.0.0.0", port=PORT, log_level="warning")
