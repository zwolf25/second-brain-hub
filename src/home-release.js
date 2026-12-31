// Home "What's new" card and the Past releases view. Split from home.js (BACKLOG TD-62).
import { escapeHtml, releasesFor, subDay } from "./lib.js";

const $ = (s) => document.querySelector(s);
let api;
export const initReleases = (deps) => { api = deps; };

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
export async function renderRelease() {
  const rows = await releases();
  const pend = api.pendingUpdate();
  // A pending update leads: its notes (from the updater) and the Update & Restart button, then the installed version below.
  const lead = pend ? `<div class="od-card od-green"><h3>Version ${escapeHtml(pend.version)} is available</h3>${pend.body ? `<p>${escapeHtml(pend.body)}</p>` : ""}<button type="button" class="topbar-btn update-now" data-whatsnew-update>Update &amp; Restart</button></div>` : "";
  $("#home-release").innerHTML = lead + (rows.length
    ? `<div class="od-card od-blue">${pend ? '<p class="muted">Your version</p>' : ""}${relBody(rows[0])}<button class="linklike" id="home-past">See past releases</button></div>`
    : '<p class="muted">Release notes are not available.</p>');
}
export async function showReleases() {
  const rows = await releases();
  $("#releases-list").innerHTML = rows.map((r) => `<div class="od-card od-blue">${relBody(r)}</div>`).join("") || '<p class="muted">Release notes are not available.</p>';
  api.showReleases();
}
