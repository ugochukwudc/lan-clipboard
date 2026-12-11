(() => {
  const body = document.getElementById("body");
  const summary = document.getElementById("summary");
  const toast = document.getElementById("toast");
  let toastTimer;

  const esc = (s = "") => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const bytes = (b) => b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1048576).toFixed(1)} MB`;
  const svg = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">${d}</svg>`;
  const trash = svg('<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>');
  const dl = svg('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>');
  const fileSvg = svg('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>');

  function showToast(msg) {
    toast.textContent = msg;
    toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("show"), 2200);
  }

  function dayLabel(day) {
    const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const now = new Date();
    if (day === fmt(now)) return "Today";
    if (day === fmt(new Date(now.getTime() - 86400000))) return "Yesterday";
    return new Date(day + "T00:00:00").toLocaleDateString(undefined, { weekday: "short", year: "numeric", month: "short", day: "numeric" });
  }

  const deleteAll = document.getElementById("deleteAll");
  let count = 0;
  deleteAll.addEventListener("click", async () => {
    if (!confirm(`Permanently delete ALL ${count} uploaded file(s) from disk? This cannot be undone.`)) return;
    await fetch("/api/history?all=true", { method: "DELETE" });
    showToast("Deleted all ✓"); load();
  });

  async function load() {
    try {
      const res = await fetch("/api/history");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      render(await res.json());
    } catch (err) {
      body.textContent = `Could not load history: ${err.message}`;
    }
  }

  function render(items) {
    count = items.length;
    deleteAll.hidden = !count;
    const total = items.reduce((n, i) => n + i.size, 0);
    summary.textContent = items.length ? `${items.length} file${items.length === 1 ? "" : "s"} · ${bytes(total)}` : "";
    if (!items.length) { body.innerHTML = `<p class="history-empty">No uploads on disk.</p>`; return; }

    const groups = new Map();
    for (const it of items) {
      const day = it.timestamp.slice(0, 10);
      if (!groups.has(day)) groups.set(day, []);
      groups.get(day).push(it);
    }
    body.innerHTML = "";
    let first = true;
    for (const [day, list] of groups) {
      const sec = document.createElement("details");
      sec.className = "history-day history";
      sec.open = first; first = false;
      sec.innerHTML = `<summary>
        <span class="history-day-label">${esc(dayLabel(day))}</span>
        <span class="history-day-count">${list.length} file${list.length === 1 ? "" : "s"} · ${bytes(list.reduce((n, i) => n + i.size, 0))}</span>
        <button class="icon-btn delete day-delete" title="Delete all files from this day">${trash}</button>
      </summary>`;
      sec.querySelector(".day-delete").addEventListener("click", async (e) => {
        e.preventDefault(); e.stopPropagation();
        if (!confirm(`Permanently delete ${list.length} file(s) from ${dayLabel(day)} from disk?`)) return;
        await fetch(`/api/history?date=${day}`, { method: "DELETE" });
        showToast("Deleted ✓"); load();
      });
      list.forEach((it) => sec.appendChild(row(it)));
      body.appendChild(sec);
    }
  }

  function row(it) {
    const el = document.createElement("div");
    el.className = "history-row";
    const thumb = it.type === "image"
      ? `<img class="history-thumb" src="/download/${it.id}" alt="" loading="lazy" />`
      : `<div class="history-thumb file-icon">${fileSvg}</div>`;
    const time = new Date(it.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    el.innerHTML = `${thumb}
      <div class="history-info">
        <div class="file-name" title="${esc(it.filename)}">${esc(it.filename)}</div>
        <div class="file-size">${bytes(it.size)} · ${esc(it.device)}${it.source_ip && it.source_ip !== it.device ? ` (${esc(it.source_ip)})` : ""} · ${time}${it.in_clipboard ? " · on clipboard" : ""}</div>
      </div>
      <div class="card-actions">
        <a class="icon-btn" title="Download" href="/download/${it.id}" download="${esc(it.filename)}">${dl}</a>
        <button class="icon-btn delete" title="Delete from disk">${trash}</button>
      </div>`;
    el.querySelector("button.delete").addEventListener("click", async () => {
      if (!confirm(`Permanently delete "${it.filename}" from disk?`)) return;
      await fetch(`/api/history/${it.id}`, { method: "DELETE" });
      load();
    });
    return el;
  }

  load();
})();
