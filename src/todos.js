// Todos page: a personal list in a local SQLite file (aiwork schema, see src-tauri/src/todos.rs). Nothing here is shared or sent anywhere.
import { escapeHtml, TODO_TABS, TODO_NEXT, TODO_PAGE, todoFired, todoTabs, todoVisible, todoPresets, todoPrompt, todoUndoPatch } from "./lib.js";

const $ = (s) => document.querySelector(s);
let bannerOff = false, conn = null, checking = false, api, tasks = [], info = { shared: false, path: "" }, tab = "open", query = "", sel = null, page = 0, menuFor = null, undo = null, editing = null, addRem = null, tick = null;

const count = (field) => api.invoke("audit_count", { field }).catch(() => {}); // counts only, no ids or titles
const get = (id) => tasks.find((t) => t.id === id);
const fmt = (iso) => new Date(iso).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const call = (cmd, args) => api.invoke(cmd, args).catch((e) => { api.notifyError(`Todos: ${e}`); throw e; });

async function load() {
  try { [tasks, info] = await Promise.all([api.invoke("todos_list"), api.invoke("todos_info")]); }
  catch (e) { api.notifyError(`Couldn't load todos:\n${e}`); }
  render();
}

const claudeReady = () => info.shared || !!conn?.ok; // on a shared aiwork DB the skill and MCP are already there

async function check() {
  if (info.shared) return renderSetup();
  checking = true; renderSetup();
  try { conn = await api.invoke("todos_setup_check"); } catch (e) { conn = { ok: false, python: false, connector: false, skill: false, handshake: String(e), command: "" }; }
  checking = false; renderSetup();
}

function renderSetup() {
  const banner = $("#td-banner"), slot = $("#td-setup");
  const ready = claudeReady();
  // Nothing is shown while connected or while the first check runs; only a problem earns a banner.
  banner.innerHTML = !ready && conn && !checking && !bannerOff
    ? `<div class="td-banner">Claude isn't connected to Todos, so “park this in /todos” and /todos rows won't reach this list.<span class="td-sp"></span><button type="button" class="topbar-btn" data-setup="open">Fix</button><button type="button" class="td-icon" data-setup="dismiss" title="Hide for now" aria-label="Hide for now">✕</button></div>` : "";
  if (!conn) { slot.innerHTML = checking ? '<p class="td-hint">Checking connection…</p>' : ""; return; }
  const li = (ok, t) => `<li class="${ok ? "ok" : "bad"}">${ok ? "✓" : "✕"} ${t}</li>`;
  const hs = conn.handshake;
  slot.innerHTML = `<div class="td-setupcard"><h3>${ready ? "Claude is connected to Todos" : "Connect Claude to Todos"}</h3>
    <p>Your list works without this. Connecting lets Claude park work into it and open a todo with /todos.</p>
    <ul>${li(conn.python, conn.python ? "Python 3.10 or newer found" : "No Python 3.10 or newer found (looked in the usual install folders and uv). Install one, e.g. <code>uv python install 3.12</code>, then press Check connection")}${li(conn.connector, "Connector “aiwork” in Claude Code")}
    ${hs === null ? li(false, "Server not installed yet") : li(hs === "", hs === "" ? "Server responds" : `Server check: ${escapeHtml(hs)}`)}
    ${li(conn.skill, "/todos skill installed (Second Brain skills plugin)")}</ul>
    ${conn.conflict ? `<p class="td-warn">Another “aiwork” connector is already set up in Claude Code (${escapeHtml(conn.conflict)}). Setup will not replace it on its own. If it is yours and works, leave it. If it is broken, press Replace to swap in the Hub’s copy.</p>` : ""}
    ${ready ? "" : `<code>${escapeHtml(conn.command)}</code>`}
    <div class="td-foot">${ready ? "" : `${conn.conflict ? '<button type="button" class="topbar-btn" data-setup="replace">Replace it…</button>' : '<button type="button" class="topbar-btn" data-setup="run">Set up for me…</button>'}<button type="button" class="topbar-btn" data-setup="copy">Copy command</button>${conn.python ? "" : '<button type="button" class="topbar-btn" data-setup="python">Have Claude install Python…</button>'}`}<button type="button" class="topbar-btn" data-setup="check">${checking ? "Checking…" : "Check connection"}</button></div>
    <p class="td-hint">After setup, restart Claude Code: the Hub cannot see a running session.${conn.skill ? "" : " Update the Second Brain skills plugin for /todos."}</p></div>`;
}

function setupPage(on) {
  $("#td-setup-page").classList.toggle("hidden", !on);
  $("#td-list-page").classList.toggle("hidden", on);
  if (on) check();
}

// No sudo or admin anywhere: Claude Code cannot type a password or accept a UAC prompt. uv installs in the user's folder; Homebrew
// (Mac) or winget --scope user (Windows) only when already there.
const WIN = /Windows/i.test(navigator.userAgent);
const PYTHON_PROMPT = (WIN
  ? "Install Python 3.12 and the pip package `mcp<2` for me on Windows, without admin rights (you cannot accept a UAC prompt). Prefer `winget install --id Python.Python.3.12 --scope user`; if winget is missing or needs admin, install uv in PowerShell with `irm https://astral.sh/uv/install.ps1 | iex` and run `uv python install 3.12`. "
  : "Install Python 3.12 and the pip package `mcp<2` for me, without sudo (you cannot enter my password). If `brew` is already installed, run `brew install python@3.12`; otherwise install uv with `curl -LsSf https://astral.sh/uv/install.sh | sh` and run `uv python install 3.12`. ")
  + "Then install `mcp<2` into that Python (`<python> -m pip install \"mcp<2\"`, or `uv pip install --python <python> \"mcp<2\"`), and check `<python> -c \"import mcp\"` works. Tell me when done: I will press Check connection in the Second Brain Hub.";

async function setupAction(a) {
  if (a === "open") return setupPage(true);
  if (a === "back") return setupPage(false);
  if (a === "dismiss") { bannerOff = true; return renderSetup(); }
  if (a === "check") return check();
  if (a === "python") return api.openClaude(PYTHON_PROMPT);
  if (a === "copy") return navigator.clipboard.writeText(conn.command).then(() => api.toast("Command copied"), () => api.toast("Could not copy. Select the command and copy it by hand."));
  // Native dialog: window.confirm() in this webview returns a Promise (always truthy), so it never actually asks.
  const replace = a === "replace";
  const msg = replace ? `This removes the existing “aiwork” connector (${conn.conflict}) and runs:\n\n${conn.command}\n\nContinue?` : `This copies the Todos server to the Hub's data folder and runs:\n\n${conn.command}\n\nIf the Python package "mcp" is missing, the Hub first installs it into its own private folder (about 30 MB, needs internet). Your Python is not changed.\n\nContinue?`;
  if (!(await api.confirm(msg, { title: "Set up Claude for Todos", okLabel: replace ? "Replace" : "Set up", cancelLabel: "Cancel" }))) return;
  try { await api.invoke("todos_setup_run", { replace }); api.toast("Connected. Restart Claude Code to load it."); }
  catch (e) { api.notifyError(`Setup failed:\n${e}`); }
  check();
}

function render() {
  const view = $("#todos-view");
  if (view.classList.contains("hidden")) return;
  const tabs = todoTabs(tasks);
  $("#todos-tabs").innerHTML = tabs.map((t) => `<button type="button" class="td-tab${t.key === tab && !query ? " on" : ""}" role="tab" aria-selected="${t.key === tab && !query}" data-tab="${t.key}">${t.label}<span class="td-n">${t.count}</span>${t.bell ? '<span class="td-bell" title="A reminder has gone off">🔔</span>' : ""}</button>`).join("");
  const list = $("#todos-list");
  if (!tasks.length) {
    list.innerHTML = `<div class="td-empty"><strong>Nothing parked yet.</strong> A todo is a parking spot with context, not a checklist.<ul>
      <li><b>Park unfinished work</b>: ask Claude “park this in /todos”.</li><li><b>Remind yourself</b>: click the bell on any row.</li>
      <li><b>Plan now, run later</b>: save a plan on a todo, then run it with <code>/todos &lt;id&gt;</code>.</li></ul></div>`;
    return;
  }
  const rows = todoVisible(tasks, tab, query), pages = Math.max(1, Math.ceil(rows.length / TODO_PAGE));
  if (page >= pages) page = 0;
  if (!rows.length) { list.innerHTML = `<div class="td-empty">${query ? "No matches." : "Nothing here."}</div>`; return; }
  const presets = todoPresets(), canDrag = !query && tab !== "done";
  list.innerHTML = rows.slice(page * TODO_PAGE, (page + 1) * TODO_PAGE).map((t) => {
    const fired = todoFired(t), next = TODO_NEXT[t.status];
    const rem = t.remind_at && t.status !== "done" ? `<div class="td-rem">${fired ? "🔔" : "⏰"} ${escapeHtml(fmt(t.remind_at))}${t.remind_msg ? ` · ${escapeHtml(t.remind_msg)}` : ""}</div>` : "";
    const menu = menuFor === t.id ? `<div class="td-menu">${presets.map((p) => `<button type="button" data-preset="${p.iso}">${p.label}</button>`).join("")}<button type="button" data-act="edit">Pick date and message…</button></div>` : "";
    return `<div class="td-row${fired ? " fired" : ""}${sel === t.id ? " sel" : ""}" data-id="${escapeHtml(t.id)}"${canDrag ? ' draggable="true"' : ""}>
      ${canDrag ? '<span class="td-grip" title="Drag to reorder" aria-hidden="true">⠿</span>' : ""}<span class="td-dot s-${escapeHtml(t.status)}"></span>
      <div class="td-main" data-act="open" tabindex="0"><div class="td-title">${escapeHtml(t.title)} <span class="td-id">${escapeHtml(t.id)}</span></div>${rem}</div>
      ${fired ? '<button type="button" class="topbar-btn" data-act="bell">Snooze</button><button type="button" class="td-icon" data-act="dismiss" title="Dismiss reminder" aria-label="Dismiss reminder">✕</button>'
              : t.status === "done" ? "" : '<button type="button" class="td-icon" data-act="bell" title="Remind me" aria-label="Remind me">🔔+</button>'}
      <button type="button" class="topbar-btn" data-act="next">${next[0]}</button>
      <button type="button" class="td-icon" data-act="edit" title="Edit" aria-label="Edit">✎</button>${menu}</div>`;
  }).join("") + (pages > 1 ? `<div class="td-pager"><button type="button" class="topbar-btn" data-pg="-1" aria-label="Previous page">‹</button> ${page + 1} / ${pages} <button type="button" class="topbar-btn" data-pg="1" aria-label="Next page">›</button></div>` : "");
}

async function patch(t, p, text, withUndo = true) {
  const before = { ...t };
  const row = await call("todos_update", { id: t.id, patch: p });
  Object.assign(t, row);
  if (p.status === "done") count("hub_todos_done");
  undo = withUndo ? { id: t.id, patch: todoUndoPatch(before) } : null;
  api.toast(text, withUndo ? { action: { label: "Undo", run: doUndo } } : {});
  menuFor = null;
  render();
}
async function doUndo() {
  if (!undo) return;
  const { id, patch: p } = undo; undo = null;
  const row = await call("todos_update", { id, patch: p });
  Object.assign(get(id) ?? {}, row);
  render();
}

const move = (t, status) => patch(t, { status }, status === "done" ? "Completed" : `Moved to ${TODO_TABS.find((x) => x[0] === status)[1]}`);

function chips(el, current, set) {
  el.innerHTML = todoPresets().map((p) => `<button type="button" class="td-chip${current() === p.iso ? " on" : ""}" data-iso="${p.iso}">${p.label}</button>`).join("");
  el.onclick = (e) => { const b = e.target.closest("[data-iso]"); if (b) { set(current() === b.dataset.iso ? null : b.dataset.iso); chips(el, current, set); } };
}

function openAdd() {
  $("#td-a-title").value = $("#td-a-note").value = $("#td-a-msg").value = "";
  $("#td-a-status").value = "open"; addRem = null;
  chips($("#td-a-chips"), () => addRem, (v) => { addRem = v; });
  $("#td-add").showModal(); $("#td-a-title").focus();
}
async function doAdd() {
  const title = $("#td-a-title").value.trim();
  if (!title) return $("#td-a-title").focus();
  const status = $("#td-a-status").value;
  const row = await call("todos_create", { title, note: $("#td-a-note").value, status, remindAt: addRem, remindMsg: $("#td-a-msg").value });
  count("hub_todos_added");
  tasks.push(row); tab = status; query = ""; $("#td-q").value = "";
  $("#td-add").close(); api.toast(`Added ${row.id}`); await load();
}

const local = (iso) => { const d = new Date(iso); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
function openEdit(t) {
  editing = t.id;
  $("#td-e-id").textContent = t.id; $("#td-e-status").value = t.status; $("#td-e-title").value = t.title;
  $("#td-e-note").value = t.note ?? ""; $("#td-e-notes").textContent = t.notes > 1 ? `(${t.notes - 1} earlier notes)` : "";
  $("#td-e-rem").value = t.remind_at ? local(t.remind_at) : ""; $("#td-e-msg").value = t.remind_msg ?? "";
  menuFor = null; $("#td-edit").showModal();
}
async function saveEdit() {
  const t = get(editing), p = {}, v = (s) => $(s).value;
  if (v("#td-e-title").trim() && v("#td-e-title").trim() !== t.title) p.title = v("#td-e-title");
  if (v("#td-e-note").trim() !== (t.note ?? "")) p.note = v("#td-e-note");
  if (v("#td-e-msg") !== (t.remind_msg ?? "")) p.remind_msg = v("#td-e-msg");
  // Only a changed time is sent: re-sending an unchanged remind_at would re-arm a reminder that already went off.
  const was = t.remind_at ? local(t.remind_at) : "";
  if (v("#td-e-rem") !== was) p.remind_at = v("#td-e-rem") ? new Date(v("#td-e-rem")).toISOString() : null;
  if (v("#td-e-status") !== t.status) p.status = v("#td-e-status");
  $("#td-edit").close();
  if (Object.keys(p).length) await patch(t, p, "Saved", !!p.status);
}

export const refreshTodos = () => load();

export function showTodosView() {
  api.showView("todos"); api.toggleMenu(false);
  setupPage(false);
  load().then(check);
  clearInterval(tick); tick = setInterval(render, 30000); // gone-off bells follow the clock
}

export function initTodos(deps) {
  api = deps;
  const view = $("#todos-view");
  view.addEventListener("click", async (e) => {
    const t = e.target;
    const su = t.closest("[data-setup]"); if (su) return setupAction(su.dataset.setup);
    if (t.closest("#td-add-btn")) return openAdd();
    if (t.closest("#td-how-btn")) return $("#td-how").showModal();
    const tabBtn = t.closest("[data-tab]"); if (tabBtn) { tab = tabBtn.dataset.tab; query = ""; $("#td-q").value = ""; page = 0; menuFor = null; return render(); }
    const pg = t.closest("[data-pg]"); if (pg) { page += +pg.dataset.pg; return render(); }
    const row = t.closest(".td-row"); if (!row) return;
    const task = get(row.dataset.id); sel = task.id;
    const preset = t.closest("[data-preset]"); if (preset) return patch(task, { remind_at: preset.dataset.preset }, "Reminder set");
    const a = t.closest("[data-act]")?.dataset.act;
    if (a === "next") return move(task, TODO_NEXT[task.status][1]);
    if (a === "edit") return openEdit(task);
    if (a === "bell") { menuFor = menuFor === task.id ? null : task.id; return render(); }
    if (a === "dismiss") return patch(task, { remind_at: null }, "Reminder dismissed", false);
    if (a === "open") return api.openClaude(todoPrompt(task, claudeReady()));
    render();
  });
  // Drag a row onto another to put it in that spot; the page's visible order is then renumbered by `reorder`.
  const list = $("#todos-list");
  let dragId = null;
  const rowOf = (e) => e.target.closest?.(".td-row");
  list.addEventListener("dragstart", (e) => { const r = rowOf(e); if (!r) return; dragId = r.dataset.id; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", dragId); r.classList.add("dragging"); });
  list.addEventListener("dragover", (e) => {
    const r = rowOf(e); if (!dragId || !r) return;
    e.preventDefault();
    list.querySelectorAll(".drop-before, .drop-after").forEach((x) => x.classList.remove("drop-before", "drop-after"));
    if (r.dataset.id !== dragId) r.classList.add(e.clientY < r.getBoundingClientRect().top + r.offsetHeight / 2 ? "drop-before" : "drop-after");
  });
  list.addEventListener("dragend", () => { dragId = null; render(); });
  list.addEventListener("drop", (e) => {
    const r = rowOf(e); if (!dragId || !r || r.dataset.id === dragId) return;
    e.preventDefault();
    const after = e.clientY >= r.getBoundingClientRect().top + r.offsetHeight / 2;
    const ids = [...list.querySelectorAll(".td-row")].map((x) => x.dataset.id).filter((x) => x !== dragId);
    ids.splice(ids.indexOf(r.dataset.id) + (after ? 1 : 0), 0, dragId);
    const id = dragId; dragId = null;
    reorder(id, ids);
  });
  document.addEventListener("click", (e) => { if (menuFor && !e.target.closest(".td-menu, [data-act=bell]")) { menuFor = null; render(); } });
  $("#td-q").addEventListener("input", (e) => { query = e.target.value; page = 0; render(); });
  $("#td-a-ok").addEventListener("click", doAdd);
  $("#td-add").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) doAdd(); });
  $("#td-e-ok").addEventListener("click", saveEdit);
  $("#td-e-clear").addEventListener("click", () => { $("#td-e-rem").value = ""; $("#td-e-msg").value = ""; });
  $("#td-e-del").addEventListener("click", async () => {
    const t = get(editing);
    if (!(await api.confirm(`Delete ${t.id}: ${t.title}? This also removes its notes and cannot be undone.`, { title: "Delete todo", okLabel: "Delete", cancelLabel: "Keep" }))) return;
    await call("todos_delete", { id: t.id }); $("#td-edit").close(); api.toast(`Deleted ${t.id}`); load();
  });
  // Click on the backdrop (outside the box) closes, like the Auto rules modal; the padding also targets the dialog, hence the rect test.
  document.querySelectorAll("#todos-view dialog").forEach((d) => d.addEventListener("click", (e) => {
    const r = d.getBoundingClientRect();
    if (e.target === d && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) d.close();
  }));
  document.querySelectorAll("#todos-view dialog [data-close]").forEach((b) => b.addEventListener("click", () => b.closest("dialog").close()));
  document.addEventListener("keydown", async (e) => {
    if (view.classList.contains("hidden") || !$("#td-setup-page").classList.contains("hidden") || e.metaKey || e.ctrlKey || e.altKey || e.target.matches("input, textarea, select") || document.querySelector("#todos-view dialog[open]")) return;
    const k = e.key.toLowerCase(), ids = [...document.querySelectorAll("#todos-list .td-row")].map((r) => r.dataset.id), i = ids.indexOf(sel);
    if (k === "f") { e.preventDefault(); $("#td-q").focus(); }
    else if (k === "n") { e.preventDefault(); openAdd(); }
    else if (k === "e" && sel) openEdit(get(sel));
    else if (k === "z") doUndo();
    else if (k === "t" && sel) reorder(sel, [sel, ...ids.filter((x) => x !== sel)]);
    else if (k === "b" && sel) reorder(sel, [...ids.filter((x) => x !== sel), sel]);
    else if (k === "arrowdown" || k === "arrowup") {
      e.preventDefault();
      const d = k === "arrowdown" ? 1 : -1;
      if (e.shiftKey && sel && ids[i + d]) { const next = [...ids]; [next[i], next[i + d]] = [next[i + d], next[i]]; reorder(sel, next); }
      else if (!e.shiftKey) { sel = ids[Math.max(0, Math.min(ids.length - 1, i + d))] ?? ids[0]; render(); }
    }
  });
}

// The visible list (one status, not a search) is renumbered 1..n; Done is never ordered.
async function reorder(id, ids) {
  const t = get(id);
  if (query || t.status === "done") return;
  await call("todos_reorder", { id, status: t.status, ids });
  await load();
}
