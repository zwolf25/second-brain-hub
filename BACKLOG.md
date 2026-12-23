# Second Brain Hub — Backlog

Single source of truth for tech debt and enhancements. Maintained by Claude: finish an item → move it to **Done** with the release version; find something new → add it with a score. See the `hub-release` skill (step 3b).

**Scoring:** Value 1-5 (user pain / risk removed) · Effort 1-5 (1 = under an hour, 5 = days) · Score = Value × (6 − Effort). Higher first. Ties: user-visible beats internal.

Created 2026-11-01 from a read of the code, ARCHITECTURE.md §12, CI config and the app-data folder. Effort/value are estimates, not measurements.

## Open (prioritized)

Rows marked **new** were proposed 2026-11-02 from a read of `ARCHITECTURE.md`, `lib.rs`, `render.rs`, `Cargo.toml`, the CI workflows and `main.js`. Scores are estimates; prune what you don't want.

| # | ID | Type | Item | V | E | Score | Why / evidence |
|---|----|------|------|---|---|-------|----------------|
| 1 | F-24 | Feature (new) | **Record the Hub version in the heartbeat payloads** (`usage-tracking/` and `transcript-audit/heartbeat/`), so the owner can see who is behind on updates. Rewrite only when the version changes, to keep synced writes low (same rule as `audit.rs`). Transcript-audit heartbeat done in 0.24.4 (and carries `doctor_worst`/`doctor_codes` since 0.27.0); the `usage-tracking/` heartbeat is written outside the Hub and still lacks the version. | 3 | 1 | 15 | 2026-12-07: could not tell which collaborators run 0.22.2 or later while chasing OneDrive conflict copies; heartbeats carry no app version. |
| 2 | F-25 | Feature (new) | **"Stuck copies" card (macOS): detect and clean up OneDrive stub copies.** macOS only: `uchg`/`chflags` don't exist on Windows. No Windows reports as of 2026-12-10, so nothing is built there; revisit on the first report ("Copy details") or once TD-6 has a Windows tester. Match only files that end in this Mac's hostname suffix, are 0 bytes, have an original with the same name minus the suffix, and sit in a view-only (`uchg`) folder. Scan the disk, not OneDrive's count (OneDrive flags lazily). Show the list first; per folder: `chflags nouchg` the folder, `nouchg` + `rm` the stubs, relock the folder even if the delete fails. Non-empty copies are left alone and not listed (simplified from quarantine). **Released in 0.24.3 (2026-12-10), unverified on a real Mac:** `stubs.rs`, OneDrive page card, 3 tests; needs a real run on Janel's Mac (the cleanup path with a locked folder is untested in code) before release. Fallback if copies return: hide them on the Subscribers page and add "Copy details". | 4 | 3 | 12 | 2026-12-10, Janel's Mac: stuck count went 1 to 6 once the first was deleted (lazy flagging); `rm` fails on the file until the parent folder is unlocked. Unlock, delete, relock verified by hand on `deck-style`; the copy did not return. Same-hostname files in her inbox and `usage-tracking/janel-zuffi` are real and must stay out of scope. Pending: Janel's result for `fr-groom/decisions` and `brand-sources`. |
| 3 | F-22 | Debt | **Windows "Restart OneDrive" button shipped untested** (on the "Limited checks" card). Needs one real report: does `OneDrive.exe /shutdown` quit it (not in Microsoft docs we found), is the install path found, does it reopen. Users are asked to send "Copy details", which includes the restart result. Also check the same card's "Open OneDrive" button (`cmd /C start`, unverified). Fold into TD-6 when a Windows tester appears. | 3 | 2 | 12 | 2026-12-01: no Windows tester, shipped on user feedback. Mac testing found two restart bugs that simulated tests missed. |
| 4 | TD-42 | Debt | **Verify 0.29.0 and 0.29.1 on real use.** (1) Done 2026-12-23 on the owner's Mac: first launch with 0.29.1 rebuilt the index within 1 second (3 segments, 2,813 docs); no search was clicked in the app. (2) Windows: the tauri 2.13 / wry / tray-icon bump and the tantivy bump; fold into TD-6. Build side verified 2026-12-23 on 0.29.2: the Windows test and release jobs passed (tests, clippy and `-D warnings` clean), the release holds the `.exe` and `.msi` installers with signatures, and `latest.json` lists the `windows-x86_64` (nsis, msi) entries with signatures. Still needs a real Windows machine: first launch (index rebuild after the tantivy bump), the tray icon, and an updater install over an older build. The heartbeat files carry no OS field, so we can't tell who is on Windows; ask for "Copy details" from any Windows user after the update. (3) Partly done 2026-12-23 (headless render, real data, 0.29.2 code): Show more / Show less and the Stale-only empty state work; the filter was never seen on a non-empty list (0 stale PMDs today) and light mode of 0.29.1 is unchecked. Still needs a click-through in the real app (SMOKE-CHECKLIST 50). (4) Dashboard tile "PMD Proof Backlog": data side verified 2026-12-23 (running app started Dec 22 20:50, after the last template and scanner edits, and its bundle holds the tile; the installed `sync_scan.py` returns `ok: true`, "31 PMDs, 496 points, 0 parse errors"; LaunchAgent `com.pmd.proofvoc` loaded, error log empty; `test_sync_scan.py` passes). Not seen on screen, and the red-then-watchdog path was not re-tested on this build; needs a glance at System Status > Customer Evidence. | 3 | 2 | 12 | Shipped 0.29.1 2026-12-23; Mac install confirmed working, no checks of the rest. |
| 5 | TD-28 | Debt | **Check `pending_stuck` against a real lost share and a real heavy sync.** The 60-minute limit is a guess. | 3 | 2 | 12 | Added with 0.22.6; unit-tested only. |
| 6 | TD-44 | Debt | **Action links are not keyboard-focusable.** About 14 `<a data-...>` links have no `href`, `tabindex` or `role` (`main.js`: dismiss, undo, release, cancel, unrequest, Show more, scale, doc, `data-ext` such as Open in Salesforce). Tab skips them. Fix: render them as `<button type="button" class="linklike">` (or add `tabindex="0" role="button"` plus the Enter/Space handler from the Pipeline rows) and check the focus ring and hover look in light and dark. | 3 | 2 | 12 | Found in the TD-38 focus-ring check 2026-12-23; Pipeline rows were fixed in 0.30.0 (SMOKE-CHECKLIST 60), these links were left. Check `todos.js` and other views for the same pattern. |
| 7 | TD-39 | Debt | **Verify 0.27.2 on real use.** (1) Done: the Intel Mac (`macos-15-intel`) and aarch64 (`macos-15`) builds have run clean on every release since, through 0.29.1. (2) `voc-library-ingest` Step 1b (interview vs SME/internal check): dry run 2026-12-23 on three internal Hub transcripts (no filing) classified them as expected, and showed names-only speakers can't be told apart as internal, so the rule now uses the `inbox/collaborators.md` roster (voc-skills 0.2.15, skill 0.1.1). Still untested: a real customer interview (none in the Hub library; use one from `voc-projects/` or `win-loss/`) and the roster name match ("Last, First" vs "First Last"). (3) New select/input style in dark mode: checked 2026-12-23 with the real stylesheet (dark rules applied, headless render plus computed styles): text 12.6:1 on the field, borders and `color-scheme: dark` resolve, inputs, search, date and the Todos dialog match. It exposed a squashed caret on wide selects (shipped in 0.29.2), fixed in 0.30.0. Still unseen in the real app. | 3 | 2 | 12 | Shipped 0.27.2 2026-12-18; Zac confirmed the update works. |
| 8 | F-32 | Feature (new) | **Owner roll-up of Doctor status.** Read `doctor_worst`/`doctor_codes` from `transcript-audit/heartbeat/*.json` and show who needs help and with what (a dashboard tile or a Hub owner page). The data ships in 0.27.0; nothing reads it yet. | 2 | 1 | 10 | 2026-12-17: sbhe2 heartbeat decision. |
| 9 | TD-21 | Debt | **Check that conflict copies drop after 0.22.2.** Once Mac users have updated, run the vault's `vault-conflicts.py` and compare with the 40 removed on 2026-11-28. **Checked 2026-12-23: not clear.** 20 copies, all `diverged`, all dated 12-15 to 12-19 (after the 11-28 cleanup): 12 in `pcp/`, 6 in `churn/records/`, 1 in `win-loss/records/`, 1 in `competitors/Ecotrak/`. Three collaborator devices: Erik Eastham (D2QH2FNJ75) 12, Kaycie Kaeding (QD2Q9VPQYY) 4, Breen Cullivan (MVFXF23FGQ) 4 (device to person via `usage-tracking/<slug>/<device>.jsonl`). None from the owner's Mac. Open: which Hub version those devices run (pre-0.22.2 installs, or `pcp/` collaborator edits?), and the owner must review each copy (no auto-merge). Reviewed and removed 2026-12-23: every copy was an older version of its original (stale dates or hashes, missing newer region fields), so nothing was merged; backup in `ZacAI/working/conflict-copies-backup-2026-12-23/`. Check is clean now; re-run in a week and see whether new copies appear from the same three devices. | 2 | 1 | 10 | Rescored 2026-12-23 (was V3, 15): cleanup is done, only the re-check remains. Cause unconfirmed; 0.22.2 only cuts Hub writes. |
| 10 | TD-32 | Debt | **Todos on Windows:** bundled sqlite build, `python` vs `python3`, `claude` lookup, notification delivery. | 3 | 3 | 9 | Shipped unchecked, like TD-6. |
| 11 | F-28 | Feature | **Todos setup: install the `mcp` Python package** (or use a private venv). Fresh Macs fail the handshake today. | 3 | 3 | 9 | Found 2026-12-11: system python3 has no `mcp`. 0.26.1 adds uv detection and a "Have Claude install Python" prompt; bundling a runtime is still open. |
| 12 | TD-6 | Debt | **Verify on Windows**: updater cycle, file watcher with OneDrive, `claude://` deep link, in-app editing (§12 items 0, 1, 2, 5), plus the 0.18.0 OneDrive probes (`tasklist`, `reg query`, no console flash) on a real Windows machine. Needs a Windows tester; builds already ship for it. | 4 | 4 | 8 | Listed as untested across §12; shipping unverified to Windows users. Two teammates were asked on 2026-11-01. |
| 13 | F-26 | Feature (new) | **Write canary:** when the file watcher sees a change in an owner-only folder on a collaborator's machine, log it to the heartbeat and warn the user. Shows whether any collaborator write ever reaches those folders. | 2 | 2 | 8 | 2026-12-10: `fr-groom/decisions` is written only by the owner's `fr_groom.py`, so the stubs are not collaborator writes; this check would prove it in the field. Ship with or after F-24 (version in heartbeat). |
| 14 | TD-33 | Debt | **`src-tauri/aiwork/` is a copy of tokenminning `tools/aiwork/`.** Re-sync on every aiwork release, or fetch at build time. | 2 | 2 | 8 | Drift would break the handshake count. |
| 15 | F-17 | Feature (new) | **OneDrive download check:** detect remote-to-local stalls (teammates' changes not arriving) and a real upload test on Windows. Needs a scheduled writer on another machine, or a Windows sync-state source. | 3 | 4 | 6 | 0.18.0 monitors uploads on macOS only; a Windows machine reports process, sign-in and folder only. |
| 16 | TD-27 | Debt | **Split `transcripts.rs` (1,776 lines) and `lib.rs` (about 1,300).** Remaining half of TD-7; do it when a change forces it. | 2 | 4 | 4 | `main.js` is down to 2,445 lines. |
| 17 | TD-30 | Debt | **SCM 1.0 work orders may count twice.** Clients connected to the SCM hub over Universal Connector may show the same WOs on the client and the hub record. Check against a real SCM client before using SCM totals. | 2 | 4 | 4 | Seen while reviewing kinds for 0.23.0; the hub is in its own section, not in customer totals. |
| 18 | F-29 | Feature | **Semantic search (embeddings).** Gated: build only if the "Search missed" log (`logs/retrieval-gaps.md`) shows repeated misses that synonyms and stemming did not fix. Spike fastembed-rs over section docs, merge with BM25 by reciprocal rank fusion; measure binary size and index time on Windows first. | 2 | 4 | 4 | 0 recorded misses as of 2026-10-25. Plan: task isbh1. |
| 19 | TD-34 | Debt | **Incremental indexing.** Watcher passes no paths; delete-by-path + add per changed file. Only if the `indexed N docs ... ms` log line shows seconds (0.66 s for 272 section docs today). | 1 | 4 | 2 | Deferred in 0.26.0. |
| 20 | F-34 | Feature (new) | **"Unused 30+ days" pill on pack cards.** Planned for 0.30.0, dropped: the Hub has no per-skill last-used source. Needs a usage feed first (the audit counts are per Hub action, not per skill; Claude session logs would have to be scanned for `/skill` invocations, which is a new scanner and a privacy decision). | 2 | 3 | 0.7 | Would let people switch off packs they never use, but the pack switches already work without it. |

(F-16 in Done below is the 0.17.0 usage counters; the open download check was renumbered F-17 on 2026-11-20 to remove the clash.)

## Dependency alert review (2026-11-30, v0.22.4)
Superseded 2026-12-23: Hub 0.29.1 left 0 open Dependabot alerts and 0 open PRs (see TD-24, TD-25 in Done). The table below is the historical review.
Static review of the 9 open Dependabot alerts: advisory text, `cargo tree` (aarch64 Mac, x64 Windows; `glib` also Linux), and crate source. No exploit testing. Intel Mac tree not checked. Advisory text was read only up to its first 900 characters. "Not reachable" is a judgment from this review, not a guarantee.

| Alerts | Crate, severity | How it gets in | Assessment |
|--------|-----------------|----------------|------------|
| #7, #8, #9 | `zip` 4.6.1: critical, high, medium | Updater, Windows only | Low exposure. The updater verifies the signature in `download()` before install, and unzips only if the download is a ZIP; the 0.22.4 assets include plain `.exe`/`.msi` installers, no Windows ZIP. #7 describes a mismatch with the streaming reader; the updater's unzip uses `ZipArchive`. #9 concerns AES entries; the updater declares `zip` with default features off (resolved features not checked). Reaching the unzip needs a validly signed ZIP. |
| #3 | `rustls` 0.23.43: medium | Updater's HTTPS (via `reqwest`) | Applies by version. The advisory says it cannot be used to alter or complete a handshake. |
| #4 | `rustls`: low | Same | Needs the `brotli` feature, which is not enabled. |
| #5 | `rustls`: medium | Same | Needs code that Debug-formats session values, such as a custom session store. None seen in the Hub or by a search of `updater.rs`. |
| #6 | `rustls`: low | Same | Concerns loss of the X25519MLKEM768 key share. The build uses the `ring` provider, which as far as known does not offer it (not verified in source). |
| #2 | `lru` 0.12.5: low | `tantivy` | `IterMut` soundness bug. `tantivy`'s store reader uses `LruCache`; no `iter_mut()` call found there. |
| #1 | `glib` 0.18.5: medium | Linux GUI stack | Not in the Mac or Windows trees checked. |

Other Dependabot PRs: #11 and #13 passed CI. #10 (`walkdir`) passed Windows; its macOS job never got a runner.

## Not doing (decided)
- F-13 data-freshness section (2026-11-27): pipeline freshness is not specific to Market Intel.
- Incremental indexing (TD-9): a full rebuild of the real vault takes 594 ms (2026-11-01). Revisit if the `indexed N docs ... in M ms` log line shows seconds.
- Apple notarization / paid developer account — internal tool, cost not justified (ARCHITECTURE §9).

## Done
| ID | Item | Release |
|----|------|---------|
| UI audit 2026-12-23 | Second static audit, 10 items: disabled style, focus ring on two lists, 28px icon buttons, reduced motion, radius tokens, no inline styles in `main.js`, aria-labels (Open, pager), chip radius, Auto rules modal focus trap. Left: moving the rules modal to `<dialog>` (needs a click-through), `:focus-visible` check on every custom control (needs a render). Static only (SMOKE-CHECKLIST 57). | 0.29.2 |
| TD-36, TD-38 | Inputs and selected/warning looks: `color-scheme: light dark`, one current-tab look, one selected-chip look, one outlined selected card, one Todos warning box, `.td-head input` override removed. Left: row-highlight and small-pill variants (different on purpose), Static only (SMOKE-CHECKLIST 56). Focus ring verified 2026-12-23 by render (real `index.html` and `styles.css`, light and dark): all 162 focusable controls show the 2px ring. Gap found: Pipeline expandable rows had no `tabindex`, fixed in 0.30.0 (SMOKE-CHECKLIST 60). Still open as TD-44: about 14 `<a data-...>` action links without `href` (dismiss, undo, release, Show more, Open in Salesforce) are not keyboard-focusable. Not checked: ring clipping in `overflow: hidden` containers, real app. | 0.29.2 (0.30.0) |
| TD-37 | Buttons and chips made consistent: one filled primary, one accent-outline pair, one menu-item style, one toggle-chip shape; `Save rule` fixed. Left on purpose: bare `button` base reset, status pills. Static only (SMOKE-CHECKLIST 55). | 0.29.2 |
| F-30 | Open a result at its section (frontend only: `plainHeading` match plus `scrollIntoView`), plus an Open button on each result and a viewer Copy button with ⌘C (plain markdown, no frontmatter). Real-app checks open (SMOKE-CHECKLIST 54). | 0.29.2 |
| TD-31 | Todos writes stop when the aiwork database has a table or column the Hub does not know (`todos.rs` `ensure_writable`, `KNOWN`); reads still work. Tests cover new column and new table. Real-app message look unchecked. | 0.29.2 |
| TD-35 | Colors: `--on-accent` token replaces 13 hard-coded `#fff` text colors; hard-coded colors outside `:root` 15 to 1. Left: `.pl-dot` dark `#666`, the dark-only `--line-menu`/`--mark-*` tokens (used only in dark blocks), the dead dark `.modal` border rule. Not rendered. | 0.29.2 |
| TD-43 | Todos `<dialog>`s match the Auto rules modal: `--scrim` backdrop, `--shadow-lg`, click outside closes (`styles.css`, `todos.js`). Found in the TD-38 static review. Real-app click and dark mode unchecked (SMOKE-CHECKLIST 51). | 0.29.2 |
| TD-41 | `hub-release` step 5b0: run `RUSTFLAGS="-D warnings" cargo test` in `src-tauri/` before the push confirmation (skill change, no Hub release). | 2026-12-23 |
| TD-24 | `tantivy` 0.27 (Dependabot PR #14): `TopDocs::with_limit(n).order_by_score()` at three call sites; the old on-disk index is rebuilt on first launch (Mac first launch confirmed; Windows unverified, see TD-42). Clears `lru` alert #2. | 0.29.1 |
| TD-25 | `glib` alert #1 cleared: tauri 2.13 brings `glib` 0.22.11 (patched 0.20.0); `cookie` alert #10 cleared at 0.18.4. Dependabot PRs #14-#18 (anyhow, serde_json, tauri-plugin-dialog 2.9, core-foundation 0.10, tantivy) all merged by the same push; 0 open alerts. | 0.29.1 |
| F-33 | PMD proof VoC backlog in Market Intel > PMDs (summary, claim / dismiss / Start VoC, Filter drawer); 0.29.1 reworked it: shared search and Filter, Show more / less, full names, one-line scoring popup. Fed by `pmd_proof_gaps.py` and the `sc-pmd-proof-voc` skill. | 0.29.0, 0.29.1 |
| F-31 | Search upgrade (task isbh1): prefix, synonyms, section results, stemming, did-you-mean, recency, regression set, "Search missed" link (not run in the app; incremental indexing and semantic search left open as TD-34, F-29) | 0.26.0 |
| F-27 | Todos: drag-and-drop reorder, plus B to bottom and a `claude` lookup that works from a Spotlight launch (not re-tested on Windows; drag is per page) | 0.25.2 |
| TD-29 | `/silentConfig` start only when OneDrive is signed in (not tested on a signed-out Mac) | 0.24.0 |
| F-23 | Restart OneDrive button (Mac tested in a packaged debug build; Windows untested, see F-22), clearer fix steps, no extra yellow cards beside `uploads_failing` | 0.22.7 |
| TD-26 | Updater verified on a real update: Mac 0.22.4 to 0.22.5 to 0.22.6 (new `minisign-verify`). **Windows not tested**; stays under TD-6. | 0.22.6 |
| F-19 | Tray icon swaps to a dotted variant while OneDrive is red | 0.22.6 |
| F-21 | Lost upload access: pending count flat for 60 min is red `pending_stuck` | 0.22.6 |
| TD-7 | OneDrive page split out of `main.js` into `onedrive.js` (`transcripts.rs` and `lib.rs` still large) | 0.22.6 |
| TD-23 | Cleared `zip` and `rustls` alerts #3-#9 via updater 2.14.1 and `rustls` 0.23.46, plus `walkdir`, `process`, `dialog`. Updater cycle on a real update still to verify (TD-26). | 0.22.5 |
| TD-20 | `notify` 9 and `notify-debouncer-mini` 0.8, upgraded together | 0.22.4 |
| TD-22 | Fewer synced writes: heartbeat only on change or daily; upload canary moved to the user's own OneDrive | 0.22.2 |
| F-20 | Landscape map status dot | 0.22.1 |
| TD-19 | Dependency updates (Dependabot #1-#8) | 0.22.1 |
| — | Refresh indicator on every page; Subscribers family cards, churned hidden by default, short dates | 0.23.1 |
| — | Subscribers page: account families, demo/test and internal sections, punctuation-free search | 0.23.0 |
| — | Subscribers page | 0.22.0 |
| TD-18 | Updater setting fix (`includeUpdaterJson`) and 0.21.5 CHANGELOG correction | 0.22.0 |
| — | Confirmation dialog after Transcripts Move | 0.8.3 |
| — | Hourly app-update check (was launch-only) | 0.8.4 |
| — | "Moved to <folder>" badge on moved transcripts | 0.8.5 |
| TD-1 | Release gated on tests (`build.yml` calls `test.yml`; docs-only pushes ignored) | 0.9.0 |
| F-1 | One toast for all Transcripts actions (Move, Hide/Unhide, category, add) | 0.9.0 |
| F-2 | Settings "Check for updates", visible failures, release notes in the update banner (`RELEASE_NOTES.md`) | 0.9.0 |
| TD-2 | Deleted orphaned 430 MB `models/` folder on launch | 0.9.0 |
| TD-3 | Content-Security-Policy set (smoke-tested: Settings page and IPC work; viewer/images not click-tested) | 0.9.0 |
| F-5 | Hub → child wikis on the Neural Map (thick edges, ringed hubs, closer clusters) in the Hub and the ZacAI Dashboard | 0.9.1 |
| F-3 | Move picker starts at the last folder; Undo on the Moved toast | 0.10.0 |
| F-4 | "Only moved" filter and "Show in folder" row action | 0.10.0 |
| TD-4 | `SMOKE-CHECKLIST.md` (10 manual UI checks; hub-release step 6a). Not automated. | 0.10.0 |
| — | Re-link moved transcripts shuffled outside the Hub | 0.10.1 |
| — | "Recently updated" 5 wikis on the empty search page | 0.10.1 |
| — | Skills banner Refresh button | 0.10.1 |
| — | Better first-run folder auto-detect (OneDrive roots, vault override, KFM, inbox by email) | 0.10.1 |
| TD-5 | Intel Mac build added to `build.yml` (matrix `--target x86_64-apple-darwin`); unverified until the next release builds | 0.11.0 |
| TD-8 | ARCHITECTURE.md trimmed 76 KB to 58 KB: sections in order, release-by-release detail and the v2 AI Search archive moved to `CHANGELOG.md`, stale risks fixed; hub-release step 3 now writes CHANGELOG.md | 0.11.0 |
| TD-16 | Release race on `latest.json` fixed. `build.yml` sets tauri-action `uploadUpdaterJson: 'false'` and a final `manifest` job writes `latest.json` once via `scripts/make-updater-manifest.mjs` (tested with synthetic inputs; checked by hand against the live 0.21.4 manifest). Build runs must show all seven platform keys. | 0.21.5 |
| — | Error toasts replace native `alert()` in `main.js` (`notifyError`); guard test in `scripts/guards.test.mjs` | 0.21.5 |
| TD-9 | Index timing logged on every reindex; measured 594 ms for 218 real docs, so incremental indexing is not built (see Not doing) | 0.11.0 |
| — | Clickable wikilinks + child wikis, backlinks, wiki-family search filter, "new since last visit" markers | 0.11.0 |
| F-6 | Wiki-cleanup overdue banner (4+ weeks via `logs/wiki-cleanup-last-run.txt`, one-click `/wiki-cleanup`) | 0.11.1 |
| F-7 | ☰ page menu + shared icon header; "showing N of M" Recently updated with Show all; readable dates | 0.12.0 |
| TD-10 | Poisoned-Mutex recovery: `LockRecover::lock_recover()` replaces the 70 `.lock().unwrap()` calls in `lib.rs`; test poisons a mutex and checks the next lock works. The other non-test `unwrap`s in `transcripts.rs` are guarded by invariants (checked), so left alone. | 0.13.0 |
| TD-11 | Raw HTML in markdown files shows as text in the viewer (only the app's own wikilink anchors render; comments dropped); also fixed an unescaped plain-text fallback search snippet in `search.rs` that went into `innerHTML`. Audited all `innerHTML` template sites in `main.js`: the rest escape or interpolate constants. 3 new tests. | 0.13.0 |
| F-10 | "✦ Ask Claude" button in the viewer header (hidden while editing): opens `claude://code/new?q=Read <path> and answer my question about it: `, pre-filled, not sent, no `folder=`. First real click on Mac still to verify (possible permission prompt). | 0.13.0 |
| F-9 | Keyboard navigation in results (↑/↓/Enter/Esc, Enter only after a row is highlighted). | 0.14.0 |
| TD-12 | CI: clippy `-D warnings` in `test.yml` + Dependabot (cargo, Actions). `cargo fmt --check` skipped (code never rustfmt-formatted: 266 diffs), `cargo audit` replaced by Dependabot. | 0.14.0 |
| TD-13 | ARCHITECTURE §2 lists all 16 modules; §12 item 0 aligned with §9a. | 0.14.0 |
| F-11 | Map page "Link health" tab: dead wikilinks (with did-you-mean) and orphans, per-row Open + scoped "Fix with Claude" / "Suggest fix" (view-only pages route to `submit-suggestion`). Real shared vault: 0 broken, 7 orphans. | 0.15.0 |
| F-15 | "New" badge on Skills rows changed since the previous launch (file mtime via `SkillInfo.modified_ms`). | 0.14.0 |
| F-8 | Staleness marker and "Stale" filter (90+ days) | 0.15.2 |
| TD-14 | Testable frontend: pure helpers in `src/lib.js`, 7 `node --test` tests, run in `test.yml`. Auto-rule matching stays in Rust (not extracted). | 0.16.0 |
| F-12 | Result filters and sort in a Filter drawer (wiki family, topic, sort, stale; Apply with live count; chips). Type filter dropped: 252/253 pages are `type: wiki`. | 0.16.0 |
| F-21a | Subscriber record-open counter and link-follow wiki counts. | 0.22.3 |
| F-16 | Hub search and wiki-open counters (`hub_searches`, `hub_wikis_opened`) and Transcripts-independent usage sync for the time-savings dashboard. | 0.17.0 |
| F-14 | OneDrive health monitor: header pill, ☰ red dot, OneDrive page with fix steps and Refresh, Search banner, Settings row; macOS full check (process, sign-in, pending, upload canary), Windows limited. Windows unverified on a real machine. | 0.18.0 |
| — | ⌘5 / Ctrl+5 shortcut and `<kbd>` hint for the OneDrive menu row | 0.18.1 |
| 0.19.0 | F-13 (part) | Pipeline page: staleness tabs, queues, VoC backlog with Claim / Request / Dismiss markers. | | | | Plan panel with step costs and owner-only rows deferred (no data in the JSON). |
| 0.20.2 | F-13 (part) | VoC filter/sort side panel with Assigned to me. | | | | |
| 0.20.0 | F-13 (part) | VoC backlog: SFDC sidecar, type-aware ordering, account grouping, search, expand row, roster-name Claim. | | | | Update plan panel, owner-only rows, shared queues (WS12) still open. |
| 0.21.0 | F-18 | OS notification once per OneDrive red episode. | | | | macOS prompt unverified. |
| 0.21.0 | TD-15 | Shortcut map in `lib.js` (`NAV_KEYS`), tested against `<kbd>` hints. | | | | |
| 0.21.0 | F-13 (part) | Market Intel hides empty queues, menu count, open/Show folder on tabs, PMD search with PM/PMM. | | | | Update plan panel, Tell-the-owner rows and shared queues (WS12) dropped 2026-11-23. |
| F-13 (close) | Remaining part (`_status/pipelines.json` freshness) dropped: not specific to Market Intel. Page and queues shipped earlier. | 0.21.6 |
| TD-17 | Dark-mode colour tokens in `src/styles.css` | 0.21.6 |
