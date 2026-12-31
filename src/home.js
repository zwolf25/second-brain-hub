// Home page: "Search everything". Each source reuses the data and the open path of its own page, so usage counters
// (hub_searches, hub_wikis_opened, hub_subscribers_opened, hub_intel_opened, hub_transcripts_opened) stay where they are.
// Nothing here logs or stores a query or a result.
import { doctorReport, refreshDoctor, showDoctorView } from "./doctor.js";
import { onedriveAttention, snoozeOneDrive, showOneDriveView } from "./onedrive.js";
import { doctorSummary, homeAttention, homeHealth, releasesFor, recentSkills, escapeHtml, formatUpdated, homeRank, HOME_ORDER, HOME_CAP, planSearch, subRows, subDefaults, subDay, todoVisible, todoStatusLabel, todoHome, todoFired, nextReminderMs } from "./lib.js";

const $ = (s) => document.querySelector(s);
const LABEL = { wikis: "Wikis", skills: "Skills", todos: "Todos", transcripts: "Transcripts", subscribers: "Subscribers", intel: "Market Intel" };
const FRESH = 5 * 60 * 1000; // loaded data is reused for 5 minutes, like the pages that keep rows until Refresh

let api, seq = 0, timer = null, ss = null, lastQ = "", cache = {};

const today = () => {
  const d = new Date(), two = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};
const load = (key, fn) => {
  const c = cache[key];
  if (c && Date.now() - c.at < FRESH) return c.p;
  const p = fn();
  cache[key] = { at: Date.now(), p };
  p.catch(() => delete cache[key]);
  return p;
};

// A source resolves to { rows: [{ title, show?, meta, open }], total } or null when this user has not set it up.
const SOURCES = {
  wikis: async (q) => {
    const res = await api.invoke("search_vault", { query: q, family: null });
    return { total: res.length, rows: res.map((r) => ({ title: r.title, meta: [r.section && `› ${r.section}`, formatUpdated(r.updated)].filter(Boolean).join(" · "), open: () => api.openWiki(r) })) };
  },
  skills: async (q) => {
    const hits = await api.skillMatches(q);
    return { total: hits.length, rows: hits.map((s) => ({ title: s.name, show: `/${s.name}`, meta: s.plugin, open: () => api.openSkill(s.name) })) };
  },
  todos: async (q) => {
    const tasks = await api.invoke("todos_list").catch(() => null);
    if (!tasks) return null;
    const hits = todoVisible(tasks, "open", q);
    return { total: hits.length, rows: hits.map((t) => ({ title: t.title, meta: todoStatusLabel(t.status), open: () => api.openTodos(q) })) };
  },
  transcripts: async (q) => {
    if (!(await api.invoke("get_config")).transcripts_path) return null;
    const rows = await load("transcripts", () => api.invoke("get_transcripts"));
    const lq = q.toLowerCase();
    // The same match as the Transcripts page, with its default view: no duplicates, no hidden ones.
    const hits = rows.filter((r) => !r.duplicate_of && !r.hidden && [r.title, r.date, r.category, r.header?.summary, ...(r.header?.actions ?? [])].some((t) => t?.toLowerCase().includes(lq)));
    return { total: hits.length, rows: hits.map((r) => ({ title: r.title, meta: [formatUpdated(r.date), r.category].filter(Boolean).join(" · "), open: () => api.openTranscript(r) })) };
  },
  subscribers: async (q) => {
    const d = await load("subscribers", () => api.invoke("list_subscribers"));
    if (!d?.found || !d.rows.length) return null;
    const hits = subRows(d.rows, subDefaults(), q, today());
    return { total: hits.length, rows: hits.map((r) => ({ title: r.name, meta: [`ID ${r.id}`, r.locations != null && `${r.locations.toLocaleString()} locations`].filter(Boolean).join(" · "), open: () => api.openRecord(r.id) })) };
  },
  intel: async (q) => {
    const d = await load("intel", () => api.pipeline());
    if (!d?.outputs?.length) return null;
    const hits = planSearch(d.outputs, q, "pmd", d.assignments).filter((o) => d.paths?.[o.name]);
    return { total: hits.length, rows: hits.map((o) => ({ title: o.name, meta: o.stale ? "stale" : "", open: () => api.openIntel(d.paths[o.name]) })) };
  },
};

const input = () => $("#home-search");
const box = () => $("#home-results");

function clearAll() {
  seq++;
  clearTimeout(timer);
  ss = null;
  box().innerHTML = "";
  box().classList.add("hidden");
  $("#home-body").classList.remove("hidden");
}

function run(q) {
  const mine = ++seq;
  lastQ = q;
  ss = { q, groups: {}, frozen: null, sel: -1 };
  api.countSearch(q);
  for (const key of HOME_ORDER) ss.groups[key] = { state: "pending", rows: [], total: 0 };
  paint();
  for (const key of HOME_ORDER) {
    SOURCES[key](q)
      .then((res) => { if (mine === seq) ss.groups[key] = res ? { state: "done", ...res } : { state: "off", rows: [], total: 0 }; })
      .catch(() => { if (mine === seq) ss.groups[key] = { state: "off", rows: [], total: 0 }; }) // a source that fails drops out of "Searched" instead of blanking Home
      .finally(() => { if (mine === seq) paint(); });
  }
}

// What is on screen, in order: [{ key, i, row }]. Selection indexes into this.
const flat = () => (ss?.ranked ?? []).flatMap((g) => g.rows.slice(0, HOME_CAP).map((row, i) => ({ key: g.key, i, row })));

function paint() {
  if (!ss) return;
  const groups = HOME_ORDER.map((key) => ({ key, rows: ss.groups[key].rows, total: ss.groups[key].total }));
  ss.ranked = homeRank(groups, ss.q, ss.frozen);
  const pending = HOME_ORDER.filter((k) => ss.groups[k].state === "pending");
  const searched = HOME_ORDER.filter((k) => ss.groups[k].state === "done");
  const grp = (g) => `<section class="home-grp" data-g="${g.key}">
    <div class="home-gh"><span class="home-gl">${LABEL[g.key]}</span>${g.best ? '<span class="od-pill od-pill-green">Best match</span>' : ""}<button type="button" class="linklike" data-all="${g.key}">See all${g.total > HOME_CAP ? ` (${g.total})` : ""} →</button></div>
    ${g.rows.slice(0, HOME_CAP).map((r, i) => `<div class="home-row" role="option" data-g="${g.key}" data-i="${i}"><span class="home-t">${escapeHtml(r.show ?? r.title)}</span><span class="home-m">${escapeHtml(r.meta)}</span><button type="button" class="topbar-btn" data-open>Open</button></div>`).join("")}
  </section>`;
  const skel = pending.length ? `<div class="sb-skel" aria-hidden="true"><i class="sb-skel-row"></i></div>` : "";
  const none = !pending.length && !ss.ranked.length
    ? `<div class="home-none"><b>No results for “${escapeHtml(ss.q)}”</b><p class="muted">Try fewer or different words. Typos are fine.</p>
        <div class="od-acts"><button type="button" class="topbar-btn" data-all="wikis">Search wikis</button><button type="button" class="topbar-btn" data-clear>Clear</button><button type="button" class="topbar-btn" data-all="skills">Open Skills</button></div></div>`
    : "";
  box().innerHTML = `<div role="listbox" aria-label="Search results">${ss.ranked.map(grp).join("")}${skel}${none}</div>
    <div class="home-foot"><span><kbd>↑↓</kbd> move · <kbd>Enter</kbd> open · <kbd>Esc</kbd> clear</span><span>${pending.length ? "Searching…" : `Searched: ${searched.map((k) => LABEL[k]).join(", ")}.`}</span></div>`;
  box().classList.remove("hidden");
  $("#home-body").classList.add("hidden");
  mark();
}

function mark() {
  const items = flat();
  for (const el of box().querySelectorAll(".home-row")) {
    const at = items.findIndex((x) => x.key === el.dataset.g && x.i === +el.dataset.i);
    el.classList.toggle("sel", at === ss.sel);
    el.setAttribute("aria-selected", at === ss.sel);
    if (at === ss.sel) el.scrollIntoView({ block: "nearest" });
  }
}

function openItem(it) {
  it?.row.open();
}

// Start here: what needs the user first. Every button calls the handler the old banner or page already had.
let remTimer = null;
let firedCount = 0; // gone-off todo reminders, set by renderWork
const ACT = { reminders: () => api.seeAll("todos", ""), onedrive: () => showOneDriveView(), update: () => api.installUpdate(), doctor: () => showDoctorView(), inbox: () => api.launch("/inbox-review"), raw: () => api.launch("/wiki-builder") };
function renderStart() {
  const items = homeAttention({ onedrive: onedriveAttention(), update: api.pendingUpdate(), doctor: doctorSummary(doctorReport()), reminders: firedCount, ...api.counts() });
  $("#home-start").innerHTML = items.length
    ? items.map((a) => `<div class="od-card od-${a.sev} home-att"><span class="home-att-t">${escapeHtml(a.text)}</span><span class="home-att-b"><button class="topbar-btn${a.id === "update" ? " update-now" : ""}" data-att="${a.id}">${a.btn}</button>${a.later ? '<button class="topbar-btn" data-later title="Hide this for a day">Later</button>' : ""}</span></div>`).join("")
    : '<div class="od-card od-green home-att"><span class="home-att-t">You are all caught up.</span></div>';
}

// Releases come from the bundled src/releases.json (release_prep.py appends each release). A missing file just hides the card.
let rels = null;
async function releases() {
  if (rels) return rels;
  try {
    rels = releasesFor(await (await fetch("./releases.json")).json(), await api.getVersion());
  } catch { rels = []; }
  return rels;
}
const relBody = (r) => `<h3>Version ${escapeHtml(r.version)}</h3><p class="muted">${escapeHtml(subDay(r.date))}</p><p>${escapeHtml(r.notes)}</p>`;
async function renderRelease() {
  const rows = await releases();
  const pend = api.pendingUpdate();
  // A pending update leads: its notes (from the updater) and the Update & Restart button, then the installed version below.
  const lead = pend ? `<div class="od-card od-green"><h3>Version ${escapeHtml(pend.version)} is available</h3>${pend.body ? `<p>${escapeHtml(pend.body)}</p>` : ""}<button type="button" class="topbar-btn update-now" data-whatsnew-update>Update &amp; Restart</button></div>` : "";
  $("#home-release").innerHTML = lead + (rows.length
    ? `<div class="od-card od-blue">${pend ? '<p class="muted">Your version</p>' : ""}${relBody(rows[0])}<button class="linklike" id="home-past">See past releases</button></div>`
    : '<p class="muted">Release notes are not available.</p>');
}
async function showReleases() {
  const rows = await releases();
  $("#releases-list").innerHTML = rows.map((r) => `<div class="od-card od-blue">${relBody(r)}</div>`).join("") || '<p class="muted">Release notes are not available.</p>';
  api.showReleases();
}

// Shared markup for the Recently updated wikis, New skills and Your work cards (all values escaped here; `btn` is a constant button).
const feedRow = (title, meta, attrs = "", btn = "") => `<div class="home-row" ${attrs}><span class="home-t">${escapeHtml(title)}</span><span class="home-m">${escapeHtml(meta)}</span>${btn}</div>`;
const feedBtn = (attr, text) => `<button type="button" class="topbar-btn" ${attr}>${text}</button>`;
const feedGrp = (label, allText, allKey, rows) => `<section class="home-grp"><div class="home-gh"><span class="home-gl">${escapeHtml(label)}</span><button type="button" class="linklike" data-all="${allKey}">${escapeHtml(allText)} →</button></div>${rows.join("")}</section>`;

// Recently updated wikis: the same command and open path as the Wikis page's empty state (counts hub_wikis_opened on open).
let recentWikis = [];
async function renderWikis() {
  const el = $("#home-wikis");
  try {
    recentWikis = (await api.invoke("recent_wikis", { since: null, family: null, limit: 5 })).items;
  } catch { recentWikis = []; }
  el.innerHTML = recentWikis.length
    ? feedGrp("Recently updated wikis", "Search all", "wikis", recentWikis.map((r, i) => feedRow(r.title, formatUpdated(r.updated), `data-i="${i}"`, feedBtn("data-open", "Open"))))
    : "";
}

// New skills: newest by catalog `added` date. Run is the Skills page's Run (launchClaudeCommand) and shows only when the pack is on.
let newSkills = [];
async function renderSkills() {
  const el = $("#home-skills");
  try {
    newSkills = recentSkills(await api.invoke("get_packs"));
  } catch { newSkills = []; }
  el.innerHTML = newSkills.length
    ? feedGrp("New skills", "All skills", "skills", newSkills.map(({ pack: p, skill: x }, i) => feedRow(x.name, `${p.label} · ${formatUpdated(x.added)}`, `data-i="${i}"`, p.state === "on" ? feedBtn("data-run", "Run") : "")))
    : "";
}

// Your work: Todos (only when the list can be read) and Transcripts (only with a folder set). Add/done stay on the Todos page, so hub_todos_* is untouched;
// a transcript row opens through openTranscriptRow, which counts hub_transcripts_opened.
let workTranscripts = [];
async function renderWork() {
  const el = $("#home-work");
  const [tasks, rows] = await Promise.all([
    api.invoke("todos_list").catch(() => null),
    api.invoke("get_config").then((c) => (c.transcripts_path ? api.invoke("get_transcripts") : null)).catch(() => null),
  ]);
  const work = tasks ? todoHome(tasks) : null;
  // Repaint when the next reminder fires, so a card appears while Home stays open (a timer runs only while Home is showing).
  clearTimeout(remTimer);
  const wait = tasks ? nextReminderMs(tasks) : null;
  if (wait !== null) remTimer = setTimeout(() => { if (!$("#home-view").classList.contains("hidden")) renderWork(); }, wait + 500);
  if (firedCount !== (work?.fired ?? 0)) { firedCount = work?.fired ?? 0; renderStart(); }
  workTranscripts = (rows ?? []).filter((r) => !r.duplicate_of && !r.hidden).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)).slice(0, 3);
  const todoRows = work?.rows.length
    ? work.rows.map((t) => feedRow(t.title, `${todoFired(t) ? "🔔 " : ""}${todoStatusLabel(t.status)}`, 'data-go="todos"', feedBtn("data-open", "Open")))
    : [feedRow("", "Nothing in progress or new.")];
  const html = (tasks?.length ? feedGrp(`Todos · ${work.count}`, "Open Todos", "todos", todoRows) : "")
    + (workTranscripts.length ? feedGrp("Recent transcripts", "All transcripts", "transcripts", workTranscripts.map((r, i) => feedRow(r.title, [formatUpdated(r.date), r.category].filter(Boolean).join(" · "), `data-i="${i}"`, feedBtn("data-open", "Open")))) : "");
  el.innerHTML = html;
  $("#home-work-h").classList.toggle("hidden", !html);
}

// Setup health: Doctor summary plus wiki-cleanup freshness. Repaints on doctor-changed; the cleanup age is read on each Home show.
let cleanupAge = null;
function renderHealth() {
  const rep = doctorReport();
  const h = homeHealth(rep ? doctorSummary(rep) : null, cleanupAge);
  $("#home-health").innerHTML = `<div class="od-card od-${h.sev} home-att"><div class="home-att-t">${h.lines.map(escapeHtml).join(" ")}</div><div class="home-att-b"><button type="button" class="topbar-btn" data-health>Open Doctor</button></div></div>`;
}
async function loadHealth() {
  cleanupAge = await api.invoke("get_cleanup_age").then((a) => (a === null ? null : { age: a }), () => null);
  renderHealth();
}

export function showHome(restore = false) {
  renderStart();
  loadHealth();
  renderWork();
  renderWikis();
  renderSkills();
  renderRelease();
  if (!doctorReport()) refreshDoctor();
  if (restore && lastQ) {
    input().value = lastQ;
    run(lastQ);
  } else {
    input().value = "";
    clearAll();
  }
  input().focus();
}

// Header Refresh on any page: re-reads the Home sources that Start here and Setup health draw from (reminders, cleanup age, feeds).
export function refreshHome() {
  return Promise.all([renderWork(), loadHealth(), renderWikis(), renderSkills()]);
}

export function initHome(deps) {
  api = deps;
  $("#home-wikis").addEventListener("click", (e) => {
    if (e.target.closest("[data-all]")) return api.seeAll("wikis", "");
    const row = e.target.closest(".home-row");
    if (row) api.openWiki(recentWikis[+row.dataset.i]);
  });
  $("#home-skills").addEventListener("click", (e) => {
    if (e.target.closest("[data-all]")) return api.seeAll("skills", "");
    const row = e.target.closest(".home-row");
    if (!row) return;
    const name = newSkills[+row.dataset.i].skill.name;
    if (e.target.closest("[data-run]")) api.launch(`/${name}`);
    else api.openSkill(name);
  });
  $("#home-suggest").addEventListener("click", (e) => { if (e.target.closest("[data-suggest]")) api.launch("/second-brain-skills:submit-suggestion I started from the Second Brain Hub Home page, so this chat has no history. Ask me what I want to suggest, then draft it for me to review before anything is filed."); });
  $("#home-health").addEventListener("click", (e) => { if (e.target.closest("[data-health]")) showDoctorView(); });
  $("#home-work").addEventListener("click", (e) => {
    const all = e.target.closest("[data-all]");
    if (all) return api.seeAll(all.dataset.all, "");
    const row = e.target.closest(".home-row");
    if (row?.dataset.go) return api.seeAll(row.dataset.go, "");
    if (row?.dataset.i) api.openTranscript(workTranscripts[+row.dataset.i]);
  });
  $("#home-release").addEventListener("click", (e) => { if (e.target.closest("#home-past")) showReleases(); else if (e.target.closest("[data-whatsnew-update]")) api.installUpdate(); });
  const back = $("#releases-back");
  back.addEventListener("click", () => api.showHome());
  back.addEventListener("keydown", (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), api.showHome()));
  for (const ev of ["onedrive-changed", "doctor-changed", "update-changed", "counts-changed"]) document.addEventListener(ev, () => { renderStart(); renderHealth(); if (ev === "update-changed") renderRelease(); });
  $("#home-start").addEventListener("click", (e) => {
    if (e.target.closest("[data-later]")) return snoozeOneDrive();
    const id = e.target.closest("[data-att]")?.dataset.att;
    if (id) ACT[id]();
  });
  input().addEventListener("input", () => {
    clearTimeout(timer);
    const q = input().value.trim();
    if (q.length < 2) return clearAll();
    // Re-ranking waits for a typing pause: results never jump while a word is still being typed.
    $("#home-body").classList.add("hidden");
    if (!ss) { box().innerHTML = '<div class="sb-skel" aria-hidden="true"><i class="sb-skel-row"></i></div>'; box().classList.remove("hidden"); }
    timer = setTimeout(() => run(q), 250);
  });
  input().addEventListener("keydown", (e) => {
    if (e.key === "Escape") { if (input().value) { e.preventDefault(); input().value = ""; clearAll(); } return; }
    if (!ss?.ranked?.length) return;
    const items = flat();
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      ss.frozen ??= ss.ranked.map((g) => g.key); // from here the order stays put, so the row under the arrow keys does not move
      ss.sel = Math.max(-1, Math.min(items.length - 1, ss.sel + (e.key === "ArrowDown" ? 1 : -1)));
      mark();
    } else if (e.key === "Enter") {
      e.preventDefault();
      openItem(items[Math.max(ss.sel, 0)]); // no row highlighted: the top result
    }
  });
  box().addEventListener("click", (e) => {
    const all = e.target.closest("[data-all]");
    if (all) return api.seeAll(all.dataset.all, ss?.q ?? lastQ);
    if (e.target.closest("[data-clear]")) { input().value = ""; clearAll(); return input().focus(); }
    const row = e.target.closest(".home-row");
    if (row && e.target.closest("[data-open]")) openItem(flat().find((x) => x.key === row.dataset.g && x.i === +row.dataset.i));
  });
  box().addEventListener("dblclick", (e) => {
    const row = e.target.closest(".home-row");
    if (row) openItem(flat().find((x) => x.key === row.dataset.g && x.i === +row.dataset.i));
  });
}
