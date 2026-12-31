import { initDoctor, showDoctorView, doctorWorst, refreshDoctor } from "./doctor.js";
import { initOneDrive, showOneDriveView, refreshOneDrive, onedriveWorst } from "./onedrive.js";
import { initTodos, showTodosView, refreshTodos } from "./todos.js";
import { initHome, showHome, refreshHome } from "./home.js";
import { initSubscribers, showSubscribersView, backToSubscribers, refreshSubscribers } from "./subscribers.js";
import { plainHeading, STALE_DAYS, fuzzyScore, escapeHtml, formatUpdated, isStale, topicValues, filterByTopic, sortResults, pipelineTabs, vocPriority, vocVisible , vocBuild, vocType, vocValue, vocMoney, vocShown, updateErrorText, vocDaysLeft, VOC_TYPES, NAV_KEYS, pipelineBadgeCount, planSearch, synonymAlts, compSections, compTabCount, compName, competitorLine, watchReady, pipelineStatusLine, outputLabel, showUpdate, queuePrompt, showName, proofBuild, proofGapLine, proofTag, PROOF_LABELS, PROOF_TIERS, packView, packPill, packHint, launchGuard, recentSkills, suggestUpdatePrompt, suggestNewPrompt, packConfirm, packSwitchable, packInstallable } from "./lib.js";

const { invoke, convertFileSrc } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const { open: openDialog, confirm: confirmDialog, message: messageDialog } = window.__TAURI__.dialog;
const { openPath, openUrl, revealItemInDir } = window.__TAURI__.opener;
const { check: checkForUpdate } = window.__TAURI__.updater;
const { relaunch } = window.__TAURI__.process;
const { getVersion } = window.__TAURI__.app;

const onboarding = document.querySelector("#onboarding");
const homeView = document.querySelector("#home-view");
const searchView = document.querySelector("#search-view");
const viewerView = document.querySelector("#viewer-view");
const mapView = document.querySelector("#map-view");
const skillsView = document.querySelector("#skills-view");
const transcriptsView = document.querySelector("#transcripts-view");
const onedriveView = document.querySelector("#onedrive-view");
const doctorView = document.querySelector("#doctor-view");
const pipelineView = document.querySelector("#pipeline-view");
const subscribersView = document.querySelector("#subscribers-view");
const todosView = document.querySelector("#todos-view");
const onboardingError = document.querySelector("#onboarding-error");
const searchInput = document.querySelector("#search-input");
const statusEl = document.querySelector("#status");
const resultsEl = document.querySelector("#results");
const emptyStateEl = document.querySelector("#empty-state");
const viewerTitleEl = document.querySelector("#viewer-title");
const viewerContentEl = document.querySelector("#viewer-content");
const viewerOpenExternalBtn = document.querySelector("#viewer-open-external-btn");

let debounceTimer = null;

// One of these per settings-section (vault/raw/inbox) — same autodetect →
// confirm-or-browse → persist shape, so it's a factory instead of copy-pasted
// three times.
function makePathSection({ label, statusEl, useBtn, browseBtn, autodetectCmd, setCmd, configKey, required, onRefresh }) {
  let detected = null;

  async function refresh() {
    await refreshStatus();
    onRefresh?.();
  }

  async function refreshStatus() {
    const config = await invoke("get_config");
    const current = config[configKey];
    if (current) {
      statusEl.textContent = `Using: ${current}`;
      useBtn.classList.add("hidden");
      updateBackButtonVisibility();
      return;
    }
    detected = await invoke(autodetectCmd);
    if (detected) {
      statusEl.textContent = `Found: ${detected}`;
      useBtn.classList.remove("hidden");
    } else {
      statusEl.textContent = required
        ? "Couldn't auto-detect it — browse for the folder instead."
        : `Couldn't auto-detect ${label} — browse for it if you have one, or leave it unset.`;
      useBtn.classList.add("hidden");
    }
  }

  async function trySet(path) {
    if (required) onboardingError.textContent = "";
    try {
      await invoke(setCmd, { path });
      await refresh();
    } catch (e) {
      if (required) onboardingError.textContent = String(e);
      else statusEl.textContent = `Error: ${e}`;
    }
  }

  useBtn.addEventListener("click", () => detected && trySet(detected));
  browseBtn.addEventListener("click", async () => {
    const selected = await openDialog({ directory: true, multiple: false });
    if (selected) trySet(selected);
  });

  return { refresh };
}

const vaultSection = makePathSection({
  label: "the wikis folder",
  statusEl: document.querySelector("#vault-status-msg"),
  useBtn: document.querySelector("#use-vault-autodetect"),
  browseBtn: document.querySelector("#browse-vault-folder"),
  autodetectCmd: "autodetect_vault",
  setCmd: "set_vault_path",
  configKey: "vault_path",
  required: true,
});
const rawSection = makePathSection({
  label: "the raw folder",
  statusEl: document.querySelector("#raw-status-msg"),
  useBtn: document.querySelector("#use-raw-autodetect"),
  browseBtn: document.querySelector("#browse-raw-folder"),
  autodetectCmd: "autodetect_raw",
  setCmd: "set_raw_path",
  configKey: "raw_path",
  required: false,
});
const inboxSection = makePathSection({
  label: "your inbox folder",
  statusEl: document.querySelector("#inbox-status-msg"),
  useBtn: document.querySelector("#use-inbox-autodetect"),
  browseBtn: document.querySelector("#browse-inbox-folder"),
  autodetectCmd: "autodetect_inbox",
  setCmd: "set_inbox_path",
  configKey: "inbox_path",
  required: false,
});
const sharedRawSection = makePathSection({
  label: "the shared vault's raw folder",
  statusEl: document.querySelector("#shared-raw-status-msg"),
  useBtn: document.querySelector("#use-shared-raw-autodetect"),
  browseBtn: document.querySelector("#browse-shared-raw-folder"),
  autodetectCmd: "autodetect_shared_raw",
  setCmd: "set_shared_raw_path",
  configKey: "shared_raw_path",
  required: false,
});

const stopTranscriptsBtn = document.querySelector("#stop-transcripts-btn");
const transcriptsSection = makePathSection({
  label: "a transcripts folder",
  statusEl: document.querySelector("#transcripts-status-msg"),
  useBtn: document.querySelector("#use-transcripts-autodetect"),
  browseBtn: document.querySelector("#browse-transcripts-folder"),
  autodetectCmd: "autodetect_transcripts",
  setCmd: "set_transcripts_path",
  configKey: "transcripts_path",
  required: false,
  onRefresh: async () => {
    const config = await invoke("get_config");
    stopTranscriptsBtn.classList.toggle("hidden", !config.transcripts_path);
    autostartBox.checked = await invoke("get_autostart");
    autoRules = config.auto_rules ?? [];
  vocConsent = !!config.voc_consent;
    renderAutoRules();
    document.querySelector("#add-rule-btn").disabled = !config.transcripts_path;
  },
});

const autostartBox = document.querySelector("#autostart-toggle");
autostartBox.addEventListener("change", async () => {
  try {
    await invoke("set_autostart", { on: autostartBox.checked });
  } catch (e) {
    autostartBox.checked = !autostartBox.checked;
    messageDialog(`${e}`, { title: "Couldn't change start at login", kind: "error" });
  }
  loadNotifyPrefs();
});

const NOTIFY_TEXT = { allowed: "Allowed", denied: "Turned off in system settings", not_asked: "Not asked yet", unknown: "Status unavailable" };
async function refreshNotifyStatus() {
  const s = await invoke("notify_status");
  document.querySelector("#notify-status-msg").textContent = NOTIFY_TEXT[s.state] + (s.detail ? `. ${s.detail}` : "");
  document.querySelector("#notify-allow").classList.toggle("hidden", s.state !== "not_asked");
  document.querySelector("#notify-open-os").classList.toggle("hidden", s.state !== "denied");
}
document.querySelector("#notify-allow").addEventListener("click", async () => {
  try { await invoke("notify_request"); } catch (e) { messageDialog(`${e}`, { title: "Couldn't ask for permission", kind: "error" }); }
  refreshNotifyStatus();
});
document.querySelector("#notify-open-os").addEventListener("click", () => {
  const isWin = navigator.userAgent.includes("Windows");
  openUrl(isWin ? "ms-settings:notifications" : "x-apple.systempreferences:com.apple.Notifications-Settings.extension")
    .catch((e) => notifyError(`Couldn't open system settings:\n${e}`));
});
document.querySelector("#notify-test").addEventListener("click", async () => {
  try {
    await invoke("notify_test");
    messageDialog("A banner is coming in about 5 seconds. Switch to another app now: macOS hides banners for the app in front. If none appears, check system notification settings and Focus.", { title: "Test notification" });
  } catch (e) {
    messageDialog(`${e}`, { title: "Notification failed", kind: "error" });
  }
  refreshNotifyStatus();
});
refreshNotifyStatus();

// Notification preferences. Raw backlog is the only category that defaults off.
const NOTIFY_DEFAULT_OFF = new Set(["raw"]);
const quietSel = [document.querySelector("#notify-quiet-start"), document.querySelector("#notify-quiet-end")];
quietSel.forEach((sel) => { for (let h = 0; h < 24; h++) sel.add(new Option(`${String(h).padStart(2, "0")}:00`, h)); });
async function loadNotifyPrefs() {
  const p = await invoke("notify_prefs_get");
  document.querySelector("#notify-master").checked = p.master;
  document.querySelectorAll(".notify-cat").forEach((b) => {
    b.checked = p.categories[b.dataset.cat] ?? !NOTIFY_DEFAULT_OFF.has(b.dataset.cat);
    b.disabled = !p.master;
  });
  const q = p.quiet ?? { start: 22, end: 7 };
  document.querySelector("#notify-quiet").checked = !!p.quiet;
  quietSel[0].value = q.start;
  quietSel[1].value = q.end;
  quietSel.forEach((s) => (s.disabled = !p.quiet || !p.master));
  document.querySelector("#notify-quiet").disabled = !p.master;
  // Banners only arrive while the Hub runs; Start at login is what keeps it running after the window closes.
  const autostart = await invoke("get_autostart");
  document.querySelector("#notify-autostart-hint").classList.toggle("hidden", autostart || !p.master);
}
document.querySelector("#notify-autostart-btn").addEventListener("click", async () => {
  try {
    await invoke("set_autostart", { on: true });
    autostartBox.checked = true;
  } catch (e) {
    messageDialog(`${e}`, { title: "Couldn't change start at login", kind: "error" });
  }
  loadNotifyPrefs();
});
async function saveNotifyPrefs() {
  const categories = {};
  document.querySelectorAll(".notify-cat").forEach((b) => (categories[b.dataset.cat] = b.checked));
  await invoke("notify_prefs_set", { prefs: {
    master: document.querySelector("#notify-master").checked,
    categories,
    quiet: document.querySelector("#notify-quiet").checked ? { start: +quietSel[0].value, end: +quietSel[1].value } : null,
  } });
  invoke("notify_set_tz", { minutes: -new Date().getTimezoneOffset() });
  loadNotifyPrefs();
}
document.querySelectorAll(".notify-input").forEach((el) => el.addEventListener("change", saveNotifyPrefs));
invoke("notify_set_tz", { minutes: -new Date().getTimezoneOffset() });
loadNotifyPrefs();

stopTranscriptsBtn.addEventListener("click", async () => {
  const ok = await confirmDialog("Stop watching the transcripts folder? Converted files and the index stay on this machine, and turning it back on reuses them.", {
    title: "Stop syncing transcripts",
    okLabel: "Stop syncing",
    cancelLabel: "Keep syncing",
  });
  if (!ok) return;
  await invoke("stop_transcripts");
  transcriptsSection.refresh();
});

async function updateBackButtonVisibility() {
  const config = await invoke("get_config");
  hasVault = Boolean(config.vault_path);
  syncHeader();
}

// --- Default app for .md files ---
// `is_default_md_handler` returns `Some(bool)` on macOS (a real Launch
// Services query) or `null` everywhere else — Windows blocks programmatic
// default-app changes entirely (a real OS restriction since Windows 8), so
// there's no equivalent check, and no fake status is shown for it.
const defaultHandlerStatusMsg = document.querySelector("#default-handler-status-msg");
const setDefaultHandlerBtn = document.querySelector("#set-default-handler-btn");
const openOsDefaultSettingsBtn = document.querySelector("#open-os-default-settings-btn");

async function refreshDefaultHandlerSection() {
  const isDefault = await invoke("is_default_md_handler");
  if (isDefault === null || isDefault === undefined) {
    defaultHandlerStatusMsg.textContent =
      "Windows doesn't let apps set themselves as default — click below to open Settings, then choose Second Brain Hub for .md and .markdown.";
    setDefaultHandlerBtn.classList.add("hidden");
    openOsDefaultSettingsBtn.classList.remove("hidden");
    return;
  }
  defaultHandlerStatusMsg.textContent = isDefault
    ? "Second Brain Hub is currently your default .md app."
    : "Not currently your default .md app.";
  openOsDefaultSettingsBtn.classList.add("hidden");
  setDefaultHandlerBtn.classList.remove("hidden");
  setDefaultHandlerBtn.disabled = isDefault;
  setDefaultHandlerBtn.textContent = isDefault ? "Already default" : "Set as default";
}

setDefaultHandlerBtn.addEventListener("click", async () => {
  try {
    await invoke("set_default_md_handler");
  } catch (e) {
    defaultHandlerStatusMsg.textContent = `Couldn't set as default: ${e}`;
    return;
  }
  // Re-check rather than assume success — this OS call has been observed to
  // report success without actually taking effect on some macOS versions.
  await refreshDefaultHandlerSection();
});

openOsDefaultSettingsBtn.addEventListener("click", () => {
  openUrl("ms-settings:defaultapps").catch((e) => notifyError(`Couldn't open Settings:\n${e}`));
});

// Every top-level section toggles through this one helper instead of each
// show*View() hand-repeating a `classList` line per sibling section.
const VIEWS = { onboarding, home: homeView, releases: document.querySelector("#releases-view"), search: searchView, viewer: viewerView, map: mapView, skills: skillsView, transcripts: transcriptsView, onedrive: onedriveView, doctor: doctorView, pipeline: pipelineView, subscribers: subscribersView, todos: todosView };
const VIEW_TITLES = { onboarding: "Settings", home: "Second Brain Hub", releases: "Releases", search: "Wikis", map: "Wikis", skills: "Skills", transcripts: "Transcripts", onedrive: "OneDrive Heartbeat", doctor: "Doctor", pipeline: "Market Intelligence Pipeline", subscribers: "Subscribers", todos: "Todos" };
let currentView = "home";
let hasVault = false;
function showView(name) {
  for (const [key, el] of Object.entries(VIEWS)) el.classList.toggle("hidden", key !== name);
  currentView = name;
  syncHeader();
}

// The shared header is hidden on the viewer (it has its own Back) and on first-run Settings (nowhere to go yet).
function syncHeader() {
  document.querySelector("#app-header").classList.toggle("hidden", currentView === "viewer" || (currentView === "onboarding" && !hasVault));
  document.querySelector("#page-title").textContent = VIEW_TITLES[currentView] ?? "";
  // The Wikis page always shows the index status; Home shows it only while indexing or on error, so an early search is not a silent empty result.
  statusEl.classList.toggle("hidden", !(currentView === "search" || (currentView === "home" && indexNeedsAttention)));
}

let settingsTab = "folders";
function selectSettingsTab(name) {
  settingsTab = name;
  for (const b of document.querySelectorAll(".settings-tabs .pl-tab")) {
    const on = b.dataset.stab === name;
    b.classList.toggle("on", on);
    b.setAttribute("aria-selected", String(on));
  }
  for (const el of document.querySelectorAll("#onboarding [data-stab]:not(.pl-tab)")) el.classList.toggle("stab-hidden", el.dataset.stab !== name);
}
document.querySelector(".settings-tabs").addEventListener("click", (e) => {
  const b = e.target.closest(".pl-tab");
  if (b) selectSettingsTab(b.dataset.stab);
});

// tab is only honoured as a string: this function is also used directly as a click listener.
async function showSettingsView(tab) {
  showView("onboarding");
  selectSettingsTab(typeof tab === "string" ? tab : !hasVault ? "folders" : settingsTab);
  onboardingError.textContent = "";
  vaultSection.refresh();
  rawSection.refresh();
  inboxSection.refresh();
  sharedRawSection.refresh();
  transcriptsSection.refresh();
  refreshDefaultHandlerSection();
  updateBackButtonVisibility();
  document.querySelector("#app-version-value").textContent = await getVersion();
}

function showHomeView(restore = false) {
  showView("home");
  showHome(restore === true);
  refreshRawBadge();
  refreshInboxBadge();
  refreshSharedRawBadge();
}

function showSearchView() {
  showView("search");
  markWikiTab("search");
  refreshHealthCount();
  searchInput.value = "";
  loadFamilies().then(runSearch);
  invoke("get_index_status").then(renderStatus);
  refreshRawBadge();
  refreshInboxBadge();
  refreshSharedRawBadge();
  searchInput.focus();
}


// --- Transcripts: Teams .vtt files converted to markdown by the Rust side
// (zero tokens). Opt-in: with no folder set this page is just an empty state. ---

const transcriptsList = document.querySelector("#transcripts-list");
const transcriptsEmpty = document.querySelector("#transcripts-empty");
const transcriptsStatus = document.querySelector("#transcripts-status");
const transcriptsShowDups = document.querySelector("#transcripts-show-dups");
const transcriptsDupsLabel = document.querySelector("#transcripts-dups-label");
const transcriptsShowHidden = document.querySelector("#transcripts-show-hidden");
const transcriptsOnlyMoved = document.querySelector("#transcripts-only-moved");
const isMoved = (r) => r.moved_by === "manual" || r.moved_by === "auto";
let transcriptRows = [];
let transcriptsNoticeTimer = null;

// Every failure goes through this (not alert()): same toast channel as successes, so errors look like the rest of the app.
const notifyError = (msg) => toast(msg, { error: true });

// One feedback channel for every action: a toast stays until clicked or ~8 s (the old 4 s
// status-bar note was easy to miss, so a successful Move looked like nothing happened).
const toastEl = document.querySelector("#toast");
let toastTimer = null;
function toast(text, { error = false, action = null } = {}) {
  toastEl.textContent = text;
  if (action) {
    const btn = document.createElement("button");
    btn.className = "toast-action";
    btn.textContent = action.label;
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      toastEl.classList.add("hidden");
      action.run();
    });
    toastEl.append(" ", btn);
  }
  toastEl.classList.toggle("error", error);
  toastEl.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add("hidden"), error ? 15000 : 8000);
}
toastEl.addEventListener("click", () => toastEl.classList.add("hidden"));

function transcriptsNotice(text) {
  toast(text);
  transcriptsStatus.textContent = text;
  clearTimeout(transcriptsNoticeTimer);
  transcriptsNoticeTimer = setTimeout(renderTranscripts, 4000);
}

let transcriptCategories = [];
let auditStatus = { enabled: false, pending: 0, stuck_days: 0 };
const selectedTranscripts = new Set();
const transcriptsBar = document.querySelector("#transcripts-bar");
const bulkCatSelect = document.querySelector("#transcripts-bulk-cat");

const categoryOptions = (current) =>
  transcriptCategories.map((c) => `<option${c === current ? " selected" : ""}>${escapeHtml(c)}</option>`).join("");

// True when an enabled VoC auto rule's scope (category or series; timing ignored) covers this row, so Skip/Queue Auto VoC means something.
const vocRuleCovers = (r) => autoRules.some((x) => {
  if (!x.enabled || !x.actions?.includes("voc")) return false;
  const listed = x.scope === "series" ? x.series?.includes(r.series_key) : x.categories?.includes(r.category);
  return x.mode === "exclude" ? !listed : !!listed;
});

function renderSelectionBar() {
  const n = selectedTranscripts.size;
  document.querySelector("#transcripts-voc-sel").classList.toggle("hidden", !transcriptRows.some((r) => selectedTranscripts.has(r.vtt)));
  transcriptsBar.classList.toggle("hidden", n === 0);
  document.querySelector("#transcripts-selected").textContent = `${n} selected`;
  // All selected already hidden -> the button unhides; any visible one in the mix -> it hides.
  const hideBtn = document.querySelector("#transcripts-hide-sel");
  hideBtn.textContent = selectionAllHidden() ? "Unhide" : "Hide";
}

const selectionAllHidden = () => {
  const rows = transcriptRows.filter((r) => selectedTranscripts.has(r.vtt));
  return rows.length > 0 && rows.every((r) => r.hidden);
};

// Rows whose AI-summary panel is open; survives list re-renders like the selection does.
const expandedTranscripts = new Set();

function transcriptDetailHtml(h, owner) {
  const list = (tag, items) => `<${tag}>${items.map((i) => `<li>${i}</li>`).join("")}</${tag}>`;
  const mention = (m) => `${m.ts ? `<span class="t-ts">${escapeHtml(m.ts)}</span> ` : ""}${escapeHtml(m.text)}`;
  return [
    h.summary ? `<h4>Summary</h4><p>${escapeHtml(h.summary)}</p>` : "",
    h.actions.length ? `<h4>Key actions</h4>${list("ol", h.actions.map(escapeHtml))}` : "",
    h.mentions.length ? `<h4>${owner ? `Mentions of ${escapeHtml(owner)}` : "Mentions"}</h4>${list("ul", h.mentions.map(mention))}` : "",
  ].join("") || "<p>The AI header had no summary, actions or mentions.</p>";
}

function toggleTranscriptDetail(vtt) {
  expandedTranscripts.has(vtt) ? expandedTranscripts.delete(vtt) : expandedTranscripts.add(vtt);
  renderTranscripts();
  transcriptsList.querySelector(`.transcript-row[data-vtt="${CSS.escape(vtt)}"]`)?.focus();
}

const TRANSCRIPTS_PAGE = 50;
let transcriptsPage = 0;
const transcriptsSearch = document.querySelector("#transcripts-search");

function renderTranscripts() {
  const scroll = transcriptsView.scrollTop;
  const dups = transcriptRows.filter((r) => r.duplicate_of);
  const hiddenCount = transcriptRows.filter((r) => r.hidden && !r.duplicate_of).length;
  document.querySelector("#transcripts-hidden-label").textContent = `Show hidden (${hiddenCount})`;
  document.querySelector("#transcripts-moved-label").textContent = `Only moved (${transcriptRows.filter((r) => isMoved(r) && !r.duplicate_of).length})`;
  const q = transcriptsSearch.value.trim().toLowerCase();
  const matches = (r) =>
    !q || [r.title, r.date, r.category, r.header?.summary, ...(r.header?.actions ?? [])].some((t) => t?.toLowerCase().includes(q));
  const shown = transcriptRows.filter(
    (r) => (transcriptsShowDups.checked || !r.duplicate_of) && (transcriptsShowHidden.checked || !r.hidden || r.duplicate_of) && (!transcriptsOnlyMoved.checked || (isMoved(r) && !r.duplicate_of)) && matches(r),
  );
  const pages = Math.max(1, Math.ceil(shown.length / TRANSCRIPTS_PAGE));
  transcriptsPage = Math.min(transcriptsPage, pages - 1);
  const pageRows = shown.slice(transcriptsPage * TRANSCRIPTS_PAGE, (transcriptsPage + 1) * TRANSCRIPTS_PAGE);
  document.querySelector("#transcripts-pager").classList.toggle("hidden", pages < 2);
  document.querySelector("#transcripts-page").textContent = `Page ${transcriptsPage + 1} of ${pages} · ${shown.length} transcripts`;
  document.querySelector("#transcripts-prev").disabled = transcriptsPage === 0;
  document.querySelector("#transcripts-next").disabled = transcriptsPage >= pages - 1;
  // Identical content on a later date means Teams saved the wrong transcript, so the real one is missing.
  const meetings = new Set(dups.map((r) => r.duplicate_of)).size;
  transcriptsDupsLabel.textContent = `Suspect downloads (${dups.length})`;
  transcriptsDupsLabel.parentElement.title = dups.length ? `${dups.length} files across ${meetings} meetings are identical to an earlier one — Teams likely saved the wrong transcript, so the real one is missing.` : "";
  transcriptsStatus.textContent =
    `${transcriptRows.length - dups.length - hiddenCount} transcripts` +
    (q ? ` · ${shown.length} match` : "") +
    moveErrorText +
    (auditStatus.stuck_days >= 3 ? ` · ⚠ category log not reaching the shared drive for ${auditStatus.stuck_days} days` : "");
  const labelOf = (vtt) => {
    const o = transcriptRows.find((r) => r.vtt === vtt);
    return o ? `${o.title} (${o.date ?? "undated"})` : vtt;
  };
  for (const v of [...selectedTranscripts]) if (!shown.some((r) => r.vtt === v)) selectedTranscripts.delete(v);
  transcriptsList.innerHTML = "";
  for (const r of pageRows) {
    const li = document.createElement("li");
    li.className = `skill-row transcript-row${r.duplicate_of ? " is-dup" : ""}`;
    li.tabIndex = 0;
    li.dataset.vtt = r.vtt;
    const meta = [formatUpdated(r.date), `${r.speakers} speaker${r.speakers === 1 ? "" : "s"}`, `${r.duration_min} min`, `${r.words.toLocaleString()} words`];
    li.innerHTML = `
      <div class="transcript-head">
        <input type="checkbox" class="t-sel" aria-label="Select"${selectedTranscripts.has(r.vtt) ? " checked" : ""}${r.duplicate_of ? " disabled" : ""} />
        ${r.header ? `<button class="t-expand" aria-label="${expandedTranscripts.has(r.vtt) ? "Hide" : "Show"} AI summary" aria-expanded="${expandedTranscripts.has(r.vtt)}" title="AI summary">${expandedTranscripts.has(r.vtt) ? "▾" : "▸"}</button>` : '<span class="t-expand-gap"></span>'}
        <span class="skill-name">${escapeHtml(r.title)}</span>
        ${r.hidden && !r.duplicate_of ? `<span class="transcript-cat suggested">${r.hidden_reason === "logged" ? "Logged" : r.hidden_reason === "auto" ? "Auto-hidden" : "Hidden"}</span>` : ""}
        ${(r.moved_by === "manual" || r.moved_by === "auto") && r.open_path && !r.duplicate_of ? `<span class="transcript-cat suggested" title="${escapeHtml(r.open_path)}">Moved to ${escapeHtml(r.open_path.split(/[\\/]/).slice(-2, -1)[0] ?? "")}</span>` : ""}
        ${r.voc_ingested && !r.duplicate_of ? '<span class="transcript-cat suggested" title="Sent to voc-library-ingest">Sent to VoC</span>' : ""}
        ${r.voc_skip && !r.duplicate_of ? '<span class="transcript-cat suggested" title="Excluded from automatic VoC">Skip Auto VoC</span>' : ""}
        ${r.confidence === "low" ? '<span class="transcript-cat suggested">suggested</span>' : ""}
        <select class="t-cat" title="${escapeHtml(r.category_source)}"${r.duplicate_of ? " disabled" : ""}>${categoryOptions(r.category)}</select>
        <button class="t-actions topbar-btn" aria-label="Actions" aria-haspopup="menu" title="Actions">⋯</button>
      </div>
      <span class="skill-plugin">${escapeHtml(meta.filter(Boolean).join(" · "))}${r.duplicate_of ? ` · ${r.near_duplicate ? "nearly identical" : "identical"} to ${escapeHtml(labelOf(r.duplicate_of))}: likely a bad download, real transcript missing` : ""}</span>
      ${r.header && expandedTranscripts.has(r.vtt) ? `<div class="t-detail">${transcriptDetailHtml(r.header, r.header.owner)}</div>` : ""}
    `;
    transcriptsList.appendChild(li);
  }
  transcriptsView.scrollTop = scroll;
  renderSelectionBar();
}

async function loadTranscripts() {
  const config = await invoke("get_config");
  const configured = !!config.transcripts_path;
  autoRules = config.auto_rules ?? [];
  vocConsent = !!config.voc_consent;
  transcriptsEmpty.classList.toggle("hidden", configured);
  transcriptsList.classList.toggle("hidden", !configured);
  document.querySelectorAll(".transcripts-toggle").forEach((el) => el.classList.toggle("hidden", !configured));
  if (!configured) {
    transcriptsStatus.textContent = "";
    transcriptsBar.classList.add("hidden");
    document.querySelector("#transcripts-privacy").classList.add("hidden");
    return;
  }
  [transcriptRows, transcriptCategories, auditStatus] = await Promise.all([
    invoke("get_transcripts"),
    invoke("get_transcript_categories"),
    invoke("get_audit_status"),
  ]);
  bulkCatSelect.innerHTML = categoryOptions("");
  vocReady = await invoke("get_voc_ready");
  const vocBanner = document.querySelector("#transcripts-voc-ready");
  vocBanner.classList.toggle("hidden", !vocReady.length);
  document.querySelector("#transcripts-voc-ready-text").textContent = `${vocReady.length} transcript(s) flagged for VoC by your rule. Nothing runs until you click.`;
  document.querySelector("#transcripts-privacy").classList.toggle("hidden", !auditStatus.enabled);
  renderTranscripts();
  moveError();
}

async function applyCategory(vtts, category) {
  try {
    await invoke("set_transcript_category", { vtts, category });
  } catch (e) {
    messageDialog(`${e}`, { title: "Couldn't change category", kind: "error" });
    return;
  }
  await loadTranscripts();
  toast(`Category set to "${category}" for ${vtts.length} transcript${vtts.length === 1 ? "" : "s"}.`);
}

transcriptsList.addEventListener("change", (e) => {
  const li = e.target.closest(".transcript-row");
  if (!li) return;
  if (e.target.matches(".t-sel")) {
    e.target.checked ? selectedTranscripts.add(li.dataset.vtt) : selectedTranscripts.delete(li.dataset.vtt);
    renderSelectionBar();
  } else if (e.target.matches(".t-cat")) {
    applyCategory([li.dataset.vtt], e.target.value);
  }
});
document.querySelector("#transcripts-bulk-apply").addEventListener("click", async () => {
  const vtts = [...selectedTranscripts];
  selectedTranscripts.clear();
  await applyCategory(vtts, bulkCatSelect.value);
});
let moveErrorText = "";
const moveError = () =>
  invoke("get_move_error").then((err) => {
    moveErrorText = err ? ` · ⚠ Auto rules paused: ${err}` : "";
    renderTranscripts();
  });

// Move / hide / log-it work on a list of transcripts, so the selection bar and the
// per-row "⋯" menu share one code path.
const LAST_MOVE_KEY = "lastMoveDest";

async function undoMove(vtts) {
  try {
    const r = await invoke("undo_move_transcripts", { vtts });
    await loadTranscripts();
    toast(r.moved ? `Moved ${r.moved} back.` : "Nothing to undo.", { error: r.skipped > 0 && !r.moved });
    if (r.errors.length) toast(r.errors.join("\n"), { error: true });
  } catch (e) {
    toast(`Couldn't undo:\n${e}`, { error: true });
  }
}

async function moveTranscripts(vtts) {
  // Start the picker where the last move went (OneDrive trees are slow to re-browse).
  const dest = await openDialog({ directory: true, multiple: false, defaultPath: localStorage.getItem(LAST_MOVE_KEY) || undefined });
  if (!dest) return;
  localStorage.setItem(LAST_MOVE_KEY, dest);
  try {
    const r = await invoke("move_transcripts", { vtts, dest });
    vtts.forEach((v) => selectedTranscripts.delete(v));
    await loadTranscripts();
    transcriptsNotice(`Moved ${r.moved}${r.skipped ? `, ${r.skipped} failed` : ""}. Duplicates and missing files are skipped.`);
    // The row stays in the list after a move, so say where it went (and why anything failed).
    const where = dest.split(/[\\/]/).filter(Boolean).pop() || dest;
    const msg = r.moved ? `Moved ${r.moved} to "${where}".` : "Nothing was moved.";
    toast([msg, r.skipped ? `${r.skipped} skipped or failed.` : "", ...r.errors].filter(Boolean).join("\n"), { error: !r.moved || r.skipped > 0, action: r.moved ? { label: "Undo", run: () => undoMove(r.moved_vtts) } : null });
  } catch (e) {
    messageDialog(`${e}`, { title: "Couldn't move", kind: "error" });
  }
}

async function hideTranscripts(vtts, hidden) {
  vtts.forEach((v) => selectedTranscripts.delete(v));
  try {
    await invoke("set_transcripts_hidden", { vtts, hidden });
  } catch (e) {
    return toast(`Couldn't ${hidden ? "hide" : "unhide"}:\n${e}`, { error: true });
  }
  await loadTranscripts();
  toast(`${hidden ? "Hid" : "Unhid"} ${vtts.length} transcript${vtts.length === 1 ? "" : "s"}.${hidden ? ' Use "Show hidden" to see them.' : ""}`);
}

// Writes a raw-note stub per transcript (no Claude, no tokens) and hides the row; /wiki-builder reads the transcript later.
// The first time, offers to do this automatically for future transcripts.
async function addToRaw(vtts) {
  try {
    const [added, skipped] = await invoke("add_transcripts_to_raw", { vtts });
    vtts.forEach((v) => selectedTranscripts.delete(v));
    await loadTranscripts();
    transcriptsNotice(
      added
        ? `Added ${added} to your raw notes${skipped ? `, ${skipped} skipped (duplicates, unconverted or already added)` : ""}. Run /wiki-builder to fold ${added === 1 ? "it" : "them"} in.`
        : "Nothing added: select converted, non-duplicate transcripts that aren't added yet.",
    );
    if (added) await offerRawRule();
  } catch (e) {
    messageDialog(`${e}`, { title: "Couldn't add to Second Brain", kind: "error" });
  }
}

async function offerRawRule() {
  const config = await invoke("get_config");
  if (config.raw_stub_offer_dismissed || (config.auto_rules ?? []).some((r) => r.actions?.includes("log-it"))) return;
  const yes = await confirmDialog("Add future transcripts to your raw notes automatically? You choose which categories. Nothing runs in Claude; /wiki-builder picks them up when you run it.", {
    title: "Automate this?",
    okLabel: "Set up rule",
    cancelLabel: "Not now",
  });
  await invoke("dismiss_raw_stub_offer");
  if (yes) openRuleModal(-1, "log-it");
}

// Interactive: voc-library-ingest shows its batch summary and waits for approval before writing to the shared
// vault. Badge only (the deep link can't confirm completion); the row stays visible and eligible for log-it.
async function vocTranscripts(vtts) {
  const rows = transcriptRows.filter((r) => vtts.includes(r.vtt) && !r.duplicate_of && r.md_exists && r.open_path);
  if (!rows.length) return transcriptsNotice("Nothing to send: select converted, non-duplicate transcripts.");
  const batch = rows.slice(0, LOGIT_MAX);
  const files = batch.map((r) => r.open_path);
  const prompt =
    files.length === 1
      ? `/voc-library-ingest ${files[0]}`
      : `Run /voc-library-ingest on these transcript files as one batch (these are Teams transcripts already converted to markdown):\n${files.join("\n")}`;
  try {
    await openUrl(`claude://code/new?q=${encodeURIComponent(prompt)}`);
  } catch (err) {
    return messageDialog(`Couldn't open Claude Desktop:\n${err}`, { title: "Process VoC", kind: "error" });
  }
  batch.forEach((r) => selectedTranscripts.delete(r.vtt));
  await invoke("mark_transcripts_voc", { vtts: batch.map((r) => r.vtt) });
  await loadTranscripts();
  transcriptsNotice(rows.length > LOGIT_MAX ? `Sent ${LOGIT_MAX} of ${rows.length} to VoC; select the rest and run again.` : `Sent ${batch.length} to VoC.`);
}

const LOGIT_MAX = 10; // one VoC launch per click, capped so the deep-link URL stays short
let vocReady = [];
document.querySelector("#transcripts-voc-ready-btn").addEventListener("click", () => vocTranscripts(vocReady));
const selectedList = () => [...selectedTranscripts];
document.querySelector("#transcripts-voc-sel").addEventListener("click", () => vocTranscripts(selectedList()));
document.querySelector("#transcripts-move-sel").addEventListener("click", () => moveTranscripts(selectedList()));
document.querySelector("#transcripts-hide-sel").addEventListener("click", () => hideTranscripts(selectedList(), !selectionAllHidden()));
document.querySelector("#transcripts-logit-sel").addEventListener("click", () => addToRaw(selectedList()));

transcriptsList.addEventListener("click", (e) => {
  const btn = e.target.closest(".t-expand");
  if (btn) toggleTranscriptDetail(btn.closest(".transcript-row").dataset.vtt);
});

// Per-row "⋯" menu: Open, Move…, Add to Second Brain, Hide/Unhide for that one transcript.
const rowMenu = document.querySelector("#row-menu");
const closeRowMenu = () => rowMenu.classList.add("hidden");
transcriptsList.addEventListener("click", (e) => {
  const btn = e.target.closest(".t-actions");
  if (!btn) return;
  e.stopPropagation();
  const vtt = btn.closest(".transcript-row").dataset.vtt;
  const r = transcriptRows.find((x) => x.vtt === vtt);
  if (!r) return;
  const items = [["open", "Open"]];
  if (r.open_path) items.push(["reveal", "Show in folder"]);
  if (!r.duplicate_of) {
    items.push(["move", "Move…"], ["logit", "Add to Second Brain"]);
    items.push(["voc", "Process VoC"]);
    // Skip/Queue only mean something once an automatic VoC rule is on.
    if (r.voc_skip || (!r.voc_ingested && vocRuleCovers(r))) items.push(r.voc_skip ? ["vocallow", "Queue for Auto VoC"] : ["vocskip", "Skip Auto VoC"]);
    items.push(r.hidden ? ["unhide", "Unhide"] : ["hide", "Hide"]);
  }
  rowMenu.innerHTML = items.map(([act, label]) => `<button role="menuitem" data-act="${act}">${label}</button>`).join("");
  rowMenu.dataset.vtt = vtt;
  const box = btn.getBoundingClientRect();
  rowMenu.style.top = `${box.bottom + 4}px`;
  rowMenu.style.left = `${Math.max(8, box.right - 150)}px`;
  rowMenu.classList.remove("hidden");
});
rowMenu.addEventListener("click", (e) => {
  const act = e.target.dataset.act;
  if (!act) return;
  const vtt = rowMenu.dataset.vtt;
  closeRowMenu();
  if (act === "open") openTranscript(vtt);
  else if (act === "reveal") {
    const r = transcriptRows.find((x) => x.vtt === vtt);
    // A missing file still has a last-known folder worth opening.
    (r.md_exists ? revealItemInDir(r.open_path) : openPath(r.open_path.replace(/[\\/][^\\/]*$/, ""))).catch((e) => toast(`Couldn't show the file:\n${e}`, { error: true }));
  }
  else if (act === "move") moveTranscripts([vtt]);
  else if (act === "logit") addToRaw([vtt]);
  else if (act === "voc") vocTranscripts([vtt]);
  else if (act === "vocskip" || act === "vocallow") invoke("set_transcripts_voc_skip", { vtts: [vtt], skip: act === "vocskip" }).then(loadTranscripts);
  else hideTranscripts([vtt], act === "hide");
});
document.addEventListener("click", closeRowMenu);
document.addEventListener("keydown", (e) => e.key === "Escape" && closeRowMenu());

// --- Auto rules: listed in Settings, edited in a modal. Saved as one ordered list. ---
let autoRules = [];
const ruleModal = document.querySelector("#rule-modal");
const rf = {
  scope: "category",
  series: new Set(), // checked series keys
  seriesAll: [], // [{key, title, category, count, last}]
  allCats: [],
  todosOk: false,
  destPath: null,
  editing: -1, // index in autoRules, or -1 for a new rule
  enabled: true,
  id: "",
  sinceTouched: false,
  q: (s) => ruleModal.querySelector(s),
  qa: (s) => [...ruleModal.querySelectorAll(s)],
};
let vocConsent = false;
const saveRules = async (rules) => {
  if (!vocConsent && rules.some((r) => r.enabled && r.actions?.includes("voc"))) {
    const ok = await confirmDialog(
      "Flagging VoC transcripts runs nothing by itself. When you click Process VoC, the VoC skill copies up to 5 flagged transcripts, including attendee names, into the shared VoC library that your team can read, after you approve its summary. Any category can be flagged, so check that a rule only matches customer or SME interviews. The VoC skill also asks you to confirm any call that does not look like an interview.\n\nTurn it on?",
      { title: "Flag for VoC", okLabel: "Turn on", cancelLabel: "Cancel" },
    );
    if (!ok) return;
    await invoke("set_voc_consent", { on: true });
    vocConsent = true;
  }
  await invoke("set_auto_rules", { rules });
  autoRules = rules;
  renderAutoRules();
};
const ACTIONS = { move: "Move", todo: "Create todo", "log-it": "Add to Second Brain", voc: "Flag for VoC", hide: "Hide" };
const ruleActions = () => rf.qa(".rule-action input:checked").map((i) => i.value);
const today = () => new Date().toISOString().slice(0, 10);
const ruleFromForm = () => {
  const actions = ruleActions();
  return {
    id: rf.id,
    actions,
    enabled: rf.enabled,
    dest: actions.includes("move") ? rf.destPath : null,
    scope: rf.scope,
    series: rf.scope === "series" ? [...rf.series] : [],
    mode: rf.q("#rule-mode").value,
    categories: rf.scope === "category" ? rf.qa("#rule-cats input:checked").map((i) => i.value) : [],
    after_days: Math.max(0, parseInt(rf.q("#rule-days").value, 10) || 0),
    since: rf.q("#rule-since").value || null,
  };
};
async function refreshRulePreview() {
  const rule = ruleFromForm();
  const idx = rf.editing >= 0 ? rf.editing : autoRules.length;
  const list = rf.editing >= 0 ? autoRules.map((r, i) => (i === idx ? rule : r)) : [...autoRules, rule];
  const out = rf.q("#rule-preview");
  rf.q("#rule-actions-hint").classList.toggle("hidden", rule.actions.length > 0);
  if (!rule.actions.length) return (out.textContent = "");
  if (rule.actions.includes("move") && !rule.dest) return (out.textContent = "Choose a folder first.");
  const counts = await invoke("preview_auto_rule", { rules: list, idx });
  const verb = { move: "move", todo: "get a todo", "log-it": "be added to your raw notes", voc: "be flagged for VoC", hide: "be hidden" };
  out.textContent = `When this rule is on: ${counts.map(([a, n]) => `${n} existing file(s) would ${verb[a]}`).join("; ")}.`;
}
const setDaysLabel = () => (rf.q("#rule-days-label").textContent = ruleActions().includes("hide") ? "since the meeting date" : "after conversion (0 = right away)");
// Multi-select dropdown: the button shows what is picked; the panel holds the checkbox list.
const msText = (names, empty) => (names.length ? (names.length <= 2 ? names.join(", ") : `${names[0]} + ${names.length - 1} more`) : empty);
function syncMode() {
  const m = rf.q("#rule-mode").value;
  rf.qa(".mode-card").forEach((b) => {
    b.classList.toggle("on", b.dataset.mode === m);
    b.setAttribute("aria-checked", String(b.dataset.mode === m));
  });
}
rf.qa(".mode-card").forEach((b) =>
  b.addEventListener("click", () => {
    rf.q("#rule-mode").value = b.dataset.mode;
    syncMode();
    rf.q("#rule-mode").dispatchEvent(new Event("change", { bubbles: true }));
  }),
);
function updateRuleSummaries() {
  const titles = new Map(rf.seriesAll.map((s) => [s.key, s.title]));
  rf.q("#rule-series-box .ms-text").textContent = msText([...rf.series].map((k) => titles.get(k) ?? k), "Choose series…");
  rf.q("#rule-cats-box .ms-text").textContent = msText(rf.qa("#rule-cats input:checked").map((i) => i.value), "Choose categories…");
}
function closeMs(except) {
  rf.qa(".ms-panel").forEach((p) => p !== except && p.classList.add("hidden"));
}
function renderSeries() {
  const q = rf.q("#rule-series-q").value.trim().toLowerCase();
  const known = new Set(rf.seriesAll.map((s) => s.key));
  const all = [...rf.seriesAll, ...[...rf.series].filter((k) => !known.has(k)).map((k) => ({ key: k, title: k, category: "", count: 0, last: null }))];
  const rows = all.filter((s) => !q || s.title.toLowerCase().includes(q));
  rf.q("#rule-series").innerHTML = rows.length
    ? rows.map((s) => `<label><input type="checkbox" value="${escapeHtml(s.key)}"${rf.series.has(s.key) ? " checked" : ""} /> ${escapeHtml(s.title)} <span class="muted">${s.category ? `${escapeHtml(s.category)} · ` : ""}${s.count ? `${s.count} meetings` : "not seen recently"}${s.last ? ` · last ${escapeHtml(s.last)}` : ""}</span></label>`).join("")
    : '<span class="muted">No recurring series yet. A series appears once a meeting title has shown up twice.</span>';
  updateRuleSummaries();
}
function syncRuleForm() {
  const acts = ruleActions();
  rf.qa(".seg-btn").forEach((b) => {
    b.classList.toggle("on", b.dataset.scope === rf.scope);
    b.setAttribute("aria-checked", String(b.dataset.scope === rf.scope));
  });
  rf.q("#rule-series-box").classList.toggle("hidden", rf.scope !== "series");
  rf.q("#rule-cat-box").classList.toggle("hidden", rf.scope !== "category");
  rf.q("#rule-dest-line").classList.toggle("hidden", !acts.includes("move"));
  rf.q("#rule-todo-tag").classList.toggle("hidden", rf.todosOk);
  rf.q('.rule-action[data-a="todo"] input').disabled = !rf.todosOk;
  rf.qa(".rule-action").forEach((l) => l.classList.toggle("on", l.querySelector("input").checked));
  setDaysLabel();
  if (acts.includes("hide") && !parseInt(rf.q("#rule-days").value, 10)) rf.q("#rule-days").value = 30;
  // A rule that writes notes or todos must never back-fill history by accident: default "from" to today until the user edits it.
  if (rf.editing < 0 && !rf.sinceTouched && (acts.includes("todo") || acts.includes("log-it"))) rf.q("#rule-since").value = today();
}
async function openRuleModal(index, presetAction) {
  const [cats, series, todo] = await Promise.all([invoke("get_transcript_categories"), invoke("get_transcript_series"), invoke("todos_setup_check").catch(() => null)]);
  const r = index >= 0 ? autoRules[index] : { id: crypto.randomUUID().slice(0, 8), enabled: true, dest: null, scope: "category", series: [], mode: "include", categories: [], after_days: 0, since: null, actions: presetAction ? [presetAction] : [] };
  Object.assign(rf, { editing: index, id: r.id, enabled: r.enabled, destPath: r.dest, scope: r.scope === "series" ? "series" : "category", series: new Set(r.series ?? []), seriesAll: series, allCats: cats, todosOk: !!todo?.ok, sinceTouched: index >= 0 });
  rf.qa(".rule-action input").forEach((i) => (i.checked = (r.actions ?? []).includes(i.value)));
  rf.q("#rule-dest").textContent = r.dest ?? "no folder chosen";
  rf.q("#rule-mode").value = r.mode;
  rf.q("#rule-days").value = r.after_days;
  rf.q("#rule-since").value = r.since ?? "";
  rf.q("#rule-series-q").value = "";
  rf.q("#rule-cats").innerHTML = cats.map((c) => `<label><input type="checkbox" value="${escapeHtml(c)}"${(r.categories ?? []).includes(c) ? " checked" : ""} /> ${escapeHtml(c)}</label>`).join("");
  renderSeries();
  closeMs();
  syncRuleForm();
  syncMode();
  updateRuleSummaries();
  ruleOpener = document.activeElement;
  ruleModal.classList.remove("hidden");
  rf.q("input, select, button")?.focus();
  refreshRulePreview();
}
let ruleOpener = null;
const closeRuleModal = () => {
  if (ruleModal.classList.contains("hidden")) return;
  ruleModal.classList.add("hidden");
  ruleOpener?.focus?.();
};
// Tab stays inside the open rule modal.
ruleModal.addEventListener("keydown", (e) => {
  if (e.key !== "Tab") return;
  const f = [...ruleModal.querySelectorAll("button, input, select, textarea, a[href]")].filter((x) => !x.disabled && x.offsetParent);
  if (!f.length) return;
  const first = f[0], last = f[f.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});
document.querySelector("#add-rule-btn").addEventListener("click", () => openRuleModal(-1));
document.querySelector("#rule-cancel").addEventListener("click", closeRuleModal);
ruleModal.addEventListener("click", (e) => e.target === ruleModal && closeRuleModal());
document.addEventListener("keydown", (e) => e.key === "Escape" && closeRuleModal());
document.querySelector("#rule-dest-btn").addEventListener("click", async (e) => {
  e.preventDefault();
  const dest = await openDialog({ directory: true, multiple: false });
  if (!dest) return;
  rf.destPath = dest;
  rf.q("#rule-dest").textContent = dest;
  refreshRulePreview();
});
rf.q("#rule-since").addEventListener("input", () => (rf.sinceTouched = true));
rf.q("#rule-series-q").addEventListener("input", renderSeries);
rf.qa(".seg-btn").forEach((b) => b.addEventListener("click", () => ((rf.scope = b.dataset.scope), syncRuleForm(), refreshRulePreview())));
rf.qa(".ms-btn").forEach((b) =>
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    const panel = b.nextElementSibling;
    closeMs(panel);
    panel.classList.toggle("hidden");
  }),
);
ruleModal.addEventListener("click", (e) => e.target.closest(".ms") || closeMs());
rf.q("#rule-series").addEventListener("change", (e) => {
  e.target.checked ? rf.series.add(e.target.value) : rf.series.delete(e.target.value);
  updateRuleSummaries();
  refreshRulePreview();
});
ruleModal.addEventListener("change", (e) => {
  if (e.target.closest("#rule-series")) return;
  updateRuleSummaries();
  syncRuleForm();
  refreshRulePreview();
});
document.querySelector("#rule-save").addEventListener("click", async () => {
  const rule = ruleFromForm();
  const warn = (m) => messageDialog(m, { title: "Can't save rule", kind: "warning" });
  if (!rule.actions.length) return warn("Tick at least one action.");
  if (rule.actions.includes("move") && !rule.dest) return warn("Choose a destination folder first.");
  if (rule.actions.includes("log-it") && !(await invoke("get_config")).raw_path) return warn("Choose your raw folder in Settings first.");
  if (rule.scope === "series" && !rule.series.length) return warn("Tick at least one series.");
  if (rule.scope === "category" && !rule.categories.length && rule.mode === "include") return warn("Tick at least one category, or switch to \"Everything except these categories\".");
  const rules = [...autoRules];
  if (rf.editing >= 0) rules[rf.editing] = rule;
  else rules.push(rule);
  try {
    await saveRules(rules);
    closeRuleModal();
  } catch (e) {
    warn(`${e}`);
  }
});

// One sentence per rule: scope chip, what it matches, then an action chip per action.
function renderAutoRules() {
  const list = document.querySelector("#auto-rules-list");
  list.innerHTML = autoRules.length ? "" : '<p class="hint muted">No rules yet.</p>';
  autoRules.forEach((r, i) => {
    const series = r.scope === "series";
    const names = series ? r.series : r.categories;
    const what = series ? names.join(", ") : r.mode === "exclude" ? `everything except ${names.join(", ") || "nothing"}` : names.join(", ");
    const chips = (r.actions ?? []).map((a) => `<span class="rule-chip">${ACTIONS[a] ?? escapeHtml(a)}</span>`).join(" ");
    const meta = [r.dest && r.actions?.includes("move") ? `to ${escapeHtml(r.dest)}` : "", r.after_days ? `${r.actions?.includes("hide") ? "older than" : "after"} ${r.after_days} d` : "", r.since ? `from ${escapeHtml(r.since)}` : ""].filter(Boolean).join(" · ");
    const row = document.createElement("div");
    row.className = "auto-rule-row";
    row.innerHTML = `
      <input type="checkbox" class="rule-on" aria-label="Enabled"${r.enabled ? " checked" : ""} />
      <span class="auto-rule-text"><span class="rule-chip rule-scope">${series ? "Series" : "Category"}</span> ${escapeHtml(what)} → ${chips}${meta ? `<br /><span class="muted">${meta}</span>` : ""}</span>
      <button class="topbar-btn rule-edit">Edit</button>
      <button class="topbar-btn rule-del">Delete</button>`;
    row.querySelector(".rule-on").addEventListener("change", (e) => saveRules(autoRules.map((x, j) => (j === i ? { ...x, enabled: e.target.checked } : x))));
    row.querySelector(".rule-edit").addEventListener("click", () => openRuleModal(i));
    row.querySelector(".rule-del").addEventListener("click", async () => {
      if (await confirmDialog("Delete this rule? Files it already moved stay where they are.", { title: "Delete rule", okLabel: "Delete", cancelLabel: "Keep" })) {
        saveRules(autoRules.filter((_, j) => j !== i));
      }
    });
    list.appendChild(row);
  });
}

// Settings hosts the rules; the Transcripts page just links there.
document.querySelector("#transcripts-rules-btn").addEventListener("click", async () => {
  await showSettingsView("transcripts");
  document.querySelector("#auto-rules-anchor").scrollIntoView({ block: "start" });
});

document.querySelector("#transcripts-clear-sel").addEventListener("click", () => {
  selectedTranscripts.clear();
  renderTranscripts();
});
document.querySelector("#transcripts-view-shared").addEventListener("click", async () => {
  const status = await invoke("get_audit_status");
  if (status.events_file) openPath(status.events_file).catch((e) => messageDialog(`${e}`, { title: "Couldn't open file", kind: "error" }));
  else messageDialog("Nothing has been shared yet — no category fixes or unmatched titles so far.", { title: "What's shared" });
});

function showTranscriptsView() {
  showView("transcripts");
  loadTranscripts();
}

let transcriptsScroll = 0;

// Double-click (or Enter) opens the converted markdown in the viewer; a duplicate
// opens its original (the Rust side resolves open_path). Back restores scroll.
function openTranscript(vtt) {
  const row = transcriptRows.find((r) => r.vtt === vtt);
  if (row) openTranscriptRow(row, "transcripts");
}
// One path for the Transcripts page and Home, so the count (number only, no title) is bumped once per open.
function openTranscriptRow(row, returnTo) {
  if (!row.md_exists) {
    transcriptsNotice(row.open_path ? "That markdown file is missing — it was moved or deleted." : "Not converted yet — try again in a moment.");
    return;
  }
  transcriptsScroll = transcriptsView.scrollTop;
  invoke("audit_count", { field: "hub_transcripts_opened" }).catch(() => {}); // quiet: usage counter, a failed count changes nothing for the user
  openInViewer(row.open_path, returnTo);
}

const onTranscriptRow = (e) => (e.target.closest("button, input, select, label") ? null : e.target.closest(".transcript-row"));
transcriptsList.addEventListener("dblclick", (e) => {
  const li = onTranscriptRow(e);
  if (li) openTranscript(li.dataset.vtt);
});
transcriptsList.addEventListener("keydown", (e) => {
  const li = onTranscriptRow(e);
  if (!li) return;
  const r = transcriptRows.find((x) => x.vtt === li.dataset.vtt);
  if (e.key === "Enter") openTranscript(li.dataset.vtt);
  // → / ← open and close the AI summary on rows that have one.
  else if (r?.header && e.target === li && ((e.key === "ArrowRight") === !expandedTranscripts.has(li.dataset.vtt)) && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
    e.preventDefault();
    toggleTranscriptDetail(li.dataset.vtt);
  }
});
const resetPage = () => {
  transcriptsPage = 0;
  renderTranscripts();
};
transcriptsShowDups.addEventListener("change", resetPage);
transcriptsShowHidden.addEventListener("change", resetPage);
transcriptsOnlyMoved.addEventListener("change", resetPage);
transcriptsSearch.addEventListener("input", resetPage);
document.querySelector("#transcripts-prev").addEventListener("click", () => {
  transcriptsPage--;
  renderTranscripts();
  transcriptsView.scrollTop = 0;
});
document.querySelector("#transcripts-next").addEventListener("click", () => {
  transcriptsPage++;
  renderTranscripts();
  transcriptsView.scrollTop = 0;
});

document.querySelector("#transcripts-setup-btn").addEventListener("click", async () => {
  const found = await invoke("autodetect_transcripts");
  let path = null;
  if (found && (await confirmDialog(`Use this folder?\n\n${found}`, { title: "Transcripts folder", okLabel: "Use this folder", cancelLabel: "Choose another…" }))) {
    path = found;
  } else {
    path = await openDialog({ directory: true, multiple: false });
  }
  if (!path) return;
  try {
    await invoke("set_transcripts_path", { path });
  } catch (e) {
    messageDialog(`${e}`, { title: "Couldn't use that folder", kind: "error" });
    return;
  }
  await loadTranscripts();
  transcriptsNotice("Converting transcripts…");
});

// --- Markdown viewer (read-only) ---

let currentViewerPath = null;
let viewerReturnTo = "search"; // "search" | "map" | "transcripts" — which view the viewer's Back button returns to

// Resolves a markdown-relative image src (e.g. "images/foo.png",
// "../assets/x.png") against the source file's own directory, then rewrites
// it through convertFileSrc so the webview's asset protocol can load it.
// Skips anything already absolute or already a URL. POSIX-style path joining
// only (`/` separators) — matches how this vault is actually laid out.
function resolveImageSrc(src, sourceDir) {
  if (/^([a-z]+:|\/)/i.test(src)) return src; // already absolute or a URL scheme
  const parts = sourceDir.split("/").filter(Boolean);
  for (const segment of src.split("/")) {
    if (segment === "." || segment === "") continue;
    if (segment === "..") parts.pop();
    else parts.push(segment);
  }
  return "/" + parts.join("/");
}

// Wikilink navigation: the pages visited before the current one, so Back walks them in reverse.
let viewerHistory = [];

// opts.keepHistory: re-render or step within the same reading session (link click, Back, Save).
async function openInViewer(path, returnTo = "search", opts = {}) {
  if (!opts.keepHistory && /[\\/]wikis[\\/]/.test(path)) invoke("audit_count", { field: "hub_wikis_opened" }).catch(() => {}); // quiet: usage counter, a failed count changes nothing for the user
  viewerReturnTo = returnTo;
  if (!opts.keepHistory) viewerHistory = [];
  // A record opened from Subscribers renders through subscriber_record (strips raw data) and is read-only:
  // the sync overwrites edits.
  const subId = opts.subscriberId ?? (returnTo === "subscribers" ? path?.match(/[\\/]subscribers[\\/][^\\/]* - (\d+)\.md$/)?.[1] : undefined);
  let doc;
  try {
    doc = subId ? await invoke("subscriber_record", { id: subId }) : await invoke("render_markdown", { path });
  } catch (e) {
    notifyError(`Couldn't open file:\n${path}\n\n${e}`);
    return;
  }
  // Count only: no id or name. Back and re-renders (keepHistory) are not new opens.
  if (subId && !opts.keepHistory) invoke("audit_count", { field: "hub_subscribers_opened" }).catch(() => {}); // quiet: usage counter, a failed count changes nothing for the user
  currentViewerPath = doc.source_path;
  viewerTitleEl.textContent = doc.title;
  viewerContentEl.innerHTML = doc.html;

  // Opening it externally would just bounce back here (this app is the OS
  // default handler), so hide the button rather than have it look inert.
  // `is_default_md_handler` returns null on Windows (no query available) —
  // keep the button in that case, matching the settings section's fallback.
  const isDefault = await invoke("is_default_md_handler");
  viewerOpenExternalBtn.classList.toggle("hidden", isDefault === true);

  const sourceDir = doc.source_path.slice(0, doc.source_path.lastIndexOf("/"));
  for (const img of viewerContentEl.querySelectorAll("img")) {
    const src = img.getAttribute("src");
    if (src) img.src = convertFileSrc(resolveImageSrc(src, sourceDir));
  }

  exitEdit();
  viewerEditBtn.classList.toggle("hidden", !!subId || !(await invoke("can_edit_markdown", { path: doc.source_path })));
  await renderBacklinks(doc.source_path);
  showViewer();
  viewerContentEl.scrollTop = 0;
  if (opts.section) scrollToSection(opts.section);
}

// The index stores a section's heading as raw markdown; match it to the rendered heading by plain text (`plainHeading`).
// shortcut: the first heading with that text wins when a file repeats one, upgrade if that bites.
function scrollToSection(name) {
  const want = plainHeading(name);
  const h = [...viewerContentEl.querySelectorAll("h1,h2,h3,h4,h5,h6")].find((x) => plainHeading(x.textContent) === want);
  h?.scrollIntoView({ block: "start" });
}

async function renderBacklinks(path) {
  const links = await invoke("get_backlinks", { path });
  if (!links.length) return;
  const nav = document.createElement("nav");
  nav.className = "backlinks";
  nav.innerHTML = `<h3>Linked from (${links.length})</h3>`;
  for (const l of links) {
    const a = document.createElement("a");
    a.textContent = l.title;
    a.addEventListener("click", () => followLink(l.path));
    nav.appendChild(a);
  }
  viewerContentEl.appendChild(nav);
}

function followLink(path) {
  if (/[\\/]wikis[\\/]/.test(path)) invoke("audit_count", { field: "hub_wikis_opened" }).catch(() => {}); // quiet: usage counter, a failed count changes nothing for the user
  if (currentViewerPath) viewerHistory.push(currentViewerPath);
  openInViewer(path, viewerReturnTo, { keepHistory: true });
}

viewerContentEl.addEventListener("click", async (e) => {
  const a = e.target.closest("a.wikilink");
  if (!a) return;
  e.preventDefault();
  const target = a.dataset.target;
  // Subscriber records link each other as "<Name> - <id>"; they live in the shared vault, so open them by id.
  const subId = viewerReturnTo === "subscribers" && target.match(/ - (\d+)$/)?.[1];
  if (subId) {
    if (currentViewerPath) viewerHistory.push(currentViewerPath);
    return openInViewer(null, "subscribers", { subscriberId: subId, keepHistory: true });
  }
  const path = await invoke("resolve_wikilink", { target });
  if (path) followLink(path);
  else toast(`No wiki named "${target}" in the vault.`, { error: true });
});

function showViewer() {
  showView("viewer");
}

// --- Source editing: plain textarea of the raw body (frontmatter held aside and
// written back verbatim, so [[wikilinks]] and metadata round-trip untouched).
// Explicit Save only (button or Cmd/Ctrl+S) — no autosave/undo, per v0.3.0. ---

const viewerEditBtn = document.querySelector("#viewer-edit-btn");
const viewerCopyBtn = document.querySelector("#viewer-copy-btn");
const viewerSaveBtn = document.querySelector("#viewer-save-btn");
const viewerAskBtn = document.querySelector("#viewer-ask-claude-btn");
const viewerCancelBtn = document.querySelector("#viewer-cancel-btn");
const viewerEditor = document.querySelector("#viewer-editor");
let editHeader = "";
let editOriginal = "";

const isEditing = () => !viewerEditor.classList.contains("hidden");
const isDirty = () => isEditing() && viewerEditor.value !== editOriginal;

function exitEdit() {
  viewerEditor.classList.add("hidden");
  viewerContentEl.classList.remove("hidden");
  viewerSaveBtn.classList.add("hidden");
  viewerCancelBtn.classList.add("hidden");
  viewerEditBtn.classList.remove("hidden");
  viewerAskBtn.classList.remove("hidden");
  viewerCopyBtn.classList.remove("hidden");
}

async function startEdit() {
  let doc;
  try {
    doc = await invoke("read_for_edit", { path: currentViewerPath });
  } catch (e) {
    messageDialog(`${e}`, { title: "Couldn't open for editing", kind: "error" });
    return;
  }
  editHeader = doc.header;
  editOriginal = doc.body;
  viewerEditor.value = doc.body;
  viewerContentEl.classList.add("hidden");
  viewerEditor.classList.remove("hidden");
  viewerEditBtn.classList.add("hidden");
  viewerAskBtn.classList.add("hidden");
  viewerCopyBtn.classList.add("hidden");
  viewerSaveBtn.classList.remove("hidden");
  viewerCancelBtn.classList.remove("hidden");
  viewerEditor.focus();
}

// Copy the page as plain markdown text (frontmatter left out) for Teams, Slack and the like.
// Subscriber records are read from the rendered page instead: the raw file holds data the viewer strips on purpose.
async function copyMarkdown() {
  let text;
  try {
    text = viewerReturnTo === "subscribers" ? viewerContentEl.innerText : (await invoke("read_for_edit", { path: currentViewerPath })).body.trim();
  } catch (e) {
    return toast(`Couldn't copy: ${e}`, { error: true });
  }
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const t = document.createElement("textarea"); // fallback when the webview refuses the clipboard API
    t.value = text; document.body.appendChild(t); t.select(); document.execCommand("copy"); t.remove();
  }
  toast(`Copied ${text.split("\n").length} lines as plain text`);
}

async function saveEdit() {
  if (!isEditing()) return;
  const body = viewerEditor.value;
  try {
    await invoke("write_for_edit", { path: currentViewerPath, header: editHeader, body });
  } catch (e) {
    // Keep the buffer open so nothing typed is lost (e.g. read-only wikis/ for non-owners).
    messageDialog(`${e}`, { title: "Couldn't save", kind: "error" });
    return;
  }
  await openInViewer(currentViewerPath, viewerReturnTo, { keepHistory: true }); // re-render; also leaves edit mode
}

// Resolves false if the user chose to keep editing. Native dialog: the webview's
// window.confirm() is silently ignored (returns false) in Tauri.
async function confirmLeaveEdit() {
  return !isDirty() || confirmDialog("Discard unsaved changes?", { title: "Unsaved changes", okLabel: "Discard", cancelLabel: "Keep editing" });
}

// --- Vault Neural Map: force-directed graph of [[wikilink]] cross-references,
// node radius by word count. Physics tuned against this vault's real link
// density (denser than a single-vault slice usually is) — see graph.rs /
// get_vault_graph for the node/edge source. ---

const mapCanvas = document.querySelector("#map-canvas");
const mapCtx = mapCanvas.getContext("2d");
const mapTooltip = document.querySelector("#map-tooltip");
const mapStatsEl = document.querySelector("#map-stats");

const MAP_ACCENT = "#396cd8";
const MAP_REPULSION_K = 26000,
  MAP_SPRING_K = 0.015,
  MAP_REST_LENGTH = 320,
  MAP_CHILD_REST_LENGTH = 190, // hub-child pairs sit closer so each wiki family clusters
  MAP_CENTER_K = 0.004,
  MAP_VELOCITY_DECAY = 0.6,
  MAP_ALPHA_DECAY = 0.0175,
  MAP_ALPHA_MIN = 0.001,
  MAP_MAX_SPEED = 40,
  MAP_COLLIDE_PAD = 34,
  MAP_COLLIDE_K = 0.9,
  MAP_RMIN = 4,
  MAP_RMAX = 18;

const mapState = {
  nodes: [],
  edges: [],
  adjacency: new Map(),
  view: { x: 0, y: 0, k: 1 },
  alpha: 1,
  dragNode: null,
  panning: false,
  panStart: null,
  viewStart: null,
  hovered: null,
  selected: null,
  match: null, // Set of node ids matching the map search, or null when no search is active
  dpr: 1,
  running: false,
};

function mapRadiusFor(words, wMin, wMax) {
  if (wMax === wMin) return (MAP_RMIN + MAP_RMAX) / 2;
  const t = Math.sqrt((words - wMin) / (wMax - wMin));
  return MAP_RMIN + t * (MAP_RMAX - MAP_RMIN);
}

function mapTick() {
  const s = mapState;
  s.alpha = Math.max(MAP_ALPHA_MIN, s.alpha * (1 - MAP_ALPHA_DECAY));
  for (let i = 0; i < s.nodes.length; i++) {
    for (let j = i + 1; j < s.nodes.length; j++) {
      const a = s.nodes[i],
        b = s.nodes[j];
      const dx = a.x - b.x,
        dy = a.y - b.y;
      const distSq = dx * dx + dy * dy || 0.01,
        dist = Math.sqrt(distSq);
      const f = (MAP_REPULSION_K / distSq) * s.alpha;
      const fx = (dx / dist) * f,
        fy = (dy / dist) * f;
      a.vx += fx;
      a.vy += fy;
      b.vx -= fx;
      b.vy -= fy;
      const minDist = a.r + b.r + MAP_COLLIDE_PAD;
      if (dist < minDist) {
        const push = (minDist - dist) * MAP_COLLIDE_K;
        const cfx = (dx / dist) * push,
          cfy = (dy / dist) * push;
        a.vx += cfx;
        a.vy += cfy;
        b.vx -= cfx;
        b.vy -= cfy;
      }
    }
  }
  for (const e of s.edges) {
    const dx = e.t.x - e.s.x,
      dy = e.t.y - e.s.y;
    const dist = Math.sqrt(dx * dx + dy * dy) || 0.01;
    const f = MAP_SPRING_K * (dist - (e.child ? MAP_CHILD_REST_LENGTH : MAP_REST_LENGTH)) * s.alpha;
    const fx = (dx / dist) * f,
      fy = (dy / dist) * f;
    e.s.vx += fx;
    e.s.vy += fy;
    e.t.vx -= fx;
    e.t.vy -= fy;
  }
  for (const n of s.nodes) {
    if (n.fx != null) {
      n.x = n.fx;
      n.y = n.fy;
      n.vx = 0;
      n.vy = 0;
      continue;
    }
    n.vx += -n.x * MAP_CENTER_K * s.alpha;
    n.vy += -n.y * MAP_CENTER_K * s.alpha;
    n.vx *= MAP_VELOCITY_DECAY;
    n.vy *= MAP_VELOCITY_DECAY;
    const speed = Math.hypot(n.vx, n.vy);
    if (speed > MAP_MAX_SPEED) {
      n.vx *= MAP_MAX_SPEED / speed;
      n.vy *= MAP_MAX_SPEED / speed;
    }
    n.x += n.vx;
    n.y += n.vy;
  }
}

function mapScreenToWorld(sx, sy) {
  const v = mapState.view;
  return [(sx - v.x) / v.k, (sy - v.y) / v.k];
}

function mapHitTest(sx, sy) {
  const [wx, wy] = mapScreenToWorld(sx, sy);
  let best = null,
    bestD = Infinity;
  for (const n of mapState.nodes) {
    const d = (wx - n.x) ** 2 + (wy - n.y) ** 2;
    const rr = (n.r + 3) ** 2;
    if (d <= rr && d < bestD) {
      best = n;
      bestD = d;
    }
  }
  return best;
}

function mapFitToView() {
  const rect = mapCanvas.parentElement.getBoundingClientRect();
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const n of mapState.nodes) {
    minX = Math.min(minX, n.x - n.r);
    maxX = Math.max(maxX, n.x + n.r);
    minY = Math.min(minY, n.y - n.r);
    maxY = Math.max(maxY, n.y + n.r);
  }
  if (!isFinite(minX)) return;
  const w = Math.max(1, maxX - minX),
    h = Math.max(1, maxY - minY);
  const k = Math.min(4, Math.max(0.2, Math.min(rect.width / w, rect.height / h) * 0.82));
  mapState.view.k = k;
  mapState.view.x = rect.width / 2 - ((minX + maxX) / 2) * k;
  mapState.view.y = rect.height / 2 - ((minY + maxY) / 2) * k;
}

function mapDraw() {
  const rect = mapCanvas.parentElement.getBoundingClientRect();
  const dpr = mapState.dpr,
    v = mapState.view;
  const isDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const ink = isDark ? "#f0f0f0" : "#0f0f0f";
  const inkMuted = isDark ? "#aaa" : "#777";
  const border = isDark ? "rgba(240,240,240,0.14)" : "rgba(15,15,15,0.12)";

  mapCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  mapCtx.clearRect(0, 0, rect.width, rect.height);
  mapCtx.setTransform(v.k * dpr, 0, 0, v.k * dpr, v.x * dpr, v.y * dpr);

  const selected = mapState.selected,
    hovered = mapState.hovered;
  const dimming = !!selected;
  const activeSet = selected ? mapState.adjacency.get(selected.id) : null;
  const match = mapState.match,
    matching = !!match;

  for (const e of mapState.edges) {
    const involved = selected && (e.s === selected || e.t === selected);
    mapCtx.lineWidth = (e.child ? 2.4 : 1) / v.k;
    mapCtx.strokeStyle = dimming ? (involved ? MAP_ACCENT : border) : e.child ? MAP_ACCENT : border;
    const edgeOut = matching && !(match.has(e.s.id) && match.has(e.t.id));
    mapCtx.globalAlpha = edgeOut ? 0.06 : dimming && !involved ? 0.1 : involved ? 0.65 : e.child ? 0.3 : 0.45;
    mapCtx.beginPath();
    mapCtx.moveTo(e.s.x, e.s.y);
    mapCtx.lineTo(e.t.x, e.t.y);
    mapCtx.stroke();
  }
  mapCtx.globalAlpha = 1;

  for (const n of mapState.nodes) {
    const dim = dimming && n !== selected && !(activeSet && activeSet.has(n.id));
    const grey = matching && !match.has(n.id);
    mapCtx.globalAlpha = grey ? 0.35 : dim ? 0.3 : 1;
    mapCtx.beginPath();
    mapCtx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
    mapCtx.fillStyle = grey ? (isDark ? "#666" : "#bbb") : MAP_ACCENT;
    mapCtx.fill();
    if (n.hub) {
      // Ring marks a hub wiki (lists children under "## Child wikis").
      mapCtx.lineWidth = 1.5 / v.k;
      mapCtx.strokeStyle = grey ? (isDark ? "#666" : "#bbb") : MAP_ACCENT;
      mapCtx.beginPath();
      mapCtx.arc(n.x, n.y, n.r + 4 / v.k, 0, Math.PI * 2);
      mapCtx.stroke();
    }
    if (n === selected || n === hovered) {
      mapCtx.lineWidth = 1.5 / v.k;
      mapCtx.strokeStyle = ink;
      mapCtx.stroke();
    }
    mapCtx.globalAlpha = 1;
  }

  const showLabels = v.k > 0.9;
  mapCtx.font = 11 / v.k + "px " + getComputedStyle(document.body).fontFamily;
  mapCtx.textBaseline = "top";
  for (const n of mapState.nodes) {
    const isFocus = n === hovered || n === selected;
    const hit = matching && match.has(n.id);
    if (matching && !hit && !isFocus) continue; // greyed nodes carry no label
    if (!showLabels && !isFocus && !hit) continue;
    const dim = dimming && n !== selected && !(activeSet && activeSet.has(n.id));
    if (dim && !isFocus) continue;
    mapCtx.fillStyle = isFocus ? ink : inkMuted;
    mapCtx.fillText(n.id, n.x + n.r + 4 / v.k, n.y - 5 / v.k);
  }
}

function mapFrame() {
  if (!mapState.running) return;
  const active = mapState.dragNode || mapState.alpha > MAP_ALPHA_MIN;
  if (active) mapTick();
  mapDraw();
  requestAnimationFrame(mapFrame);
}

function mapResize() {
  mapState.dpr = Math.max(1, window.devicePixelRatio || 1);
  const rect = mapCanvas.parentElement.getBoundingClientRect();
  mapCanvas.width = rect.width * mapState.dpr;
  mapCanvas.height = rect.height * mapState.dpr;
  mapCanvas.style.width = rect.width + "px";
  mapCanvas.style.height = rect.height + "px";
}

function rebuildMapSim(graphData) {
  const byId = new Map();
  const words = graphData.nodes.map((n) => n.words);
  const wMin = Math.min(...words, 0),
    wMax = Math.max(...words, 0);
  const nodes = graphData.nodes.map((n) => {
    const angle = Math.random() * Math.PI * 2,
      r = Math.random() * 500;
    const node = {
      id: n.id,
      words: n.words,
      path: n.path,
      hub: !!n.hub,
      r: mapRadiusFor(n.words, wMin, wMax),
      x: Math.cos(angle) * r,
      y: Math.sin(angle) * r,
      vx: 0,
      vy: 0,
      fx: null,
      fy: null,
      degree: 0,
    };
    byId.set(n.id, node);
    return node;
  });
  const edges = graphData.edges
    .filter((e) => byId.has(e.source) && byId.has(e.target))
    .map((e) => ({ s: byId.get(e.source), t: byId.get(e.target), child: e.kind === "child" }));
  edges.forEach((e) => {
    e.s.degree++;
    e.t.degree++;
  });
  const adjacency = new Map();
  nodes.forEach((n) => adjacency.set(n.id, new Set()));
  edges.forEach((e) => {
    adjacency.get(e.s.id).add(e.t.id);
    adjacency.get(e.t.id).add(e.s.id);
  });

  mapState.nodes = nodes;
  mapState.edges = edges;
  mapState.adjacency = adjacency;
  mapState.alpha = 1;
  mapState.selected = null;
  mapState.hovered = null;
  mapState.match = null;
  mapSearchEl.value = "";
  mapResize();
  for (let i = 0; i < 700; i++) mapTick();
  mapFitToView();
  mapStatsEl.textContent = mapStatsText();
  mapDraw();
}

// Map search: same engine as the Search page (search_vault); wikis that don't match turn grey.
const mapSearchEl = document.querySelector("#map-search");
let mapSearchSeq = 0;
function mapStatsText() {
  const n = mapState.nodes.length;
  if (mapState.match) return `${mapState.match.size} of ${n} wikis match`;
  const childLinks = mapState.edges.filter((e) => e.child).length;
  return `${n} wikis · ${mapState.edges.length} links` + (childLinks ? ` (${childLinks} hub→child, thick; ringed = hub)` : "");
}
async function runMapSearch() {
  const query = mapSearchEl.value.trim();
  const seq = ++mapSearchSeq;
  if (!query) {
    mapState.match = null;
  } else {
    let results = [];
    try {
      results = await invoke("search_vault", { query, family: null });
    } catch {
      results = [];
    }
    if (seq !== mapSearchSeq) return; // stale: user kept typing
    const stems = new Set(results.map((r) => r.path.split(/[\\/]/).pop().replace(/\.md$/i, "")));
    mapState.match = new Set(mapState.nodes.filter((n) => stems.has(n.id)).map((n) => n.id));
  }
  mapStatsEl.textContent = mapStatsText();
}
let mapSearchTimer;
mapSearchEl.addEventListener("input", () => {
  clearTimeout(mapSearchTimer);
  mapSearchTimer = setTimeout(runMapSearch, 150);
});
mapSearchEl.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && mapSearchEl.value) {
    mapSearchEl.value = "";
    runMapSearch();
    e.stopPropagation();
  }
});

// --- Link health tab: dead [[wikilinks]] and orphan pages, with a scoped "Fix with Claude" per row. ---
const mapHealthEl = document.querySelector("#map-health");
const mapCanvasWrap = mapCanvas.parentElement;
const mapCaptionEl = document.querySelector("#map-caption");

let mapTab = "graph"; // kept so Back from the viewer returns to the tab you left
function showMapTab(tab) {
  mapTab = tab;
  const health = tab === "health";
  markWikiTab(health ? "health" : "map");
  mapCanvasWrap.classList.toggle("hidden", health);
  mapCaptionEl.classList.toggle("hidden", health);
  mapStatsEl.classList.toggle("hidden", health);
  mapSearchEl.classList.toggle("hidden", health);
  mapHealthEl.classList.toggle("hidden", !health);
  if (health) renderLinkHealth();
}

function healthRow({ title, path, bodyHtml, writable, prompt, suggestPrompt }) {
  const li = document.createElement("div");
  li.className = "health-row";
  li.innerHTML = `
    <div class="health-main">
      <div class="health-pg">${escapeHtml(title)}${writable ? "" : '<span class="health-ro">view-only</span>'}</div>
      ${bodyHtml}
    </div>
    <button class="topbar-btn" data-act="open">Open</button>
    <button class="topbar-btn" data-act="fix">${writable ? "✦ Fix with Claude" : "✦ Suggest fix"}</button>`;
  li.querySelector('[data-act="open"]').addEventListener("click", () => openInViewer(path, "map"));
  li.querySelector('[data-act="fix"]').addEventListener("click", () => launchClaudeCommand(writable ? prompt : suggestPrompt));
  return li;
}

async function renderLinkHealth() {
  const h = await invoke("get_link_health");
  const total = h.broken.reduce((n, b) => n + b.targets.length, 0) + h.orphans.length;
  setHealthCount(total);
  mapHealthEl.innerHTML = "";
  const section = (text) => {
    const d = document.createElement("div");
    d.className = "health-sec";
    d.textContent = text;
    mapHealthEl.appendChild(d);
  };
  section(`Broken links · ${h.broken.reduce((n, b) => n + b.targets.length, 0)} on ${h.broken.length} page(s)`);
  if (!h.broken.length) mapHealthEl.insertAdjacentHTML("beforeend", '<p class="muted empty-note">None found.</p>');
  const writableOf = async (path) => invoke("can_edit_markdown", { path });
  for (const b of h.broken) {
    const writable = await writableOf(b.path);
    const dead = b.targets.map((t) => `<span class="health-dead">[[${escapeHtml(t.target)}]]</span>`).join("");
    const sugs = b.targets.filter((t) => t.suggestion).map((t) => `[[${escapeHtml(t.target)}]] → <b>${escapeHtml(t.suggestion)}</b>`);
    const list = b.targets.map((t) => `- [[${t.target}]]`).join("\n");
    mapHealthEl.appendChild(
      healthRow({
        title: b.title,
        path: b.path,
        writable,
        bodyHtml: `<div>${dead}</div><div class="health-sug">${sugs.length ? `Did you mean: ${sugs.join(", ")}` : "No close match; the page may not exist yet."}</div>`,
        prompt: `Fix the broken wikilinks in ${b.path}:\n${list}\nFor each, find the closest existing page and propose a retarget, or removal if nothing fits. Show me the changes and ask before editing. `,
        suggestPrompt: `/submit-suggestion The shared wiki ${b.title} (${b.path}) has broken wikilinks:\n${list}\nSuggest creating the missing page or retargeting/removing each link. `,
      }),
    );
  }
  section(`Orphans · ${h.orphans.length} page(s) with no inbound links`);
  if (!h.orphans.length) mapHealthEl.insertAdjacentHTML("beforeend", '<p class="muted empty-note">None found.</p>');
  for (const o of h.orphans) {
    const writable = await writableOf(o.path);
    mapHealthEl.appendChild(
      healthRow({
        title: o.title,
        path: o.path,
        writable,
        bodyHtml: `<div class="health-sug">${o.related.length ? `Links to: ${o.related.map(escapeHtml).join(", ")}` : "Links to no other page."}</div>`,
        prompt: `Nothing links to ${o.path}. Suggest which wiki should link to it${o.related.length ? ` (try ${o.related.join(" or ")})` : ""}, show me the exact line to add, and ask before editing. `,
        suggestPrompt: `/submit-suggestion The shared wiki ${o.title} (${o.path}) has no inbound links. Suggest which wiki should link to it${o.related.length ? ` (try ${o.related.join(" or ")})` : ""}. `,
      }),
    );
  }
}

// Search | Map | Link health: one strip per section (same markup), driven from here.
function markWikiTab(active) {
  for (const b of document.querySelectorAll(".wiki-tabs .pl-tab")) {
    const on = b.dataset.wtab === active;
    b.classList.toggle("on", on);
    b.setAttribute("aria-selected", on);
  }
}
function setHealthCount(total) {
  for (const el of document.querySelectorAll(".wiki-health-count")) {
    el.textContent = total;
    el.classList.toggle("hidden", total === 0);
  }
}
// The count must show on the Search tab too, so refresh it whenever either section opens.
function refreshHealthCount() {
  invoke("get_link_health")
    .then((h) => setHealthCount(h.broken.reduce((n, b) => n + b.targets.length, 0) + h.orphans.length))
    .catch(() => {});
}
document.querySelector(".app").addEventListener("click", (e) => {
  const b = e.target.closest(".wiki-tabs .pl-tab");
  if (!b) return;
  if (b.dataset.wtab === "search") showSearchView();
  else {
    mapTab = b.dataset.wtab === "health" ? "health" : "graph";
    showMapView();
  }
});

async function showMapView() {
  showView("map");
  showMapTab(mapTab);
  refreshHealthCount();
  const graphData = await invoke("get_vault_graph");
  rebuildMapSim(graphData);
  if (!mapState.running) {
    mapState.running = true;
    requestAnimationFrame(mapFrame);
  }
}

new ResizeObserver(() => {
  if (!mapView.classList.contains("hidden")) {
    mapResize();
    mapDraw();
  }
}).observe(mapCanvas.parentElement);

mapCanvas.addEventListener("mousedown", (e) => {
  const rect = mapCanvas.getBoundingClientRect();
  const sx = e.clientX - rect.left,
    sy = e.clientY - rect.top;
  const hit = mapHitTest(sx, sy);
  if (hit) {
    mapState.dragNode = hit;
    const [wx, wy] = mapScreenToWorld(sx, sy);
    hit.fx = wx;
    hit.fy = wy;
    mapState.alpha = Math.max(mapState.alpha, 0.3);
  } else {
    mapState.panning = true;
    mapState.panStart = [sx, sy];
    mapState.viewStart = [mapState.view.x, mapState.view.y];
  }
  mapCanvas.classList.add("dragging");
});
window.addEventListener("mousemove", (e) => {
  if (mapView.classList.contains("hidden")) return;
  const rect = mapCanvas.getBoundingClientRect();
  const sx = e.clientX - rect.left,
    sy = e.clientY - rect.top;
  if (mapState.dragNode) {
    const [wx, wy] = mapScreenToWorld(sx, sy);
    mapState.dragNode.fx = wx;
    mapState.dragNode.fy = wy;
    return;
  }
  if (mapState.panning) {
    mapState.view.x = mapState.viewStart[0] + (sx - mapState.panStart[0]);
    mapState.view.y = mapState.viewStart[1] + (sy - mapState.panStart[1]);
    return;
  }
  if (sx < 0 || sy < 0 || sx > rect.width || sy > rect.height) {
    if (mapState.hovered) {
      mapState.hovered = null;
      mapTooltip.hidden = true;
    }
    return;
  }
  const hit = mapHitTest(sx, sy);
  mapState.hovered = hit;
  if (hit) {
    mapTooltip.hidden = false;
    mapTooltip.style.left = sx + 14 + "px";
    mapTooltip.style.top = sy + 14 + "px";
    mapTooltip.innerHTML =
      `<div class="tt-name">${escapeHtml(hit.id)}</div>` +
      `<div class="tt-meta">${hit.words.toLocaleString()} words · ${hit.degree} link${hit.degree === 1 ? "" : "s"}</div>`;
  } else {
    mapTooltip.hidden = true;
  }
});
window.addEventListener("mouseup", () => {
  if (mapState.dragNode) {
    mapState.dragNode.fx = null;
    mapState.dragNode.fy = null;
    mapState.dragNode = null;
  }
  mapState.panning = false;
  mapCanvas.classList.remove("dragging");
});
mapCanvas.addEventListener("click", (e) => {
  const rect = mapCanvas.getBoundingClientRect();
  const hit = mapHitTest(e.clientX - rect.left, e.clientY - rect.top);
  mapState.selected = hit && hit === mapState.selected ? null : hit;
});
mapCanvas.addEventListener("dblclick", (e) => {
  const rect = mapCanvas.getBoundingClientRect();
  const hit = mapHitTest(e.clientX - rect.left, e.clientY - rect.top);
  if (hit) openInViewer(hit.path, "map");
});
mapCanvas.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    const rect = mapCanvas.getBoundingClientRect();
    const sx = e.clientX - rect.left,
      sy = e.clientY - rect.top;
    const [wx, wy] = mapScreenToWorld(sx, sy);
    const factor = Math.exp(-e.deltaY * 0.001);
    mapState.view.k = Math.min(4, Math.max(0.2, mapState.view.k * factor));
    mapState.view.x = sx - wx * mapState.view.k;
    mapState.view.y = sy - wy * mapState.view.k;
  },
  { passive: false },
);

// --- Skills catalog: every skill in the shared vault's skills-repo,
// searchable, one click to run in Claude Code. ---

const skillsList = document.querySelector("#skills-list");
const skillsSearchInput = document.querySelector("#skills-search");
const skillsUpdateBanner = document.querySelector("#update-banner");
const skillsUpdateBannerCount = document.querySelector("#update-banner-count");
const SKILLS_RECENT_COUNT = 8;
let allSkills = [];
let allPacks = null; // null = the catalog is unreadable: flat skill list, no pack view
let skillsMode = "packs";
const openPacks = new Set();
const skillsModeBar = document.querySelector("#skills-mode");
const skillsHint = document.querySelector("#skills-hint");

const NO_MATCH = '<li class="no-results">No skills match that search.<div class="no-results-cta"><span class="muted">Not here? Tell the owner what you need.</span> <button class="suggest-new-btn">Suggest a new skill</button></div></li>';
function renderSkillRows(rows, showMoreBtn = false) {
  skillsList.innerHTML = "";
  if (rows.length === 0) {
    skillsList.innerHTML = NO_MATCH;
    return;
  }
  for (const skill of rows) {
    const li = document.createElement("li");
    li.className = "skill-row";
    const isNew = sinceSeen && skill.modified_ms > new Date(sinceSeen).getTime();
    li.innerHTML = `
      <div class="skill-row-head">
        <span class="skill-name">${escapeHtml(skill.name)}${isNew ? '<span class="badge-new">New</span>' : ""}</span>
        <span class="skill-actions"><button class="skill-suggest-btn" data-sug-plugin="${escapeHtml(skill.plugin)}" data-sug-name="${escapeHtml(skill.name)}" title="Opens Claude Code to suggest a change to this skill">Suggest update</button><button class="skill-run-btn" data-skill="${escapeHtml(skill.name)}">Run</button></span>
      </div>
      <span class="skill-plugin">${escapeHtml(skill.plugin)}</span>
      <p class="skill-desc">${escapeHtml(skill.description)}</p>
    `;
    skillsList.appendChild(li);
  }
  if (showMoreBtn) {
    const li = document.createElement("li");
    li.className = "show-all-row";
    li.innerHTML = `<button class="show-all-btn">Show all skills (${allSkills.length - SKILLS_RECENT_COUNT} more)</button>`;
    skillsList.appendChild(li);
  }
}

// Default view: 8 most recent + "Show all" button (if there are more).
function renderSkillsDefault() {
  renderSkillRows(allSkills.slice(0, SKILLS_RECENT_COUNT), allSkills.length > SKILLS_RECENT_COUNT);
}

let synonymGroups = [];
invoke("get_synonyms").then((g) => (synonymGroups = g)).catch(() => {}); // quiet: search works without synonyms

function packRows(rows, q) {
  skillsList.innerHTML = "";
  if (!rows.length) {
    skillsList.innerHTML = NO_MATCH;
    return;
  }
  for (const { pack: p, skills, searched } of rows) {
    const pill = packPill(p), hint = packHint(p);
    const li = document.createElement("li");
    li.className = "pack" + (searched || openPacks.has(p.plugin) ? " open" : "");
    li.dataset.pack = p.plugin;
    li.innerHTML = `
      <div class="pack-head" role="button" tabindex="0" aria-expanded="${searched || openPacks.has(p.plugin)}">
        <span class="pack-caret" aria-hidden="true">▸</span>
        ${packSwitchable(p) ? `<label class="pack-sw" title="${p.state === "on" ? "Turn off" : "Turn on"}"><input type="checkbox" data-pack-sw="${escapeHtml(p.plugin)}" ${p.state === "on" ? "checked" : ""} aria-label="${escapeHtml(p.label)} on or off" /><i></i></label>` : ""}
        ${packInstallable(p) ? `<button type="button" class="pack-install" data-pack-install="${escapeHtml(p.plugin)}">Install</button>` : ""}
        <div class="pack-main">
          <div class="pack-title">${escapeHtml(p.label)} <span class="pack-pill ${pill.cls}">${pill.text}</span></div>
          <div class="pack-sub">${escapeHtml(p.description)}</div>
        </div>
        <span class="pack-count">${skills.length} skill${skills.length === 1 ? "" : "s"}</span>
      </div>
      <div class="pack-body">
        ${hint ? `<p class="pack-hint">${escapeHtml(hint)}</p>` : ""}
        ${p.prerequisites ? `<p class="hint muted">Needs: ${escapeHtml(p.prerequisites)}</p>` : ""}
        <ul class="skills-list">${skills.map((s) => `<li class="skill-row"><div class="skill-row-head"><span class="skill-name">${escapeHtml(s.name)}</span><span class="skill-actions"><button class="skill-suggest-btn" data-sug-plugin="${escapeHtml(p.plugin)}" data-sug-name="${escapeHtml(s.name)}" title="Opens Claude Code to suggest a change to this skill">Suggest update</button>${p.state === "on" ? `<button class="skill-run-btn" data-skill="${escapeHtml(s.name)}">Run</button>` : ""}</span></div><p class="skill-desc">${escapeHtml(s.description)}</p></li>`).join("")}</ul>
      </div>`;
    skillsList.appendChild(li);
  }
}

const packMsg = document.querySelector("#pack-msg");
function showPackMsg(text, bad) {
  packMsg.textContent = text;
  packMsg.classList.toggle("hidden", !text);
  packMsg.classList.toggle("pack-msg-bad", !!bad);
}

skillsList.addEventListener("change", async (e) => {
  const box = e.target.closest?.("input[data-pack-sw]");
  if (!box) return;
  const p = allPacks.find((x) => x.plugin === box.dataset.packSw), enable = box.checked;
  const c = packConfirm(p, enable);
  if (!(await confirmDialog(c.message, { title: c.title, okLabel: c.okLabel, cancelLabel: "Cancel" }))) { box.checked = !enable; return; }
  box.disabled = true;
  try {
    allPacks = await invoke("set_pack_enabled", { plugin: p.plugin, enable });
    showPackMsg(`${p.label} is ${enable ? "on" : "off"}. This applies to new Claude sessions: start a new one to see it.`, false);
  } catch (err) {
    box.checked = !enable;
    showPackMsg(String(err), true);
  }
  applySkillsSearch();
});

const skillsRecent = document.querySelector("#skills-recent");
function renderRecent(q) {
  const items = allPacks && skillsMode === "packs" && !q ? recentSkills(allPacks) : [];
  skillsRecent.classList.toggle("hidden", !items.length);
  skillsRecent.innerHTML = items.length
    ? `<h3>Recently added</h3><ul class="skills-list">${items.map(({ pack: p, skill: s }) => `<li class="skill-row"><div class="skill-row-head"><span class="skill-name">${escapeHtml(s.name)}</span> <span class="pack-pill ${packPill(p).cls}">${escapeHtml(p.label)}${p.state === "on" || p.core ? "" : ` · ${packPill(p).text}`}</span><span class="muted">${escapeHtml(formatUpdated(s.added))}</span><span class="skill-actions">${packInstallable(p) ? "" : `<button class="skill-suggest-btn" data-sug-plugin="${escapeHtml(p.plugin)}" data-sug-name="${escapeHtml(s.name)}" title="Opens Claude Code to suggest a change to this skill">Suggest update</button>`}${p.state === "on" ? `<button class="skill-run-btn" data-skill="${escapeHtml(s.name)}">Run</button>` : ""}${packInstallable(p) ? `<button class="skill-seepack-btn" data-seepack="${escapeHtml(p.plugin)}" title="Opens the pack so you can read about it and choose to install">See pack</button>` : ""}</span></div><div class="skill-desc">${escapeHtml(s.description)}</div></li>`).join("")}</ul>`
    : "";
}
skillsRecent.addEventListener("click", (e) => skillBtnClick(e));

function applySkillsSearch() {
  const q = skillsSearchInput.value.trim();
  renderRecent(q);
  if (allPacks && skillsMode === "packs") {
    const alts = q ? synonymAlts(q, synonymGroups) : [];
    packRows(packView(allPacks, q, (t) => alts.some((a) => fuzzyScore(a, t) !== null)), q);
    return;
  }
  if (!q) {
    renderSkillsDefault();
    return;
  }
  renderSkillRows(scoreSkills(q));
}

function scoreSkills(q) {
  if (!q) return [];
  return allSkills
    .map((s) => ({ s, score: synonymAlts(q, synonymGroups).map((a) => fuzzyScore(a, `${s.name} ${s.plugin} ${s.description}`)).filter((x) => x !== null).sort((a, b) => a - b)[0] ?? null }))
    .filter((m) => m.score !== null)
    .sort((a, b) => a.score - b.score)
    .map((m) => m.s);
}

async function showSkillsView() {
  allSkills = await invoke("get_skills"); // already sorted newest-first
  allPacks = await invoke("get_packs").catch(() => null);
  skillsModeBar.classList.toggle("hidden", !allPacks);
  if (!allPacks) skillsMode = "all";
  skillsHint.textContent = allPacks
    ? "Packs group skills by plugin. Type to search every skill, including packs that are switched off."
    : "The pack list could not be read, so this shows every skill with no pack view. The vault file skills-repo/skills-catalog.json is missing or unreadable: check that OneDrive has synced it.";
  skillsSearchInput.value = "";
  showPackMsg("");
  applySkillsSearch(); // re-entering the page always resets to the default view
  showView("skills");
  skillsSearchInput.focus();
}

skillsSearchInput.addEventListener("input", applySkillsSearch);

skillsModeBar.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-mode]");
  if (!b) return;
  skillsMode = b.dataset.mode;
  for (const x of skillsModeBar.querySelectorAll("button")) {
    x.classList.toggle("on", x === b);
    x.setAttribute("aria-pressed", String(x === b));
  }
  applySkillsSearch();
});

function togglePack(head) {
  const li = head.closest(".pack");
  const open = li.classList.toggle("open");
  head.setAttribute("aria-expanded", String(open));
  if (open) openPacks.add(li.dataset.pack); else openPacks.delete(li.dataset.pack);
}
skillsList.addEventListener("keydown", (e) => {
  const head = e.target.closest?.(".pack-head");
  if (head && e.target === head && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); togglePack(head); }
});

skillsList.addEventListener("click", async (e) => {
  const ib = e.target.closest?.("[data-pack-install]");
  if (ib) {
    const p = allPacks.find((x) => x.plugin === ib.dataset.packInstall);
    ib.disabled = true; ib.textContent = "Installing...";
    try {
      allPacks = await invoke("install_pack", { plugin: p.plugin });
      showPackMsg(`${p.label} is installed and on. This applies to new Claude sessions: start a new one to see it.`, false);
    } catch (err) {
      showPackMsg(String(err), true);
    }
    applySkillsSearch();
    return;
  }
  if (e.target.closest(".pack-sw")) return; // the switch is handled by its change event, it must not open or close the card
  const head = e.target.closest(".pack-head");
  if (head) { togglePack(head); return; }
  if (e.target.closest(".show-all-btn")) {
    renderSkillRows(allSkills);
    skillsList.children[SKILLS_RECENT_COUNT]?.scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  skillBtnClick(e);
});

// Run / Suggest buttons on any skill row. The Hub sends nothing itself: Claude opens with the prompt filled in.
function skillBtnClick(e) {
  const see = e.target.closest(".skill-seepack-btn");
  if (see) {
    openPacks.add(see.dataset.seepack);
    applySkillsSearch();
    return skillsList.querySelector(`li[data-pack="${CSS.escape(see.dataset.seepack)}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  const run = e.target.closest(".skill-run-btn");
  if (run) return launchClaudeCommand(`/${run.dataset.skill}`);
  const sug = e.target.closest(".skill-suggest-btn");
  if (sug) {
    const { sugPlugin: plugin, sugName: name } = sug.dataset;
    const desc = allSkills.find((s) => s.name === name)?.description ?? allPacks?.flatMap((p) => p.skills).find((s) => s.name === name)?.description;
    return launchClaudeCommand(suggestUpdatePrompt(plugin, name, desc));
  }
  if (e.target.closest(".suggest-new-btn")) launchClaudeCommand(suggestNewPrompt(skillsSearchInput.value, scoreSkills(skillsSearchInput.value.trim()).slice(0, 3)));
}
document.querySelector("#suggest-new-btn").addEventListener("click", skillBtnClick);

// Header Refresh indicator, the same on every page: the visible page fades and a bar runs under the header until every
// refresh job started by the click has finished (not only the reindex). Only the click starts it, so the short background
// reindexes a file-watcher event triggers show nothing. A job that never settles is dropped after 2 minutes.
const reindexBtn = document.querySelector("#reindex-btn");
let awaitingManualRefresh = null, refreshJobs = 0;
function trackRefresh(job) {
  refreshJobs++;
  document.body.classList.add("refreshing");
  reindexBtn.disabled = true;
  Promise.race([Promise.resolve(job).catch(() => {}), new Promise((r) => setTimeout(r, 120000))]).finally(() => {
    if (--refreshJobs) return;
    document.body.classList.remove("refreshing");
    reindexBtn.disabled = false;
  });
}

let indexNeedsAttention = false;
function renderStatus(status) {
  indexNeedsAttention = status.state === "indexing" || status.state === "error";
  syncHeader();
  if (status.state === "indexing") {
    statusEl.textContent = "Indexing…";
  } else if (status.state === "error") {
    statusEl.textContent = "Index error — check Logs";
  } else {
    statusEl.textContent = `${status.count} docs indexed`;
  }

  if (awaitingManualRefresh && status.state !== "indexing") {
    awaitingManualRefresh();
    awaitingManualRefresh = null;
  }
}

// Wikis updated since the previous launch get a "New" badge; the stamp advances on every launch,
// so what counts as new is fixed for the whole session. First launch has no baseline, so nothing is new.
const sinceSeen = localStorage.getItem("lastSeenAt");
localStorage.setItem("lastSeenAt", new Date().toISOString());
const familySelect = document.querySelector("#family-filter");
const staleBox = document.querySelector("#stale-filter");
const topicSelect = document.querySelector("#topic-filter");
const filterBtn = document.querySelector("#filter-btn");
const filterCount = document.querySelector("#filter-count");
const filterChips = document.querySelector("#filter-chips");
const filterDrawer = document.querySelector("#filter-drawer");
const filterScrim = document.querySelector("#filter-scrim");
const filterApply = document.querySelector("#filter-apply");
const sortRadio = (v) => document.querySelector(`input[name="sort"][value="${v}"]`);
const readSort = () => document.querySelector('input[name="sort"]:checked').value;

// What the results actually use. The drawer controls are a draft until Apply copies them here.
const DEFAULT_FILTERS = { family: "", topic: "", sort: "relevance", stale: false };
let applied = { ...DEFAULT_FILTERS };
const readDraft = () => ({ family: familySelect.value, topic: topicSelect.value, sort: readSort(), stale: staleBox.checked });
const isNarrowing = (f) => !!(f.topic || f.stale || f.sort !== "relevance");

async function loadFamilies() {
  const families = await invoke("get_families");
  familySelect.innerHTML = '<option value="">All wikis</option>';
  for (const f of families) {
    const opt = document.createElement("option");
    opt.value = f.hub;
    opt.textContent = `${f.hub} (+${f.children})`;
    familySelect.appendChild(opt);
  }
  if (!families.some((f) => f.hub === applied.family)) applied.family = "";
  familySelect.value = applied.family;
  document.querySelector("#family-field").classList.toggle("hidden", families.length === 0);
  renderFilterChips();
}

// Fetch, narrow and order results for a filter set. `full` pulls the whole list (the drawer needs every topic and a true count);
// otherwise the empty search page shows only the 5-row "recently updated" preview.
async function fetchResults(query, f, full = false) {
  const family = f.family || null;
  let results;
  let newCount = 0;
  if (query) {
    results = await invoke("search_vault", { query, family });
  } else if (full || isNarrowing(f)) {
    // Stale wikis are the oldest, so show them oldest first.
    const all = await invoke("recent_wikis", { since: null, family, limit: 100000 });
    results = f.stale ? all.items.reverse() : all.items;
  } else {
    ({ items: results, new_count: newCount } = await invoke("recent_wikis", { since: sinceSeen, family, limit: showAllRecent ? 1000 : 5 }));
  }
  if (f.stale) results = results.filter((r) => isStale(r.updated));
  const topics = topicValues(results); // offered before the topic pick narrows the set
  return { results: sortResults(filterByTopic(results, f.topic), f.sort), newCount, topics };
}

// Chips under the search box + count badge on the Filter button: one chip per applied filter, click to drop it.
function renderFilterChips() {
  const chips = [
    applied.family && ["family", `Wiki: ${applied.family}`],
    applied.topic && ["topic", `Topic: ${applied.topic}`],
    applied.sort !== "relevance" && ["sort", `Sort: ${applied.sort === "newest" ? "Newest" : "Oldest"}`],
    applied.stale && ["stale", `Stale ${STALE_DAYS}+ days`],
  ].filter(Boolean);
  filterChips.innerHTML = "";
  for (const [key, label] of chips) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "filter-chip";
    b.textContent = `${label} ×`;
    b.setAttribute("aria-label", `Remove filter ${label}`);
    b.addEventListener("click", () => {
      applied = { ...applied, [key]: DEFAULT_FILTERS[key] };
      renderFilterChips();
      runSearch();
    });
    filterChips.appendChild(b);
  }
  filterChips.classList.toggle("hidden", chips.length === 0);
  filterCount.textContent = chips.length;
  filterCount.classList.toggle("hidden", chips.length === 0);
}

// Draft changed in the drawer: refresh the topic list and the live count on Apply.
let draftSeq = 0;
async function refreshDraft(draft = readDraft()) {
  const seq = ++draftSeq;
  const query = searchInput.value.trim();
  const { results, topics } = await fetchResults(query, draft, true);
  if (seq !== draftSeq) return; // a newer change superseded this one
  topicSelect.innerHTML = "";
  topicSelect.append(new Option("All topics", ""), ...topics.map((t) => new Option(t, t)));
  const eff = { ...draft, topic: topics.includes(draft.topic) ? draft.topic : "" };
  topicSelect.value = eff.topic;
  // A bare draft with no query shows the 5-row preview, so a count would mislead.
  filterApply.textContent = query || isNarrowing(eff) ? `Apply · ${results.length} result${results.length === 1 ? "" : "s"}` : "Apply";
}

function setDraft(f) {
  familySelect.value = f.family;
  topicSelect.value = f.topic; // no-op unless that option exists; refreshDraft rebuilds the options
  sortRadio(f.sort).checked = true;
  staleBox.checked = f.stale;
}

function openFilters() {
  setDraft(applied);
  filterDrawer.classList.remove("hidden");
  filterScrim.classList.remove("hidden");
  document.querySelector("#filter-close").focus();
  refreshDraft(applied);
}

function closeFilters() {
  filterDrawer.classList.add("hidden");
  filterScrim.classList.add("hidden");
  filterBtn.focus();
}

// One count per search burst: 2+ characters and 30 s since the last counted one (runSearch fires on every debounced keystroke).
let lastCountedSearch = 0;
function countSearch(query) {
  if (query.length < 2 || Date.now() - lastCountedSearch < 30000) return;
  lastCountedSearch = Date.now();
  invoke("audit_count", { field: "hub_searches" }).catch(() => {}); // quiet: usage counter, a failed count changes nothing for the user
}

async function runSearch() {
  const query = searchInput.value.trim();
  const narrowing = isNarrowing(applied);
  const { results, newCount } = await fetchResults(query, applied);
  if (searchInput.value.trim() !== query) return; // stale: user kept typing
  countSearch(query);
  resultsEl.innerHTML = "";
  emptyStateEl.textContent = (query || narrowing) && results.length === 0 ? "No matches." : "";
  if (query && results.length < 3) {
    invoke("suggest_query", { query }).then((s) => {
      if (!s || searchInput.value.trim() !== query) return;
      const li = document.createElement("li");
      li.className = "results-heading did-you-mean";
      li.innerHTML = `Did you mean <a href="#">${escapeHtml(s)}</a>?`;
      li.querySelector("a").addEventListener("click", (e) => { e.preventDefault(); searchInput.value = s; runSearch(); });
      resultsEl.prepend(li);
    }).catch(() => {}); // quiet: the did-you-mean hint is optional
  }
  if (!query && results.length) {
    const h = document.createElement("li");
    h.className = "results-heading";
    // The list is capped at 5 unless expanded, so say how many of the changed wikis it shows.
    h.textContent = applied.stale
      ? `Not updated in ${STALE_DAYS}+ days · ${results.length}`
      : narrowing
      ? `All wikis · ${results.length}`
      : !newCount
      ? "Recently updated"
      : results.length < newCount
        ? `Recently updated · showing ${results.length} of ${newCount} changed since your last visit`
        : `Recently updated · ${newCount} changed since your last visit`;
    resultsEl.appendChild(h);
  }
  for (const r of results) {
    const li = document.createElement("li");
    li.className = "result";
    const isNew = !query && sinceSeen && r.updated && r.updated > sinceSeen;
    li.innerHTML = `
      <button class="topbar-btn result-open" type="button" title="Open this page${r.section ? " at this section" : ""}" aria-label="Open ${escapeHtml(r.title)}">Open</button>
      <div class="result-title">${escapeHtml(r.title)}${isNew ? '<span class="badge-new">New</span>' : ""}${isStale(r.updated) ? '<span class="badge-stale">Stale</span>' : ""}</div>
      ${r.section ? `<div class="result-section">› ${escapeHtml(r.section)}${r.also_in?.length ? ` · also in ${r.also_in.map(escapeHtml).join(", ")}` : ""}</div>` : ""}
      <div class="result-snippet">${r.snippet || ""}</div>
      <div class="result-meta">${escapeHtml(formatUpdated(r.updated))}</div>
    `;
    li.dataset.path = r.path;
    li.dataset.section = r.section || "";
    li.addEventListener("dblclick", () => openInViewer(r.path, "search", { section: r.section }));
    li.querySelector(".result-open").addEventListener("click", (e) => { e.stopPropagation(); openInViewer(r.path, "search", { section: r.section }); });
    resultsEl.appendChild(li);
  }
  if (!query && !narrowing && (showAllRecent || newCount > results.length)) {
    const more = document.createElement("li");
    more.className = "results-more";
    more.textContent = showAllRecent ? "Show fewer" : `Show all ${newCount}`;
    more.addEventListener("click", () => {
      showAllRecent = !showAllRecent;
      runSearch();
    });
    resultsEl.appendChild(more);
  }
  if (query) {
    const miss = document.createElement("li");
    miss.className = "results-more search-missed";
    miss.textContent = "Search missed something?";
    miss.addEventListener("click", () => {
      invoke("log_search_miss", { query }).then(() => (miss.textContent = "Logged, thanks.")).catch(() => (miss.textContent = "Could not log."));
    }, { once: true });
    resultsEl.appendChild(miss);
  }
}

let showAllRecent = false;

// --- Raw / Inbox heads-up badges (topbar, omnipresent across tabs) ---

const rawBadge = document.querySelector("#raw-badge");
const rawCountNum = document.querySelector("#raw-count-num");
const inboxBadge = document.querySelector("#inbox-badge");
const inboxCountNum = document.querySelector("#inbox-count-num");
const sharedRawBadge = document.querySelector("#shared-raw-badge");
const sharedRawCountNum = document.querySelector("#shared-raw-count-num");

const homeCounts = { inbox: null, raw: null }; // Home's Start here cards read these
function setHomeCount(key, count) {
  homeCounts[key] = count;
  document.dispatchEvent(new Event("counts-changed"));
}

function renderRawCount(count) {
  setHomeCount("raw", count);
  rawBadge.classList.toggle("hidden", count === null || count === undefined);
  rawBadge.classList.toggle("count-alert", Boolean(count));
  if (count != null) rawCountNum.textContent = count;
}

function renderInboxCount(count) {
  setHomeCount("inbox", count);
  inboxBadge.classList.toggle("hidden", count === null || count === undefined);
  inboxBadge.classList.toggle("count-alert", Boolean(count));
  if (count != null) inboxCountNum.textContent = count;
}

function renderSharedRawCount(count) {
  sharedRawBadge.classList.toggle("hidden", count === null || count === undefined);
  sharedRawBadge.classList.toggle("count-alert", Boolean(count));
  if (count != null) sharedRawCountNum.textContent = count;
}

async function refreshRawBadge() {
  renderRawCount(await invoke("get_raw_count"));
}

async function refreshInboxBadge() {
  renderInboxCount(await invoke("get_inbox_count"));
}

async function refreshSharedRawBadge() {
  renderSharedRawCount(await invoke("get_shared_raw_count"));
}

// --- ☰ page menu ---

const menuBtn = document.querySelector("#menu-btn");
const navMenu = document.querySelector("#nav-menu");

function toggleMenu(open) {
  navMenu.classList.toggle("hidden", !open);
  menuBtn.setAttribute("aria-expanded", String(open));
}

menuBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  toggleMenu(navMenu.classList.contains("hidden"));
});
document.addEventListener("click", () => toggleMenu(false)); // item clicks bubble here after their own handler
navMenu.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") e.target.click();
});
document.querySelector("#home-btn").addEventListener("click", showHomeView);
document.querySelector("#search-btn").addEventListener("click", showSearchView);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") toggleMenu(false);
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || !hasVault) return;
  const views = { home: showHomeView, search: showSearchView, transcripts: showTranscriptsView, skills: showSkillsView, onedrive: showOneDriveView, doctor: showDoctorView, pipeline: showPipelineView, subscribers: showSubscribersView, todos: showTodosView, settings: showSettingsView };
  const go = views[NAV_KEYS[e.key]];
  if (!go) return;
  e.preventDefault();
  go();
});

// A banner click only brings the app forward (the OS gives the plugin no click callback), so the dispatcher
// remembers where the last banner pointed and the next window focus within 2 minutes jumps there.
const NOTICE_VIEWS = { home: showHomeView, doctor: showDoctorView, todos: showTodosView, onedrive: showOneDriveView };
// Tray menu pick: route straight there (the focus handler may not fire if the Hub was already in front).
listen("notice-goto", (e) => {
  const t = e.payload;
  invoke("notify_take_target").catch(() => null);
  if (t === "settings:notifications") showSettingsView("notifications");
  else if (hasVault && NOTICE_VIEWS[t]) NOTICE_VIEWS[t]();
});
window.addEventListener("focus", async () => {
  const target = await invoke("notify_take_target").catch(() => null);
  if (hasVault && NOTICE_VIEWS[target]) NOTICE_VIEWS[target]();
});

const skillsBadge = document.querySelector("#skills-badge");
let pluginDrift = [];

// Home's "See all": open the source's own page with the query already typed in.
async function seeAllOn(key, q) {
  const fill = (sel) => { const el = document.querySelector(sel); if (el) { el.value = q; el.dispatchEvent(new Event("input", { bubbles: true })); } };
  if (key === "wikis") { showSearchView(); searchInput.value = q; runSearch(); }
  else if (key === "skills") { await showSkillsView(); fill("#skills-search"); }
  else if (key === "todos") { await showTodosView(); fill("#td-q"); }
  else if (key === "transcripts") { await showTranscriptsView(); fill("#transcripts-search"); }
  else if (key === "subscribers") { await showSubscribersView(); fill("#sub-q"); }
  else if (key === "intel") showPipelineView();
}

// Always visible, always opens the Skills view — icon/tooltip and the
// Skills-page banner are the only things that change with drift state.
function renderSkillsBadge(drift) {
  pluginDrift = drift;
  const isDrifted = drift.length > 0;
  const tag = skillsBadge.querySelector(".nav-tag");
  tag.textContent = drift.length;
  tag.classList.toggle("hidden", !isDrifted);
  skillsBadge.querySelector("kbd").classList.toggle("hidden", isDrifted);
  syncMenuDot();
  const menuTip = isDrifted ? `Menu — ${drift.length} skill plugin(s) behind the shared vault` : "Menu";
  menuBtn.title = menuTip;
  menuBtn.dataset.tooltip = menuTip;
  skillsUpdateBannerCount.textContent = drift.length;
  skillsUpdateBanner.classList.toggle("hidden", !isDrifted);
}

// The ☰ dot means "something needs you": skill-plugin drift, a OneDrive problem or a red Doctor finding.
function syncMenuDot() {
  const od = onedriveWorst() === "red" || doctorWorst() === "red";
  document.querySelector("#menu-dot").classList.toggle("hidden", !(pluginDrift.length > 0 || od));
}

async function checkPluginDrift() {
  renderSkillsBadge(await invoke("get_plugin_drift"));
}

document.querySelector("#update-banner-refresh-btn").addEventListener("click", async () => {
  renderSkillsBadge(await invoke("refresh_plugin_drift")); // re-reads installed_plugins.json; get_plugin_drift only returns the launch-time cache
  toast(pluginDrift.length ? `Still ${pluginDrift.length} skill plugin(s) behind.` : "All skill plugins are up to date.");
});

skillsBadge.addEventListener("click", showSkillsView);
document.querySelector("#update-banner-btn").addEventListener("click", () => {
  launchClaudeCommand(`Update these outdated Second Brain plugins: ${pluginDrift.map((d) => d.key).join(", ")}`);
});

// --- Auto-update (checks on launch, install is user-initiated) ---

const settingsUpdateBtn = document.querySelector("#settings-update-btn");
const updateBtns = () => document.querySelectorAll(".update-now"); // Settings Version row + Home's Start here button
let installing = false;
let pendingUpdate = null;

// `manual` is the Settings button: it reports the outcome; background checks stay quiet.
async function checkForAppUpdate({ manual = false } = {}) {
  if (pendingUpdate) return manual && toast(`Version ${pendingUpdate.version} is ready — use "Update & Restart".`);
  try {
    pendingUpdate = await checkForUpdate();
  } catch (e) {
    console.log("[update] check failed:", e);
    if (manual) toast(updateErrorText(e), { error: true });
    return;
  }
  if (pendingUpdate) {
    settingsUpdateBtn.classList.remove("hidden");
    document.dispatchEvent(new Event("update-changed"));
    if (manual) toast(`Version ${pendingUpdate.version} is available — use "Update & Restart".`);
  } else if (manual) toast("You're on the latest version.");
}
document.querySelector("#check-update-btn").addEventListener("click", () => checkForAppUpdate({ manual: true }));

async function installUpdate() {
  if (!pendingUpdate || installing) return;
  installing = true;
  const setBtns = (disabled, text) => updateBtns().forEach((b) => { b.disabled = disabled; b.textContent = text; });
  setBtns(true, "Installing…");
  try {
    await pendingUpdate.downloadAndInstall();
    await relaunch();
  } catch (e) {
    installing = false;
    setBtns(false, "Update & Restart");
    notifyError(`Couldn't install the update:\n${e}`);
  }
}
settingsUpdateBtn.addEventListener("click", installUpdate);

// No `folder=` param, deliberately — Claude Desktop treats a link-supplied
// folder as untrusted and re-prompts "Trust this workspace?" every time.
// wiki-builder/inbox-review are global skills on absolute paths, so no cwd
// is needed (same fix already proven in the ZacAI Dashboard's own deep links).
function openClaudeUrl(command) {
  const url = `claude://code/new?q=${encodeURIComponent(command)}`;
  openUrl(url).catch((e) => notifyError(`Couldn't open Claude Desktop:\n${e}`));
}

// Every launch goes through here: a skill whose pack is switched off would not exist in the new session.
async function launchClaudeCommand(command) {
  const packs = await invoke("get_packs").catch(() => null);
  const g = launchGuard(command, packs);
  if (g.action === "launch") return openClaudeUrl(command);
  const { pack } = g;
  if (g.action === "not_installed") return notifyError(`${pack.label} is not installed on this machine, so this skill is not available. Run the Second Brain doctor to install it.`);
  if (g.action === "core_off") return notifyError(`${pack.label} is switched off, but it must stay on. Run: claude plugin enable ${pack.plugin}@sc-pm-skills, then try again.`);
  const c = packConfirm(pack, true);
  if (!(await confirmDialog(`${pack.label} is switched off, so this skill is not available. ${c.message}`, { title: `${c.title}`, okLabel: "Turn on and open", cancelLabel: "Cancel" }))) return;
  try {
    allPacks = await invoke("set_pack_enabled", { plugin: pack.plugin, enable: true });
  } catch (err) {
    return notifyError(String(err));
  }
  openClaudeUrl(command);
}

rawBadge.addEventListener("click", () => launchClaudeCommand("/wiki-builder"));
inboxBadge.addEventListener("click", () => launchClaudeCommand("/inbox-review"));

// No Claude command to run here — there's nothing the viewer can do about
// someone else's pending files. Just open the folder so it's still useful.
sharedRawBadge.addEventListener("click", async () => {
  const config = await invoke("get_config");
  if (config.shared_raw_path) revealItemInDir(config.shared_raw_path);
});

// Bare `claude://code/new` — no `q`, opens a fresh session with nothing pre-filled.
document.querySelector("#new-session-btn").addEventListener("click", () => {
  openUrl("claude://code/new").catch((e) => notifyError(`Couldn't open Claude Desktop:\n${e}`));
});

window.addEventListener("DOMContentLoaded", async () => {
  const config = await invoke("get_config");
  hasVault = Boolean(config.vault_path);
  if (!config.vault_path) showSettingsView();

  checkForAppUpdate();
  // Long-running sessions (the app sits in the tray) would otherwise only see an update after a restart.
  setInterval(() => checkForAppUpdate(), 60 * 60 * 1000);
  checkPluginDrift();
  initOneDrive({ invoke, listen, toast, showView, syncMenuDot, getVersion });
  initDoctor({ invoke, toast, showView, openSettings: showSettingsView, syncMenuDot, openClaude: launchClaudeCommand, getVersion, openLinkHealth: () => { mapTab = "health"; showMapView(); } });
  document.querySelector("#pipeline-badge").addEventListener("click", showPipelineView);
  initHome({
    invoke,
    countSearch,
    openWiki: (r) => openInViewer(r.path, "home", { section: r.section }),
    skillMatches: async (q) => { if (!allSkills.length) allSkills = await invoke("get_skills"); return scoreSkills(q); },
    openSkill: (name) => seeAllOn("skills", name),
    openTodos: (q) => seeAllOn("todos", q),
    openTranscript: (row) => openTranscriptRow(row, "home"),
    openRecord: (id) => openInViewer(null, "home", { subscriberId: id }),
    pipeline: () => (plData ? Promise.resolve(plData) : invoke("get_pipeline")),
    openIntel: (path) => openIntel(path, "home"),
    seeAll: seeAllOn,
    showReleases: () => showView("releases"),
    showHome: () => showHomeView(),
    getVersion,
    counts: () => homeCounts,
    launch: launchClaudeCommand,
    pendingUpdate: () => pendingUpdate,
    installUpdate,
  });
  if (config.vault_path) showHomeView();
  initSubscribers({ invoke, showView, toggleMenu, notifyError, openSettings: showSettingsView, openRecord: (id) => openInViewer(null, "subscribers", { subscriberId: id }) });
  document.querySelector("#subscribers-btn").addEventListener("click", showSubscribersView);
  initTodos({ invoke, showView, toggleMenu, toast, notifyError, confirm: confirmDialog, openClaude: launchClaudeCommand });
  document.querySelector("#todos-btn").addEventListener("click", showTodosView);
  const preloadPipeline = () => invoke("get_pipeline").then((d) => { plData = d; renderPipelineBadge(); }).catch(() => {}); // quiet: badge preload; the Market Intel page shows the error when opened
  preloadPipeline();
  setInterval(preloadPipeline, 60 * 60 * 1000);
  setInterval(refreshDoctor, 60 * 60 * 1000); // keeps the menu dot current in a long-running Hub; no-op while a check is running

  listen("todos-updated", refreshTodos);
  listen("index-status", (event) => {
    renderStatus(event.payload);
    if (event.payload.state !== "indexing") loadFamilies().then(() => !searchInput.value.trim() && runSearch());
  });
  listen("raw-count-status", (event) => renderRawCount(event.payload));
  listen("inbox-count-status", (event) => renderInboxCount(event.payload));
  listen("shared-raw-count-status", (event) => renderSharedRawCount(event.payload));
  // Pushed by the Rust side after every reindex (launch, manual, or file-watcher
  // triggered) — live-updates the map only while it's actually the visible view.
  listen("graph-updated", (event) => {
    if (!mapView.classList.contains("hidden")) rebuildMapSim(event.payload);
  });

  // The OS handed this launch a file to open (double-click / "Open With",
  // once this app is a registered .md handler) — covers the already-running
  // case (single-instance forwarding, or a later macOS open-file event).
  listen("open-file-request", (event) => openInViewer(event.payload));
  // Covers a cold Windows/Linux launch: the frontend wasn't listening yet
  // when the Rust side first saw the file, so it's stashed for one pickup.
  invoke("get_launch_file_path").then((path) => {
    if (path) openInViewer(path);
  });

  document.querySelector("#settings-badge").addEventListener("click", showSettingsView);

  document.querySelector("#reindex-btn").addEventListener("click", () => {
    trackRefresh(new Promise((done) => { awaitingManualRefresh = done; }));
    invoke("reindex_now");
    if (!pipelineView.classList.contains("hidden")) trackRefresh(recheckPipeline()); // header Refresh also rechecks Market Intel
    else preloadPipeline(); // and the sidebar badge, which otherwise waits for the hourly reload
    trackRefresh(refreshSubscribers(!subscribersView.classList.contains("hidden")));
    // Every Home "Start here" source refreshes from any page: OneDrive (toast only when its page is open), update, Doctor, counts, reminders.
    trackRefresh(refreshOneDrive({ manual: !document.querySelector("#onedrive-view").classList.contains("hidden") }));
    trackRefresh(checkForAppUpdate());
    trackRefresh(Promise.resolve(refreshDoctor()));
    trackRefresh(refreshRawBadge().catch(() => {}));
    trackRefresh(refreshInboxBadge().catch(() => {}));
    trackRefresh(refreshHome());
    trackRefresh(invoke("refresh_plugin_drift").then(renderSkillsBadge));
    trackRefresh(renderLinkHealth()); // reads the wikis folder directly, so it also updates the tab's count badge
  });

  document.querySelector("#transcripts-btn").addEventListener("click", showTranscriptsView);
  listen("transcripts-updated", () => {
    if (!transcriptsView.classList.contains("hidden")) loadTranscripts();
  });

  document.querySelector("#export-logs-btn").addEventListener("click", async () => {
    const dir = await invoke("log_dir_path");
    revealItemInDir(dir);
  });

  filterBtn.addEventListener("click", openFilters);
  filterScrim.addEventListener("click", closeFilters);
  document.querySelector("#filter-close").addEventListener("click", closeFilters);
  filterDrawer.addEventListener("keydown", (e) => e.key === "Escape" && closeFilters());
  for (const el of [familySelect, topicSelect, staleBox, ...document.querySelectorAll('input[name="sort"]')]) el.addEventListener("change", () => refreshDraft());
  document.querySelector("#filter-reset").addEventListener("click", () => {
    setDraft(DEFAULT_FILTERS);
    refreshDraft(DEFAULT_FILTERS);
  });
  filterApply.addEventListener("click", () => {
    applied = readDraft();
    renderFilterChips();
    closeFilters();
    runSearch();
  });
  // Keyboard: ↑/↓ move through results, Enter opens the highlighted one, Esc clears the box.
  searchInput.addEventListener("keydown", (e) => {
    const rows = [...resultsEl.querySelectorAll(".result")];
    const cur = rows.findIndex((r) => r.classList.contains("selected"));
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!rows.length) return;
      e.preventDefault();
      const next = e.key === "ArrowDown" ? Math.min(cur + 1, rows.length - 1) : Math.max(cur - 1, 0);
      rows[cur]?.classList.remove("selected");
      rows[next].classList.add("selected");
      rows[next].scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && cur >= 0) {
      openInViewer(rows[cur].dataset.path, "search", { section: rows[cur].dataset.section });
    } else if (e.key === "Escape" && searchInput.value) {
      searchInput.value = "";
      runSearch();
    }
  });
  searchInput.addEventListener("input", () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(runSearch, 200);
  });

  viewerEditBtn.addEventListener("click", startEdit);
  viewerCopyBtn.addEventListener("click", copyMarkdown);
  viewerSaveBtn.addEventListener("click", saveEdit);
  viewerCancelBtn.addEventListener("click", async () => (await confirmLeaveEdit()) && exitEdit());
  // Cmd/Ctrl+C in the viewer with nothing selected copies the whole page; with a selection it copies that as usual.
  document.addEventListener("keydown", (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "c") return;
    if (document.querySelector("#viewer-view").classList.contains("hidden") || isEditing() || window.getSelection().toString()) return;
    if (e.target.matches?.("input, textarea")) return;
    e.preventDefault();
    copyMarkdown();
  });
  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s" && isEditing()) {
      e.preventDefault();
      saveEdit();
    }
  });
  document.querySelector("#viewer-back-btn").addEventListener("click", async () => {
    if (!(await confirmLeaveEdit())) return;
    exitEdit();
    if (viewerHistory.length) return openInViewer(viewerHistory.pop(), viewerReturnTo, { keepHistory: true });
    if (viewerReturnTo === "subscribers") backToSubscribers();
    else if (viewerReturnTo === "pipeline") showPipelineView();
    else if (viewerReturnTo === "map") showMapView();
    else if (viewerReturnTo === "home") showHomeView(true);
    else if (viewerReturnTo === "transcripts") {
      // List DOM is untouched while the viewer is up, so selection/filters survive; only scroll resets.
      showView("transcripts");
      transcriptsView.scrollTop = transcriptsScroll;
    } else showSearchView();
  });
  viewerAskBtn.addEventListener("click", () => {
    if (currentViewerPath) launchClaudeCommand(`Read ${currentViewerPath} and answer my question about it: `);
  });
  document.querySelector("#viewer-open-external-btn").addEventListener("click", () => {
    if (currentViewerPath) {
      openPath(currentViewerPath).catch((e) => notifyError(`Couldn't open file:\n${currentViewerPath}\n\n${e}`));
    }
  });
});


// ---- Pipeline page (reads _status/intel-staleness.json and win-loss/interview-wishlist.md; Run opens Claude) ----
let plData = null, plNote = "", plTab = "wl", plQuery = { pmd: "", comp: "" }, plVocFilter = "all", plVocQuery = "", plVocServices = false, plVocSort = "priority", plVocMine = false, plClaimName = null, plOpen = new Set();
const PF_DEFAULT = { tier: "all", addon: false, mine: false, worst45: false, dismissed: false, sort: "points", stale: false };
let plProof = null, plProofFilter = { ...PF_DEFAULT }, plProofOpen = new Set(), plMore = { pmd: false, proof: false }, plScale = false, plProofSeen = localStorage.getItem("proofSeen") || "";

async function showPipelineView() {
  showView("pipeline");
  toggleMenu(false);
  if (plNote !== "checking") plNote = "";
  await loadPipeline();
}

// Manual header Refresh only: on the owner's machine, recompute staleness before reloading. Old rows stay up meanwhile.
async function recheckPipeline() {
  if (plNote === "checking") return;
  plNote = "checking";
  if (plData?.status_json) renderPipeline();
  try {
    plNote = (await invoke("recheck_pipeline")) ? "" : "owner";
  } catch (e) {
    plNote = "failed";
    notifyError(`Recheck failed:\n${e}`);
  }
  await loadPipeline();
}

function renderPipelineBadge() {
  const n = pipelineBadgeCount(plData?.status_json ? JSON.parse(plData.status_json) : null);
  const tag = document.querySelector("#pipeline-badge .nav-tag");
  tag.textContent = n;
  tag.classList.toggle("hidden", !n);
  document.querySelector("#pipeline-badge kbd").classList.toggle("hidden", !!n);
}

async function loadPipeline() {
  plClaimName = await invoke("get_claim_name").catch(() => null);
  plData = await invoke("get_pipeline").catch(() => null);
  plProof = plData?.proof_json ? JSON.parse(plData.proof_json) : null;
  renderPipeline();
}

// Show-more for the two PMD lists: 5 rows, then a link that reveals the rest.
const PL_FIRST = 5;
const limited = (k, arr, on) => (on && !plMore[k] ? arr.slice(0, PL_FIRST) : arr);
const showMore = (k, n) => (n > PL_FIRST ? `<div class="pl-showmore"><button type="button" class="linklike" data-pmore="${k}">${plMore[k] ? "Show less" : `Show ${n - PL_FIRST} more PMDs`}</button></div>` : "");

function renderPipeline() {
  const sum = document.querySelector("#pipeline-summary"), rows = document.querySelector("#pipeline-rows");
  const status = plData?.status_json ? JSON.parse(plData.status_json) : null;
  if (!status) {
    sum.innerHTML = `<div class="od-card od-yellow">No pipeline status found. Set the shared vault in Settings, or ask the owner to run the daily status job.</div>`;
    rows.innerHTML = ""; document.querySelector("#pipeline-tabs").innerHTML = ""; document.querySelector("#voc-box").classList.add("hidden"); document.querySelector("#proof-box").classList.add("hidden");
    return;
  }
  document.querySelector("#pipeline-generated").textContent = pipelineStatusLine(status.generated, plNote);
  const tabs = pipelineTabs(status.outputs);
  const stale = (k) => tabs[k].filter((o) => o.stale).length;
  renderPipelineBadge();
  const first = stale("wl") ? "Start with the Win/Loss/Churn report" : stale("pmd") ? "Refresh the stale PMDs" : stale("comp") ? "Refresh the stale competitive cards" : "Everything is current";
  sum.innerHTML = `<div class="pl-title">${escapeHtml(first)}</div>${plTab === "pmd" ? proofSummary() : ""}`;
  const active = status.queues.filter((q) => q.pending > 0), waiting = active.reduce((n, q) => n + q.pending, 0);
  const qd = document.querySelector("#pipeline-feeds");
  qd.classList.toggle("hidden", !active.length);
  qd.querySelector("summary").innerHTML = `Queues <span class="pl-warn">${waiting} waiting</span>`;
  if (active.length && !qd.dataset.seen) { qd.open = true; qd.dataset.seen = "1"; }
  document.querySelector("#pipeline-queues").innerHTML = active.map((q) => `<div class="pl-q"><span>${escapeHtml(q.name)}</span><span class="muted">${q.pending} waiting</span><button class="topbar-btn" data-run="${escapeHtml(queuePrompt(q))}">Process</button></div>`).join("") + (status.queues_skipped ? `<div class="muted">Some queues are owner machine only.</div>` : "");
  const labels = { wl: "1 · Win/Loss/Churn", pmd: "2 · PMDs", comp: "3 · Competitive" };
  document.querySelector("#pipeline-tabs").innerHTML = Object.keys(labels).map((k) => `<button class="pl-tab ${k === plTab ? "on" : ""}" role="tab" aria-selected="${k === plTab}" data-tab="${k}">${labels[k]} <i>${k === "comp" ? compTabCount(tabs.comp, status.competitors_added, status.competitors_watch) : stale(k)}</i></button>`).join("");
  const list = tabs[plTab], need = list.filter((o) => o.stale);
  const newWhat = { wl: "new win/loss/churn records", pmd: "new stories and NPS responses",comp: "new records about this competitor" }[plTab];
  const asg = (o) => (plTab === "pmd" ? plData.assignments?.[o.name.replace(/^PMD:\s*/, "")] : null);
  const people = (a) => (a ? `<div class="muted pl-pm">PM: ${escapeHtml(a.pm?.join(", ") || "none listed")} · PMM: ${escapeHtml(a.pmm?.join(", ") || "none listed")}${a.check ? " (to confirm)" : ""}</div>` : "");
  const row = (o) => { const p = plData.paths?.[o.name]; return `<div class="pl-row" ${p ? `data-doc="${escapeHtml(p)}" title="Double-click to open"` : ""}><div><b>${escapeHtml(plData.pmd_names?.[outputLabel(o.name)] || outputLabel(o.name))}</b> <span class="pl-dot ${o.stale ? "stale" : "fresh"}"></span><span class="muted">${o.stale ? "stale" : "current"}</span>${people(asg(o))}<div class="muted">${o.output_date ? `${o.new_upstream} ${newWhat} since this was last updated on ${escapeHtml(o.output_date)}` : "no update date found, so treated as stale"}</div></div><div class="pl-acts">${p ? `<button class="topbar-btn" data-openbtn="${escapeHtml(p)}" title="Open the markdown">Open</button><button class="topbar-btn" data-folder="${escapeHtml(p)}" title="Show the folder with the markdown, docx and notes">Show folder</button>` : ""}${showUpdate(o) ? `<button class="topbar-btn" data-run="/${escapeHtml(o.refresh)}">Update</button>` : ""}</div></div>`; };
  const ordered = plTab === "pmd" && plProofFilter.stale ? need : [...need, ...list.filter((o) => !o.stale)];
  const shown = planSearch(ordered, plQuery[plTab], plTab, plData.assignments, synonymGroups);
  const pmdTop = plTab === "pmd" ? `<div class="pl-toolbar"><input id="pl-pmd-q" type="search" placeholder="Search PMDs, PM, PMM, pillars, customers, CSM..." value="${escapeHtml(plQuery.pmd)}"><button id="pf-btn" class="topbar-btn" type="button" aria-haspopup="dialog" title="Filter both lists"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M3 5h18M6 12h12M10 19h4" /></svg> Filter <span id="pf-count" class="filter-count hidden"></span></button></div><div id="pf-chips" class="filter-chips hidden"></div><div class="pl-vh"><b>PMD freshness</b><span class="muted">${shown.length} PMDs · stale first</span></div>` : "";
  rows.innerHTML = (plTab === "pmd" && plData.assignments_as_of ? `<div class="muted pl-pm">PM and PMM as of the Confluence Product Area Assignments page, ${escapeHtml(plData.assignments_as_of)}.</div>` : "") + pmdTop + (plTab === "comp" ? `<input id="pl-pmd-q" type="search" placeholder="Search by name..." value="${escapeHtml(plQuery.comp)}">` + compHtml(tabs.comp, status, plQuery.comp) : (limited("pmd", shown, plTab === "pmd").map(row).join("") || `<div class="muted">Nothing here.</div>`) + (plTab === "pmd" ? showMore("pmd", shown.length) : ""));
  if (plTab === "pmd") renderProofChips();
  renderVoc();
  renderProof();
}

// Competitive tab, top to bottom: Landscape map, Primary cards, Other competitors (added ones mixed in), Watching last.
// Search filters every section. Actions are the existing data-run / data-openbtn / data-folder hooks.
function compHtml(comp, status, q = "") {
  const s = compSections(comp, { profiles: status.competitor_profiles ?? {}, added: status.competitors_added ?? [], watch: status.competitors_watch ?? [] });
  const ok = (name) => planSearch([{ name }], q, "comp", {}, synonymGroups).length > 0;
  const path = (name) => plData.paths?.[name];
  const sec = (title, n) => `<div class="pl-sec">${title}${n === "" ? "" : ` <i>${n}</i>`}</div>`;
  const update = (o) => (showUpdate(o) ? `<button class="topbar-btn" data-run="/${escapeHtml(o.refresh)}">Update</button>` : "");
  const open = (o) => (path(o.name) ? `<button class="topbar-btn" data-openbtn="${escapeHtml(path(o.name))}" title="Open the markdown">Open</button><button class="topbar-btn" data-folder="${escapeHtml(path(o.name))}" title="Show the folder with the markdown, docx and notes">Show folder</button>` : "");
  const records = (o) => (o.output_date ? `${o.new_upstream} new records since ${escapeHtml(o.output_date)}` : "no update date found, so treated as stale");
  const card = ({ o, profile }) => `<div class="pl-pcard"><div class="nm">${escapeHtml(showName(profile.name))} <span class="pl-dot ${o.stale ? "stale" : "fresh"}"></span><span class="muted">${o.stale ? "stale" : "current"}</span></div><div class="pl-prof">${escapeHtml(competitorLine(profile))}</div><div class="muted">${records(o)}</div><div class="pl-acts">${open(o)}${update(o)}</div></div>`;
  const other = ({ o, profile, added }) => (added
    ? `<div class="pl-row"><div><b>${escapeHtml(showName(added.name))}</b> <span class="pl-dot stale"></span><span class="muted">not yet researched</span><div class="muted">Added ${escapeHtml(formatUpdated(added.date))} · ${added.queued ?? 0} queued item${added.queued === 1 ? "" : "s"} waiting for the first report</div></div><div class="pl-acts"><button class="topbar-btn" data-run="${escapeHtml(`/sc-competitor-research ${added.name}`)}">Run research</button></div></div>`
    : `<div class="pl-row" ${path(o.name) ? `data-doc="${escapeHtml(path(o.name))}" title="Double-click to open"` : ""}><div><b>${escapeHtml(showName(compName(o.name)))}</b> <span class="pl-dot ${o.stale ? "stale" : "fresh"}"></span><span class="muted">${o.stale ? "stale" : "current"}</span>${profile ? `<div class="pl-prof">${escapeHtml(competitorLine(profile))}</div>` : ""}<div class="muted">${records(o)}</div></div><div class="pl-acts">${open(o)}${update(o)}</div></div>`);
  const watch = (w) => {
    const go = watchReady(w), n = w.mentions ?? 0;
    const prompt = `Promote ${w.name} from the watch list: set competitors/_queue/_proposals/${w.slug}.md to status added per queue-triage.md, then run /sc-competitor-research ${w.name}`;
    return `<div class="pl-row"><div><b>${escapeHtml(showName(w.name))}</b> <span class="pl-rec ${go ? "go" : "keep"}">${go ? "Recommend: promote" : "Keep watching"}</span><div class="muted">${n} independent mention${n === 1 ? "" : "s"} · ${go ? "meets the add criterion" : "below the add criterion"}</div></div><div class="pl-acts"><button class="topbar-btn" data-run="${escapeHtml(prompt)}">${go ? "Promote" : "Promote anyway"}</button></div></div>`;
  };
  const mp = s.map.filter((x) => ok(compName(x.o.name))), pr = s.primary.filter((x) => ok(x.profile.name)),
    ot = s.other.filter((x) => ok(x.added ? x.added.name : compName(x.o.name))), wa = s.watching.filter((w) => ok(w.name));
  const parts = [];
  mp.forEach((x, i) => parts.push((i ? "" : sec("Landscape map", "")) + `<div class="pl-map"><div class="grow"><b>${x.o.name.includes("(EMEA)") ? "EMEA landscape map" : "Competitive landscape map"}</b> <span class="pl-dot ${x.o.stale ? "stale" : "fresh"}"></span><span class="muted">${x.o.stale ? "stale" : "current"}</span><div class="muted">${records(x.o)}</div></div><div class="pl-acts">${open(x.o)}${update(x.o)}</div></div>`));
  if (pr.length) parts.push(sec("Primary competitors", pr.length) + `<div class="pl-primary">${pr.map(card).join("")}</div>`);
  if (ot.length) parts.push(sec("Other competitors", ot.length) + ot.map(other).join(""));
  if (wa.length) parts.push(sec("Watching, not yet tracked", wa.length) + wa.slice(0, 3).map(watch).join("") + (wa.length > 3 ? `<details class="pl-more"><summary class="muted">Show all ${wa.length - 3} more</summary>${wa.slice(3).map(watch).join("")}</details>` : ""));
  return parts.join("") || `<div class="muted">Nothing here.</div>`;
}

const plDays = (d) => Math.max(0, Math.round((Date.now() - Date.parse(d)) / 864e5));
const plLines = (pairs) => pairs.filter(([, v]) => v).map(([k, v]) => `<span class="muted">${k}</span><div class="pl-dv">${v}</div>`).join("");

function vocDetail(g) {
  const r = g.best, c = r.contact;
  const contact = c && (c.name || c.email) ? [escapeHtml(c.name || ""), escapeHtml(c.title || ""), c.email ? `<a href="mailto:${escapeHtml(c.email)}">${escapeHtml(c.email)}</a>` : ""].filter(Boolean).join(" · ") : `<span class="muted">no contact on file in SFDC</span>`;
  const others = g.others.map((o) => `${escapeHtml(VOC_TYPES[vocType(o)])} ${vocShown(o)} · ${escapeHtml(formatUpdated(o.date))}${o.opp_name ? ` · ${escapeHtml(o.opp_name)}` : ""}`).join("<br>");
  const money = `${vocShown(r)}${r.acv_source && typeof r.acv === "number" ? ` <span class="muted">(${escapeHtml(r.acv_source)})</span>` : ""}${r.amount_flag && r.raw_amount ? ` <span class="muted">SFDC amount field says ${vocMoney(r.raw_amount)}, which looks wrong; check the opportunity</span>` : ""}${r.locations ? ` <span class="muted">${r.locations} locations</span>` : ""}`;
  return `<div class="pl-detail">${plLines([
    ["Opportunity", `${escapeHtml(r.opp_name)}${r.sfdc_url ? ` <button type="button" class="linklike" data-ext="${escapeHtml(r.sfdc_url)}">Open in Salesforce</button>` : ""}`], ["Annual value", money],
    ["Reason code", escapeHtml(r.why)], ["Seller notes", escapeHtml(r.reason_text)],
    ["Competitor", escapeHtml(r.competitor)],
    ["Sales rep", escapeHtml(r.sales_rep)], ["CSM", escapeHtml(r.csm)], ["Contact", contact],
    ["Customer", r.current_customer ? "Current customer: run the active-customer gate before any outreach" : ""],
    ["Closed", `${escapeHtml(formatUpdated(r.date))} (${plDays(r.date)} days ago; leaves the 90 day window in ${Math.max(0, 90 - plDays(r.date))} days)`],
    ["Other deals", others],
  ])}${!r.reason_text && !r.why ? `<div class="muted">No reason recorded in SFDC for this deal.</div>` : ""}</div>`;
}

const VF_DEFAULT = { type: "all", mine: false, services: false, sort: "priority" };
const vocOpts = () => ({ query: plVocQuery, services: plVocServices, sort: plVocSort, mine: plVocMine ? plClaimName || "\u0000" : "" });
const vfTypes = () => [["all", "All open"], ...Object.entries(VOC_TYPES), ["claimed", "Claimed or requested"], ["declined", "Declined"]];

function renderVocChips() {
  const chips = [
    plVocFilter !== "all" && ["type", `Show: ${vfTypes().find(([k]) => k === plVocFilter)?.[1] ?? plVocFilter}`],
    plVocMine && ["mine", "Assigned to me"],
    plVocServices && ["services", "Incl. services"],
    plVocSort !== "priority" && ["sort", "Sort: days left"],
  ].filter(Boolean);
  const box = document.querySelector("#vf-chips");
  box.innerHTML = chips.map(([k, l]) => `<button type="button" class="filter-chip" data-vfx="${k}" aria-label="Remove filter ${escapeHtml(l)}">${escapeHtml(l)} ×</button>`).join("");
  box.classList.toggle("hidden", !chips.length);
  const c = document.querySelector("#vf-count");
  c.textContent = chips.length;
  c.classList.toggle("hidden", !chips.length);
}
function vfDraft() {
  return {
    type: document.querySelector("#vf-type").value, mine: document.querySelector("#vf-mine").checked,
    services: document.querySelector("#vf-svc").checked,
    sort: document.querySelector('input[name="vf-sort"]:checked').value,
  };
}
function vfSet(d) {
  const sel = document.querySelector("#vf-type");
  sel.innerHTML = vfTypes().map(([k, l]) => `<option value="${k}">${escapeHtml(l)}</option>`).join("");
  sel.value = d.type;
  document.querySelector("#vf-mine").checked = d.mine;
  document.querySelector("#vf-mine").disabled = !plClaimName;
  document.querySelector("#vf-mine-label").title = plClaimName ? "" : "No Second Brain inbox found for you, so nothing can be assigned to you.";
  document.querySelector("#vf-svc").checked = d.services;
  document.querySelector(`input[name="vf-sort"][value="${d.sort}"]`).checked = true;
  vfCount();
}
function vfCount() {
  const d = vfDraft();
  const n = vocBuild(plData?.voc ?? [], { query: plVocQuery, services: d.services, sort: d.sort, mine: d.mine ? plClaimName || "\u0000" : "", type: d.type }).length;
  document.querySelector("#vf-apply").textContent = `Apply · ${n} accounts`;
}
function vfOpen(on) {
  if (on) vfSet({ type: plVocFilter, mine: plVocMine, services: plVocServices, sort: plVocSort });
  document.querySelector("#vf-drawer").classList.toggle("hidden", !on);
  document.querySelector("#vf-scrim").classList.toggle("hidden", !on);
}
function vfApply(d) {
  plVocFilter = d.type; plVocMine = d.mine; plVocServices = d.services; plVocSort = d.sort;
  if (!plVocServices && plVocFilter === "services") plVocFilter = "all";
  vfOpen(false);
  renderVoc();
}
document.querySelector("#vf-apply").addEventListener("click", () => vfApply(vfDraft()));
document.querySelector("#vf-reset").addEventListener("click", () => vfSet(VF_DEFAULT));
document.querySelector("#vf-close").addEventListener("click", () => vfOpen(false));
document.querySelector("#vf-scrim").addEventListener("click", () => vfOpen(false));
document.querySelector("#vf-drawer").addEventListener("input", vfCount);
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !document.querySelector("#vf-drawer").classList.contains("hidden")) vfOpen(false); });

function renderVoc() {
  const box = document.querySelector("#voc-box");
  const all = plData?.voc ?? [];
  box.classList.toggle("hidden", plTab !== "wl" || !all.length);
  if (plTab !== "wl" || !all.length) return;
  const opts = vocOpts();
  const groups = vocBuild(all, { ...opts, type: plVocFilter });
  if (!box.querySelector("#voc-q")) {
    box.innerHTML = `<div class="pl-vh"><b>VoC backlog</b><span class="muted" id="voc-sub"></span></div>
      <div class="pl-chips"><input id="voc-q" type="search" placeholder="Search account, rep, CSM, contact, reason, competitor..." value="${escapeHtml(plVocQuery)}"><button id="vf-btn" class="topbar-btn" type="button" aria-haspopup="dialog" title="Filter and sort the backlog"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M3 5h18M6 12h12M10 19h4" /></svg> Filter <span id="vf-count" class="filter-count hidden"></span></button></div>
      <div id="vf-chips" class="filter-chips hidden"></div>
      <div id="voc-next"></div><div id="voc-list"></div>`;
  }
  box.querySelector("#voc-sub").textContent = `${groups.length} accounts · ordered by type, deal size and time left · auto-declined: Prospect Went Dark, Timing · rows for current customers need the active-customer gate before outreach`;
  renderVocChips();
  const top = groups.find((g) => !g.best.claimed_by && !g.best.requested_by);
  box.querySelector("#voc-next").innerHTML = top && !plVocQuery ? `<div class="pl-next" tabindex="0" role="button" data-open="${escapeHtml(top.best.key)}"><b>Next up:</b> ${escapeHtml(top.best.account)} · ${escapeHtml(VOC_TYPES[vocType(top.best)])} · ${vocShown(top.best)} · ${vocDaysLeft(top.best)} days left in the window</div>` : "";
  const canClaim = !!plClaimName;
  box.querySelector("#voc-list").innerHTML = groups.slice(0, 60).map((g) => {
    const r = g.best, t = vocType(r), open = plOpen.has(r.key);
    const own = r.declined ? `<span class="muted">Declined: ${escapeHtml(r.declined)}</span> ${r.declined.startsWith("Auto:") ? "" : `<button type="button" class="linklike" data-undo="${escapeHtml(r.key)}">Undo</button>`}`
      : r.claimed_by ? `<span>${escapeHtml(r.claimed_by)}</span> <button type="button" class="linklike" data-release="${escapeHtml(r.key)}">Release</button>`
      : canClaim ? `<button class="topbar-btn" data-claim="${escapeHtml(r.key)}">Claim</button>` : `<button class="topbar-btn" disabled title="No Second Brain inbox found for you, so Claim is off. Run onboarding to get one.">Claim</button>`;
    const act = r.declined ? "" : r.requested_by || /requested|scheduled|done/i.test(r.status) ? `<span class="muted">Requested${r.requested_by ? ` by ${escapeHtml(r.requested_by)}` : ""}</span> ${r.requested_by ? `<button type="button" class="linklike" data-unreq="${escapeHtml(r.key)}">Clear</button>` : ""}` : `<button class="topbar-btn" data-req="${escapeHtml(r.key)}">Request VoC</button> <button type="button" class="linklike" data-dismiss="${escapeHtml(r.key)}">Dismiss</button>`;
    const badges = `${g.others.length ? `<span class="muted">+${g.others.length} more deal${g.others.length > 1 ? "s" : ""}</span>` : ""}`;
    return `<div class="pl-vrow"><div class="pl-vr"><span class="pl-tag ${t}">${escapeHtml(VOC_TYPES[t])}</span><div tabindex="0" role="button" data-open="${escapeHtml(r.key)}" class="pl-vmain"><b>${open ? "▾" : "▸"} ${escapeHtml(r.account)}</b> ${badges}<div class="muted">${vocShown(r)} · ${escapeHtml(formatUpdated(r.date))} · ${escapeHtml((r.why || r.reason_text || "no reason recorded").slice(0, 110))}</div></div><div>${own}</div><div>${act}</div></div>${open ? vocDetail(g) : ""}</div>`;
  }).join("") + (groups.length > 60 ? `<div class="muted">Showing the top 60 of ${groups.length}. Search to narrow.</div>` : "") || `<div class="muted">No candidates match.</div>`;
}


// ---- PMD proof backlog (Market Intel > PMDs): same claim / start / dismiss pattern as the Win/Loss backlog above ----
const PROOF_TIER_NAME = ["new module", "core module", "second-tier module", "platform and add-on", "provider side"];
let plProofMoved = 0;
function proofSeenUpdate() {
  if (!plProof?.generated || localStorage.getItem("proofSeenGen") === plProof.generated) return;
  plProofMoved = plProofSeen ? plProof.candidates.reduce((n, c) => n + c.gaps.filter((g) => (g.history.at(-1)?.[0] ?? "") > plProofSeen).length, 0) : 0;
  plProofSeen = plProof.generated;
  localStorage.setItem("proofSeen", plProofSeen); localStorage.setItem("proofSeenGen", plProof.generated);
}
function proofScaleCard() {
  const scale = Object.entries(PROOF_LABELS).sort((a, b) => b[0] - a[0]).map(([p, l]) => `<div class="pl-sr"><span class="pl-tag ${proofTag(+p)}">${p} · ${l}</span><span>${escapeHtml(PROOF_RULES[p][0])}</span><span class="muted">${escapeHtml(PROOF_RULES[p][1])}</span></div>`).join("");
  return `<div class="od-card pl-scale"><div class="pl-scale-h"><b>How proof gaps are scored</b><span class="muted">A PMD's total is the sum of its pillar points. A module with no fresh story adds 3.</span><button type="button" class="topbar-btn icon-btn pl-scale-x" data-pscale="1" aria-label="Close" title="Close (Esc)">×</button></div>${scale}<div class="muted">Benefit claims with no measured result are counted next to the total, not scored. Tier only breaks ties. The Hollow rule reads result text for words like estimate and projected, so a few scores may be one level off.</div>`;
}
function proofSummary() {
  if (!plProof?.candidates?.length) return "";
  proofSeenUpdate();
  const cs = plProof.candidates, top = cs[0];
  return `<div class="muted">PMD proof: ${cs.length} PMDs have gaps · ${cs.reduce((n, c) => n + c.total, 0)} open points${plProofMoved ? ` · ${plProofMoved} gap${plProofMoved > 1 ? "s" : ""} moved since your last visit` : ""} · biggest: ${escapeHtml(top.module)} (${top.total})</div>`;
}
const PROOF_RULES = { 5: ["No customer result for the pillar", "Find a customer and a number"], 4: ["Only estimates, projections, \"as reported\", qualitative results, or only churned customers", "Replace with a measured result"], 3: ["Fewer than 2 customers with a measured result, or newest result over 24 months old", "Add a second customer or fresher number"], 2: ["Measured, 2+ customers, fresh, but none approved verbal or published", "Get permission and a voice"], 1: ["Solid and cleared, but no before/after baseline", "Add the baseline"] };

const proofCust = (x, discover) => `<div>${escapeHtml(x.customer)}${x.churn_flag ? ` <span class="pl-warn">now churned</span>` : ""} <span class="muted">${discover ? `${escapeHtml(x.csm || "no CSM on file")} · ${escapeHtml(x.why)}` : `${escapeHtml(x.why)} · ${escapeHtml(x.story_approval)}`}</span>${x.gate && x.gate !== "active" ? `<span class="pl-warn" title="${escapeHtml(x.gate_note || "")}">${escapeHtml(x.gate)}</span>` : ""}</div>`;
function proofDetail(c) {
  const gaps = [...c.gaps].sort((a, b) => b.points - a.points).map((g) => `<span class="pl-tag ${proofTag(g.points)}" title="${escapeHtml(g.reason)}">${g.points} · ${PROOF_LABELS[g.points]}</span> <b>${escapeHtml(g.name || "No active customer story for the module")}</b> <span class="muted">${escapeHtml(g.reason)}${g.history.length > 1 ? ` · trend ${g.history.map((h) => h[1]).join(" → ")}` : ""}</span>`).join("<br>")
    + (c.gaps.some((g) => g.points >= 3) ? `<br><span class="muted">Start VoC turns the gaps scored 3 or more into draft learning objectives for you to confirm.</span>` : "");
  return `<div class="pl-detail">${plLines([
    ["Gaps", gaps], ["Tier", `Tier ${c.tier}: ${PROOF_TIER_NAME[c.tier] ?? "other"} (from the PMD index, used to break ties)`],
    ["Validate", c.validate.map((x) => proofCust(x, false)).join("") || `<span class="muted">No customer named in the PMD or tied to it by a story.</span>`],
    c.addon ? [`Discover (${escapeHtml(c.addon)} enabled)`, c.discover.map((x) => proofCust(x, true)).join("") || `<span class="muted">None left after the repeat and CSM limits.</span>`] : ["", ""],
  ])}<div><button type="button" class="linklike" data-pdoc="${escapeHtml(c.key)}">Open the PMD</button></div></div>`;
}
const pfOpts = () => ({ query: plQuery.pmd, ...plProofFilter, mine: plProofFilter.mine ? plClaimName || "\u0000" : "" });
function renderProofChips() {
  const f = plProofFilter, chips = [
    f.tier !== "all" && ["tier", `Tier: ${PROOF_TIERS.find(([k]) => k === f.tier)?.[1]}`], f.addon && ["addon", "Add-on only"], f.mine && ["mine", "Assigned to me"],
    f.stale && ["stale", "Stale PMDs only"], f.worst45 && ["worst45", "Worst gap 4-5"], f.dismissed && ["dismissed", "Incl. dismissed"], f.sort !== "points" && ["sort", `Sort: ${f.sort === "worst" ? "worst gap" : "tier-weighted"}`],
  ].filter(Boolean);
  const box = document.querySelector("#pf-chips");
  if (!box) return;
  box.innerHTML = chips.map(([k, l]) => `<button type="button" class="filter-chip" data-pfx="${k}" aria-label="Remove filter ${escapeHtml(l)}">${escapeHtml(l)} ×</button>`).join("");
  box.classList.toggle("hidden", !chips.length);
  const c = document.querySelector("#pf-count"); c.textContent = chips.length; c.classList.toggle("hidden", !chips.length);
}
function pfDraft() {
  return { tier: document.querySelector("#pf-tier").value, addon: document.querySelector("#pf-addon").checked, mine: document.querySelector("#pf-mine").checked,
    stale: document.querySelector("#pf-stale").checked, worst45: document.querySelector("#pf-worst").checked, dismissed: document.querySelector("#pf-dismissed").checked, sort: document.querySelector('input[name="pf-sort"]:checked').value };
}
function pfSet(d) {
  const sel = document.querySelector("#pf-tier");
  sel.innerHTML = PROOF_TIERS.map(([k, l]) => `<option value="${k}">${escapeHtml(l)}</option>`).join(""); sel.value = d.tier;
  document.querySelector("#pf-stale").checked = d.stale; document.querySelector("#pf-addon").checked = d.addon; document.querySelector("#pf-mine").checked = d.mine; document.querySelector("#pf-mine").disabled = !plClaimName;
  document.querySelector("#pf-mine-label").title = plClaimName ? "" : "No Second Brain inbox found for you, so nothing can be assigned to you.";
  document.querySelector("#pf-worst").checked = d.worst45; document.querySelector("#pf-dismissed").checked = d.dismissed;
  document.querySelector(`input[name="pf-sort"][value="${d.sort}"]`).checked = true;
  pfCount();
}
function pfCount() {
  const d = pfDraft();
  const n = proofBuild(plProof?.candidates ?? [], plData?.proof_marks ?? {}, { query: plQuery.pmd, ...d, mine: d.mine ? plClaimName || "\u0000" : "" }).length;
  document.querySelector("#pf-apply").textContent = `Apply · ${n} in backlog`;
}
function pfOpen(on) {
  if (on) pfSet(plProofFilter);
  document.querySelector("#pf-drawer").classList.toggle("hidden", !on); document.querySelector("#pf-scrim").classList.toggle("hidden", !on);
}
function pfApply(d) { plProofFilter = d; pfOpen(false); renderPipeline(); }
document.querySelector("#pf-apply").addEventListener("click", () => pfApply(pfDraft()));
document.querySelector("#pf-reset").addEventListener("click", () => pfSet(PF_DEFAULT));
document.querySelector("#pf-close").addEventListener("click", () => pfOpen(false));
document.querySelector("#pf-scrim").addEventListener("click", () => pfOpen(false));
document.querySelector("#pf-drawer").addEventListener("input", pfCount);
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !document.querySelector("#pf-drawer").classList.contains("hidden")) pfOpen(false); });

function renderProof() {
  const box = document.querySelector("#proof-box");
  const on = plTab === "pmd" && plProof?.candidates?.length;
  box.classList.toggle("hidden", !on);
  if (!on) return;
  const list = proofBuild(plProof.candidates, plData.proof_marks ?? {}, pfOpts());
  if (!box.querySelector("#pf-list")) {
    box.innerHTML = `<div class="pl-vh"><b>PMD proof VoC backlog</b><span class="muted" id="pf-sub"></span><button type="button" class="linklike" data-pscale="1">How scores work</button></div><div id="pf-scale"></div>
      <div id="pf-next"></div><div id="pf-list"></div>`;
  }
  box.querySelector("#pf-sub").textContent = `${list.length} PMDs · ordered by total gap points, then tier · gaps update on their own when a PMD, story or customer record changes`;
  box.querySelector("#pf-scale").innerHTML = plScale ? proofScaleCard() : "";
  const free = (c) => !c.claimed_by && !c.requested_by && !c.declined;
  const top = list.find(free);
  box.querySelector("#pf-next").innerHTML = top && !plQuery.pmd ? `<div class="pl-next" tabindex="0" role="button" data-popen="${escapeHtml(top.key)}"><b>Next up:</b> ${escapeHtml(top.module)} · ${top.total} points · worst gap ${PROOF_LABELS[top.worst]} · ${top.validate.length + top.discover.length} candidate customers</div>` : "";
  const canClaim = !!plClaimName;
  box.querySelector("#pf-list").innerHTML = (plMore.proof ? list.slice(0, 60) : list.slice(0, PL_FIRST)).map((c) => {
    const open = plProofOpen.has(c.key), k = escapeHtml(c.key);
    const own = c.declined ? `<span class="muted">Dismissed: ${escapeHtml(c.declined)}</span> <button type="button" class="linklike" data-pundo="${k}">Undo</button>`
      : c.claimed_by ? `<span>${escapeHtml(c.claimed_by)}</span> <button type="button" class="linklike" data-prelease="${k}">Release</button>`
      : canClaim ? `<button class="topbar-btn" data-pclaim="${k}">Claim</button>` : `<button class="topbar-btn" disabled title="No Second Brain inbox found for you, so Claim is off. Run onboarding to get one.">Claim</button>`;
    const act = c.declined ? "" : c.requested_by ? `<span class="muted">Requested by ${escapeHtml(c.requested_by)}</span> <button type="button" class="linklike" data-punreq="${k}">Clear</button>` : `<button class="topbar-btn" data-pstart="${k}">Start VoC</button> <button type="button" class="linklike" data-pdismiss="${k}">Dismiss</button>`;
    const flag = c.improved_since_claim ? `<span class="pl-rec go">Improved since claimed: re-check</span>` : "";
    return `<div class="pl-vrow" data-pk="${k}"><div class="pl-vr"><span class="pl-tag ${proofTag(c.worst)}">${c.total} pts</span><div tabindex="0" role="button" data-popen="${k}" class="pl-vmain"><b>${open ? "▾" : "▸"} ${escapeHtml(c.module)}</b> ${flag}<div class="muted">${escapeHtml(proofGapLine(c))} · ${c.validate.length} to validate${c.addon ? `, ${c.discover.length} to discover` : ""}${c.expected_only_benefits ? ` · ${c.expected_only_benefits} benefit claim${c.expected_only_benefits > 1 ? "s" : ""} unmeasured` : ""}</div></div><div>${own}</div><div>${act}</div></div>${open ? proofDetail(c) : ""}</div>`;
  }).join("") + (plMore.proof && list.length > 60 ? `<div class="muted">Showing the top 60 of ${list.length}. Search to narrow.</div>` : "") + showMore("proof", Math.min(list.length, 60)) || `<div class="muted">No PMDs match.</div>`;
}
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && plScale) { plScale = false; renderPipeline(); } });
async function setProofMarker(key, kind, value) {
  await invoke("set_voc_marker", { key, kind, value, source: "proof" }).catch((e) => notifyError(`Couldn't save: ${e}`));
  await loadPipeline();
}
const proofCount = (field) => invoke("audit_count", { field }).catch(() => {}); // quiet: usage counter, a failed count changes nothing for the user
function proofClick(t, d) {
  if (d("pscale")) { plScale = !plScale; return renderPipeline(), true; }
  if (d("pmore")) { const k = d("pmore"); plMore[k] = !plMore[k]; return renderPipeline(), true; }
  if (d("pdoc")) { const p = plData.paths?.[`PMD: ${d("pdoc")}`]; return p && openIntel(p), true; }
  if (t.closest("#pf-btn")) return pfOpen(true), true;
  if (d("pfx")) { const k = d("pfx"); return pfApply({ ...plProofFilter, [k]: PF_DEFAULT[k] }), true; }
  if (d("popen")) { const k = d("popen"); plProofOpen.has(k) ? plProofOpen.delete(k) : plProofOpen.add(k); return renderProof(), true; }
  if (d("pclaim")) { if (plClaimName) { proofCount("hub_proofvoc_claimed"); setProofMarker(d("pclaim"), "claim", plClaimName); } return true; }
  if (d("prelease")) return setProofMarker(d("prelease"), "claim", ""), true;
  if (d("pundo")) return setProofMarker(d("pundo"), "declined", ""), true;
  if (d("punreq")) return setProofMarker(d("punreq"), "requested", ""), true;
  if (d("pcancel")) return renderProof(), true;
  if (d("pstart")) {
    const k = d("pstart");
    proofCount("hub_proofvoc_started");
    if (plClaimName) invoke("set_voc_marker", { key: k, kind: "requested", value: plClaimName, source: "proof" }).then(loadPipeline).catch((e) => notifyError(`Couldn't send the VoC request:\n${e}`));
    return launchClaudeCommand(`/sc-doc-skills:sc-pmd-proof-voc start ${k}`), true;
  }
  if (d("pdismiss")) {
    t.closest(".pl-vr").lastElementChild.innerHTML = `<select data-preason="${d("pdismiss")}"><option value="">Why dismiss?</option>${PROOF_REASONS.map((x) => `<option>${escapeHtml(x)}</option>`).join("")}</select> <button type="button" class="linklike" data-pcancel="1">Cancel</button>`;
    return true;
  }
}
const PROOF_REASONS = ["Not a priority", "Proof already in progress", "No usable customers", "Other"];

const VOC_REASONS = ["Already covered by a VoC", "Not a real buying decision", "Deal too small", "No contact or too sensitive", "Other"];
async function setVocMarker(key, kind, value) {
  await invoke("set_voc_marker", { key, kind, value }).catch((e) => notifyError(`Couldn't save: ${e}`));
  await loadPipeline();
}

// Opening a report, PMD or battlecard from Market Intel counts for the time-savings dashboard (weekly total only, no names).
function openIntel(path, returnTo = "pipeline") {
  invoke("audit_count", { field: "hub_intel_opened" }).catch(() => {}); // quiet: usage counter, a failed count changes nothing for the user
  return openInViewer(path, returnTo);
}
pipelineView.addEventListener("keydown", (e) => {
  const r = e.target.closest?.('[role="button"][data-open],[role="button"][data-popen]');
  if (r && r === e.target && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); r.click(); }
});
pipelineView.addEventListener("click", (e) => {
  const t = e.target, d = (k) => t.closest(`[data-${k}]`)?.dataset[k];
  if (d("openbtn")) return openIntel(d("openbtn"));
  if (d("folder")) return revealItemInDir(d("folder")).catch((e) => notifyError(`Couldn't show the folder:\n${e}`));
  if (d("cancel")) return renderVoc();
  if (d("unreq")) return setVocMarker(d("unreq"), "requested", "");
  if (d("ext")) return openUrl(d("ext")).catch((e) => notifyError(`Couldn't open the link:\n${e}`));
  if (d("run")) return launchClaudeCommand(d("run"));
  if (d("tab")) { plTab = d("tab"); return renderPipeline(); }
  if (t.closest("#vf-btn")) return vfOpen(true);
  if (d("vfx")) { const k = d("vfx"); return vfApply({ type: plVocFilter, mine: plVocMine, services: plVocServices, sort: plVocSort, [k]: VF_DEFAULT[k] }); }
  if (proofClick(t, d)) return;
  const row = (k) => plData.voc.find((r) => r.key === k);
  if (d("open")) { const k = d("open"); plOpen.has(k) ? plOpen.delete(k) : plOpen.add(k); return renderVoc(); }
  if (d("claim")) return plClaimName && setVocMarker(d("claim"), "claim", plClaimName);
  if (d("release")) return setVocMarker(d("release"), "claim", "");
  if (d("undo")) return setVocMarker(d("undo"), "declined", "");
  if (d("req")) {
    const r = row(d("req"));
    const gate = r.current_customer ? "This is a current customer: run the active-customer gate (churn/shared/active-customer-gate.md) first and stop if it blocks. " : "";
    if (plClaimName) invoke("set_voc_marker", { key: r.key, kind: "requested", value: plClaimName }).then(loadPipeline).catch((e) => notifyError(`Couldn't send the VoC request:\n${e}`));
    return launchClaudeCommand(`/voc-skills:voc-recruit ${r.account} (closed ${r.date}, ${vocType(r)}, ${vocShown(r)}). ${gate}Sales rep: ${r.sales_rep || "unknown"}. CSM: ${r.csm || "unknown"}. Contact: ${r.contact?.name || "none on file"}.`);
  }
  if (d("dismiss")) {
    const cell = t.closest(".pl-vr").lastElementChild;
    cell.innerHTML = `<select data-reason="${d("dismiss")}"><option value="">Why dismiss?</option>${VOC_REASONS.map((x) => `<option>${escapeHtml(x)}</option>`).join("")}</select> <button type="button" class="linklike" data-cancel="1">Cancel</button>`;
  }
});
pipelineView.addEventListener("change", (e) => { const k = e.target.dataset?.reason; if (k && e.target.value) setVocMarker(k, "declined", e.target.value); });
pipelineView.addEventListener("change", (e) => { const k = e.target.dataset?.preason; if (k && e.target.value) setProofMarker(k, "declined", e.target.value); });
pipelineView.addEventListener("input", (e) => {
  if (e.target.id === "voc-q") { plVocQuery = e.target.value; renderVoc(); }
  if (e.target.id === "pl-pmd-q") {
    plQuery[plTab] = e.target.value; renderPipeline();
    const el = document.querySelector("#pl-pmd-q"); el.focus(); el.setSelectionRange(el.value.length, el.value.length);
  }
});
pipelineView.addEventListener("dblclick", (e) => {
  const p = e.target.closest("[data-doc]")?.dataset.doc;
  if (p && !e.target.closest("button")) openIntel(p);
});
