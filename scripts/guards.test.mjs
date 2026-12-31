// Guards for conventions that are easy to break silently.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const mainJs = readFileSync(join(root, "src", "main.js"), "utf8");

// Errors must go through notifyError (toast), not the native alert() dialog (BACKLOG TD-16 consistency pass, 0.21.5).
test("main.js has no native alert() calls outside comments", () => {
  const offenders = mainJs
    .split("\n")
    .map((line, i) => [i + 1, line])
    .filter(([, line]) => !line.trimStart().startsWith("//") && /(^|[^\w.])alert\(/.test(line));
  assert.deepEqual(offenders, [], `use notifyError() instead: ${JSON.stringify(offenders)}`);
});

// tauri-action ignores unknown inputs, and renamed this one between v0 and v1 (BACKLOG TD-18, TD-19).
test("build.yml turns off tauri-action's own latest.json with the v1 input name", () => {
  const yml = readFileSync(join(root, ".github", "workflows", "build.yml"), "utf8");
  assert.match(yml, /tauri-apps\/tauri-action@v1\b/);
  assert.match(yml, /^\s+uploadUpdaterJson: false$/m);
  assert.doesNotMatch(yml, /includeUpdaterJson/);
});

// BACKLOG TD-49: a bare `${name}` inside an HTML template is the way an unescaped string reaches innerHTML.
// Every one in src/ was reviewed 2026-12-26 (numbers, constants, class names, or fragments already built with escapeHtml);
// this list pins them. A new bare interpolation fails here: wrap it in escapeHtml(), or review it and add it below.
// shortcut: reviewed per file and name, not per call site, and only bare names and member paths (a ternary or call is
// not checked); upgrade to a real parser if a bug slips past it.
const REVIEWED_BARE = new Set([
  "doctor.js::cls", "doctor.js::sum.count", "doctor.js::sum.worst",
  // home.js: g.key and LABEL[] are fixed constants; skel and none are fragments built here (the query goes through escapeHtml).
  "home.js::LABEL[g.key]", "home.js::g.key", "home.js::none", "home.js::skel", "home.js::a.sev", "home.js::a.id", "home.js::a.btn", "home.js::h.sev", "home.js::attrs", "home.js::btn", "home.js::attr", "home.js::text", "home.js::allKey", "home.js::i", "doctor.js::broken", "doctor.js::orphans",
  "main.js::PROOF_LABELS[g.points]", "main.js::PROOF_LABELS[top.worst]", "main.js::act", "main.js::badges", "main.js::bodyHtml",
  "main.js::c.total", "main.js::c.validate.length", "main.js::chips", "main.js::cs.length", "main.js::dead", "main.js::flag",
  "main.js::g.points", "main.js::groups.length", "main.js::hit.degree", "main.js::k", "main.js::l", "main.js::label",
  "main.js::labels[k]", "main.js::links.length", "main.js::list.length", "main.js::n", "main.js::own", "main.js::p",
  "main.js::pill.cls", "main.js::pill.text", "main.js::q.pending", "main.js::scale", "main.js::shown.length",
  "main.js::skills.length", "main.js::t", "main.js::tag", "main.js::title", "main.js::top.total", "main.js::v", "main.js::waiting",
  "onedrive.js::c.state", "onedrive.js::cls",
  "subscribers.js::TAGS[t][0]", "subscribers.js::TAGS[t][1]", "subscribers.js::cls", "subscribers.js::g.demo.length",
  "subscribers.js::g.internal.length", "subscribers.js::head", "subscribers.js::k", "subscribers.js::key", "subscribers.js::kind",
  "subscribers.js::l", "subscribers.js::label", "subscribers.js::members.length", "subscribers.js::title",
  "todos.js::menu", "todos.js::next[0]", "todos.js::p.iso", "todos.js::p.label", "todos.js::pages", "todos.js::rem", "todos.js::t",
  "todos.js::t.count", "todos.js::t.key", "todos.js::t.label",
]);

function htmlTemplateExprs(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    if (src[i] !== "`") { i++; continue; }
    let j = i + 1, depth = 0;
    while (j < src.length) {
      const c = src[j];
      if (c === "\\") { j += 2; continue; }
      if (depth === 0 && c === "`") break;
      if (c === "$" && src[j + 1] === "{") { depth++; j += 2; continue; }
      if (depth > 0 && c === "{") depth++;
      else if (depth > 0 && c === "}") depth--;
      else if (depth > 0 && c === "`") { // a template nested inside an expression: skip it whole
        let k = j + 1;
        while (k < src.length && src[k] !== "`") k += src[k] === "\\" ? 2 : 1;
        j = k;
      }
      j++;
    }
    const body = src.slice(i + 1, j);
    if (/<[a-zA-Z/]/.test(body)) {
      for (let p = body.indexOf("${"); p >= 0; p = body.indexOf("${", p)) {
        let d = 1, q = p + 2;
        while (q < body.length && d) { if (body[q] === "{") d++; else if (body[q] === "}") d--; q++; }
        out.push(body.slice(p + 2, q - 1).trim());
        p = q;
      }
    }
    i = j + 1;
  }
  return out;
}

test("HTML templates interpolate only escaped or reviewed bare values", () => {
  const bare = /^[A-Za-z_][\w.]*(\[[^\]]+\])*(\[[^\]]+\])*$/;
  const offenders = [];
  for (const f of readdirSync(join(root, "src")).filter((n) => n.endsWith(".js") && !n.endsWith(".test.js"))) {
    for (const e of htmlTemplateExprs(readFileSync(join(root, "src", f), "utf8"))) {
      if (bare.test(e) && !REVIEWED_BARE.has(`${f}::${e}`)) offenders.push(`${f}: \${${e}}`);
    }
  }
  assert.deepEqual([...new Set(offenders)], [], "wrap in escapeHtml(), or review the value and add it to REVIEWED_BARE");
});

// Time Savings: Home never counts on its own. Each Home entry point must go through the function that already bumps the
// counter, and every counter must be on the Rust whitelist (usage_report.py ignores unknown fields).
// shortcut: text match on top-level function bodies, not a call graph; upgrade if a Home path starts to branch.
test("Home entry points reach an existing usage counter", () => {
  const body = (name) => {
    const m = mainJs.match(new RegExp(`^(?:async )?function ${name}\\b[\\s\\S]*?^}`, "m"));
    assert.ok(m, `main.js has no top-level function ${name}`);
    return m[0];
  };
  const wiring = mainJs.slice(mainJs.indexOf("initHome({"), mainJs.indexOf("showHomeView();", mainJs.indexOf("initHome({")));
  const paths = [
    ["countSearch", "countSearch", "hub_searches"],
    ["openWiki", "openInViewer", "hub_wikis_opened"],
    ["openTranscript", "openTranscriptRow", "hub_transcripts_opened"],
    ["openRecord", "openInViewer", "hub_subscribers_opened"],
    ["openIntel", "openIntel", "hub_intel_opened"],
  ];
  for (const [dep, fn, field] of paths) {
    assert.match(wiring, new RegExp(`${dep}:[^\\n]*\\b${fn}\\b|\\b${dep},`), `initHome dep ${dep} must call ${fn}, not count by itself`);
    assert.ok(body(fn).includes(`"${field}"`), `${fn} must bump ${field}`);
    const rs = readFileSync(join(root, "src-tauri", "src", "lib.rs"), "utf8");
    assert.ok(rs.includes(`"${field}"`), `${field} is missing from the audit_count whitelist in lib.rs`);
  }
  const home = readFileSync(join(root, "src", "home.js"), "utf8");
  assert.doesNotMatch(home, /audit_count/, "home.js must not bump counters itself");
});

// BACKLOG TD-67: 1.1.4 fixed What's new, blocked since 1.0.0 because connect-src lacked 'self'. The headless render check now
// serves the real CSP; this guard fails earlier, without a browser.
test("every fetch / XHR / WebSocket in src/ is allowed by the CSP connect-src", () => {
  const conf = JSON.parse(readFileSync(join(root, "src-tauri", "tauri.conf.json"), "utf8"));
  const connect = (conf.app.security.csp.match(/connect-src ([^;]*)/) ?? [, ""])[1].split(/\s+/);
  const files = readdirSync(join(root, "src")).filter((f) => f.endsWith(".js") || f === "index.html");
  const uses = files.filter((f) => /(^|[^\w.])fetch\(|XMLHttpRequest|new WebSocket\(|new EventSource\(/.test(readFileSync(join(root, "src", f), "utf8").split("\n").filter((l) => !l.trimStart().startsWith("//")).join("\n")));
  if (uses.length) assert.ok(connect.includes("'self'"), `${uses.join(", ")} make network requests but connect-src lacks 'self': ${connect.join(" ")}`);
});

// BACKLOG TD-61: the 28-day cleanup threshold lives in dispatch.rs (Doctor finding, banner) and lib.js (Home Health wording).
// shortcut: parity test, not a single source; upgrade if a third copy appears.
test("the wiki-cleanup due threshold is the same in lib.js and dispatch.rs", () => {
  const js = readFileSync(join(root, "src", "lib.js"), "utf8").match(/CLEANUP_DUE_DAYS = (\d+)/)?.[1];
  const rs = readFileSync(join(root, "src-tauri", "src", "dispatch.rs"), "utf8").match(/CLEANUP_DUE_DAYS: i64 = (\d+)/)?.[1];
  assert.ok(js && rs, "constant not found");
  assert.equal(js, rs);
});

// BACKLOG TD-50, TD-65 (1.2.1): every pop-up is a <dialog>; a div overlay would need its own focus trap, Escape and focus restore.
test("index.html has no div-based modal or role=dialog div", () => {
  const html = readFileSync(join(root, "src", "index.html"), "utf8");
  assert.ok(!/class="[^"]*modal-overlay/.test(html), "modal-overlay div found; use <dialog>");
  assert.ok(!/<div[^>]*role="dialog"/.test(html), "div with role=dialog found; use <dialog>");
});
