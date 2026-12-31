// Headless render check (BACKLOG TD-53). Loads the real src/index.html with a stubbed Tauri bridge, opens every
// page from the menu at the two smallest window sizes, and fails on any uncaught error, an empty or hidden
// page, or a page squeezed to nothing. It would have caught 0.30.2 (pack list squeezed) and 0.30.4 (Skills threw).
// Not part of CI (no browser there). Run before a UI release:
//   NODE_PATH=<dir containing node_modules/playwright> node scripts/render_check.mjs
// Playwright is not a Hub dependency; it needs a Chromium from `npx playwright install chromium`, or set CHROMIUM_PATH
// to any Chromium executable when the installed Playwright expects a newer build than the one cached.
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require("playwright")); } catch {
  console.error("playwright not found: set NODE_PATH to a node_modules folder that has it");
  process.exit(2);
}

const src = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const SIZES = [[800, 600], [640, 480]];

// Canned answers for the commands the pages call on load. Anything not listed returns null, like an idle backend.
const stub = () => {
  const skill = (n, added) => ({ name: n, description: `${n} description`, added, plugin: "p" });
  const pack = (plugin, state, core) => ({ plugin, label: plugin, description: "A pack", core, parent: null, prerequisites: null, state,
    skills: [{ name: `${plugin}-a`, description: "Does a thing", added: "2026-12-20" }, { name: `${plugin}-b`, description: "Does another", added: null }] });
  const answers = {
    get_config: { vault_path: "/vault", raw_path: "/vault/raw", inbox_path: null, shared_raw_path: null, transcripts_path: null },
    get_skills: [skill("alpha", "2026-12-20"), skill("beta", null)],
    get_packs: [pack("core", "on", true), pack("sc-one", "off", false), pack("sc-two", "not_installed", false), pack("sc-three", "on", false)],
    get_families: [], get_synonyms: [], search_vault: [], recent_wikis: { items: [], new_count: 0 }, todos_info: { shared: true, path: "/db" }, get_transcripts: [], get_transcript_series: [],
    get_transcript_categories: [], get_plugin_drift: [], get_raw_count: 0, get_inbox_count: 0, get_shared_raw_count: 0,
    get_voc_ready: 0, list_subscribers: [], audit_count: 0, get_index_status: { docs: 0, indexing: false, last_indexed: null },
    get_vault_graph: { nodes: [], edges: [] }, todos_list: [], get_cleanup_age: 30, get_autostart: false, notify_status: { state: "allowed", detail: "" }, notify_take_target: null, notify_prefs_get: { master: true, categories: {}, quiet: null }, get_doctor_share: true, is_default_md_handler: true,
  };
  answers.run_doctor = { worst: "ok", checked_at: 1, platform: "macos", checks: [], findings: [] };
  answers.get_link_health = { broken: [{ source: "a", targets: ["x"] }], orphans: [] };
  Object.assign(answers, window.__OVERRIDE || {}); // per-state answers (Home states below)
  window.__calls = [];
  window.__TAURI__ = {
    core: { invoke: async (cmd, args) => { window.__calls.push(cmd); return cmd in answers ? structuredClone(answers[cmd]) : null; }, convertFileSrc: (p) => p },
    event: { listen: async () => () => {} },
    dialog: { open: async () => null, confirm: async () => false, message: async () => {} },
    opener: { openPath: async () => {}, openUrl: async () => {}, revealItemInDir: async () => {} },
    updater: { check: async () => window.__UPDATE || null },
    process: { relaunch: async () => {} },
    app: { getVersion: async () => "0.0.0" },
  };
};

// ES modules do not load over file://, and the app uses root-relative paths, so serve src/ on a random local port.
// The app's real CSP, so a request it would block (BACKLOG TD-67, 1.1.4) shows up as a console error here.
const CSP = JSON.parse(await readFile(join(dirname(fileURLToPath(import.meta.url)), "..", "src-tauri", "tauri.conf.json"), "utf8")).app.security.csp;
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json" };
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://x").pathname === "/" ? "/index.html" : new URL(req.url, "http://x").pathname;
  try {
    const body = await readFile(join(src, path));
    res.writeHead(200, { "content-type": TYPES[path.slice(path.lastIndexOf("."))] || "application/octet-stream", "content-security-policy": CSP }).end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const failures = [];
for (const [w, h] of SIZES) {
  for (const scheme of ["light", "dark"]) {
    const page = await browser.newPage({ viewport: { width: w, height: h }, colorScheme: scheme });
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e.message || e)));
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    await page.addInitScript(stub);
    await page.goto(base);
    await page.waitForTimeout(400);
    const ids = await page.$$eval("#nav-menu a[id]", (els) => els.map((e) => e.id));
    for (const id of ids) {
      const label = `${w}x${h} ${scheme} ${id}`;
      const before = errors.length;
      await page.click("#menu-btn", { timeout: 3000 }).catch((e) => errors.push(`${label}: menu click failed: ${e.message.split("\n")[0]}`));
      await page.click(`#${id}`, { timeout: 3000 }).catch((e) => errors.push(`${label}: click failed: ${e.message.split("\n")[0]}`));
      await page.waitForTimeout(250);
      const info = await page.evaluate(() => {
        const vis = [...document.querySelectorAll("main > section")].filter((s) => !s.classList.contains("hidden"));
        return { n: vis.length, id: vis[0]?.id, h: vis[0]?.getBoundingClientRect().height ?? 0, text: (vis[0]?.innerText || "").trim().length };
      });
      if (info.n !== 1) failures.push(`${label}: ${info.n} pages visible`);
      else if (info.h < 150) failures.push(`${label}: page ${info.id} is only ${Math.round(info.h)}px tall`);
      for (const e of errors.slice(before)) failures.push(`${label}: ${e}`);
    }
    // The Auto rule pop-up is a <dialog> (1.2.1): it opens modally, sits above the page, and Escape closes it.
    {
      const label = `${w}x${h} ${scheme} rule-dialog`;
      const before = errors.length;
      await page.click("#menu-btn").catch(() => {}); await page.click("#settings-badge").catch(() => {});
      await page.evaluate(() => { const b = document.querySelector("#add-rule-btn"); b.disabled = false; b.click(); }); // disabled until a transcripts folder is set
      await page.waitForTimeout(300);
      const open = await page.evaluate(() => { const d = document.querySelector("#rule-modal"); const r = d.getBoundingClientRect(); return { open: d.open, w: r.width, h: r.height, top: document.elementFromPoint(r.left + r.width / 2, r.top + 20)?.closest("#rule-modal") !== null }; });
      if (!open.open || open.w < 200 || open.h < 150 || !open.top) failures.push(`${label}: dialog not open, squeezed or covered: ${JSON.stringify(open)}`);
      await page.keyboard.press("Escape");
      if (await page.evaluate(() => document.querySelector("#rule-modal").open)) failures.push(`${label}: Escape did not close the dialog`);
      for (const e of errors.slice(before)) failures.push(`${label}: ${e}`);
    }
    await page.close();
  }
}

// Home in three states, the Wikis tab strip, and a cleanup finding in Doctor (0.31.0 / 1.0.0 UI).
const CLEANUP = { id: "cleanup", severity: "yellow", title: "Wiki cleanup is overdue", detail: "Last run 40 days ago.", steps: ["Run /wiki-cleanup."], actions: [] };
const STATES = {
  full: { over: { get_config: { vault_path: "/vault", raw_path: "/vault/raw", inbox_path: "/i", shared_raw_path: null, transcripts_path: "/t" }, todos_list: [{ id: "a", title: "Review pricing deck", status: "open", note: "" }, { id: "b", title: "Draft roadmap", status: "in_progress", note: "" }], get_transcripts: [{ vtt: "x", title: "Harborview call", date: "2026-12-20", category: "VoC", header: null, md_exists: true, open_path: "/t/x.md" }], recent_wikis: { items: [1, 2, 3].map((n) => ({ title: `Harborview wiki ${n}`, path: `/vault/wikis/w${n}.md`, section: "", snippet: "", updated: "2026-12-20", score: 1 })), new_count: 0 } }, expect: 1, text: "all caught up", wikis: 3, work: 2 },
  minimal: { over: {}, expect: 1, text: "all caught up" },
  attention: {
    over: { get_inbox_count: 2, get_raw_count: 1, todos_list: [{ id: "r", title: "Call Harborview", status: "open", note: "", remind_at: "2026-01-01T09:00:00Z" }], run_doctor: { worst: "yellow", checked_at: 1, platform: "macos", checks: [], findings: [CLEANUP] },
      refresh_onedrive_status: { worst: "red", platform: "macos", checked_at: 1, checks: [], facts: [], limited: false, issues: [{ severity: "red", code: "c", title: "Uploads failing", detail: "d", steps: [] }] } },
    update: { version: "1.0.0", body: "", downloadAndInstall: "x" }, expect: 6, work: 1, health: "to fix", text: "wiki cleanup is overdue", also: ["2 items in your inbox", "1 raw note", "1 reminder has gone off"] },
};
for (const [w, h] of SIZES) {
  for (const scheme of ["light", "dark"]) {
    for (const [name, st] of Object.entries(STATES)) {
      const label = `${w}x${h} ${scheme} home-${name}`;
      const page = await browser.newPage({ viewport: { width: w, height: h }, colorScheme: scheme });
      const errors = [];
      page.on("pageerror", (e) => errors.push(String(e.message || e)));
      page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
      await page.addInitScript((o) => { window.__OVERRIDE = o; }, st.over);
      if (st.update) await page.addInitScript((u) => { window.__UPDATE = { ...u, downloadAndInstall: async () => {} }; }, st.update);
      await page.addInitScript(stub);
      await page.goto(base);
      await page.waitForTimeout(700);
      const home = await page.evaluate(() => ({ shown: !document.querySelector("#home-view").classList.contains("hidden"), cards: document.querySelectorAll("#home-start .home-att").length, wikis: document.querySelectorAll("#home-wikis .home-row").length, skills: document.querySelectorAll("#home-skills .home-row").length, suggest: document.querySelectorAll("#home-suggest [data-suggest]").length, health: document.querySelector("#home-health").innerText.toLowerCase(), work: document.querySelectorAll("#home-work .home-grp").length, workH: !document.querySelector("#home-work-h").classList.contains("hidden"), text: document.querySelector("#home-start").innerText.toLowerCase(), title: document.querySelector("#page-title").textContent, rel: document.querySelector("#home-release").innerText.length, relText: document.querySelector("#home-release").innerText.toLowerCase() }));
      if (!home.shown) failures.push(`${label}: Home is not the landing page`);
      if (home.title !== "Second Brain Hub") failures.push(`${label}: title is "${home.title}"`);
      if (home.cards !== st.expect) failures.push(`${label}: ${home.cards} Start here cards, expected ${st.expect}`);
      for (const t of st.also ?? []) if (!home.text.includes(t.toLowerCase())) failures.push(`${label}: Start here lacks "${t}"`);
      if (!home.text.includes(st.text)) failures.push(`${label}: Start here lacks "${st.text}"`);
      if (home.wikis !== (st.wikis ?? 0)) failures.push(`${label}: ${home.wikis} recent wiki rows, expected ${st.wikis ?? 0}`);
      if (home.skills !== (st.skills ?? 3)) failures.push(`${label}: ${home.skills} new skill rows, expected ${st.skills ?? 0}`);
      if (home.work !== (st.work ?? 0) || home.workH !== !!st.work) failures.push(`${label}: Your work shows ${home.work} cards (heading ${home.workH}), expected ${st.work ?? 0}`);
      if (!home.health.includes(st.health ?? "healthy")) failures.push(`${label}: Health card says "${home.health}"`);
      if (home.suggest !== 1) failures.push(`${label}: Suggest button missing`);
      if (st.update && !home.relText.includes(`version ${st.update.version} is available`)) failures.push(`${label}: What's new does not lead with the pending update`);
      if (!st.update && home.relText.includes("is available")) failures.push(`${label}: What's new shows an update that is not pending`);
      if (!home.rel) failures.push(`${label}: What's new card is empty`);
      if (name === "full") {
        // Wikis tab strip: Search <-> Map <-> Link health keeps exactly one page visible.
        await page.click("#menu-btn"); await page.click("#search-btn"); await page.waitForTimeout(200);
        for (const tab of ["map", "health", "search"]) {
          await page.locator(`.wiki-tabs [data-wtab=${tab}]:visible`).click({ timeout: 3000 }).catch((e) => failures.push(`${label}: wiki tab ${tab} click failed: ${e.message.split("\n")[0]}`));
          await page.waitForTimeout(250);
          const vis = await page.evaluate(() => [...document.querySelectorAll("main > section")].filter((x) => !x.classList.contains("hidden")).map((x) => x.id));
          if (vis.length !== 1 || vis[0] !== (tab === "search" ? "search-view" : "map-view")) failures.push(`${label}: wiki tab ${tab} shows ${vis}`);
        }
      }
      if (name === "attention") {
        await page.evaluate(() => document.querySelector("#doctor-badge").click());
        await page.waitForTimeout(400);
        const d = await page.evaluate(() => ({ cards: document.querySelector("#doctor-cards").innerText, links: document.querySelector("#doctor-links").innerText }));
        if (!d.cards.includes("Wiki cleanup is overdue")) failures.push(`${label}: Doctor lacks the cleanup finding`);
        if (!d.links.includes("1 broken link")) failures.push(`${label}: Doctor lacks the Link health card`);
      }
      for (const e of errors) failures.push(`${label}: ${e}`);
      await page.close();
    }
  }
}
await browser.close();
server.close();
console.log(failures.length ? failures.join("\n") : "render check passed");
process.exit(failures.length ? 1 : 0);
