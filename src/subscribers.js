// Subscribers page. Rows stay in memory until the header Refresh; nothing from them is logged, stored or indexed (record opens are counted, number only).
import { escapeHtml, SUB_PAGE, SUB_HEALTH, SUB_FILTERS, SUB_SORTS, subDefaults, subRows, subCounts, subOptions, subChips, subDay, subShow, subMoney } from "./lib.js";

const $ = (s) => document.querySelector(s);
const CARDS = [["industry", "By industry"], ["segment", "By segment"], ["health", "By health", SUB_HEALTH], ["risk", "By risk level", ["High", "Medium", "Low", "None", "Can't Save", "Not set"]]];
const BADGE = { Churned: "churned", "Churn pending": "pending", "Partial churn": "partial", Downsold: "downsold" };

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

function row(r) {
  const nums = [["Health · risk", `${esc(r.health)} · ${esc(r.risk)}`], ["ARR", subMoney(r.arr)], ["Renewal", escapeHtml(subDay(r.renewal))],
    ["Renewal stage", esc(r.rstage)], ["Locations", esc(r.locations)], ["Active users (30 days)", esc(r.users)]];
  return `<button type="button" class="sb-row" data-sub="${escapeHtml(r.id)}">
    <span class="sb-top"><strong>${escapeHtml(r.name)}</strong>${r.churn ? `<span class="sb-badge b-${BADGE[r.churn] ?? "churned"}">${escapeHtml(r.churn)}</span>` : ""}<span class="sb-sub">${[r.industry, r.segment, r.stage].map(esc).join(" · ")}</span></span>
    <span class="sb-sub sb-team">AM: ${esc(r.am)} · CSM: ${esc(r.csm)}</span>
    <span class="sb-nums">${nums.map(([l, v]) => `<span><small>${l}</small>${v}</span>`).join("")}</span></button>`;
}

function render() {
  const ready = !!data?.found;
  $("#sub-body").classList.toggle("hidden", !ready);
  $("#sub-unset").classList.toggle("hidden", ready || !!loading);
  $("#sub-loading").classList.toggle("hidden", ready || !loading);
  if (!ready) return;
  const list = subRows(data.rows, state, query, today()), chips = subChips(state);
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
  $("#sub-count").textContent = `${list.length} of ${data.rows.length} accounts`;
  $("#sub-list").innerHTML = list.slice(0, shown).map(row).join("")
    || '<div class="sb-empty"><p><strong>No accounts match.</strong></p><p>Clear the search box or remove a filter.</p><button type="button" class="topbar-btn" data-clear="1">Clear search and filters</button></div>';
  $("#sub-more").classList.toggle("hidden", list.length <= shown);
  $("#sub-more").textContent = `Show more (${list.length - shown} left)`;
}

const applyLabel = () => { $("#sub-apply").textContent = `Apply · ${subRows(data.rows, draft, query, today()).length} results`; };

function drawerForm() {
  const select = ({ key, label }) => `<label class="filter-field">${label}<select data-k="${key}"><option value="">All</option>${subOptions(data.rows, key).map((o) => `<option${draft.f[key] === o ? " selected" : ""}>${escapeHtml(o)}</option>`).join("")}</select></label>`;
  const bound = (k, l) => `<input type="number" min="0" data-arr="${k}" placeholder="${l}" aria-label="ARR ${l.toLowerCase()}, thousands" value="${escapeHtml(draft[k])}">`;
  $("#sub-fbody").innerHTML = `${SUB_FILTERS.map(select).join("")}<div class="filter-field">ARR range ($k)<span class="sb-range">${bound("min", "Min")}${bound("max", "Max")}</span></div>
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

/** Header Refresh. */
export function refreshSubscribers(visible) {
  if (!visible) { data = null; return; }
  load();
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
      if (k === "arr") state.min = state.max = ""; else if (k === "sort") state.sort = "name"; else delete state.f[k];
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
    if (t.dataset.k) { if (t.value) draft.f[t.dataset.k] = t.value; else delete draft.f[t.dataset.k]; }
    else if (t.dataset.arr) draft[t.dataset.arr] = t.value;
    else if (t.name === "sub-sort") draft.sort = t.value;
    applyLabel();
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && isDrawerOpen()) drawer(false); });
}
