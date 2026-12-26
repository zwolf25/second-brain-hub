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
    get_vault_graph: { nodes: [], edges: [] }, todos_list: [], get_cleanup_age: 30, get_autostart: false, get_doctor_share: true, is_default_md_handler: true,
  };
  window.__calls = [];
  window.__TAURI__ = {
    core: { invoke: async (cmd, args) => { window.__calls.push(cmd); return cmd in answers ? structuredClone(answers[cmd]) : null; }, convertFileSrc: (p) => p },
    event: { listen: async () => () => {} },
    dialog: { open: async () => null, confirm: async () => false, message: async () => {} },
    opener: { openPath: async () => {}, openUrl: async () => {}, revealItemInDir: async () => {} },
    updater: { check: async () => null },
    process: { relaunch: async () => {} },
    app: { getVersion: async () => "0.0.0" },
  };
};

// ES modules do not load over file://, and the app uses root-relative paths, so serve src/ on a random local port.
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json" };
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://x").pathname === "/" ? "/index.html" : new URL(req.url, "http://x").pathname;
  try {
    const body = await readFile(join(src, path));
    res.writeHead(200, { "content-type": TYPES[path.slice(path.lastIndexOf("."))] || "application/octet-stream" }).end(body);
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
    await page.close();
  }
}
await browser.close();
server.close();
console.log(failures.length ? failures.join("\n") : "render check passed");
process.exit(failures.length ? 1 : 0);
