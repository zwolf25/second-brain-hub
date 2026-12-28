// Pure helpers, split out of main.js so `node --test` (src/lib.test.js) can cover them without a DOM or Tauri.

export const STALE_DAYS = 90;

// Subsequence match: every query char appears in order in the candidate
// text; score = matched span length (lower = tighter match). No library
// needed for ~150 short strings.
export function fuzzyScore(query, text) {
  query = query.toLowerCase();
  text = text.toLowerCase();
  let cursor = 0,
    first = -1,
    last = -1;
  for (const ch of query) {
    const idx = text.indexOf(ch, cursor);
    if (idx === -1) return null;
    if (first === -1) first = idx;
    last = idx;
    cursor = idx + 1;
  }
  return last - first;
}

// Header/banner/settings wording from a Rust onedrive::Status. Null status = not checked yet.
export function onedriveSummary(status) {
  if (!status) return { worst: "ok", pill: "", banner: "", setting: "Checking…" };
  const top = status.issues.find((i) => i.severity === status.worst) ?? status.issues[0];
  const pill = { red: "OneDrive: problem", yellow: "OneDrive: check" }[status.worst] ?? "";
  const info = status.limited ? "Healthy (limited checks on Windows)" : "Healthy";
  return {
    worst: status.worst,
    pill,
    banner: status.worst === "red" && top ? `OneDrive needs attention: ${top.title.toLowerCase()}.` : "",
    setting: status.worst === "ok" ? info : top ? `${status.worst === "red" ? "Problem" : "Check"}: ${top.title}` : info,
  };
}

// Plain text a collaborator can paste to the owner when a fix doesn't work.
export function onedriveDetails(status, version = "", lastRestart = "") {
  if (!status) return "OneDrive status not checked yet.";
  const lines = [`Second Brain Hub ${version} OneDrive details (${status.platform}), ${new Date(status.checked_at * 1000).toISOString()}`];
  for (const c of status.checks) lines.push(`${{ g: "OK", y: "WARN", r: "FAIL", x: "n/a" }[c.state]}: ${c.label}`);
  for (const i of status.issues) lines.push(`[${i.severity}] ${i.code}: ${i.title}`);
  for (const f of status.facts ?? []) lines.push(f);
  if (lastRestart) lines.push(lastRestart);
  return lines.join("\n");
}

// Doctor page header: the "N things to fix" count, the first step to do, and the plain-text copy for the owner. Info findings never count.
export function doctorSummary(report) {
  const todo = (report?.findings ?? []).filter((f) => f.severity !== "info").sort((a, b) => (a.severity === "red" ? 0 : 1) - (b.severity === "red" ? 0 : 1));
  const first = todo[0];
  return { count: todo.length, worst: report?.worst ?? "ok", first: first ? `${first.title}. ${first.steps[0] ?? ""}`.trim() : "" };
}

// Home "Start here" list, most urgent first. Inbox/raw cards repeat the header badges (shared-raw stays header-only).
export function homeAttention({ onedrive, update, doctor, reminders, inbox, raw } = {}) {
  const out = [];
  if (onedrive?.banner && !onedrive.snoozed) out.push({ id: "onedrive", sev: "red", text: onedrive.banner, btn: "See what to do", later: true });
  if (update) out.push({ id: "update", sev: "blue", text: `Second Brain Hub ${update.version} is available. See What's new below for the notes.`, btn: "Update & Restart" });
  if (doctor?.count) out.push({ id: "doctor", sev: doctor.worst === "red" ? "red" : "yellow", text: `${doctor.count} ${doctor.count === 1 ? "thing" : "things"} to fix. Start here: ${doctor.first}`, btn: "Open Doctor" });
  if (reminders > 0) out.push({ id: "reminders", sev: "blue", text: `${reminders} ${reminders === 1 ? "reminder has" : "reminders have"} gone off.`, btn: "Open Todos" });
  if (inbox > 0) out.push({ id: "inbox", sev: "blue", text: `${inbox} ${inbox === 1 ? "item" : "items"} in your inbox.`, btn: "Review inbox" });
  if (raw > 0) out.push({ id: "raw", sev: "blue", text: `${raw} raw ${raw === 1 ? "note" : "notes"} waiting to go into the wikis.`, btn: "Run /wiki-builder" });
  return out;
}

// Home "Setup health" card. summary = doctorSummary() or null while Doctor has not run; cleanupAge = get_cleanup_age:
// null = no raw folder (line hidden), {age: null} = no run recorded, number = days since the last /wiki-cleanup (due at 28+).
export const CLEANUP_DUE_DAYS = 28;
export function homeHealth(summary, cleanupAge) {
  const lines = [];
  let sev = "green";
  if (!summary) { lines.push("Checking your setup…"); sev = "blue"; }
  else if (summary.count) { lines.push(`${summary.count} ${summary.count === 1 ? "thing" : "things"} to fix in Doctor.`); sev = summary.worst === "red" ? "red" : "yellow"; }
  else lines.push("Everything Doctor checks looks healthy.");
  if (cleanupAge !== null && cleanupAge !== undefined) {
    const age = cleanupAge.age;
    if (age == null) { lines.push("No wiki cleanup run is recorded."); if (sev === "green") sev = "yellow"; }
    else {
      lines.push(`Wiki cleanup last ran ${age <= 0 ? "today" : age === 1 ? "1 day ago" : `${age} days ago`}${age >= CLEANUP_DUE_DAYS ? ", so it is due" : ""}.`);
      if (age >= CLEANUP_DUE_DAYS && sev === "green") sev = "yellow";
    }
  }
  return { sev, lines };
}

// Past releases: the installed version and older, newest first (a bundled list can hold a newer entry after a manual downgrade).
const verKey = (v) => String(v).split(".").map(Number);
export function releasesFor(rows, installed) {
  const cmp = (a, b) => { const x = verKey(a), y = verKey(b); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0; };
  return (rows ?? []).filter((r) => cmp(r.version, installed) <= 0).sort((a, b) => cmp(b.version, a.version));
}

export function doctorDetails(report, version = "") {
  if (!report) return "Doctor not run yet.";
  const lines = [`Second Brain Hub ${version} doctor (${report.platform}), ${new Date(report.checked_at * 1000).toISOString()}`];
  for (const c of report.checks) lines.push(`${{ g: "OK", y: "WARN", r: "FAIL" }[c.state]}: ${c.label}`);
  for (const f of report.findings) lines.push(`[${f.severity}] ${f.id}: ${f.title} (${f.detail})`);
  return lines.join("\n");
}

// Escapes the three characters that matter inside element text (same set the old DOM-based version did).
export function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// A date-only frontmatter value is a local day, not UTC midnight.
const parseUpdated = (iso) => new Date(iso.length > 10 ? iso : `${iso}T00:00:00`);

// "Today" / "Yesterday" / "Oct 28" / "Oct 28, 2025" from a frontmatter `updated` value.
export function formatUpdated(iso, now = new Date()) {
  if (!iso) return "";
  const d = parseUpdated(iso);
  if (isNaN(d)) return iso;
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 864e5);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
}

export const isStale = (updated, now = Date.now()) => !!updated && now - parseUpdated(updated).getTime() > STALE_DAYS * 864e5;

// --- F-12 result filter / sort. Results carry `topics` (string[]). ---

// Distinct topics across the results, sorted.
export function topicValues(results) {
  return [...new Set(results.flatMap((r) => r.topics ?? []))].sort((a, b) => a.localeCompare(b));
}

export const filterByTopic = (results, topic) => (topic ? results.filter((r) => (r.topics ?? []).includes(topic)) : results);

// "relevance" keeps the backend order; "newest"/"oldest" sort by `updated` (ISO strings sort lexically), undated pages last either way.
export function sortResults(results, sort) {
  if (sort !== "newest" && sort !== "oldest") return results;
  const dir = sort === "newest" ? -1 : 1;
  return [...results].sort((a, b) => {
    if (!a.updated || !b.updated) return !a.updated - !b.updated; // undated last
    return dir * a.updated.localeCompare(b.updated);
  });
}

// Pipeline page: split the staleness outputs into the three flow-order tabs (stale rows first, most new evidence first).
export function pipelineTabs(outputs = []) {
  const tabs = { wl: [], pmd: [], comp: [] };
  for (const o of outputs) {
    const t = o.name.startsWith("Win/Loss") ? "wl" : o.name.startsWith("PMD") ? "pmd" : "comp";
    tabs[t].push(o);
  }
  for (const k of Object.keys(tabs)) tabs[k].sort((a, b) => Number(b.stale) - Number(a.stale) || b.new_upstream - a.new_upstream || a.name.localeCompare(b.name));
  return tabs;
}

// VoC priority from the deal size in the "$1,234" text: High from 150K, Med from 50K.
export function vocPriority(amount) {
  const n = Number(String(amount).replace(/[^0-9.]/g, "")) || 0;
  return { n, label: n >= 150000 ? "High" : n >= 50000 ? "Med" : "Low" };
}

// Declined rows hide unless that chip is chosen; other chips filter by kind.
export function vocVisible(rows, filter) {
  if (filter === "declined") return rows.filter((r) => r.declined);
  return rows.filter((r) => !r.declined && (filter === "all" || r.kind === filter));
}

// ---- VoC ordering (0.20.0): type first (new-logo loss > churn > new-logo win > expansion > renewal > services), then deal size, then recency
export const VOC_TYPES = { loss: "New-logo loss", churn: "Churn", win: "New-logo win", expansion: "Expansion", renewal: "Renewal", services: "Services" };
const TYPE_RANK = { loss: 100, churn: 80, win: 60, expansion: 40, renewal: 20, services: 5 };
export function vocType(r) {
  if (r.kind === "churn") return "churn";
  const t = r.type || "new_logo";
  if (t === "new_logo") return r.kind === "loss" ? "loss" : "win";
  return t in TYPE_RANK ? t : "expansion";
}
export function vocValue(r) {
  return typeof r.acv === "number" ? r.acv : vocPriority(r.amount).n;
}
export function vocShown(r) {
  return r.amount_flag && typeof r.acv !== "number" ? "value unverified" : vocMoney(vocValue(r));
}
export function vocMoney(n) {
  if (!n) return "no amount";
  return n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${Math.round(n / 1e3)}K` : `$${Math.round(n)}`;
}
export function vocDaysLeft(r, today = Date.now(), windowDays = 90) {
  return Math.max(0, Math.round(windowDays - (today - Date.parse(r.date)) / 864e5));
}
export function vocScore(r, today = Date.now(), windowDays = 90) {
  const v = Math.min(Math.max(vocValue(r), 1000), 1e6);
  const value = ((Math.log10(v) - 3) / 3) * 30;
  const age = (today - Date.parse(r.date)) / 864e5;
  const left = windowDays - (Number.isFinite(age) ? age : 0);
  const recency = left <= 30 ? Math.min(10, ((30 - Math.max(left, 0)) / 30) * 10) : 0;
  return TYPE_RANK[vocType(r)] + value + recency;
}
function vocHay(r) {
  const c = r.contact || {};
  return [r.account, r.opp_name, VOC_TYPES[vocType(r)], r.why, r.reason_text, r.competitor, r.sales_rep, r.csm, c.name, c.title, c.email, r.date, r.amount, vocShown(r), r.claimed_by, r.requested_by, r.status]
    .filter(Boolean).join(" ").toLowerCase();
}
/** One entry per account: best candidate in `best`, the account's other deals in `others`. */
export function vocBuild(rows, { type = "all", query = "", services = false, sort = "priority", mine = "", today = Date.now() } = {}) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const pool = rows.filter((r) => (!mine || r.claimed_by === mine || r.requested_by === mine)
    && (type === "declined" ? r.declined : !r.declined && !/^(done|completed)/i.test(r.status || ""))
    && (services || type === "services" || vocType(r) !== "services")
    && (type === "all" || type === "declined" || (type === "claimed" ? r.claimed_by || r.requested_by : vocType(r) === type)));
  const byAcct = new Map();
  for (const r of pool) {
    const k = r.account.toLowerCase();
    if (!byAcct.has(k)) byAcct.set(k, []);
    byAcct.get(k).push(r);
  }
  const groups = [];
  for (const list of byAcct.values()) {
    list.sort((a, b) => vocScore(b, today) - vocScore(a, today));
    const hay = list.map(vocHay).join(" ");
    if (terms.every((t) => hay.includes(t))) groups.push({ best: list[0], others: list.slice(1), score: vocScore(list[0], today) });
  }
  const parked = (g) => (g.best.claimed_by || g.best.requested_by ? 1 : 0);
  const by = sort === "days" ? (a, b) => vocDaysLeft(a.best, today) - vocDaysLeft(b.best, today) : (a, b) => b.score - a.score;
  return groups.sort((a, b) => parked(a) - parked(b) || by(a, b));
}

// PMD proof backlog (Market Intel > PMDs). `cands` come from pmds/_voc/proof-candidates.json, `marks` from the live pmds/_voc markers.
export const PROOF_LABELS = { 5: "Missing", 4: "Hollow", 3: "Thin", 2: "Uncleared", 1: "Polish" };
export const PROOF_TIERS = [["all", "All tiers"], ["core", "Tier 0-1 (core)"], ["2", "Tier 2"], ["3", "Tier 3"], ["4", "Tier 4 (provider side)"]];
const PROOF_WEIGHT = { 0: 1, 1: 1.5, 2: 1.25, 3: 1, 4: 0.75 };
/** Tag colour class for a gap or PMD score: reuses the Win/Loss tag colours (red worst, amber middle, grey low). */
export const proofTag = (points) => (points >= 4 ? "loss" : points === 3 ? "churn" : "");
export function proofBuild(cands, marks = {}, { query = "", tier = "all", addon = false, mine = "", worst45 = false, dismissed = false, sort = "points" } = {}) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = cands.map((c) => ({ ...c, claimed_by: marks[c.key]?.claimed_by ?? "", requested_by: marks[c.key]?.requested_by ?? "", declined: marks[c.key]?.declined ?? "" }));
  const hay = (c) => [c.module, ...c.gaps.map((g) => g.name), ...[...c.validate, ...c.discover].map((x) => `${x.customer} ${x.csm ?? ""}`)].join(" ").toLowerCase();
  const pool = rows.filter((c) => (dismissed ? true : !c.declined)
    && (tier === "all" || (tier === "core" ? c.tier <= 1 : String(c.tier) === tier))
    && (!addon || c.addon) && (!worst45 || c.worst >= 4)
    && (!mine || c.claimed_by === mine || c.requested_by === mine)
    && terms.every((t) => hay(c).includes(t)));
  const by = sort === "worst" ? (a, b) => b.worst - a.worst || b.total - a.total
    : sort === "weighted" ? (a, b) => b.total * (PROOF_WEIGHT[b.tier] ?? 1) - a.total * (PROOF_WEIGHT[a.tier] ?? 1)
    : (a, b) => b.total - a.total || a.tier - b.tier;
  const parked = (c) => (c.declined ? 2 : c.claimed_by || c.requested_by ? 1 : 0);
  return pool.sort((a, b) => parked(a) - parked(b) || by(a, b) || a.key.localeCompare(b.key));
}
/** "Missing: A; B +1 more · 2 other gaps": names of the worst gaps, then a count of the rest. */
export function proofGapLine(c) {
  const top = c.gaps.filter((g) => g.points === c.worst).map((g) => g.name || "No active customer story for the module");
  const rest = c.gaps.length - top.length;
  return `${PROOF_LABELS[c.worst] ?? ""}: ${top.slice(0, 2).join("; ")}${top.length > 2 ? ` +${top.length - 2} more` : ""}${rest ? ` · ${rest} other gap${rest > 1 ? "s" : ""}` : ""}`;
}

/** Plain-language text for an updater failure; the raw error stays in the console. */
export function updateErrorText(e) {
  const m = String(e?.message ?? e);
  if (/fallback platforms|platforms.*object/i.test(m)) return "A new version is still being built for your computer. Wait a few minutes and try again.";
  if (/error sending request|dns|timed out|timeout|network|connect|could not fetch|failed to fetch/i.test(m)) return "Couldn't reach the update server. Check your internet or VPN, then try again.";
  if (/signature/i.test(m)) return "The update didn't pass its security check, so it wasn't installed. Tell the owner.";
  return `Something went wrong while checking. Try again in a few minutes; if it keeps happening, tell the owner.\n(${m.slice(0, 160)})`;
}

// ⌘/Ctrl + key -> page. The `<kbd>` hints in index.html must list exactly these keys, numbered in menu order (lib.test.js checks it).
export const NAV_KEYS = { 1: "home", 2: "search", 3: "skills", 4: "subscribers", 5: "transcripts", 6: "pipeline", 7: "todos", 8: "doctor", ",": "settings" };

// Number on the Market Intel menu row: items waiting in queues plus stale outputs.
// Market Intel status line. `note` is the last manual Refresh: "checking", "failed", "owner" (not this machine) or "".
// "generated" is not the time of the last check (the scheduled job skips rewrites when only the time changed).
export function pipelineStatusLine(generated, note, now = Date.now()) {
  const at = `${generated.slice(0, 16).replace("T", " ")} UTC`;
  const old = (now - Date.parse(generated)) / 36e5 > 48 ? " (older than 48 hours, owner may need to check)" : "";
  const lead = { checking: "Checking... ", failed: "Recheck failed, showing earlier results. ", owner: "Status is calculated on the owner's machine. " }[note] ?? "";
  return `${lead}Generated ${at}${old}`;
}

// Row title: the PMDs tab already says these are PMDs.
export const outputLabel = (name) => String(name).replace(/^PMD:\s*/, "");

// Update shows for any item with new records; stale ones keep it even at 0 (no update date).
export const showUpdate = (o) => Boolean(o.stale || o.new_upstream > 0);

// A bare skill name does not tell Claude to work a queue, so each Process button says which one.
const QUEUE_ASKS = {
  Gong: "Process the Gong queue (~/Projects/crawl4ai/gong_queue.json).",
  SFDC: "Process the CRM opportunity queue, queue C (~/Projects/crawl4ai/sfdc_winloss_queue.json).",
  Churn: "Process the churn queue (~/Projects/crawl4ai/churn_queue.json).",
  "Competitor watch": "Work through the competitor watch queue (~/Projects/crawl4ai/competitor_watch_queue.json). Each entry names a competitor and a captured page in raw_path. Group the entries by competitor, show me the list, and ask which to research first.",
  "Competitor queue": "Work through the open items in competitors/_queue/ following queue-triage.md. Open items have no .done.md marker. Group them by competitor, include unknown/ items and open _proposals/, show me the list, and ask which to run first.",
};
export const queuePrompt = (q) => [`/${q.skill}`, QUEUE_ASKS[q.name]].filter(Boolean).join(" ");

export function pipelineBadgeCount(status) {
  if (!status) return 0;
  return (status.queues ?? []).reduce((n, q) => n + (q.pending || 0), 0) + (status.outputs ?? []).filter((o) => o.stale).length
    + compActionCount(status.competitors_added, status.competitors_watch);
}

// ---- Market Intel Competitive tab (0.21.3). Sections: Landscape map (global, then EMEA), Primary, Other (added mixed in), Watching.
// The vault's intel-staleness.json supplies competitors_added / competitors_watch; both default to empty.
export const compName = (outputName) => String(outputName).replace(/^Battlecard:\s*/, "");

// Display only: vault folders and prompts keep their own spelling.
export const showName = (name) => String(name).replace(/\becotrak\b/gi, "EcoTrak");

// Profiles are keyed by display name; `folder` names the competitor folder when its spelling differs (Fexa -> fexa).
export function profileFor(profiles = {}, outputName) {
  const folder = compName(outputName).toLowerCase();
  const hit = Object.entries(profiles).find(([k, p]) => !k.startsWith("_") && p && (p.folder ?? k).toLowerCase() === folder);
  return hit ? { name: hit[0], ...hit[1] } : null;
}

// "Verticals: ... · Geo: ..." under a tracked competitor; "not stated" where the profile has no value. Empty when there is no profile.
export function competitorLine(profile) {
  if (!profile) return "";
  const list = (xs) => (xs?.length ? xs.join(", ") : "not stated");
  return `Verticals: ${list(profile.verticals)} · Geo: ${list(profile.geos)}`;
}

// Watch proposals that meet the add criterion (queue-triage.md) are the only ones that need action on the tab and in the badge.
export const watchReady = (w) => Boolean(w?.meets_add_criterion);

// Actions on the Competitive tab: added-but-not-researched plus watch items ready to promote.
export function compActionCount(added = [], watch = []) {
  return added.length + watch.filter(watchReady).length;
}

// Tab number = stale competitor outputs (map included) + the same action items.
export function compTabCount(outputs = [], added = [], watch = []) {
  return outputs.filter((o) => o.stale).length + compActionCount(added, watch);
}

// Split the competitor outputs (already stale-first from pipelineTabs) into the tab's sections.
// Added competitors sit in Other, after the stale rows and before the current ones.
export function compSections(outputs = [], { profiles = {}, added = [], watch = [] } = {}) {
  const items = outputs.map((o) => ({ o, profile: profileFor(profiles, o.name) }));
  const map = items.filter((x) => x.o.name.startsWith("Landscape map"));
  const cards = items.filter((x) => !x.o.name.startsWith("Landscape map"));
  const primary = cards.filter((x) => x.profile?.primary);
  const rest = cards.filter((x) => !x.profile?.primary);
  const other = [...rest.filter((x) => x.o.stale), ...added.map((a) => ({ added: a })), ...rest.filter((x) => !x.o.stale)];
  const watching = [...watch].sort((a, b) => Number(watchReady(b)) - Number(watchReady(a)) || a.name.localeCompare(b.name));
  return { map, primary, other, watching };
}

// Market Intel tab search: every word must match. Competitive matches the name only; PMDs also match PM, PMM, modules and summary.
// The query plus a variant for each synonym group member it contains as whole words ("wo" -> "work order").
export function synonymAlts(query, groups = []) {
  const q = (query ?? "").trim().toLowerCase();
  const alts = [q];
  for (const g of groups) {
    for (const m of g) {
      const at = q.search(new RegExp(`(^|\\s)${m.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=\\s|$)`));
      if (at === -1) continue;
      const start = q.indexOf(m, at);
      for (const o of g) if (o !== m) alts.push(q.slice(0, start) + o + q.slice(start + m.length));
    }
  }
  return [...new Set(alts)];
}

export function planSearch(outputs, query, tab, assignments = {}, synonyms = []) {
  const alts = synonymAlts(query, synonyms).map((a) => a.split(/\s+/).filter(Boolean));
  if (!alts[0].length) return outputs;
  const hay = (o) => {
    if (tab !== "pmd") return o.name.toLowerCase();
    const a = assignments[o.name.replace(/^PMD:\s*/, "")];
    return [o.name, a?.pm, a?.pmm, a?.modules, a?.summary].flat().filter(Boolean).join(" ").toLowerCase();
  };
  return outputs.filter((o) => alts.some((words) => words.every((w) => hay(o).includes(w))));
}

// --- Subscribers page: filtering, sorting and overview counts over the slim rows from `list_subscribers`. ---
export const SUB_PAGE = 50;
export const SUB_HEALTH = ["70–100", "50–69", "Under 50", "No score"];
export const SUB_WINDOWS = ["Past", "Next 90 days", "Next 180 days", "Next 365 days"];
export const SUB_NONE = "Not set";
export const SUB_KIND = { standalone: "Standalone", child: "Child account", merged: "Merged sub-account", unscored: "Unscored", demo_test: "Demo/test", internal: "ServiceChannel internal" };
export const subHealthBand = (h) => (h == null ? SUB_HEALTH[3] : h >= 70 ? SUB_HEALTH[0] : h >= 50 ? SUB_HEALTH[1] : SUB_HEALTH[2]);

// Add-on modules, named as in the vault's records (extra.upsell_modules). Feature-flag enablement, not purchase or usage.
export const SUB_MODULES = ["Site Planning", "Supply Manager", "Projects", "Inventory Manager", "Refrigerant Tracking", "Budget Insights", "Field Technician Manager (FTM)", "EasyPay", "Asset Validation", "NPL/MMU Validation"];

// Drawer selects, in order. `get` returns the value a row is filtered and counted by.
export const SUB_FILTERS = [
  ["industry", "Industry"], ["segment", "Segment"], ["stage", "Lifecycle stage"], ["churn", "Churn status"],
  ["health", "Health range", (r) => subHealthBand(r.health)], ["risk", "Risk level"], ["am", "Account manager"], ["csm", "CSM"],
  ["phase", "Release phase"], ["scm2", "SCM 2.0", (r) => (r.scm2 == null ? null : r.scm2 ? "Yes" : "No")],
  ["rstage", "Renewal stage"], ["window", "Renewal window"], ["kind", "Account kind", (r) => SUB_KIND[r.kind]],
].map(([key, label, get]) => ({ key, label, get: get ?? ((r) => r[key]) }));
const subValue = (key, r) => SUB_FILTERS.find((f) => f.key === key).get(r) ?? SUB_NONE;

// [key, label, direction]: one radio list with a fixed order each, as Search and VoC do.
export const SUB_SORTS = [
  ["name", "Name", 1], ["health", "Health: lowest first", 1], ["arr", "ARR: highest first", -1], ["renewal", "Renewal date: earliest first", 1],
  ["locations", "Locations: most first", -1], ["wos", "Work orders: most first", -1], ["invoiced", "Invoiced: highest first", -1],
  ["users", "Active users: most first", -1], ["tickets", "Open support tickets: most first", -1],
];

export const subDefaults = () => ({ f: {}, min: "", max: "", sort: "name", churned: false });
export const subChurned = (r) => r.churn === "Churned" || !!r.tags?.includes("churned");
/** Churned accounts are hidden unless the user shows them or filters for them. */
export const subVisible = (rows, state) => (state.churned || state.f.churn === "Churned" ? rows : rows.filter((r) => !subChurned(r)));

// `today` and `renewal` are "YYYY-MM-DD"; both parse as UTC midnight, so the difference is whole days.
function subInWindow(renewal, window, today) {
  if (!renewal) return false;
  const days = (Date.parse(renewal) - Date.parse(today)) / 864e5;
  return window === "Past" ? days < 0 : days >= 0 && days <= Number(window.match(/\d+/)[0]);
}

const NAME_SUFFIXES = new Set(["inc", "llc", "corp", "corporation", "co", "ltd", "limited", "holdings", "incorporated", "company", "lp", "llp", "plc", "the"]);
/** Subscriber-name key; same spec as normalize() in crawl4ai/subscriber_aliases.py (lowercase, & to and, no accents/punctuation/legal suffixes). */
export function normalizeName(s) {
  return String(s ?? "").normalize("NFKD").replace(/[^\x00-\x7f]/g, "").toLowerCase().replace(/&/g, " and ").replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ").split(" ").filter((w) => w && !NAME_SUFFIXES.has(w)).join(" ");
}

// Punctuation and spaces are ignored, so "H&R Block" finds "CW - HR Block".
const squash = (v) => v.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const subQuery = (query) => squash(query.trim()) || query.trim().toLowerCase();
/** The alias a search hit came through, or null when the name, parent, family or id already matches (or there is no query). */
export function subMatchedAlias(r, query) {
  const q = subQuery(query ?? "");
  if (!q || squash([r.name, r.record_name, r.parent, r.family_name, r.id].filter(Boolean).join(" ")).includes(q)) return null;
  return (r.aliases ?? []).find((a) => squash(a).includes(q)) ?? null;
}

/** state = subDefaults() shape; `min`/`max` are ARR in thousands. Returns a new filtered, sorted array. */
export function subRows(rows, state, query, today) {
  const q = subQuery(query);
  const [, , dir] = SUB_SORTS.find((s) => s[0] === state.sort) ?? SUB_SORTS[0];
  const out = subVisible(rows, state).filter((r) => {
    if (q && !squash([r.name, r.record_name, r.parent, r.family_name, r.id].concat(r.aliases ?? []).filter(Boolean).join(" ")).includes(q)) return false;
    for (const [key, want] of Object.entries(state.f)) {
      // "mods" holds several module names; an account must have every one enabled.
      if (key === "mods" ? !want.every((m) => r.modules?.[m] === "Enabled") : key === "window" ? !subInWindow(r.renewal, want, today) : subValue(key, r) !== want) return false;
    }
    if (state.min !== "" && !(r.arr != null && r.arr >= state.min * 1000)) return false;
    return state.max === "" || (r.arr != null && r.arr <= state.max * 1000);
  });
  const byName = (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  return out.sort((a, b) => {
    const x = a[state.sort], y = b[state.sort];
    if (x == null || y == null) return (x == null) - (y == null) || byName(a, b); // missing always last
    return (typeof x === "number" ? x - y : x.localeCompare(y)) * dir || byName(a, b);
  });
}

const subCounted = (r) => !subChurned(r) && !r.tags?.includes("uc_copy");
/** Family totals: churned accounts and Universal Connector copies are left out, as in the vault's family_rollup. */
export function subTotals(rows, today = "") {
  // A total stays missing (null) when no counted member has the value, as elsewhere on the page.
  const live = rows.filter(subCounted), sum = (k) => (live.some((r) => r[k] != null) ? live.reduce((t, r) => t + (r[k] ?? 0), 0) : null);
  // Renewal: the next upcoming one in the family; if none is upcoming, the latest past one.
  const dates = live.map((r) => r.renewal).filter(Boolean).sort(), next = dates.find((d) => d >= today);
  return { wos: sum("wos"), invoiced: sum("invoiced"), locations: sum("locations"), arr: sum("arr"), users: sum("users"), renewal: next ?? dates.at(-1) ?? null };
}

/**
 * Groups the matched rows (from subRows, already sorted) into list entries. A family shows once, with every member,
 * whichever of its rows matched; `hits` holds the matched sub-accounts so the page can open and mark them.
 * Demo/test and internal accounts go to their own lists. Name sort orders families by their own name; other sorts keep
 * the position of the family's best-placed matching row.
 */
export function subGroups(matched, all, sort = "name", today = "") {
  const byId = new Map(all.map((r) => [r.id, r])), members = new Map();
  for (const r of all) if (r.family && r.family !== r.id) members.set(r.family, [...(members.get(r.family) ?? []), r]);
  const entries = new Map(), demo = [], internal = [];
  for (const r of matched) {
    if (r.kind === "demo_test" || r.kind === "internal") { (r.kind === "internal" ? internal : demo).push(r); continue; }
    const key = r.family ?? r.id;
    if (!entries.has(key)) {
      const head = key.startsWith("v:") ? null : byId.get(key) ?? null;
      const subs = [...(members.get(key) ?? [])].sort((a, b) => a.name.localeCompare(b.name));
      // rep: the row whose health, risk, renewal stage, industry and team stand for the family (the head, else the biggest live sub by ARR).
      const rep = head ?? [...subs].sort((a, b) => subCounted(b) - subCounted(a) || (b.arr ?? -1) - (a.arr ?? -1))[0];
      entries.set(key, { key, head, rep, name: head?.name ?? r.family_name ?? key.slice(2), subs, hits: new Set(), total: subs.length ? subTotals(head ? [head, ...subs] : subs, today) : null });
    }
    if (r.id !== key) entries.get(key).hits.add(r.id);
  }
  const list = [...entries.values()];
  if (sort === "name") list.sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
  return { entries: list, demo, internal };
}

/** [[value, count]] for one filter; `order` fixes the sequence, otherwise biggest first. */
export function subCounts(rows, key, order) {
  const counts = new Map();
  for (const r of rows) counts.set(subValue(key, r), (counts.get(subValue(key, r)) ?? 0) + 1);
  if (order) return order.filter((k) => counts.has(k)).map((k) => [k, counts.get(k)]);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

export function subOptions(rows, key) {
  if (key === "health") return SUB_HEALTH;
  if (key === "window") return SUB_WINDOWS;
  return [...new Set(rows.map((r) => subValue(key, r)))].sort((a, b) => (a === SUB_NONE) - (b === SUB_NONE) || a.localeCompare(b));
}

export function subChips(state) {
  const chips = SUB_FILTERS.filter((f) => state.f[f.key]).map((f) => [f.key, `${f.label}: ${state.f[f.key]}`]);
  if (state.f.mods?.length) chips.push(["mods", `Add-on modules: ${state.f.mods.join(", ")}`]);
  const k = (v) => (v === "" ? "any" : `$${v}k`);
  if (state.min !== "" || state.max !== "") chips.push(["arr", `ARR: ${k(state.min)} to ${k(state.max)}`]);
  if (state.churned) chips.push(["churned", "Including churned"]);
  if (state.sort !== "name") chips.push(["sort", `Sort: ${SUB_SORTS.find((s) => s[0] === state.sort)[1]}`]);
  return chips;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-08-09" -> "Aug 9, 2026"; anything else unchanged, missing -> "—". */
export function subDay(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v ?? "");
  return m && MONTHS[m[2] - 1] ? `${MONTHS[m[2] - 1]} ${Number(m[3])}, ${m[1]}` : v || "—";
}
export const subShow = (v) => (v == null || v === "" ? "—" : typeof v === "number" ? v.toLocaleString("en-US") : String(v));
export const subMoney = (v) => (v == null ? "—" : v >= 1e9 ? `$${(v / 1e9).toFixed(1)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${Math.round(v / 1e3)}k` : `$${Math.round(v)}`);

// --- Todos page: pure helpers over the rows from `todos_list` (the aiwork schema). ---
export const TODO_TABS = [["open", "New"], ["in_progress", "In Progress"], ["blocked", "On-Hold"], ["done", "Done (14d)"]];
/** Primary button per status: label and the status it moves to. */
/** The Todos page's name for a stored status: "open" is shown as "New", "blocked" as "On-Hold". */
export const todoStatusLabel = (status) => TODO_TABS.find(([k]) => k === status)?.[1] ?? status;
/** Home Your work card: gone-off reminders first (any status), then in progress, then new; 3 rows. The header counts every live status. */
export function todoHome(tasks, now = Date.now()) {
  const n = (f) => tasks.filter(f).length;
  const fired = tasks.filter((t) => todoFired(t, now));
  const rest = (s) => tasks.filter((t) => t.status === s && !todoFired(t, now));
  const parts = [[fired.length, fired.length === 1 ? "reminder" : "reminders"], [n((t) => t.status === "in_progress"), "in progress"], [n((t) => t.status === "open"), "new"], [n((t) => t.status === "blocked"), "on hold"]];
  const count = parts.filter(([c]) => c).map(([c, l]) => `${c} ${l}`).join(", ");
  return { count: count || "nothing active", fired: fired.length, rows: [...fired, ...rest("in_progress"), ...rest("open")].slice(0, 3) };
}
/** Milliseconds until the next not-yet-fired reminder on an unfinished todo, or null. Capped below the setTimeout limit (about 24.8 days). */
export function nextReminderMs(tasks, now = Date.now()) {
  const due = tasks.filter((t) => t.remind_at && t.status !== "done" && Date.parse(t.remind_at) > now).map((t) => Date.parse(t.remind_at) - now);
  return due.length ? Math.min(...due, 2 ** 31 - 1) : null;
}
export const TODO_NEXT = { open: ["Start", "in_progress"], in_progress: ["Complete", "done"], blocked: ["Resume", "in_progress"], done: ["Reopen", "open"] };
export const TODO_PAGE = 8;

/** A reminder has gone off when its time has passed and the task is not done. */
export const todoFired = (t, now = Date.now()) => !!t.remind_at && t.status !== "done" && Date.parse(t.remind_at) <= now;

/** Tab counts and whether a tab holds a gone-off reminder. */
export function todoTabs(tasks, now = Date.now()) {
  return TODO_TABS.map(([key, label]) => {
    const rows = tasks.filter((t) => t.status === key);
    return { key, label, count: rows.length, bell: rows.some((t) => todoFired(t, now)) };
  });
}

/** The tab's rows, or every list when `query` is set (title, note or id). Gone-off reminders float to the top. */
export function todoVisible(tasks, tab, query = "", now = Date.now()) {
  const q = query.trim().toLowerCase();
  const rows = tasks.filter((t) => (q ? `${t.title} ${t.note ?? ""} ${t.id}`.toLowerCase().includes(q) : t.status === tab));
  return [...rows.filter((t) => todoFired(t, now)), ...rows.filter((t) => !todoFired(t, now))];
}

/** Quick reminder times in local time, as UTC ISO strings. "This afternoon" (3 PM) is left out once it has passed. */
export function todoPresets(now = new Date()) {
  const at = (d, h) => { const x = new Date(d); x.setHours(h, 0, 0, 0); return x; };
  const tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1);
  const monday = new Date(now); monday.setDate(now.getDate() + (((8 - now.getDay()) % 7) || 7));
  const list = [["1h", "In 1 hour", new Date(now.getTime() + 3600e3)], ["pm", "This afternoon", at(now, 15)], ["tom", "Tomorrow 9 AM", at(tomorrow, 9)], ["mon", "Next Monday 9 AM", at(monday, 9)]];
  return list.filter(([k, , d]) => k !== "pm" || d > now).map(([key, label, d]) => ({ key, label, iso: d.toISOString() }));
}

/** What a row click sends to Claude: `/todos <id>` when the aiwork skill can read this list, else a self-contained prompt. */
export function todoPrompt(t, connected) {
  if (connected) return `/todos ${t.id}`;
  return `Help me with this todo: ${t.title}.${t.note ? ` Notes: ${t.note}.` : ""} Status: ${t.status}.`;
}

/** Done keeps no reminder, so an Undo must put the old one back. Only changed keys are sent (an unchanged remind_at re-arms it). */
export function todoUndoPatch(before) {
  return { status: before.status, ...(before.remind_at ? { remind_at: before.remind_at, remind_msg: before.remind_msg ?? "" } : {}) };
}

/** Heading text with markdown marks removed, for matching an indexed section name to a rendered heading. */
export const plainHeading = (s) => s.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`\[\]]/g, "").replace(/\s+/g, " ").trim().toLowerCase();

/** Skills page, By pack view. `test(text)` says whether the search matches that text; an empty query keeps every pack and skill.
 *  A pack whose label or description matches keeps all its skills; otherwise only its matching skills show, and a pack with none is dropped. */
export function packView(packs, q, test) {
  if (!q) return packs.map((pack) => ({ pack, skills: pack.skills, searched: false }));
  return packs.flatMap((pack) => {
    if (test(`${pack.label} ${pack.description}`)) return [{ pack, skills: pack.skills, searched: true }];
    const skills = pack.skills.filter((s) => test(`${s.name} ${s.description}`));
    return skills.length ? [{ pack, skills, searched: true }] : [];
  });
}

/** Status pill for a pack: Core is always on, an off or missing pack says so. */
export function packPill(p) {
  if (p.core) return { cls: "lock", text: "Always on" };
  if (p.state === "off") return { cls: "off", text: "Off" };
  if (p.state === "not_installed") return { cls: "off", text: "Not installed" };
  return { cls: "on", text: "On" };
}

/** What to tell the user about an off or missing pack. Read-only for now: the command is shown, not run. */
export function packHint(p) {
  if (p.state === "off") return `Off. Switch it on with: claude plugin enable ${p.plugin}@sc-pm-skills, then start a new session.`;
  if (p.state === "not_installed") return `Not installed. Click Install, or run: claude plugin install ${p.plugin}@sc-pm-skills`;
  return "";
}

/** Confirm text for turning a pack on or off. Off tells the user what they lose; on names any prerequisite. */
export function packConfirm(p, enable) {
  const n = `${p.skills.length} skill${p.skills.length === 1 ? "" : "s"}`;
  if (enable) {
    const need = p.prerequisites ? ` It needs: ${p.prerequisites}.` : "";
    return { title: `Turn on ${p.label}?`, message: `${n} will be available in new Claude sessions.${need}`, okLabel: "Turn on" };
  }
  return { title: `Turn off ${p.label}?`, message: `${n} will disappear from new Claude sessions. Nothing is deleted; you can turn it back on here.`, okLabel: "Turn off" };
}

/** A pack gets a switch unless it is Core or not installed (the Hub never runs `claude plugin install`). */
export const packInstallable = (p) => p.state === "not_installed";
export const packSwitchable = (p) => !p.core && (p.state === "on" || p.state === "off");

/**
 * Which pack a launch command needs, and what to do about it. Only slash commands are checked:
 * `/plugin:skill` names its plugin, `/skill` is looked up in the catalog. Anything else (prose
 * prompts, personal skills the catalog does not list) launches untouched. Never blocks on a missing catalog.
 * Returns {action: "launch"} | {action: "enable"|"core_off"|"not_installed", pack}.
 */
export function launchGuard(command, packs) {
  const m = /^\/([\w-]+)(?::([\w-]+))?/.exec(String(command || ""));
  if (!m || !Array.isArray(packs)) return { action: "launch" };
  const pack = m[2]
    ? packs.find((p) => p.plugin === m[1])
    : packs.find((p) => p.skills.some((s) => s.name === m[1]));
  if (!pack || pack.state === "on") return { action: "launch" };
  if (pack.state === "not_installed") return { action: "not_installed", pack };
  return { action: pack.core ? "core_off" : "enable", pack };
}

/** Newest skills by the catalog's `added` date (skills without one are ignored). Ties keep catalog order. */
export function recentSkills(packs, n = 3) {
  return packs
    .flatMap((pack) => pack.skills.filter((s) => s.added).map((skill) => ({ pack, skill })))
    .sort((a, b) => (a.skill.added < b.skill.added ? 1 : a.skill.added > b.skill.added ? -1 : 0))
    .slice(0, n);
}

const SUGGEST = "/second-brain-skills:submit-suggestion";
/** Prompt that starts submit-suggestion mode B (feedback on one skill). The chat has no history of using it, so Claude must ask. */
export function suggestUpdatePrompt(plugin, name, description) {
  return `${SUGGEST} skill-feedback for ${plugin}:${name}. I started from the Second Brain Hub, so this chat has no history of using it. Ask me what I want changed, and if it came from an earlier session, which one. Draft the suggestion for me to review before anything is filed.\nSkill description: "${description || ""}"`;
}
/** Prompt for mode C (new skill). `close` = skills the search found, so Claude checks for a duplicate first. */
export function suggestNewPrompt(query, close = []) {
  let t = `${SUGGEST} new-skill. I started from the Second Brain Hub's Skills page.`;
  const q = (query || "").trim();
  if (q) {
    t += ` I searched for "${q}"`;
    t += close.length
      ? ` and saw: ${close.map((s) => s.name).join(", ")}. Check whether one of these already covers what I want, or is close. If close, file feedback on it instead of a new skill.`
      : " and nothing fit. Check whether an existing skill already does this, or is close, before we file a new one.";
  } else t += " Check whether an existing skill already does what I describe before we file a new one.";
  return t + " Then ask me what the skill should do and show the draft before filing.";
}

/** Words for a status dot, so a check row says its state in text and not by color alone. States: g, y, r; anything else ("x") was not checked. */
export const checkStateWord = (state) => ({ g: "OK", y: "Warning", r: "Problem" })[state] ?? "Not checked";

// --- Home search: groups per source, best title match first.
/** Group order when two groups tie, and the order they appear in the footer. */
export const HOME_ORDER = ["wikis", "skills", "todos", "transcripts", "subscribers", "intel"];
export const HOME_CAP = 3; // rows shown per group before "See all"

/** How well a title matches: exact 3, starts with 2, contains 1, anything else (a body-only hit) 0. */
export function homeTier(title, query) {
  const t = (title ?? "").trim().toLowerCase(), q = (query ?? "").trim().toLowerCase();
  if (!q || !t) return 0;
  return t === q ? 3 : t.startsWith(q) ? 2 : t.includes(q) ? 1 : 0;
}

/**
 * Orders the groups that have rows: best title tier first, ties by HOME_ORDER. `frozen` (an array of keys) keeps that
 * order and appends any new group at the end. Returns [{ ...group, tier, best }]; `best` marks the top group when it has a title hit.
 */
export function homeRank(groups, query, frozen = null) {
  const have = groups.filter((g) => g.rows?.length).map((g) => ({ ...g, tier: Math.max(...g.rows.map((r) => homeTier(r.title, query))), best: false }));
  const pos = (g) => HOME_ORDER.indexOf(g.key);
  if (frozen) {
    const at = (g) => (frozen.includes(g.key) ? frozen.indexOf(g.key) : frozen.length + pos(g));
    return have.sort((a, b) => at(a) - at(b));
  }
  have.sort((a, b) => b.tier - a.tier || pos(a) - pos(b));
  if (have[0]?.tier > 0) have[0].best = true;
  return have;
}
