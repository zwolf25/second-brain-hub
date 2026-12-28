import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { plainHeading, todoFired, todoTabs, todoVisible, todoPresets, todoPrompt, todoUndoPatch, subTotals, subRows, subGroups, subCounts, subOptions, subChips, subDefaults, subMatchedAlias, normalizeName, subDay, subMoney, fuzzyScore, escapeHtml, formatUpdated, isStale, topicValues, filterByTopic, sortResults, onedriveSummary, onedriveDetails, doctorSummary, doctorDetails, pipelineTabs, vocPriority, vocVisible, vocType, vocScore, vocBuild, proofBuild, proofGapLine, proofTag, vocMoney, vocDaysLeft, updateErrorText, NAV_KEYS, pipelineBadgeCount, planSearch, synonymAlts, packView, packPill, packHint, packConfirm, packSwitchable, packInstallable, checkStateWord, launchGuard, recentSkills, suggestUpdatePrompt, suggestNewPrompt } from "./lib.js";

test("fuzzyScore: subsequence match, tighter span scores lower, miss is null", () => {
  assert.equal(fuzzyScore("wo", "Work Orders"), 1);
  assert.ok(fuzzyScore("wo", "Work Orders") < fuzzyScore("wo", "w and o far apart"));
  assert.equal(fuzzyScore("zz", "Work Orders"), null);
  assert.equal(fuzzyScore("", "anything"), 0);
});

test("escapeHtml escapes & < > and tolerates null", () => {
  assert.equal(escapeHtml(`<a href="x">&</a>`), `&lt;a href="x"&gt;&amp;&lt;/a&gt;`);
  assert.equal(escapeHtml(null), "");
});

test("formatUpdated: today, yesterday, empty, unparseable", () => {
  const now = new Date(2026, 10, 11, 15, 0); // local Nov 11 2026
  assert.equal(formatUpdated("2026-11-11", now), "Today");
  assert.equal(formatUpdated("2026-11-10", now), "Yesterday");
  assert.equal(formatUpdated("", now), "");
  assert.equal(formatUpdated("not a date", now), "not a date");
});

test("isStale: 90 day boundary, date-only and full ISO, missing", () => {
  const now = new Date(2026, 10, 11).getTime();
  assert.equal(isStale("2026-11-01", now), false);
  assert.equal(isStale("2026-01-01", now), true);
  assert.equal(isStale("2026-01-01T00:00:00Z", now), true);
  assert.equal(isStale("", now), false);
});

const docs = [
  { title: "A", topics: ["pricing", "ai"], updated: "2026-10-01" },
  { title: "B", topics: ["pricing"], updated: "2026-11-01T10:00:00Z" },
  { title: "C", topics: [], updated: "" },
  { title: "D", topics: ["ai"], updated: "2026-09-01" },
];

test("topicValues: distinct and sorted", () => {
  assert.deepEqual(topicValues(docs), ["ai", "pricing"]);
});

test("filterByTopic: match, no topic = unchanged", () => {
  assert.deepEqual(filterByTopic(docs, "pricing").map((r) => r.title), ["A", "B"]);
  assert.equal(filterByTopic(docs, ""), docs);
});

test("sortResults: newest/oldest put undated last; relevance leaves order and input untouched", () => {
  assert.deepEqual(sortResults(docs, "newest").map((r) => r.title), ["B", "A", "D", "C"]);
  assert.deepEqual(sortResults(docs, "oldest").map((r) => r.title), ["D", "A", "B", "C"]);
  assert.equal(sortResults(docs, "relevance"), docs);
  assert.deepEqual(docs.map((r) => r.title), ["A", "B", "C", "D"]);
});

const odIssue = (severity, title) => ({ code: "x", severity, title, detail: "", steps: [], can_open: true });
const odStatus = (worst, issues, extra = {}) => ({ worst, issues, checks: [{ label: "App", state: "g" }], limited: false, checked_at: 0, platform: "macos", ...extra });

test("onedriveSummary: ok is quiet, red gets pill + banner, yellow only a pill", () => {
  assert.equal(onedriveSummary(odStatus("ok", [])).pill, "");
  assert.equal(onedriveSummary(null).setting, "Checking…");
  const red = onedriveSummary(odStatus("red", [odIssue("yellow", "Items"), odIssue("red", "OneDrive is signed out")]));
  assert.equal(red.pill, "OneDrive: problem");
  assert.match(red.banner, /signed out/);
  const yellow = onedriveSummary(odStatus("yellow", [odIssue("yellow", "Items")]));
  assert.equal(yellow.pill, "OneDrive: check");
  assert.equal(yellow.banner, "");
  assert.match(onedriveSummary(odStatus("ok", [], { limited: true })).setting, /Windows/);
});

test("onedriveDetails: lists checks and issues for pasting", () => {
  const t = onedriveDetails(odStatus("red", [odIssue("red", "Down")]), "0.18.0");
  assert.match(t, /0\.18\.0/);
  assert.match(t, /OK: App/);
  assert.match(t, /\[red\] x: Down/);
  assert.doesNotMatch(t, /Restart OneDrive/);
  assert.match(onedriveDetails(odStatus("red", []), "1", "Restart OneDrive: failed: boom"), /failed: boom$/);
});

test("onedriveDetails: facts print before the restart result, and an old status without facts still works", () => {
  const facts = ["Sync service: pid 7, cpu 80.0%, up 2-14:50:11", "Upload test: written 14 min ago, expects server revision 1918, server has 1917"];
  const t = onedriveDetails(odStatus("red", [], { facts }), "1", "Restart OneDrive: finished without error");
  assert.match(t, /Sync service: pid 7, cpu 80\.0%[\s\S]*server has 1917[\s\S]*finished without error$/);
  assert.doesNotMatch(onedriveDetails(odStatus("ok", []), "1"), /Upload test/);
});

test("pipelineTabs: three tabs, stale first, most new evidence first", () => {
  const o = [
    { name: "PMD: A", stale: false, new_upstream: 0 }, { name: "PMD: B", stale: true, new_upstream: 2 }, { name: "PMD: C", stale: true, new_upstream: 5 },
    { name: "Battlecard: X", stale: true, new_upstream: 1 }, { name: "Landscape map", stale: false, new_upstream: 0 }, { name: "Win/Loss/Churn report", stale: true, new_upstream: 9 },
  ];
  const t = pipelineTabs(o);
  assert.deepEqual(t.pmd.map((x) => x.name), ["PMD: C", "PMD: B", "PMD: A"]);
  assert.equal(t.comp.length, 2);
  assert.equal(t.wl[0].name, "Win/Loss/Churn report");
  assert.deepEqual(pipelineTabs(undefined), { wl: [], pmd: [], comp: [] });
});

test("vocPriority and vocVisible", () => {
  assert.equal(vocPriority("$380,000").label, "High");
  assert.equal(vocPriority("$95K").label, "Low"); // text without digits-only amount stays Low: sync writes full dollars
  assert.equal(vocPriority("$50,000").label, "Med");
  const rows = [{ kind: "loss", declined: "" }, { kind: "win", declined: "" }, { kind: "loss", declined: "too small" }];
  assert.equal(vocVisible(rows, "all").length, 2);
  assert.equal(vocVisible(rows, "loss").length, 1);
  assert.equal(vocVisible(rows, "declined").length, 1);
});

test("vocType ranks new-logo loss > churn > new-logo win > renewal", () => {
  const T = Date.parse("2026-11-23"), d = "2026-11-10";
  const mk = (kind, type, acv) => ({ account: `${kind}-${type}`, kind, type, acv, date: d });
  const order = [mk("loss", "new_logo", 50000), mk("churn", "churn", 50000), mk("win", "new_logo", 50000), mk("win", "renewal", 50000)];
  const g = vocBuild([...order].reverse(), { today: T, services: true });
  assert.deepEqual(g.map((x) => vocType(x.best)), ["loss", "churn", "win", "renewal"]);
});

test("vocBuild groups by account, hides services and declined, searches displayed values, parks claimed", () => {
  const T = Date.parse("2026-11-23");
  const rows = [
    { account: "Walgreens", kind: "win", type: "expansion", acv: 1500000, date: "2026-08-27", csm: "Karm Sanchez", key: "a" },
    { account: "Walgreens", kind: "win", type: "services", acv: 4000, date: "2026-09-01", key: "b" },
    { account: "Acme", kind: "loss", type: "new_logo", acv: 40000, date: "2026-11-01", contact: { name: "Lee Park", email: "lee@acme.com" }, key: "c", claimed_by: "Amy" },
    { account: "Zed", kind: "loss", type: "new_logo", acv: 40000, date: "2026-11-01", key: "d" },
    { account: "Old", kind: "loss", type: "new_logo", acv: 40000, date: "2026-11-01", key: "e", declined: "small" },
  ];
  const all = vocBuild(rows, { today: T });
  assert.deepEqual(all.map((g) => g.best.account), ["Zed", "Walgreens", "Acme"]);
  assert.equal(vocBuild(rows, { today: T, services: true }).find((g) => g.best.account === "Walgreens").others.length, 1);
  assert.equal(all.find((g) => g.best.account === "Walgreens").others.length, 0);
  assert.deepEqual(vocBuild(rows, { today: T, query: "karm" }).map((g) => g.best.key), ["a"]);
  assert.deepEqual(vocBuild(rows, { today: T, query: "LEE acme.com" }).map((g) => g.best.key), ["c"]);
  assert.deepEqual(vocBuild(rows, { today: T, type: "declined" }).map((g) => g.best.key), ["e"]);
  assert.equal(vocMoney(1500000), "$1.5M");
  assert.ok(vocScore(rows[2], T) > vocScore({ ...rows[2], acv: 1000 }, T));
});

test("vocBuild hides completed VoCs and can sort by days left", () => {
  const T = Date.parse("2026-11-23");
  const rows = [
    { account: "Big", kind: "loss", type: "new_logo", acv: 900000, date: "2026-11-20", key: "a" },
    { account: "Soon", kind: "win", type: "new_logo", acv: 20000, date: "2026-08-30", key: "b" },
    { account: "Done", kind: "loss", type: "new_logo", acv: 900000, date: "2026-11-20", key: "c", status: "Done" },
  ];
  assert.deepEqual(vocBuild(rows, { today: T }).map((g) => g.best.key), ["a", "b"]);
  assert.deepEqual(vocBuild(rows, { today: T, sort: "days" }).map((g) => g.best.key), ["b", "a"]);
  assert.equal(vocDaysLeft(rows[1], T), 5);
});

test("vocBuild claimed filter lists claimed and requested rows", () => {
  const rows = [{ account: "A", kind: "loss", date: "2026-11-01", key: "a", claimed_by: "Zac" }, { account: "B", kind: "loss", date: "2026-11-01", key: "b" }];
  assert.deepEqual(vocBuild(rows, { type: "claimed", today: Date.parse("2026-11-23") }).map((g) => g.best.key), ["a"]);
});

test("updateErrorText turns updater errors into plain language", () => {
  assert.match(updateErrorText("None of the fallback platforms `[\"darwin-aarch64-app\"]` were found in the response `platforms` object"), /still being built/);
  assert.match(updateErrorText(new Error("error sending request for url")), /internet or VPN/);
  assert.match(updateErrorText("weird"), /tell the owner/);
});

test("vocBuild mine keeps only rows claimed or requested by that person", () => {
  const rows = [
    { account: "A", kind: "loss", type: "new_logo", acv: 9e5, date: "2026-11-20", key: "a", claimed_by: "Zac Wolf" },
    { account: "B", kind: "loss", type: "new_logo", acv: 9e5, date: "2026-11-20", key: "b", requested_by: "Zac Wolf" },
    { account: "C", kind: "loss", type: "new_logo", acv: 9e5, date: "2026-11-20", key: "c", claimed_by: "Other" },
    { account: "D", kind: "loss", type: "new_logo", acv: 9e5, date: "2026-11-20", key: "d" },
  ];
  const T = Date.parse("2026-11-23");
  assert.deepEqual(vocBuild(rows, { today: T, mine: "Zac Wolf" }).map((g) => g.best.key).sort(), ["a", "b"]);
  assert.equal(vocBuild(rows, { today: T }).length, 4);
});

test("NAV_KEYS matches the <kbd> hints in index.html", async () => {
  const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
  const hints = [...html.matchAll(/<kbd>⌘(.)<\/kbd>/g)].map((m) => m[1]);
  assert.deepEqual(hints, Object.keys(NAV_KEYS)); // same order: numbers follow the menu, top to bottom
});

test("pipelineBadgeCount adds queued items and stale outputs", () => {
  assert.equal(pipelineBadgeCount(null), 0);
  assert.equal(pipelineBadgeCount({ queues: [{ pending: 3 }, { pending: 0 }], outputs: [{ stale: true }, { stale: false }, { stale: true }] }), 5);
  assert.equal(pipelineBadgeCount({ queues: [], outputs: [] }), 0);
});

test("planSearch: PMD search hits PM, PMM and summary; Competitive is name only", () => {
  const outs = [{ name: "PMD: easypay" }, { name: "PMD: other" }];
  const asg = { easypay: { pm: ["Lisa Pei"], pmm: ["Kaycie Kaeding"], modules: ["Payments"], summary: "Pay invoices" }, other: { pm: ["Casey Swan"], pmm: [] } };
  assert.deepEqual(planSearch(outs, "lisa", "pmd", asg).map((o) => o.name), ["PMD: easypay"]);
  assert.deepEqual(planSearch(outs, "kaycie pay", "pmd", asg).length, 1);
  assert.equal(planSearch(outs, "casey", "comp", asg).length, 0);
  assert.equal(planSearch(outs, "  ", "pmd", asg).length, 2);
});

import { compName, profileFor, competitorLine, compSections, compTabCount, compActionCount } from "./lib.js";

test("compName drops the Battlecard prefix and leaves other names alone", () => {
  assert.equal(compName("Battlecard: Corrigo"), "Corrigo");
  assert.equal(compName("Landscape map"), "Landscape map");
});

test("profileFor matches the folder name, honouring a folder field; unknown names get null", () => {
  const profiles = { _about: "x", Fexa: { folder: "fexa", primary: true }, BobDesk: { primary: false } };
  assert.equal(profileFor(profiles, "Battlecard: fexa").name, "Fexa");
  assert.equal(profileFor(profiles, "Battlecard: BobDesk").primary, false);
  assert.equal(profileFor(profiles, "Battlecard: Limble"), null);
  assert.equal(profileFor(undefined, "Battlecard: Corrigo"), null);
});

test("competitorLine shows not stated for missing values and nothing without a profile", () => {
  assert.equal(competitorLine({ verticals: ["Retail", "QSR"], geos: ["United States"] }), "Verticals: Retail, QSR · Geo: United States");
  assert.equal(competitorLine({ verticals: [], geos: null }), "Verticals: not stated · Geo: not stated");
  assert.equal(competitorLine(null), "");
});

test("compSections: map on top, primary split out, added mixed into Other after stale rows, watching last", () => {
  const outs = [
    { name: "Landscape map", stale: false },
    { name: "Landscape map (EMEA)", stale: true },
    { name: "Battlecard: Limble", stale: false },
    { name: "Battlecard: Infraspeak", stale: true },
    { name: "Battlecard: fexa", stale: true },
  ];
  const profiles = { Fexa: { folder: "fexa", primary: true, verticals: ["Retail"], geos: ["United States"] }, Limble: { verticals: ["SMB"], geos: null } };
  const added = [{ name: "Facility Pilot", date: "2026-11-27", queued: 1 }];
  const watch = [{ name: "Umbrava", meets_add_criterion: false }, { name: "JobLogic", meets_add_criterion: true }];
  const s = compSections(outs, { profiles, added, watch });
  assert.deepEqual(s.map.map((x) => x.o.name), ["Landscape map", "Landscape map (EMEA)"]);
  assert.deepEqual(s.primary.map((x) => x.profile.name), ["Fexa"]);
  assert.deepEqual(s.other.map((x) => x.o?.name ?? x.added.name), ["Battlecard: Infraspeak", "Facility Pilot", "Battlecard: Limble"]);
  assert.deepEqual(s.watching.map((w) => w.name), ["JobLogic", "Umbrava"]);
});

test("competitive tab count and sidebar badge include added and promotable watch items only", () => {
  const outs = [{ name: "Battlecard: A", stale: true }, { name: "Battlecard: B", stale: false }];
  const added = [{ name: "Zoho" }, { name: "OpenWrench" }];
  const watch = [{ name: "JobLogic", meets_add_criterion: true }, { name: "mPulse", meets_add_criterion: false }];
  assert.equal(compActionCount(added, watch), 3);
  assert.equal(compTabCount(outs, added, watch), 4);
  assert.equal(compTabCount(outs), 1);
  assert.equal(pipelineBadgeCount({ queues: [], outputs: [], competitors_added: added, competitors_watch: watch }), 3);
  assert.equal(pipelineBadgeCount({ queues: [{ pending: 2 }], outputs: [{ stale: true }] }), 3); // unchanged without the new fields
});

import { pipelineStatusLine } from "./lib.js";

test("pipelineStatusLine: shows the generated time, the Refresh outcome and the 48 hour warning", () => {
  const g = "2026-11-27T12:34:56Z", now = Date.parse(g) + 36e5;
  assert.equal(pipelineStatusLine(g, "", now), "Generated 2026-11-27 12:34 UTC");
  assert.match(pipelineStatusLine(g, "checking", now), /^Checking\.\.\. Generated/);
  assert.match(pipelineStatusLine(g, "failed", now), /^Recheck failed, showing earlier results\. Generated/);
  assert.match(pipelineStatusLine(g, "owner", now), /^Status is calculated on the owner's machine\. Generated 2026-11-27 12:34 UTC$/);
  assert.match(pipelineStatusLine(g, "", now + 72 * 36e5), /older than 48 hours/);
});

import { outputLabel, showUpdate, queuePrompt } from "./lib.js";

test("Market Intel rows: no PMD prefix, Update unless a current item has 0 records", () => {
  assert.equal(outputLabel("PMD: easypay"), "easypay");
  assert.equal(outputLabel("Win/Loss/Churn report"), "Win/Loss/Churn report");
  assert.ok(showUpdate({ stale: false, new_upstream: 1 }));
  assert.ok(showUpdate({ stale: true, new_upstream: 0 }));
  assert.ok(!showUpdate({ stale: false, new_upstream: 0 }));
});

test("queuePrompt: every detector queue gets an instruction, an unknown one still runs its skill", () => {
  for (const name of ["Gong", "SFDC", "Churn", "Competitor watch", "Competitor queue"]) {
    assert.match(queuePrompt({ name, skill: "s" }), /^\/s \S.*queue/i, name);
  }
  assert.equal(queuePrompt({ name: "New", skill: "s" }), "/s");
});

import { showName } from "./lib.js";
test("showName fixes EcoTrak capitals and leaves other names alone", () => {
  assert.equal(showName("Ecotrak"), "EcoTrak");
  assert.equal(showName("Corrigo"), "Corrigo");
});

const subSample = [
  { id: "1", name: "Beta", parent: "Acme Group", industry: "Retail", health: 80, arr: 200000, renewal: "2026-12-15", scm2: true },
  { id: "2", name: "Alpha", industry: "Retail", segment: "SMB", health: 40, arr: null, renewal: "2026-01-01", scm2: false },
  { id: "3", name: "Gamma", industry: null, health: null, arr: 900000, renewal: null },
];
const subIds = (state, query = "") => subRows(subSample, { ...subDefaults(), ...state }, query, "2026-11-28").map((r) => r.id).join("");

test("subRows combines filters and search", () => {
  assert.equal(subIds({}), "213");
  assert.equal(subIds({ f: { industry: "Retail", health: "70–100" } }), "1");
  assert.equal(subIds({ f: { industry: "Not set" } }), "3");
  assert.equal(subIds({ f: { scm2: "No" } }), "2");
  assert.equal(subIds({ f: { window: "Past" } }), "2");
  assert.equal(subIds({ f: { window: "Next 90 days" } }), "1");
  assert.equal(subIds({ min: "100", max: "500" }), "1");
  assert.equal(subIds({}, "acme"), "1");
});

test("subRows keeps missing values last in either direction", () => {
  assert.equal(subIds({ sort: "arr" }), "312");
  assert.equal(subIds({ sort: "health" }), "213");
  assert.equal(subIds({ sort: "renewal" }), "213");
});

test("subGroups nests families, finds them from either end, and splits demo and internal", () => {
  const rows = [
    { id: "10", name: "Walmart", kind: "standalone", family: "10", wos: 100, arr: 50 },
    { id: "11", name: "Walmart Canada", kind: "child", family: "10", family_name: "Walmart", wos: 20, arr: 5 },
    { id: "12", name: "Walmart UC", kind: "merged", family: "10", family_name: "Walmart", tags: ["uc_copy"], wos: 7 },
    { id: "20", name: "CW - HR Block", kind: "merged", family: "v:cushmanwakefield", family_name: "Cushman & Wakefield", wos: 3 },
    { id: "21", name: "C&W Facilities", kind: "child", family: "v:cushmanwakefield", family_name: "Cushman & Wakefield", wos: 4, tags: ["churned"] },
    { id: "30", name: "Solo", kind: "unscored" },
    { id: "40", name: "TestDE", kind: "demo_test" },
    { id: "50", name: "ServiceChannel Managed (SCM)", record_name: "ServiceChannel.com, Inc.", kind: "internal" },
  ];
  const find = (q, f = {}) => subGroups(subRows(rows, { ...subDefaults(), f }, q, "2026-12-04"), rows);
  const all = find("");
  assert.deepEqual(all.entries.map((e) => e.name), ["Cushman & Wakefield", "Solo", "Walmart"]);
  assert.deepEqual([all.demo.map((r) => r.id), all.internal.map((r) => r.id)], [["40"], ["50"]]);
  const wm = all.entries.find((e) => e.key === "10");
  assert.deepEqual([wm.head.id, wm.subs.map((r) => r.id), wm.total.wos, wm.total.arr], ["10", ["11", "12"], 120, 55]);
  const hr = find("h&r block");
  assert.deepEqual([hr.entries.length, hr.entries[0].head, hr.entries[0].subs.length, [...hr.entries[0].hits]], [1, null, 2, ["20"]]);
  assert.equal(hr.entries[0].total.wos, 3, "churned member left out of totals");
  assert.equal(hr.entries[0].total.arr, null, "no member has ARR: total stays missing");
  const parent = find("cushman");
  assert.deepEqual([parent.entries.length, parent.entries[0].subs.length], [1, 2]);
  assert.deepEqual(find("12").entries.map((e) => e.key), ["10"], "a merged SubId reaches its family");
  assert.deepEqual(find("servicechannel.com").internal.map((r) => r.id), ["50"], "record name still searchable under a display name");
  assert.deepEqual(find("", { kind: "Merged sub-account" }).entries.map((e) => e.key), ["v:cushmanwakefield", "10"]);
  assert.equal(hr.entries[0].rep.id, "20", "no head: the live sub stands for the family");
});

test("churned accounts are hidden by default; family totals add users and pick the next renewal", () => {
  const rows = [{ id: "1", name: "A", churn: "Churned" }, { id: "2", name: "B", tags: ["churned"] }, { id: "3", name: "C" }];
  const ids = (s) => subRows(rows, { ...subDefaults(), ...s }, "", "2026-12-04").map((r) => r.id).join("");
  assert.equal(ids({}), "3");
  assert.equal(ids({ churned: true }), "123");
  assert.equal(ids({ f: { churn: "Churned" } }), "1");
  assert.deepEqual(subChips({ ...subDefaults(), churned: true }).map((c) => c[0]), ["churned"]);
  const t = subTotals([{ users: 5, renewal: "2026-01-01" }, { users: 2, renewal: "2027-03-01" }, { users: 9, renewal: "2026-12-10", tags: ["churned"] }], "2026-12-04");
  assert.deepEqual([t.users, t.renewal], [7, "2027-03-01"]);
  assert.equal(subTotals([{ renewal: "2026-01-01" }], "2026-12-04").renewal, "2026-01-01", "only past dates: the latest one");
});

test("sub overview counts, options, chips and formats", () => {
  assert.deepEqual(subCounts(subSample, "industry"), [["Retail", 2], ["Not set", 1]]);
  assert.deepEqual(subCounts(subSample, "health", ["70–100", "50–69", "Under 50", "No score"]), [["70–100", 1], ["Under 50", 1], ["No score", 1]]);
  assert.deepEqual(subOptions(subSample, "segment"), ["SMB", "Not set"]);
  assert.deepEqual(subChips(subDefaults()), []);
  assert.deepEqual(subChips({ f: { churn: "Churned" }, min: "10", max: "", sort: "arr" }).map((c) => c[1]), ["Churn status: Churned", "ARR: $10k to any", "Sort: ARR: highest first"]);
  assert.equal(subDay("2026-08-09"), "Aug 9, 2026");
  assert.equal(subDay(null), "—");
  assert.deepEqual([subMoney(null), subMoney(0), subMoney(257000), subMoney(1500000), subMoney(2577900480)], ["—", "$0", "$257k", "$1.5M", "$2.6B"]);
});

test("subRows filters by add-on module enablement", () => {
  const rows = [{ id: "1", name: "a", modules: { Projects: "Enabled", EasyPay: "Enabled" } }, { id: "2", name: "b", modules: { Projects: "Enabled" } },
    { id: "3", name: "c", modules: { Projects: "Not enabled" } }, { id: "4", name: "d" }];
  const ids = (f) => subRows(rows, { ...subDefaults(), f }, "", "2026-12-07").map((r) => r.id).join("");
  assert.equal(ids({ mods: ["Projects"] }), "12");
  assert.equal(ids({ mods: ["Projects", "EasyPay"] }), "1");
  assert.equal(ids({ mods: ["Asset Validation"] }), "");
  assert.deepEqual(subChips({ ...subDefaults(), f: { mods: ["Projects", "EasyPay"] } }).map((c) => c[1]), ["Add-on modules: Projects, EasyPay"]);
});

test("todos: tabs count, bell only for gone-off reminders, search spans every list", () => {
  const now = Date.parse("2026-12-11T12:00:00Z");
  const t = [
    { id: "a1", title: "Call vendor", status: "open", remind_at: "2026-12-11T11:00:00Z" },
    { id: "b1", title: "Plan deck", status: "open", remind_at: null },
    { id: "c1", title: "Later", status: "blocked", remind_at: "2026-12-12T09:00:00Z" },
    { id: "d1", title: "Finished vendor", status: "done", remind_at: "2020-01-01T00:00:00Z", note: "ok" },
  ];
  assert.equal(todoFired(t[0], now), true);
  assert.equal(todoFired(t[2], now), false);
  assert.equal(todoFired(t[3], now), false); // done never fires
  assert.deepEqual(todoTabs(t, now).map((x) => [x.key, x.count, x.bell]), [["open", 2, true], ["in_progress", 0, false], ["blocked", 1, false], ["done", 1, false]]);
  assert.deepEqual(todoVisible([t[1], t[0]], "open", "", now).map((x) => x.id), ["a1", "b1"]); // fired first
  assert.deepEqual(todoVisible(t, "open", "VENDOR", now).map((x) => x.id), ["a1", "d1"]);
});

test("todos: presets in local time, afternoon dropped once past, Monday is the next one", () => {
  const morning = new Date(2026, 11, 11, 8, 0); // Friday
  const p = Object.fromEntries(todoPresets(morning).map((x) => [x.key, new Date(x.iso)]));
  assert.equal(p.pm.getHours(), 15);
  assert.equal(p.tom.getDate(), 12);
  assert.equal(p.mon.getDay(), 1);
  assert.equal(p.mon.getDate(), 14);
  assert.ok(!todoPresets(new Date(2026, 11, 11, 16, 0)).some((x) => x.key === "pm"));
  const mon = todoPresets(new Date(2026, 11, 14, 8, 0)).find((x) => x.key === "mon");
  assert.equal(new Date(mon.iso).getDate(), 21); // on a Monday, "next" means a week out
});

test("todos: row click prompt and undo patch", () => {
  const t = { id: "tpma1", title: "Publish aiwork", status: "open", note: "prereq" };
  assert.equal(todoPrompt(t, true), "/todos tpma1");
  assert.equal(todoPrompt(t, false), "Help me with this todo: Publish aiwork. Notes: prereq. Status: open.");
  assert.deepEqual(todoUndoPatch({ status: "in_progress", remind_at: "2026-12-12T09:00:00Z", remind_msg: null }), { status: "in_progress", remind_at: "2026-12-12T09:00:00Z", remind_msg: "" });
  assert.deepEqual(todoUndoPatch({ status: "open", remind_at: null }), { status: "open" });
});

test("normalizeName matches the Python normalize() vectors (subscriber_aliases.py)", () => {
  const vectors = [
    ["Gap, Inc", "gap"], ["GAP INCORPORATED", "gap"], ["H & M", "h and m"], ["H&M Co, Inc", "h and m"],
    ["L'Oreal SA", "loreal sa"], ["LOreal Canada Inc.", "loreal canada"], ["Café   Rouge, LLC", "cafe rouge"],
    ["The Cheesecake Factory > Canada", "cheesecake factory canada"], ["", ""], ["Inc", ""],
  ];
  for (const [raw, want] of vectors) assert.equal(normalizeName(raw), want, raw);
  assert.equal(normalizeName(null), "");
});

test("subRows searches aliases and subMatchedAlias names the one that matched", () => {
  const rows = [{ id: "1", name: "GAP INCORPORATED", aliases: ["Gap, Inc", "Old Navy Gap"] }, { id: "2", name: "Other", aliases: [] }, { id: "3", name: "Nameless" }];
  const ids = (q) => subRows(rows, subDefaults(), q, "2026-12-13").map((r) => r.id).join("");
  assert.equal(ids("gap inc"), "1");
  assert.equal(ids("old navy"), "1");
  assert.equal(ids("zzz"), "");
  assert.equal(subMatchedAlias(rows[0], "old navy"), "Old Navy Gap");
  assert.equal(subMatchedAlias(rows[0], "gap incorporated"), null);
  assert.equal(subMatchedAlias(rows[0], ""), null);
  assert.equal(subMatchedAlias(rows[2], "zzz"), null);
});

test("synonymAlts: whole-word group members expand, others do not", () => {
  const g = [["wo", "work order"]];
  assert.deepEqual(synonymAlts("wo", g), ["wo", "work order"]);
  assert.deepEqual(synonymAlts("open work order", g), ["open work order", "open wo"]);
  assert.deepEqual(synonymAlts("two", g), ["two"]);
  assert.equal(planSearch([{ name: "Facility Manager" }], "fm", "comp", {}, [["fm", "facility manager"]]).length, 1);
});

test("doctorSummary: counts red and yellow, not info, and leads with the worst finding", () => {
  const f = (severity, title) => ({ severity, title, steps: ["Do it."], id: title, detail: "" });
  const r = { worst: "red", findings: [f("yellow", "Y"), f("info", "I"), f("red", "R")], checks: [], platform: "macos", checked_at: 1 };
  assert.deepEqual(doctorSummary(r), { count: 2, worst: "red", first: "R. Do it." });
  assert.equal(doctorSummary({ worst: "ok", findings: [] }).count, 0);
  assert.match(doctorDetails(r, "1.0"), /\[red\] R: R/);
});

test("proofBuild: orders by points then tier, parks claimed, hides dismissed, filters and searches", () => {
  const g = (points, name = "Pillar") => ({ points, name });
  const c = (key, tier, total, worst, extra = {}) => ({ key, module: key.toUpperCase(), tier, total, worst, addon: null, gaps: [g(worst)], validate: [{ customer: "Acme Foods" }], discover: [], ...extra });
  const cands = [c("a", 3, 10, 3), c("b", 1, 10, 5), c("c", 2, 20, 4, { addon: "X" }), c("d", 1, 5, 2)];
  assert.deepEqual(proofBuild(cands).map((x) => x.key), ["c", "b", "a", "d"], "total desc, tier breaks the tie");
  assert.deepEqual(proofBuild(cands, { c: { claimed_by: "Zac" }, a: { declined: "No" } }).map((x) => x.key), ["b", "d", "c"], "claimed last, dismissed hidden");
  assert.equal(proofBuild(cands, { a: { declined: "No" } }, { dismissed: true }).at(-1).key, "a", "dismissed shown last on request");
  assert.deepEqual(proofBuild(cands, {}, { tier: "core" }).map((x) => x.key), ["b", "d"]);
  assert.deepEqual(proofBuild(cands, {}, { addon: true }).map((x) => x.key), ["c"]);
  assert.deepEqual(proofBuild(cands, {}, { worst45: true }).map((x) => x.key), ["c", "b"]);
  assert.deepEqual(proofBuild(cands, {}, { sort: "worst" }).map((x) => x.key), ["b", "c", "a", "d"]);
  assert.equal(proofBuild(cands, {}, { sort: "weighted" })[0].key, "c", "20 x 1.25 beats 10 x 1.5");
  assert.equal(proofBuild(cands, { d: { requested_by: "Amy" } }, { mine: "Amy" }).length, 1);
  assert.equal(proofBuild(cands, {}, { query: "acme" }).length, 4);
  assert.equal(proofBuild(cands, {}, { query: "nomatch" }).length, 0);
});

test("proofGapLine names the worst gaps and counts the rest; proofTag reuses Win/Loss colours", () => {
  const c = { worst: 5, gaps: [{ points: 5, name: "A" }, { points: 5, name: "B" }, { points: 5, name: "C" }, { points: 3, name: "D" }] };
  assert.equal(proofGapLine(c), "Missing: A; B +1 more · 1 other gap");
  assert.equal(proofGapLine({ worst: 3, gaps: [{ points: 3 }] }), "Thin: No active customer story for the module");
  assert.deepEqual([5, 4, 3, 2, 1].map(proofTag), ["loss", "loss", "churn", "", ""]);
});

test("plainHeading: raw markdown heading and rendered text compare equal", () => {
  assert.equal(plainHeading("Add-on **bundles**"), plainHeading("Add-on bundles"));
  assert.equal(plainHeading("See [pricing](pricing.md)  rules"), "see pricing rules");
  assert.equal(plainHeading("`code_name` _x_"), plainHeading("code_name x")); // underscores go from both sides
});

test("packView: empty query keeps all; label hit keeps all skills; skill hit trims; no hit drops the pack", () => {
  const packs = [
    { plugin: "a", label: "Alpha", description: "first", core: false, state: "on", skills: [{ name: "x", description: "do x" }, { name: "y", description: "do y" }] },
    { plugin: "b", label: "Beta", description: "second", core: false, state: "off", skills: [{ name: "z", description: "do z" }] },
  ];
  const has = (q) => (t) => t.toLowerCase().includes(q);
  assert.equal(packView(packs, "", has("")).length, 2);
  assert.deepEqual(packView(packs, "alpha", has("alpha")).map((r) => r.skills.length), [2]);
  const r = packView(packs, "do y", has("do y"));
  assert.equal(r.length, 1);
  assert.deepEqual(r[0].skills.map((s) => s.name), ["y"]);
  assert.equal(packView(packs, "nope", has("nope")).length, 0);
});

test("packPill and packHint: core, on, off, not installed", () => {
  assert.deepEqual(packPill({ core: true, state: "on" }), { cls: "lock", text: "Always on" });
  assert.equal(packPill({ state: "off" }).text, "Off");
  assert.equal(packPill({ state: "not_installed" }).text, "Not installed");
  assert.equal(packPill({ state: "on" }).cls, "on");
  assert.match(packHint({ state: "off", plugin: "p" }), /claude plugin enable p@sc-pm-skills/);
  assert.equal(packHint({ state: "on" }), "");
  assert.match(packHint({ state: "not_installed", plugin: "p" }), /claude plugin install p@sc-pm-skills/);
  assert.deepEqual(["on", "off", "not_installed"].map((state) => packInstallable({ state })), [false, false, true]);
});

test("packConfirm and packSwitchable", () => {
  const p = { label: "ROI model", prerequisites: "LibreOffice", core: false, state: "off", skills: [{}, {}, {}] };
  assert.match(packConfirm(p, true).message, /3 skills.*needs: LibreOffice/i);
  assert.equal(packConfirm(p, false).okLabel, "Turn off");
  assert.match(packConfirm({ ...p, skills: [{}] }, false).message, /1 skill will/);
  assert.equal(packSwitchable(p), true);
  assert.equal(packSwitchable({ ...p, core: true }), false);
  assert.equal(packSwitchable({ ...p, state: "not_installed" }), false);
});

test("launchGuard checks the pack of a slash command only", () => {
  const sk = (n) => ({ name: n });
  const packs = [
    { plugin: "a", label: "A", state: "on", core: false, skills: [sk("a-one")] },
    { plugin: "b", label: "B", state: "off", core: false, skills: [sk("b-one")] },
    { plugin: "c", label: "C", state: "not_installed", core: false, skills: [sk("c-one")] },
    { plugin: "k", label: "K", state: "off", core: true, skills: [sk("k-one")] },
  ];
  assert.equal(launchGuard("/a:a-one x", packs).action, "launch");
  assert.equal(launchGuard("/b:b-one x", packs).action, "enable");
  assert.equal(launchGuard("/b-one", packs).pack.plugin, "b");
  assert.equal(launchGuard("/c-one", packs).action, "not_installed");
  assert.equal(launchGuard("/k:k-one", packs).action, "core_off");
  assert.equal(launchGuard("/wiki-builder", packs).action, "launch");
  assert.equal(launchGuard("Read this file", packs).action, "launch");
  assert.equal(launchGuard("/b:b-one", null).action, "launch");
});

test("recentSkills takes the newest dated skills, newest first", () => {
  const packs = [
    { plugin: "a", skills: [{ name: "x", added: "2026-12-01" }, { name: "y" }, { name: "z", added: "2026-12-23" }] },
    { plugin: "b", skills: [{ name: "w", added: "2026-11-30" }, { name: "v", added: "2026-12-10" }] },
  ];
  assert.deepEqual(recentSkills(packs, 3).map((r) => r.skill.name), ["z", "v", "x"]);
  assert.deepEqual(recentSkills([{ plugin: "a", skills: [{ name: "q" }] }]), []);
});

test("suggestion prompts", () => {
  const u = suggestUpdatePrompt("sc-doc-skills", "sc-prd-doc", "Write a PRD");
  assert.match(u, /^\/second-brain-skills:submit-suggestion skill-feedback for sc-doc-skills:sc-prd-doc/);
  assert.match(u, /Skill description: "Write a PRD"/);
  assert.match(suggestNewPrompt("cohort", []), /searched for "cohort" and nothing fit/);
  assert.match(suggestNewPrompt("prd", [{ name: "sc-prd-doc" }, { name: "write-spec" }]), /saw: sc-prd-doc, write-spec/);
  assert.doesNotMatch(suggestNewPrompt("  "), /searched for/);
});

test("checkStateWord: every dot state has a word", () => {
  assert.deepEqual(["g", "y", "r", "x", undefined].map(checkStateWord), ["OK", "Warning", "Problem", "Not checked", "Not checked"]);
});

test("main.js imports every lib.js export it uses", () => {
  const main = readFileSync(new URL("./main.js", import.meta.url), "utf8");
  const lib = readFileSync(new URL("./lib.js", import.meta.url), "utf8");
  const exported = [...lib.matchAll(/export (?:const|function) (\w+)/g)].map((m) => m[1]);
  const imported = main.match(/import \{([^}]*)\} from "\.\/lib\.js"/)[1].split(",").map((x) => x.trim());
  const body = main.replace(/import \{[^}]*\} from "\.\/lib\.js";/, "");
  const missing = exported.filter((e) => !imported.includes(e) && new RegExp(`\\b${e}\\b`).test(body));
  assert.deepEqual(missing, []);
});

import { homeTier, homeRank, homeHealth, todoHome, todoStatusLabel, nextReminderMs, homeAttention, releasesFor } from "./lib.js";

test("homeTier: exact 3, prefix 2, contains 1, none 0", () => {
  assert.deepEqual(["Pricing", "Pricing and packaging", "Competitive pricing", "Work orders"].map((x) => homeTier(x, "pricing")), [3, 2, 1, 0]);
  assert.equal(homeTier("Anything", ""), 0);
  assert.equal(homeTier(null, "x"), 0);
});

test("homeRank: best title tier first, ties by fixed order, empty groups dropped", () => {
  const g = (key, ...titles) => ({ key, rows: titles.map((title) => ({ title })) });
  const out = homeRank([g("wikis", "Corrigo notes"), g("skills"), g("todos", "Corrigo"), g("intel", "Corrigo notes")], "corrigo");
  assert.deepEqual(out.map((x) => x.key), ["todos", "wikis", "intel"]);
  assert.deepEqual(out.map((x) => x.best), [true, false, false]);
  const tie = homeRank([g("subscribers", "Acme Corrigo"), g("wikis", "Acme Corrigo")], "corrigo");
  assert.deepEqual(tie.map((x) => x.key), ["wikis", "subscribers"]);
  assert.equal(homeRank([g("wikis", "zzz")], "corrigo")[0].best, false); // body-only hit: no best-match tag
});

test("homeRank: frozen keeps the order and appends late groups", () => {
  const g = (key, title) => ({ key, rows: [{ title }] });
  const out = homeRank([g("wikis", "x"), g("todos", "corrigo"), g("intel", "corrigo")], "corrigo", ["todos", "wikis"]);
  assert.deepEqual(out.map((x) => x.key), ["todos", "wikis", "intel"]);
});

test("homeAttention orders onedrive, update, doctor and honors snooze", () => {
  const s = { onedrive: { banner: "OneDrive needs attention: x.", snoozed: false }, update: { version: "1.0.0", body: "" }, doctor: { count: 2, worst: "yellow", first: "Fix it." } };
  assert.deepEqual(homeAttention(s).map((a) => a.id), ["onedrive", "update", "doctor"]);
  assert.deepEqual(homeAttention({ ...s, onedrive: { ...s.onedrive, snoozed: true } }).map((a) => a.id), ["update", "doctor"]);
  assert.equal(homeAttention({ doctor: { count: 1, worst: "red", first: "A." } })[0].text, "1 thing to fix. Start here: A.");
  assert.deepEqual(homeAttention({}), []);
  assert.deepEqual(homeAttention({ ...s, inbox: 2, raw: 1 }).map((a) => a.id), ["onedrive", "update", "doctor", "inbox", "raw"]);
  assert.deepEqual(homeAttention({ inbox: 0, raw: null }), []);
  assert.equal(homeAttention({ inbox: 1 })[0].text, "1 item in your inbox.");
});

test("releasesFor keeps installed and older, newest first, numeric compare", () => {
  const rows = [{ version: "0.9.0" }, { version: "1.0.0" }, { version: "0.31.0" }, { version: "0.10.0" }];
  assert.deepEqual(releasesFor(rows, "0.31.0").map((r) => r.version), ["0.31.0", "0.10.0", "0.9.0"]);
  assert.deepEqual(releasesFor(null, "1.0.0"), []);
});

test("homeHealth combines Doctor and wiki-cleanup freshness", () => {
  const ok = { count: 0, worst: "ok" };
  assert.deepEqual(homeHealth(null, null), { sev: "blue", lines: ["Checking your setup…"] });
  assert.deepEqual(homeHealth(ok, null), { sev: "green", lines: ["Everything Doctor checks looks healthy."] });
  assert.equal(homeHealth(ok, { age: 12 }).sev, "green");
  assert.equal(homeHealth(ok, { age: 12 }).lines[1], "Wiki cleanup last ran 12 days ago.");
  assert.equal(homeHealth(ok, { age: 1 }).lines[1], "Wiki cleanup last ran 1 day ago.");
  assert.equal(homeHealth(ok, { age: 0 }).lines[1], "Wiki cleanup last ran today.");
  assert.equal(homeHealth(ok, { age: 28 }).sev, "yellow");
  assert.match(homeHealth(ok, { age: 28 }).lines[1], /due/);
  assert.equal(homeHealth(ok, { age: null }).sev, "yellow");
  assert.equal(homeHealth({ count: 2, worst: "red" }, { age: 40 }).sev, "red");
  assert.equal(homeHealth({ count: 1, worst: "yellow" }, { age: 3 }).lines[0], "1 thing to fix in Doctor.");
});

test("todoHome lists in-progress then new, with the Todos page's status names", () => {
  const t = (id, status) => ({ id, title: id, status });
  const h = todoHome([t("a", "open"), t("b", "in_progress"), t("c", "blocked"), t("d", "done"), t("e", "open"), t("f", "open"), t("g", "in_progress")]);
  assert.deepEqual(h.rows.map((r) => r.id), ["b", "g", "a"]);
  assert.equal(h.count, "2 in progress, 3 new, 1 on hold");
  assert.equal(todoHome([t("x", "done")]).count, "nothing active");
  const past = new Date(Date.now() - 3600e3).toISOString(), soon = new Date(Date.now() + 3600e3).toISOString();
  const r = todoHome([t("a", "open"), t("b", "in_progress"), { ...t("c", "blocked"), remind_at: past }, { ...t("d", "open"), remind_at: soon }, { ...t("e", "done"), remind_at: past }]);
  assert.deepEqual(r.rows.map((x) => x.id), ["c", "b", "a"]);
  assert.equal(r.fired, 1);
  assert.equal(r.count, "1 reminder, 1 in progress, 2 new, 1 on hold");
  assert.deepEqual(["open", "in_progress", "blocked", "done"].map(todoStatusLabel), ["New", "In Progress", "On-Hold", "Done (14d)"]);
});

test("homeAttention adds a reminders card after Doctor and before the inbox", () => {
  const ids = homeAttention({ doctor: { count: 1, worst: "yellow", first: "x" }, reminders: 2, inbox: 1, raw: 0 }).map((a) => a.id);
  assert.deepEqual(ids, ["doctor", "reminders", "inbox"]);
  assert.equal(homeAttention({ reminders: 1 })[0].text, "1 reminder has gone off.");
  assert.equal(homeAttention({ reminders: 2 })[0].text, "2 reminders have gone off.");
  assert.deepEqual(homeAttention({ reminders: 0 }), []);
});

test("nextReminderMs picks the soonest future reminder on an unfinished todo", () => {
  const now = Date.parse("2026-12-27T12:00:00Z"), at = (m) => new Date(now + m * 60000).toISOString();
  const t = (status, remind_at) => ({ status, remind_at });
  assert.equal(nextReminderMs([t("open", at(30)), t("open", at(10)), t("open", at(-5)), t("done", at(1))], now), 10 * 60000);
  assert.equal(nextReminderMs([t("open", at(-5)), t("open", null)], now), null);
  assert.equal(nextReminderMs([t("open", at(60 * 24 * 60))], now), 2 ** 31 - 1);
});
