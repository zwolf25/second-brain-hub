// OneDrive page and health pill. Rust onedrive.rs probes every 5 min and on Refresh; this renders the result.
import { escapeHtml, checkStateWord, onedriveSummary, onedriveDetails } from "./lib.js";

let invoke, listen, toast, showView, syncMenuDot, getVersion;

// --- OneDrive health (Rust onedrive.rs probes every 5 min and on Refresh) ---

export const onedriveWorst = () => onedriveSummary(onedriveStatus).worst;
export const onedriveLine = () => onedriveSummary(onedriveStatus).setting;
let onedriveStatus = null;
const onedrivePill = document.querySelector("#onedrive-pill");
const onedriveBanner = document.querySelector("#onedrive-banner");
const ODSNOOZE = "onedriveSnoozeUntil";
let restarting = false;
let lastRestart = ""; // pasted into "Copy details" so a failed restart can be reported
const canRestart = (status, i) => (status.platform === "macos" && ["uploads_failing", "pending_stuck"].includes(i.code)) || (status.platform === "windows" && i.code === "limited");

export function renderOneDrive(status) {
  onedriveStatus = status;
  const sum = onedriveSummary(status);
  const issue = sum.worst !== "ok";
  onedrivePill.classList.toggle("hidden", !issue);
  onedrivePill.classList.toggle("od-red", sum.worst === "red");
  onedrivePill.classList.toggle("count-alert", sum.worst === "yellow");
  document.querySelector("#onedrive-pill-text").textContent = sum.pill;
  document.dispatchEvent(new Event("onedrive-changed")); // the Doctor nav tag counts a OneDrive problem
  const snoozed = Number(localStorage.getItem(ODSNOOZE) || 0) > Date.now();
  onedriveBanner.classList.toggle("hidden", !(sum.banner && !snoozed));
  document.querySelector("#onedrive-banner-text").textContent = sum.banner;
  document.querySelector("#onedrive-setting-value").textContent = sum.setting;
  syncMenuDot();
  if (status) renderOneDrivePage(status);
}

function renderOneDrivePage(status) {
  const cards = status.issues.length
    ? status.issues
    : [{ severity: "ok", title: "OneDrive is syncing normally", detail: "Your files are up to date and uploads are reaching OneDrive. Nothing to do.", steps: [], can_open: false }];
  document.querySelector("#onedrive-cards").innerHTML = cards
    .map((i) => {
      const cls = { red: "red", yellow: "yellow", info: "blue", ok: "green" }[i.severity];
      const label = { red: "Problem", yellow: "Warning", info: "Info" }[i.severity] ?? "";
      return `<div class="od-card od-${cls}"><h3>${escapeHtml(i.title)}${label ? `<span class="od-pill od-pill-${cls}">${label}</span>` : ""}</h3>
        <p>${escapeHtml(i.detail)}</p>
        ${i.steps.length ? `<div class="od-what">What to do</div><ol>${i.steps.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ol>` : ""}
        ${i.can_open ? `<div class="od-acts"><button class="topbar-btn" data-od="open">Open OneDrive</button>${canRestart(status, i) ? `<button class="topbar-btn" data-od="restart"${restarting ? " disabled" : ""}>${restarting ? "Restarting…" : "Restart OneDrive"}</button>` : ""}<button class="topbar-btn" data-od="copy">Copy details</button></div>` : ""}</div>`;
    })
    .join("");
  document.querySelector("#onedrive-checks").innerHTML = status.checks
    .map((c) => `<li><span class="od-dot od-dot-${c.state}" aria-hidden="true"></span><span class="sr-only">${checkStateWord(c.state)}: </span>${escapeHtml(c.label)}</li>`)
    .join("");
  stubsCard.classList.toggle("hidden", status.platform !== "macos");
  autoScanStubs(status);
  document.querySelector("#onedrive-checked").textContent = `Last checked ${new Date(status.checked_at * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
}

// Stuck copies (F-25, Mac only): scan lists the empty hostname-suffixed copies, the button removes them.
// It also scans by itself (at most every 10 min) while OneDrive is not green, since the vault walk is cheap but not free.
const stubsCard = document.querySelector("#od-stubs");
const stubsClean = document.querySelector("#od-stubs-clean");
const stubsResult = document.querySelector("#od-stubs-result");
const stubsList = document.querySelector("#od-stubs-list");
const stubsRestart = document.querySelector("#od-stubs-restart");
const AUTO_SCAN_MS = 10 * 60 * 1000;
let lastAutoScan = 0;
let scanning = false;
async function scanStubs() {
  if (scanning) return;
  scanning = true;
  stubsResult.textContent = "Scanning…";
  try {
    const found = await invoke("scan_stuck_copies");
    stubsList.innerHTML = found.map((s) => `<li>${escapeHtml(s.rel)}</li>`).join("");
    stubsList.classList.toggle("hidden", !found.length);
    stubsResult.textContent = found.length ? `${found.length} found` : "None found.";
    stubsClean.textContent = `Remove ${found.length} stuck cop${found.length === 1 ? "y" : "ies"}`;
    stubsClean.classList.toggle("hidden", !found.length);
  } catch (e) {
    stubsResult.textContent = "";
    toast(`Couldn't scan: ${e}`, { error: true });
  } finally {
    scanning = false;
  }
}
function autoScanStubs(status) {
  if (status.platform !== "macos" || status.worst === "ok" || Date.now() - lastAutoScan < AUTO_SCAN_MS) return;
  lastAutoScan = Date.now();
  scanStubs();
}
async function cleanStubs() {
  stubsClean.disabled = true;
  try {
    const n = await invoke("clean_stuck_copies");
    toast(`Removed ${n} stuck ${n === 1 ? "copy" : "copies"}.`);
    stubsRestart.classList.toggle("hidden", n === 0); // asks first; never restarts OneDrive on its own
  } catch (e) {
    toast(`${e}`, { error: true });
  }
  stubsClean.disabled = false;
  await scanStubs();
  refreshOneDrive();
}

export async function refreshOneDrive({ manual = false } = {}) {
  try {
    const before = onedriveSummary(onedriveStatus).worst;
    const status = await invoke("refresh_onedrive_status");
    renderOneDrive(status);
    if (manual) {
      const now = onedriveSummary(status).worst;
      const verifying = status.issues.some((i) => i.code === "verifying");
      toast(
        verifying ? "Verifying uploads. Check again in a few minutes." : now === "ok" ? (before === "ok" ? "OneDrive is syncing normally." : "Fixed. OneDrive is syncing again.") : `Still seeing: ${onedriveSummary(status).setting.replace(/^(Problem|Check): /, "")}`,
      );
    }
  } catch (e) {
    toast(`Couldn't check OneDrive: ${e}`, { error: true });
  }
}

/** `from === "doctor"` shows a back link; click handlers pass an Event here, which is ignored. */
export function showOneDriveView(from) {
  document.querySelector("#onedrive-back").classList.toggle("hidden", from !== "doctor");
  showView("onedrive");
  if (onedriveStatus) renderOneDrivePage(onedriveStatus);
}

async function restartOneDrive() {
  if (restarting) return;
  restarting = true;
  renderOneDrivePage(onedriveStatus);
  toast("Restarting OneDrive. This can take up to a minute.");
  try {
    await invoke("restart_onedrive");
    lastRestart = "Restart OneDrive: finished without error";
    toast(
      onedriveStatus?.platform === "windows"
        ? "OneDrive restarted. Check the OneDrive icon in the system tray says Up to date, and sign in if asked."
        : "OneDrive restarted. Enter your Fortive password if asked, then wait a few minutes and press Refresh.",
    );
  } catch (e) {
    lastRestart = `Restart OneDrive: failed: ${e}`;
    toast(`${e} If this keeps happening, use "Copy details".`, { error: true });
  } finally {
    restarting = false;
    await refreshOneDrive();
  }
}

export function initOneDrive(deps) {
  ({ invoke, listen, toast, showView, syncMenuDot, getVersion } = deps);
  listen("onedrive-status", (event) => renderOneDrive(event.payload));
  invoke("refresh_onedrive_status").then(renderOneDrive).catch(() => {}); // quiet: the page keeps its last state and the next onedrive-status event redraws it
  document.querySelector("#onedrive-back").addEventListener("click", () => document.querySelector("#doctor-badge").click());
  onedrivePill.addEventListener("click", showOneDriveView);
  document.querySelector("#onedrive-banner-btn").addEventListener("click", showOneDriveView);
  document.querySelector("#onedrive-setting-btn").addEventListener("click", showOneDriveView);
  document.querySelector("#onedrive-banner-snooze-btn").addEventListener("click", () => {
    localStorage.setItem(ODSNOOZE, String(Date.now() + 864e5));
    onedriveBanner.classList.add("hidden");
  });
  document.querySelector("#od-stubs-scan").addEventListener("click", scanStubs);
  stubsClean.addEventListener("click", cleanStubs);
  stubsRestart.addEventListener("click", async (e) => {
    if (!e.target.closest("[data-od-stubs=restart]")) return;
    stubsRestart.classList.add("hidden");
    await restartOneDrive();
  });
  document.querySelector("#onedrive-cards").addEventListener("click", async (e) => {
    const act = e.target.closest("[data-od]")?.dataset.od;
    if (act === "open") invoke("open_onedrive").catch((err) => toast(`${err}`, { error: true }));
    if (act === "restart") restartOneDrive();
    if (act === "copy") {
      try {
        await navigator.clipboard.writeText(onedriveDetails(onedriveStatus, await getVersion(), lastRestart));
        toast("Copied. Send it to the Second Brain owner in Teams or Slack.");
      } catch (err) {
        toast(`Couldn't copy: ${err}`, { error: true });
      }
    }
  });
  // Coming back to the window after fixing OneDrive should not wait for the 5-minute poll.
  window.addEventListener("focus", () => onedriveStatus?.worst !== "ok" && refreshOneDrive());
}
