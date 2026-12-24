(() => {
  // ── Device name ──────────────────────────────────────────────────────────────
  let deviceName = localStorage.getItem("lan-clipboard-device");
  if (!deviceName) {
    const fallback = `Device-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    deviceName = prompt("Enter a name for this device (shown on cards):", fallback) || fallback;
    localStorage.setItem("lan-clipboard-device", deviceName);
  }
  document.getElementById("deviceBadge").textContent = deviceName;

  // ── State ────────────────────────────────────────────────────────────────────
  const cardsEl     = document.getElementById("cards");
  const emptyState  = document.getElementById("emptyState");
  const entryCount  = document.getElementById("entryCount");
  const connDot     = document.querySelector(".dot");
  const connText    = document.getElementById("connText");
  const toast       = document.getElementById("toast");
  let toastTimer    = null;
  let ws            = null;
  let reconnectMs   = 1000;

  // ── WebSocket ─────────────────────────────────────────────────────────────────
  function connect() {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    ws = new WebSocket(`${proto}://${location.host}/ws`);

    ws.onopen = () => {
      setConnected(true);
      reconnectMs = 1000;
      // keep-alive ping every 20s
      setInterval(() => ws.readyState === WebSocket.OPEN && ws.send("ping"), 20_000);
    };

    ws.onclose = () => {
      setConnected(false);
      setTimeout(connect, reconnectMs);
      reconnectMs = Math.min(reconnectMs * 2, 16_000);
    };

    ws.onerror = () => ws.close();

    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      switch (msg.type) {
        case "init":
          cardsEl.innerHTML = "";
          cardsEl.appendChild(emptyState);
          msg.entries.forEach(addCard);
          break;
        case "add":
          addCard(msg.entry);
          break;
        case "delete":
          document.getElementById(`card-${msg.id}`)?.remove();
          syncCount();
          break;
        case "clear":
          cardsEl.innerHTML = "";
          cardsEl.appendChild(emptyState);
          syncCount();
          break;
      }
    };
  }

  function setConnected(ok) {
    connDot.className  = "dot " + (ok ? "connected" : "disconnected");
    connText.textContent = ok ? "Connected" : "Reconnecting…";
  }

  connect();

  // ── Card rendering ────────────────────────────────────────────────────────────
  function addCard(entry) {
    emptyState.remove();

    const card = document.createElement("div");
    card.className = "card";
    card.id = `card-${entry.id}`;

    const badgeHtml = `<span class="type-badge ${entry.type}">${entry.type}</span>`;

    // Body
    const body = document.createElement("div");
    body.className = "card-body";

    if (entry.type === "text") {
      body.innerHTML = `
        <div class="card-text-content">${escHtml(entry.content)}</div>
        <div class="copy-hint">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
          </svg>
          Click to copy
        </div>`;
      body.addEventListener("click", () => copyText(entry.content));

    } else if (entry.type === "image") {
      body.style.padding = "0";
      body.innerHTML = `
        <img class="card-image" src="/download/${entry.id}" alt="${escHtml(entry.filename)}" loading="lazy" />
        <div class="copy-hint" style="border-radius:0">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>
          </svg>
          Click to download
        </div>`;
      body.addEventListener("click", () => downloadFile(entry.id, entry.filename));

    } else {
      // generic file
      body.innerHTML = `
        <div class="card-file">
          <div class="file-icon">${fileIcon()}</div>
          <div class="file-meta">
            <div class="file-name" title="${escHtml(entry.filename)}">${escHtml(entry.filename)}</div>
            <div class="file-size">${formatBytes(entry.size)}</div>
          </div>
        </div>
        <div class="copy-hint">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>
          </svg>
          Click to download
        </div>`;
      body.addEventListener("click", () => downloadFile(entry.id, entry.filename));
    }

    // Footer
    const footer = document.createElement("div");
    footer.className = "card-footer";
    footer.innerHTML = `
      <div class="card-meta">
        ${badgeHtml}
        <span class="card-sep">·</span>
        <span class="card-device">${escHtml(entry.device)}</span>
        <span class="card-sep">·</span>
        <span class="card-time" data-iso="${escHtml(entry.timestamp)}">${timeAgo(entry.timestamp)}</span>
      </div>
      <div class="card-actions">
        ${entry.type === "text" ? `
          <button class="icon-btn" title="Copy text" data-action="copy">
            ${copyIcon()}
          </button>` : `
          <button class="icon-btn" title="Download" data-action="download">
            ${downloadIcon()}
          </button>`}
        <button class="icon-btn delete" title="Delete" data-action="delete">
          ${trashIcon()}
        </button>
      </div>`;

    footer.querySelector("[data-action='copy']")?.addEventListener("click", (e) => {
      e.stopPropagation();
      copyText(entry.content);
    });
    footer.querySelector("[data-action='download']")?.addEventListener("click", (e) => {
      e.stopPropagation();
      downloadFile(entry.id, entry.filename);
    });
    footer.querySelector("[data-action='delete']").addEventListener("click", (e) => {
      e.stopPropagation();
      deleteEntry(entry.id);
    });

    card.appendChild(body);
    card.appendChild(footer);

    // Newest first
    cardsEl.insertBefore(card, cardsEl.firstChild);
    syncCount();
  }

  function syncCount() {
    const n = cardsEl.querySelectorAll(".card").length;
    entryCount.textContent = n === 0 ? "0 entries" : `${n} entr${n === 1 ? "y" : "ies"}`;
    if (n === 0 && !document.getElementById("emptyState")) {
      cardsEl.appendChild(emptyState);
    }
  }

  // ── Clipboard actions ─────────────────────────────────────────────────────────
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      showToast("Copied to clipboard ✓");
    } catch {
      // fallback for browsers that block clipboard outside HTTPS
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.cssText = "position:fixed;opacity:0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
      showToast("Copied to clipboard ✓");
    }
  }

  function downloadFile(id, filename) {
    const a = document.createElement("a");
    a.href = `/download/${id}`;
    a.download = filename;
    a.click();
    showToast(`Downloading ${filename}`);
  }

  async function deleteEntry(id) {
    await fetch(`/api/entries/${id}`, { method: "DELETE" });
    // Server broadcasts the delete — card will be removed via WebSocket message
  }

  document.getElementById("clearAllBtn").addEventListener("click", async () => {
    if (!confirm("Clear all clipboard entries?")) return;
    await fetch("/api/entries", { method: "DELETE" });
  });

  // ── Paste event — push local clipboard to LAN ─────────────────────────────────
  document.addEventListener("paste", async (e) => {
    // Pasting into the compose box just fills it; the user taps Push.
    if (e.target === composeText) return;
    const items = e.clipboardData?.items ?? [];

    // Check for files / images first
    for (const item of items) {
      if (item.kind === "file") {
        const file = item.getAsFile();
        if (file) {
          await uploadFile(file);
          return;
        }
      }
    }

    // Plain text
    const text = e.clipboardData?.getData("text");
    if (text?.trim()) {
      await pushText(text.trim());
    }
  });

  // ── Compose box — for touch devices with no ⌘V / Ctrl+V ───────────────────────
  const composeText = document.getElementById("composeText");
  const pasteBtn = document.getElementById("pasteBtn");

  async function pushCompose() {
    const text = composeText.value.trim();
    if (!text) { composeText.focus(); return; }
    await pushText(text);
    composeText.value = "";
  }
  document.getElementById("pushBtn").addEventListener("click", pushCompose);
  composeText.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); pushCompose(); }
  });

  // Clipboard read API only exists on HTTPS / localhost; on plain-HTTP LAN URLs the
  // textarea (long-press → Paste) is the way in, so only show the button when it works.
  if (window.isSecureContext && navigator.clipboard?.readText) {
    pasteBtn.hidden = false;
    pasteBtn.addEventListener("click", async () => {
      try {
        const text = await navigator.clipboard.readText();
        if (text?.trim()) await pushText(text.trim());
        else showToast("Clipboard is empty");
      } catch {
        composeText.focus();
        showToast("Clipboard blocked — long-press the box and tap Paste");
      }
    });
  }

  async function pushText(text) {
    await fetch("/api/text", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: text, device: deviceName }),
    });
    showToast("Pushed to LAN clipboard ✓");
  }

  async function uploadFile(file) {
    const fd = new FormData();
    fd.append("file", file);
    fd.append("device", deviceName);
    showToast(`Uploading ${file.name}…`);
    await fetch("/api/upload", { method: "POST", body: fd });
    showToast(`Shared ${file.name} ✓`);
  }

  // ── File picker ───────────────────────────────────────────────────────────────
  document.getElementById("filePicker").addEventListener("change", async (e) => {
    for (const file of e.target.files) await uploadFile(file);
    e.target.value = "";
  });

  // ── Drag and drop ─────────────────────────────────────────────────────────────
  const dropZone = document.getElementById("dropZone");
  let dragCounter = 0;

  document.addEventListener("dragenter", (e) => {
    e.preventDefault();
    dragCounter++;
    dropZone.classList.add("dragging");
  });
  document.addEventListener("dragleave", () => {
    dragCounter--;
    if (dragCounter <= 0) { dragCounter = 0; dropZone.classList.remove("dragging"); }
  });
  document.addEventListener("dragover", (e) => e.preventDefault());
  document.addEventListener("drop", async (e) => {
    e.preventDefault();
    dragCounter = 0;
    dropZone.classList.remove("dragging");
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length === 0) {
      const text = e.dataTransfer?.getData("text");
      if (text?.trim()) await pushText(text.trim());
      return;
    }
    for (const file of files) await uploadFile(file);
  });

  // ── Toast ─────────────────────────────────────────────────────────────────────
  function showToast(msg) {
    toast.textContent = msg;
    toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("show"), 2200);
  }

  // ── Helpers ───────────────────────────────────────────────────────────────────
  function escHtml(str = "") {
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function timeAgo(iso) {
    const ms = Date.now() - new Date(iso).getTime();
    const s = Math.floor(ms / 1000);
    if (s < 5)  return "just now";
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
    return `${Math.floor(s / 86400)}d ago`;
  }

  function formatBytes(b) {
    if (b < 1024) return `${b} B`;
    if (b < 1048576) return `${(b / 1024).toFixed(1)} KB`;
    return `${(b / 1048576).toFixed(1)} MB`;
  }

  // Refresh time-ago labels every minute
  setInterval(() => {
    document.querySelectorAll(".card-time[data-iso]").forEach((el) => {
      el.textContent = timeAgo(el.dataset.iso);
    });
  }, 60_000);

  // ── SVG icons ─────────────────────────────────────────────────────────────────
  function copyIcon() {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <rect x="9" y="9" width="13" height="13" rx="2"/>
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
    </svg>`;
  }
  function downloadIcon() {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
      <polyline points="7 10 12 15 17 10"/>
      <line x1="12" y1="15" x2="12" y2="3"/>
    </svg>`;
  }
  function trashIcon() {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <polyline points="3 6 5 6 21 6"/>
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
      <path d="M10 11v6M14 11v6"/>
      <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>
    </svg>`;
  }
  function fileIcon() {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
      <polyline points="14 2 14 8 20 8"/>
    </svg>`;
  }
})();
