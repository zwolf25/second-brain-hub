// Doctor page. Rust doctor.rs runs the vault's doctor-scan.py plus Hub checks; this renders the report as variant C
// (summary banner first, then cards). The only fix action is one button that opens Claude with the doctor skill.
import { escapeHtml, doctorSummary, doctorDetails } from "./lib.js";
import { onedriveWorst, onedriveLine, showOneDriveView } from "./onedrive.js";

let invoke, toast, showView, syncMenuDot, openClaude, getVersion;
let report = null;
let running = false;
const view = () => document.querySelector("#doctor-view");

export const doctorWorst = () => report?.worst ?? "ok";

const detailHtml = (d) => {
  const lines = d.split("\n");
  return lines.length > 1 ? `<ul class="od-items">${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul>` : `<p>${escapeHtml(d)}</p>`;
};

function render() {
  if (!report) return;
  const sum = doctorSummary(report);
  const banner = document.querySelector("#doctor-banner");
  banner.innerHTML = sum.count
    ? `<div class="doctor-banner ${sum.worst}"><div class="n">${sum.count}</div><div><h2>${sum.count === 1 ? "thing" : "things"} to fix</h2><p><b>Start here:</b> ${escapeHtml(sum.first)}</p></div></div>`
    : `<div class="doctor-banner ok"><div class="n">✓</div><div><h2>Your Second Brain is set up</h2><p>All checks passed. Nothing to do.</p></div></div>`;
  document.querySelector("#doctor-cards").innerHTML = report.findings
    .map((f) => {
      const cls = { red: "red", yellow: "yellow", info: "blue" }[f.severity];
      return `<div class="od-card od-${cls}"><h3>${escapeHtml(f.title)}</h3>${detailHtml(f.detail)}${f.steps.length ? `<div class="od-what">What to do</div><ol>${f.steps.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ol>` : ""}${f.actions.length ? `<div class="doctor-fixes">${f.actions.map((a, i) => `<button class="topbar-btn doctor-fix${i ? "" : " doctor-primary"}" data-id="${escapeHtml(f.id)}" data-i="${i}">${escapeHtml(a.label)}</button>`).join("")}</div>` : ""}</div>`;
    })
    .join("");
  document.querySelectorAll("#doctor-cards .doctor-fix").forEach((b) => b.addEventListener("click", () => runFix(report.findings.find((f) => f.id === b.dataset.id)?.actions[+b.dataset.i], b)));
  const good = report.checks.filter((c) => c.state === "g");
  document.querySelector("#doctor-passed").classList.toggle("hidden", !good.length);
  document.querySelector("#doctor-passed summary").textContent = `${good.length} checks passed`;
  document.querySelector("#doctor-checks").innerHTML = good
    .map((c) => `<li><span class="od-dot od-dot-g"></span>${escapeHtml(c.label)}</li>`)
    .join("");
  document.querySelector("#doctor-checked").textContent = `Last checked ${new Date(report.checked_at * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  renderOd();
  syncTag();
  syncMenuDot();
}

// Always-on OneDrive card under the passed checks (healthy or not): live status line and the way to the page.
function renderOd() {
  const w = onedriveWorst();
  const card = document.querySelector("#doctor-onedrive");
  card.className = `od-card doctor-od od-${w === "red" ? "red" : w === "yellow" ? "yellow" : "green"}`;
  card.innerHTML = `<div class="doctor-od-row"><div><h3>OneDrive</h3><p>${escapeHtml(onedriveLine())}</p></div><button class="topbar-btn">Open OneDrive page</button></div>`;
  card.querySelector("button").addEventListener("click", () => showOneDriveView("doctor"));
}

// Nav tag = Doctor findings, plus one if OneDrive reports a problem the last Doctor run did not include.
function syncTag() {
  const n = (report ? doctorSummary(report).count : 0) + (onedriveWorst() !== "ok" && !report?.findings.some((f) => f.id.startsWith("onedrive:")) ? 1 : 0);
  const tag = document.querySelector("#doctor-badge .nav-tag");
  tag.classList.toggle("hidden", !n);
  tag.textContent = n ? String(n) : "";
  document.querySelector("#doctor-badge kbd").classList.toggle("hidden", n > 0);
}

async function runFix(a, btn) {
  if (!a) return;
  if (a.kind === "claude") return openClaude(a.arg);
  if (a.kind === "page") return a.arg === "onedrive" ? showOneDriveView("doctor") : showView(a.arg);
  btn.disabled = true;
  btn.textContent = "Working…";
  try {
    if (a.kind === "reindex") await invoke("reindex_now");
    else if (a.kind === "todos_setup") await invoke("todos_setup_run", { replace: false });
    toast("Done. Checking again.");
  } catch (e) {
    toast(`${e}`, { error: true });
  }
  refreshDoctor();
}

export async function refreshDoctor() {
  if (running) return;
  running = true;
  document.querySelector("#doctor-again").disabled = true;
  document.querySelector("#doctor-checked").textContent = "Checking…";
  try {
    report = await invoke("run_doctor");
    render();
  } catch (e) {
    toast(`Doctor couldn't run: ${e}`, { error: true });
  } finally {
    running = false;
    document.querySelector("#doctor-again").disabled = false;
  }
}

export function showDoctorView() {
  showView("doctor");
  refreshDoctor();
}

export function initDoctor(deps) {
  ({ invoke, toast, showView, syncMenuDot, openClaude, getVersion } = deps);
  document.querySelector("#doctor-badge").addEventListener("click", showDoctorView);
  document.addEventListener("onedrive-changed", () => { renderOd(); syncTag(); });
  document.querySelector("#doctor-open-btn")?.addEventListener("click", showDoctorView);
  const share = document.querySelector("#doctor-share-toggle");
  invoke("get_doctor_share").then((on) => (share.checked = on));
  share.addEventListener("change", () => invoke("set_doctor_share", { on: share.checked }).catch((e) => { share.checked = !share.checked; toast(`${e}`, { error: true }); }));
  document.querySelector("#doctor-again").addEventListener("click", refreshDoctor);
  document.querySelector("#doctor-claude").addEventListener("click", () => openClaude("/second-brain-skills:second-brain-doctor"));
  document.querySelector("#doctor-copy").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(doctorDetails(report, await getVersion()));
      toast("Copied. Paste it to Zac.");
    } catch {
      toast("Couldn't copy.", { error: true });
    }
  });
  refreshDoctor(); // on launch, so the menu dot is right before the page is opened
}
