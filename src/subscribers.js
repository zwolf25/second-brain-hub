// Subscribers page. Rows stay in memory until the header Refresh; nothing from them is logged, stored or indexed (record opens are counted, number only).
import { escapeHtml, SUB_PAGE, SUB_HEALTH, SUB_FILTERS, SUB_MODULES, SUB_SORTS, SUB_KIND, subDefaults, subVisible, subRows, subGroups, subCounts, subOptions, subChips, subDay, subShow, subMoney, subMatchedAlias } from "./lib.js";

const $ = (s) => document.querySelector(s);
const CARDS = [["industry", "By industry"], ["segment", "By segment"], ["health", "By health", SUB_HEALTH], ["risk", "By risk level", ["High", "Medium", "Low", "None", "Can't Save", "Not set"]]];
const BADGE = { Churned: "churned", "Churn pending": "pending", "Partial churn": "partial", Downsold: "downsold" };
// given_notice is not shown: every such record is already "Churn pending".
const TAGS = { needs_score: ["Needs score", "downsold"], provider: ["Provider", "downsold"], uc_copy: ["UC copy", "partial"] };

let api, data = null, loading = null, state = subDefaults(), draft = null, query = "", shown = SUB_PAGE, scroll = 0;

const today = () => {
  const d = new Date(), two = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};
const esc = (v) => escapeHtml(subShow(v));

function load() {
  loading ??= api.invoke("list_subscribers")
    .then((d) => { data = d; })
    .catch((e) => { data = null; api.notifyError(`Couldn't load subscribers:\n${e}`); })
    .finally(() => { loading = null; render(); });
  return loading;
}

function badges(r) {
  const churn = r.churn ?? (r.tags?.includes("churned") ? "Churned" : null);
  return (churn ? `<span class="sb-badge b-${BADGE[churn] ?? "churned"}">${escapeHtml(churn)}</span>` : "")
    + (r.tags ?? []).filter((t) => TAGS[t]).map((t) => `<span class="sb-badge b-${TAGS[t][1]}">${TAGS[t][0]}</span>`).join("");
}

// A lifecycle stage of "Given Notice" repeats the churn badge, so it is left out when the badge shows.
const repeats = (r, stage) => !!r.churn && /given notice|churn/i.test(stage ?? "");

// The card body shared by accounts and families. `o` overrides values (family totals), the title, the badges and the kind label.
function fields(r, o = {}) {
  const v = { ...r, ...o };
  const nums = [["Health · risk", `${esc(v.health)} · ${esc(v.risk)}`], ["ARR", subMoney(v.arr)], ["Renewal", escapeHtml(subDay(v.renewal))],
    ["Renewal stage", esc(v.rstage)], ["Locations", esc(v.locations)], ["Active users (30d)", esc(v.users)]];
  const kind = o.kind ? `${escapeHtml(o.kind)} · ` : "";
  const via = subMatchedAlias(r, query);
  return `<span class="sb-top"><strong>${escapeHtml(v.name)}</strong>${via ? `<span class="sb-sub">matched via ${escapeHtml(via)}</span>` : ""}${o.badges ?? badges(r)}<span class="sb-sub">${kind}${[v.industry, v.segment, repeats(r, v.stage) ? null : v.stage].filter((x, i) => i < 2 || x).map(esc).join(" · ")}</span></span>
    <span class="sb-sub sb-team">AM: ${esc(v.am)} · CSM: ${esc(v.csm)}</span>
    <span class="sb-nums">${nums.map(([l, x]) => `<span title="${l}: ${x}"><small>${l}</small>${x}</span>`).join("")}</span>`;
}

const row = (r, cls = "", kind = "") => `<button type="button" class="sb-row${cls}" data-sub="${escapeHtml(r.id)}">${fields(r, { kind })}</button>`;

// A family is one card with the same fields as an account (sums for ARR, locations and users; the next renewal; the rest from
// the head). Clicking it shows every member as a full account card. `hits` marks members that matched the search or filters.
function entry(e, narrowed) {
  if (!e.subs.length) return row(e.head);
  const t = e.total, members = e.head ? [e.head, ...e.subs] : e.subs, open = narrowed && e.hits.size > 0;
  const head = fields(e.rep, { name: e.name, arr: t.arr, locations: t.locations, users: t.users, renewal: t.renewal,
    badges: `<span class="sb-badge b-family">Family · ${members.length} accounts</span>` });
  const kids = members.map((r) => row(r, ` sb-kid${narrowed && e.hits.has(r.id) ? " sb-hit" : ""}`, r === e.head ? "Parent account" : SUB_KIND[r.kind] ?? ""));
  return `<details class="sb-fam"${open ? " open" : ""}><summary class="sb-row">${head}
    <span class="sb-more">${members.length} accounts · ${subShow(t.wos)} work orders · ${subMoney(t.invoiced)} invoiced${e.head ? "" : " · the parent has no account record"}</span></summary>
    <div class="sb-kids">${kids.join("")}</div></details>`;
}

// Demo/test: names only, each opens its record page. Internal: full rows, labeled.
function sides(g) {
  const demo = g.demo.length ? `<details class="sb-sec"><summary>Demo and test accounts (${g.demo.length}) · not customers</summary><div class="sb-demo">${g.demo.map((r) => `<button type="button" class="sb-subrow" data-sub="${escapeHtml(r.id)}">${escapeHtml(r.name)}</button>`).join("")}</div></details>` : "";
  const internal = g.internal.length ? `<details class="sb-sec" open><summary>ServiceChannel internal (${g.internal.length}) · not customers</summary>${g.internal.map(row).join("")}</details>` : "";
  return demo + internal;
}

// Customer rows only: demo/test, internal and merged sub-accounts are not counted as accounts.
const customers = (rows) => rows.filter((r) => !["demo_test", "internal", "merged"].includes(r.kind));

function render() {
  // First load: a skeleton. A header Refresh keeps the rows up, faded by the shared refresh indicator (main.js).
  const ready = !!data?.found;
  $("#sub-body").classList.toggle("hidden", !ready);
  $("#sub-unset").classList.toggle("hidden", ready || !!loading);
  $("#sub-loading").classList.toggle("hidden", ready || !loading);
  if (!ready) return;
  const visible = subVisible(data.rows, state);
  const matched = subRows(data.rows, state, query, today()), chips = subChips(state), list = customers(matched);
  const g = subGroups(matched, visible, state.sort, today()), narrowed = !!query.trim() || chips.some(([k]) => k !== "sort" && k !== "churned");
  const total = subGroups(visible, visible).entries.length;
  const latest = data.rows.reduce((m, r) => ((r.updated ?? "") > m ? r.updated : m), "");
  $("#sub-note").innerHTML = `<strong>Internal only.</strong> Latest data: ${escapeHtml(subDay(latest))}.${data.skipped ? ` ${data.skipped} record file(s) could not be read.` : ""}`;
  $("#sub-over").innerHTML = CARDS.map(([key, title, order]) => `<div class="sb-card"><h3>${title}</h3><div class="sb-bars">${(() => {
    const counts = subCounts(list, key, order), max = Math.max(1, ...counts.map((c) => c[1]));
    return counts.map(([v, n]) => `<button type="button" class="sb-bar" data-fk="${key}" data-fv="${escapeHtml(v)}" aria-pressed="${state.f[key] === v}"><span title="${escapeHtml(v)}">${escapeHtml(v)}</span><span><i data-w="${(n / max) * 100}"></i></span><b>${n}</b></button>`).join("") || '<span class="muted">No accounts</span>';
  })()}</div></div>`).join("");
  for (const i of document.querySelectorAll("#sub-over i[data-w]")) i.style.width = `${i.dataset.w}%`;
  $("#sub-fcount").textContent = chips.length;
  $("#sub-fcount").classList.toggle("hidden", !chips.length);
  $("#sub-chips").innerHTML = chips.map(([k, l]) => `<button type="button" class="filter-chip" data-chip="${k}" aria-label="Remove ${escapeHtml(l)}">${escapeHtml(l)} ×</button>`).join("");
  $("#sub-chips").classList.toggle("hidden", !chips.length);
  $("#sub-count").textContent = `${g.entries.length} of ${total} accounts and families${visible === data.rows ? "" : " · churned accounts hidden (Filter to show)"}`;
  $("#sub-list").innerHTML = g.entries.slice(0, shown).map((e) => entry(e, narrowed)).join("")
    || '<div class="sb-empty"><p><strong>No accounts match.</strong></p><p>Clear the search box or remove a filter.</p><button type="button" class="topbar-btn" data-clear="1">Clear search and filters</button></div>';
  $("#sub-more").classList.toggle("hidden", g.entries.length <= shown);
  $("#sub-more").textContent = `Show more (${g.entries.length - shown} left)`;
  $("#sub-side").innerHTML = sides(g);
}

const applyLabel = () => { $("#sub-apply").textContent = `Apply · ${subGroups(subRows(data.rows, draft, query, today()), subVisible(data.rows, draft)).entries.length} results`; };

const modsLabel = () => (draft.f.mods?.length ? draft.f.mods.join(", ") : "All");

function drawerForm() {
  const select = ({ key, label }) => `<label class="filter-field">${label}<select data-k="${key}"><option value="">All</option>${subOptions(data.rows, key).map((o) => `<option${draft.f[key] === o ? " selected" : ""}>${escapeHtml(o)}</option>`).join("")}</select></label>`;
  const bound = (k, l) => `<input type="number" min="0" data-arr="${k}" placeholder="${l}" aria-label="ARR ${l.toLowerCase()}, thousands" value="${escapeHtml(draft[k])}">`;
  $("#sub-fbody").innerHTML = `<label class="filter-field sb-check"><input type="checkbox" data-churned="1"${draft.churned ? " checked" : ""}> Show churned accounts</label>${SUB_FILTERS.map(select).join("")}<div class="filter-field">Add-on modules<details class="sb-multi"><summary>${modsLabel()}</summary><div class="sb-multi-list"><p class="muted">Accounts with all selected enabled (main feature flag on; not purchase or usage)</p>${SUB_MODULES.map((m) => `<label><input type="checkbox" data-mod="${escapeHtml(m)}"${draft.f.mods?.includes(m) ? " checked" : ""}> ${escapeHtml(m)}</label>`).join("")}</div></details></div><div class="filter-field">ARR range ($k)<span class="sb-range">${bound("min", "Min")}${bound("max", "Max")}</span></div>
    <fieldset class="filter-field filter-sort"><legend>Sort</legend>${SUB_SORTS.map(([k, l]) => `<label><input type="radio" name="sub-sort" value="${k}"${draft.sort === k ? " checked" : ""}> ${l}</label>`).join("")}</fieldset>`;
  applyLabel();
}

const isDrawerOpen = () => !$("#sub-drawer").classList.contains("hidden");
function drawer(on) {
  if (on) { draft = structuredClone(state); drawerForm(); }
  $("#sub-drawer").classList.toggle("hidden", !on);
  $("#sub-scrim").classList.toggle("hidden", !on);
  (on ? $("#sub-fclose") : $("#sub-fbtn")).focus();
}

function redraw() { shown = SUB_PAGE; render(); }

export function showSubscribersView() {
  api.showView("subscribers");
  api.toggleMenu(false);
  if (!data?.found) load();
  render();
}

/** Back from a record: the list DOM, filters and sort are untouched; only the scroll position needs restoring. */
export function backToSubscribers() {
  api.showView("subscribers");
  $("#sub-page").scrollTop = scroll;
}

/** Header Refresh. Returns the reload, so the refresh indicator waits for it. */
export function refreshSubscribers(visible) {
  if (!visible) { data = null; return null; }
  return load();
}

export function initSubscribers(deps) {
  api = deps;
  $("#subscribers-view").addEventListener("click", (e) => {
    const t = e.target.closest("button");
    if (!t) return;
    if (t.dataset.sub) { scroll = $("#sub-page").scrollTop; return api.openRecord(t.dataset.sub); }
    if (t.dataset.fk) {
      const { fk, fv } = t.dataset;
      if (state.f[fk] === fv) delete state.f[fk]; else state.f[fk] = fv;
      redraw();
      return [...document.querySelectorAll("#sub-over .sb-bar")].find((b) => b.dataset.fk === fk && b.dataset.fv === fv)?.focus();
    }
    if (t.dataset.chip) {
      const k = t.dataset.chip;
      if (k === "arr") state.min = state.max = ""; else if (k === "sort") state.sort = "name"; else if (k === "churned") state.churned = false; else delete state.f[k];
      return redraw();
    }
    if (t.dataset.clear) { state = subDefaults(); query = ""; $("#sub-q").value = ""; return redraw(); }
    if (t.id === "sub-fbtn") return drawer(true);
    if (t.id === "sub-fclose") return drawer(false);
    if (t.id === "sub-reset") { draft = subDefaults(); return drawerForm(); }
    if (t.id === "sub-apply") { state = draft; drawer(false); return redraw(); }
    if (t.id === "sub-more") { shown += SUB_PAGE; return render(); }
    if (t.id === "sub-settings") return api.openSettings();
  });
  $("#sub-scrim").addEventListener("click", () => drawer(false));
  $("#sub-q").addEventListener("input", (e) => { query = e.target.value; redraw(); });
  $("#sub-fbody").addEventListener("input", (e) => {
    const t = e.target;
    if (t.dataset.churned) draft.churned = t.checked;
    else if (t.dataset.mod) { const on = SUB_MODULES.filter((m) => m === t.dataset.mod ? t.checked : draft.f.mods?.includes(m)); if (on.length) draft.f.mods = on; else delete draft.f.mods; t.closest("details").querySelector("summary").textContent = modsLabel(); }
    else if (t.dataset.k) { if (t.value) draft.f[t.dataset.k] = t.value; else delete draft.f[t.dataset.k]; }
    else if (t.dataset.arr) draft[t.dataset.arr] = t.value;
    else if (t.name === "sub-sort") draft.sort = t.value;
    applyLabel();
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && isDrawerOpen()) drawer(false); });
}
