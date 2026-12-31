mod audit;
mod categorize;
mod config;
mod counts;
#[cfg(target_os = "macos")]
mod default_handler;
mod doctor;
mod frontmatter;
mod graph;
mod index;
mod logging;
mod dispatch;
mod os_notify;
mod onedrive;
mod packs;
mod pipeline;
mod plugins;
mod render;
mod stubs;
mod synonyms;
mod search;
mod skills;
mod subscribers;
mod todos;
mod todos_setup;
mod transcripts;
mod watcher;

use config::AppConfig;
use index::Fields;
use notify_debouncer_mini::Debouncer;
use search::SearchResult;
use serde::Serialize;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};

/// Lock that survives poisoning: after a panic in one command thread the data is still
/// usable, and `unwrap()` would instead panic every later command until restart.
trait LockRecover<T> {
    fn lock_recover(&self) -> MutexGuard<'_, T>;
}
impl<T> LockRecover<T> for Mutex<T> {
    fn lock_recover(&self) -> MutexGuard<'_, T> {
        self.lock().unwrap_or_else(|e| e.into_inner())
    }
}
use tantivy::Index as TantivyIndex;
use tauri::{AppHandle, Emitter, Manager, State};
use tracing_appender::non_blocking::WorkerGuard;

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase", tag = "state")]
enum IndexStatus {
    Idle { count: usize },
    Indexing,
    Error,
}

struct AppState {
    index_dir: PathBuf,
    config_dir: PathBuf,
    log_dir: PathBuf,
    tantivy: Mutex<Option<(TantivyIndex, Fields)>>,
    config: Mutex<AppConfig>,
    watcher: Mutex<Option<Debouncer<notify::RecommendedWatcher>>>,
    raw_watcher: Mutex<Option<Debouncer<notify::RecommendedWatcher>>>,
    inbox_watcher: Mutex<Option<Debouncer<notify::RecommendedWatcher>>>,
    shared_raw_watcher: Mutex<Option<Debouncer<notify::RecommendedWatcher>>>,
    transcripts_watcher: Mutex<Option<Debouncer<notify::RecommendedWatcher>>>,
    transcripts_dir: PathBuf,
    /// Serializes scans: the watcher callback, launch scan and manual rescan can overlap.
    transcripts_scan: Mutex<()>,
    /// Last auto-move failure (e.g. destination missing); cleared by the next success.
    move_error: Mutex<Option<String>>,
    status: Mutex<IndexStatus>,
    raw_count: Mutex<Option<usize>>,
    inbox_count: Mutex<Option<usize>>,
    shared_raw_count: Mutex<Option<usize>>,
    plugin_drift: Mutex<Vec<plugins::PluginDrift>>,
    _log_guard: Mutex<Option<WorkerGuard>>,
}

// A file path the OS handed us at launch (Windows/Linux argv, or a macOS
// open-file event). Deliberately a plain static, not Tauri-managed AppState —
// macOS can deliver the open-file Apple Event before `.setup()` runs (caught
// live: `app.state::<Arc<AppState>>()` here panicked, and since this call
// path crosses tao's ObjC delegate callback, an unwind isn't allowed, so the
// panic became a hard abort/crash instead of a catchable error). A static
// needs no `.manage()` call first, so it's safe at any point in startup.
// Consumed once via `get_launch_file_path`; later opens while already
// running arrive as the "open-file-request" event instead.
static PENDING_OPEN_PATH: Mutex<Option<String>> = Mutex::new(None);

/// Stores a launch-time file path for `get_launch_file_path` to pick up, and
/// also emits it as an event in case the frontend is already listening (the
/// already-running case on every platform, and the rare late-`Opened` case
/// on macOS). A frontend that catches both just re-renders the same doc.
fn handle_open_file(app: &AppHandle, path: String) {
    show_main(app);
    *PENDING_OPEN_PATH.lock_recover() = Some(path.clone());
    let _ = app.emit("open-file-request", path);
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = (w.show(), w.unminimize(), w.set_focus());
    }
}

/// Tray icon only while "Start at login" is on: closing the window then hides it, so the transcripts
/// watcher, auto rules and log queue keep running. Off: no tray, closing the window quits as before.
fn sync_tray(app: &AppHandle, on: bool) -> tauri::Result<()> {
    use tauri::{tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent}};
    if !on {
        app.remove_tray_by_id("hub");
        return Ok(());
    }
    if app.tray_by_id("hub").is_some() {
        return Ok(());
    }
    let menu = tray_menu(app)?;
    let mut b = TrayIconBuilder::with_id("hub")
        .tooltip("Second Brain Hub")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id.as_ref() {
            "open" => show_main(app),
            "quit" => app.exit(0),
            "seen" => dispatch::clear_unseen(),
            "settings" => go_to(app, "settings:notifications"),
            id => { if let Some(t) = id.strip_prefix("go:") { go_to(app, t); } }
        })
        .on_tray_icon_event(|t, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                show_main(t.app_handle());
            }
        });
    // macOS menu bar: a black "template" icon the system tints for light/dark. Elsewhere the colored app icon.
    #[cfg(target_os = "macos")]
    {
        b = b.icon_templated(tauri::image::Image::from_bytes(include_bytes!("../icons/tray-template.png"))?);
    }
    #[cfg(not(target_os = "macos"))]
    if let Some(i) = app.default_window_icon() {
        b = b.icon(i.clone());
    }
    b.build(app)?;
    refresh_tray(app);
    Ok(())
}

/// Native tray menu: what is new since the user last looked (one row per page), then the fixed items.
fn tray_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    let rows = tray_rows();
    let menu = Menu::new(app)?;
    if rows.is_empty() {
        menu.append(&MenuItem::with_id(app, "none", "Nothing new", false, None::<&str>)?)?;
    } else {
        menu.append(&MenuItem::with_id(app, "hdr", "New since you last looked", false, None::<&str>)?)?;
        for c in &rows {
            menu.append(&MenuItem::with_id(app, format!("go:{}", c.target()), c.label(), true, None::<&str>)?)?;
        }
    }
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(app, "open", "Open Second Brain Hub", true, None::<&str>)?)?;
    if !rows.is_empty() { menu.append(&MenuItem::with_id(app, "seen", "Mark all as seen", true, None::<&str>)?)?; }
    menu.append(&MenuItem::with_id(app, "settings", "Notification settings…", true, None::<&str>)?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?)?;
    Ok(menu)
}

/// Unseen categories plus OneDrive while it is red (that one stays until it recovers).
fn tray_rows() -> Vec<dispatch::Category> {
    let mut rows = dispatch::unseen();
    if TRAY_ALERT.load(std::sync::atomic::Ordering::SeqCst) && !rows.contains(&dispatch::Category::Onedrive) { rows.push(dispatch::Category::Onedrive); }
    rows
}

/// Rebuilds the tray menu, tooltip and dot from the current state. No tray: nothing to do.
pub fn refresh_tray(app: &AppHandle) {
    let Some(t) = app.tray_by_id("hub") else { return };
    let rows = tray_rows();
    if let Ok(m) = tray_menu(app) { let _ = t.set_menu(Some(m)); }
    let tip = if rows.is_empty() { "Second Brain Hub".to_string() } else { format!("Second Brain Hub: new in {}", rows.iter().map(|c| c.label()).collect::<Vec<_>>().join(", ")) };
    let _ = t.set_tooltip(Some(tip));
    set_tray_icon(app, !rows.is_empty());
}

/// Tray menu pick: bring the Hub forward and open that page (setting seen clears the dot via focus).
fn go_to(app: &AppHandle, target: &str) {
    if let Some(t) = ["home", "doctor", "todos", "onedrive"].into_iter().find(|t| *t == target) { dispatch::set_target(t); }
    show_main(app);
    let _ = app.emit("notice-goto", target);
}

/// True while a red OneDrive problem is open; a tray rebuilt in that state starts with the badge.
static TRAY_ALERT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Swaps the tray icon between normal and the same icon with a dot. The macOS pair are black template
/// icons (the dot is a shape, since the system tints them); elsewhere the dot is red. No tray: nothing to do.
fn set_tray_icon(app: &AppHandle, alert: bool) {
    use tauri::image::Image;
    let Some(t) = app.tray_by_id("hub") else { return };
    #[cfg(target_os = "macos")]
    {
        let bytes: &[u8] = if alert { include_bytes!("../icons/tray-template-alert.png") } else { include_bytes!("../icons/tray-template.png") };
        if let Ok(img) = Image::from_bytes(bytes) {
            let _ = t.set_icon_templated(Some(img)); // sets the icon and keeps the macOS template flag
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let img = if alert { Image::from_bytes(include_bytes!("../icons/tray-alert.png")).ok() } else { app.default_window_icon().cloned() };
        if let Some(img) = img {
            let _ = t.set_icon(Some(img));
        }
    }
}

/// Rebuilds the tantivy index from the vault currently in config, if any is
/// set. Shared by app startup, the "Re-index now" command, and the file
/// watcher's debounced change callback.
fn reindex(app: &AppHandle) {
    let state = app.state::<Arc<AppState>>();
    let vault_path = { state.config.lock_recover().vault_path.clone() };

    let Some(vault_path) = vault_path else {
        return;
    };

    let set_status = |s: IndexStatus| {
        *state.status.lock_recover() = s;
        let _ = app.emit("index-status", s);
    };

    set_status(IndexStatus::Indexing);
    let started = std::time::Instant::now();

    synonyms::load(&vault_path);
    match index::rebuild(&state.index_dir, &vault_path) {
        Ok(count) => match index::open(&state.index_dir) {
            Ok((idx, fields)) => {
                *state.tantivy.lock_recover() = Some((idx, fields));
                tracing::info!("indexed {count} docs from {} in {} ms", vault_path.display(), started.elapsed().as_millis());
                set_status(IndexStatus::Idle { count });
                // Push a fresh link graph on every reindex (launch, manual, or
                // file-watcher-triggered) — the Vault Neural Map view live-updates
                // off this event instead of needing its own re-open to refresh.
                let _ = app.emit("graph-updated", graph::build_graph(&vault_path));
            }
            Err(e) => {
                tracing::error!("failed to open index after rebuild: {e}");
                set_status(IndexStatus::Error);
            }
        },
        Err(e) => {
            tracing::error!("failed to rebuild index: {e}");
            set_status(IndexStatus::Error);
        }
    }
}

fn start_watching(app: &AppHandle, vault_path: &std::path::Path) {
    let state = app.state::<Arc<AppState>>();
    let app_for_watcher = app.clone();
    match watcher::start(vault_path, move || reindex(&app_for_watcher)) {
        Ok(debouncer) => *state.watcher.lock_recover() = Some(debouncer),
        Err(e) => tracing::warn!("failed to start file watcher: {e}"),
    }
}

/// Recomputes the raw/inbox counts from config and emits the result, shared by
/// startup, the settings-path commands, and each folder's file watcher —
/// same shape as `reindex`/`start_watching` above.
fn recount_raw(app: &AppHandle) {
    let state = app.state::<Arc<AppState>>();
    let raw_path = state.config.lock_recover().raw_path.clone();
    let count = raw_path.map(|p| counts::count_unprocessed_raw(&p));
    tracing::info!("raw count: {count:?}");
    *state.raw_count.lock_recover() = count;
    if let Some(n) = count { dispatch::submit(dispatch::Category::Raw, dispatch::Obs::Threshold(n as i64, dispatch::RAW_BACKLOG)); }
    let _ = app.emit("raw-count-status", count);
}

fn recount_inbox(app: &AppHandle) {
    let state = app.state::<Arc<AppState>>();
    let inbox_path = state.config.lock_recover().inbox_path.clone();
    let count = inbox_path.map(|p| counts::count_inbox_items(&p));
    tracing::info!("inbox count: {count:?}");
    *state.inbox_count.lock_recover() = count;
    if let Some(n) = count { dispatch::submit(dispatch::Category::Inbox, dispatch::Obs::Count(n as i64)); }
    let _ = app.emit("inbox-count-status", count);
}

fn start_watching_raw(app: &AppHandle, raw_path: &std::path::Path) {
    let state = app.state::<Arc<AppState>>();
    let app_for_watcher = app.clone();
    match watcher::start(raw_path, move || recount_raw(&app_for_watcher)) {
        Ok(debouncer) => *state.raw_watcher.lock_recover() = Some(debouncer),
        Err(e) => tracing::warn!("failed to start raw-folder watcher: {e}"),
    }
}

fn start_watching_inbox(app: &AppHandle, inbox_path: &std::path::Path) {
    let state = app.state::<Arc<AppState>>();
    let app_for_watcher = app.clone();
    match watcher::start(inbox_path, move || recount_inbox(&app_for_watcher)) {
        Ok(debouncer) => *state.inbox_watcher.lock_recover() = Some(debouncer),
        Err(e) => tracing::warn!("failed to start inbox-folder watcher: {e}"),
    }
}

/// Same marker-based counting logic as the personal raw badge — it's
/// folder-agnostic, so it works unchanged against the shared vault's own
/// `raw/` folder too.
fn recount_shared_raw(app: &AppHandle) {
    let state = app.state::<Arc<AppState>>();
    let shared_raw_path = state.config.lock_recover().shared_raw_path.clone();
    let count = shared_raw_path.map(|p| counts::count_unprocessed_raw(&p));
    tracing::info!("shared raw count: {count:?}");
    *state.shared_raw_count.lock_recover() = count;
    let _ = app.emit("shared-raw-count-status", count);
}

fn start_watching_shared_raw(app: &AppHandle, shared_raw_path: &std::path::Path) {
    let state = app.state::<Arc<AppState>>();
    let app_for_watcher = app.clone();
    match watcher::start(shared_raw_path, move || recount_shared_raw(&app_for_watcher)) {
        Ok(debouncer) => *state.shared_raw_watcher.lock_recover() = Some(debouncer),
        Err(e) => tracing::warn!("failed to start shared-raw-folder watcher: {e}"),
    }
}

/// Shared vault root, derived from the shared-raw path the same way `check_plugin_drift` does.
fn shared_root(state: &AppState) -> Option<PathBuf> {
    let cfg = state.config.lock_recover();
    cfg.shared_raw_path.as_deref().and_then(|p| p.parent()).map(|p| p.to_path_buf())
}

fn load_rules(state: &AppState) -> categorize::Rules {
    categorize::Rules::load(shared_root(state).map(|r| r.join("transcript-audit/categories.json")).as_deref())
}

/// None when the shared vault or this user's inbox slug is missing; corrections still work locally.
fn audit_for(app: &AppHandle, rules_version: u32) -> Option<audit::Audit> {
    let state = app.state::<Arc<AppState>>();
    let slug = config::dirs_home().and_then(|h| std::fs::read_to_string(h.join(".claude/second-brain-inbox/inbox-slug")).ok());
    audit::Audit::new(shared_root(&state).as_deref(), slug, &state.transcripts_dir, &app.package_info().version.to_string(), rules_version)
}

/// Rolls completed weeks of Hub usage counts into the audit queue, flushes it and writes the heartbeat, without a
/// Transcripts scan (searches and wiki opens are counted for users who never turn Transcripts on).
fn sync_usage(app: &AppHandle) {
    let state = app.state::<Arc<AppState>>();
    let _guard = state.transcripts_scan.lock_recover();
    let Some(a) = audit_for(app, load_rules(&state).version) else { return };
    if let Err(e) = a.rollup(&state.transcripts_dir) {
        tracing::warn!("weekly counts rollup failed: {e:#}");
    }
    let wrote = a.flush().map(|n| n > 0).unwrap_or_else(|e| {
        tracing::warn!("audit flush failed (queued, will retry): {e:#}");
        false
    });
    if let Err(e) = a.heartbeat(wrote) {
        tracing::warn!("audit heartbeat failed: {e:#}");
    }
}

/// Frontend usage counter. Counts only; the field is whitelisted so the UI cannot write arbitrary keys.
#[tauri::command]
fn audit_count(app: AppHandle, field: String) {
    if matches!(field.as_str(), "hub_searches" | "hub_wikis_opened" | "hub_transcripts_opened" | "hub_intel_opened" | "hub_subscribers_opened" | "hub_todos_added" | "hub_todos_done" | "hub_proofvoc_claimed" | "hub_proofvoc_started") {
        audit::bump(&app.state::<Arc<AppState>>().transcripts_dir, &field, 1);
    }
}

/// Appends a missed search to `<vault>/logs/retrieval-gaps.md` when that log exists (the personal vault),
/// else to `search-missed.md` in the app config dir, so the "is semantic search needed" trigger gets measured.
#[tauri::command]
fn log_search_miss(state: State<Arc<AppState>>, query: String) -> Result<(), String> {
    use std::io::Write;
    let query: String = query.chars().filter(|c| !c.is_control()).take(200).collect();
    let vault_log = state.config.lock_recover().vault_path.clone().map(|v| v.join("logs").join("retrieval-gaps.md")).filter(|p| p.exists());
    let path = vault_log.unwrap_or_else(|| state.config_dir.join("search-missed.md"));
    let today = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs() / 86_400) as i64;
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(&path).map_err(|e| e.to_string())?;
    writeln!(f, "\n- {} Hub search missed: \"{}\"", search::ymd(today), query.replace('"', "'")).map_err(|e| e.to_string())
}

/// Converts/categorizes any new transcripts, logs `auto_other` events, flushes the audit queue,
/// writes the heartbeat, then tells the UI. No-op unless a folder is set.
/// Blocking (file IO); callers off the main thread only.
fn scan_transcripts(app: &AppHandle) {
    let state = app.state::<Arc<AppState>>();
    let Some(src) = state.config.lock_recover().transcripts_path.clone() else { return };
    let _guard = state.transcripts_scan.lock_recover();
    let rules = load_rules(&state);
    match transcripts::scan(&src, &state.transcripts_dir, &rules) {
        Ok(r) => {
            tracing::info!("transcripts scan: {r:?}");
            audit::bump(&state.transcripts_dir, "converted", r.converted);
            if let Some(a) = audit_for(app, rules.version) {
                if let Err(e) = a.rollup(&state.transcripts_dir) {
                    tracing::warn!("weekly counts rollup failed: {e:#}");
                }
                let events: Vec<_> = r.auto_other.iter().map(|e| a.event("auto_other", e, None, None, None)).collect();
                let wrote = match a.queue(&events).and_then(|_| a.flush()) {
                    Ok(n) => n > 0,
                    Err(e) => {
                        tracing::warn!("audit flush failed (queued, will retry): {e:#}");
                        false
                    }
                };
                if let Err(e) = a.heartbeat(wrote) {
                    tracing::warn!("audit heartbeat failed: {e:#}");
                }
            }
        }
        Err(e) => tracing::warn!("transcripts scan failed: {e:#}"),
    }
    run_auto_move(&state);
    sync_raw_stubs(&state);
    let _ = app.emit("transcripts-updated", ());
}

/// Applies the auto rules (caller holds `transcripts_scan`). Failures are kept for the page banner and retried next scan.
fn run_auto_move(state: &AppState) {
    let rules = state.config.lock_recover().auto_rules.clone();
    *state.move_error.lock_recover() = if rules.iter().any(|r| r.enabled && r.has("move")) {
        match transcripts::auto_move(&state.transcripts_dir, &rules) {
            Ok(r) if !r.errors.is_empty() => Some(r.errors.join("; ")),
            Ok(r) => (r.skipped > 0).then(|| format!("{} transcript(s) could not be moved; will retry", r.skipped)),
            Err(e) => Some(format!("{e:#}")),
        }
    } else {
        None
    };
}

/// Writes raw-note stubs for the auto "Add to Second Brain" rules, applies the auto-hide rules, then refreshes the VoC hand-off file.
/// Caller holds `transcripts_scan`. Failures only log; the next scan retries. No Claude task is involved.
fn sync_raw_stubs(state: &AppState) {
    let (rules, raw) = {
        let cfg = state.config.lock_recover();
        (cfg.auto_rules.clone(), cfg.raw_path.clone())
    };
    if let Some(raw) = raw {
        match transcripts::auto_add_to_raw(&state.transcripts_dir, &raw, &rules) {
            Ok(n) => audit::bump(&state.transcripts_dir, "auto_added_to_raw", n),
            Err(e) => tracing::warn!("auto raw notes: {e:#}"),
        }
    }
    sync_auto_todos(state, &rules);
    match transcripts::auto_hide(&state.transcripts_dir, &rules) {
        Ok(n) => audit::bump(&state.transcripts_dir, "auto_hidden", n),
        Err(e) => tracing::warn!("auto hide: {e:#}"),
    }
    let Some(bridge) = transcripts::bridge_dir() else { return };
    let _ = std::fs::remove_file(bridge.join("log-queue.json")); // left by 0.7.x; nothing reads it any more
    if rules.iter().any(|r| r.has("voc")) || bridge.join("voc-queue.json").exists() {
        let before = transcripts::queued_vtts(&bridge);
        match transcripts::write_voc_queue(&state.transcripts_dir, &rules, &bridge) {
            Ok(_) => audit::bump(&state.transcripts_dir, "auto_voc_flagged", transcripts::queued_vtts(&bridge).difference(&before).count()),
            Err(e) => tracing::warn!("write voc queue: {e:#}"),
        }
    }
}

/// Auto "todo" rules: one todo per transcript with action items, only when Todos is set up. A failure pauses the action,
/// shows on the Transcripts banner, and leaves `todo_id` unset so the next scan retries.
fn sync_auto_todos(state: &AppState, rules: &[config::AutoRule]) {
    if !rules.iter().any(|r| r.enabled && r.has("todo")) {
        return;
    }
    let Some(data_dir) = state.transcripts_dir.parent() else { return };
    let outcome = todos::open(&todos::resolve_db(data_dir)).map_err(|e| format!("{e:#}")).and_then(|mut conn| {
        transcripts::auto_create_todos(&state.transcripts_dir, rules, |title, note| todos::create(&mut conn, title, Some(note), "open", None, None).map(|t| t.id))
            .map_err(|e| format!("{e:#}"))
    });
    match outcome {
        Ok(r) => {
            audit::bump(&state.transcripts_dir, "auto_todos_created", r.created);
            if let Some(e) = r.error {
                *state.move_error.lock_recover() = Some(format!("Create todo failed: {e}"));
            }
        }
        Err(e) => *state.move_error.lock_recover() = Some(format!("Create todo failed: {e}")),
    }
}

fn start_watching_transcripts(app: &AppHandle, path: &std::path::Path) {
    let state = app.state::<Arc<AppState>>();
    let app_for_watcher = app.clone();
    match watcher::start(path, move || scan_transcripts(&app_for_watcher)) {
        Ok(debouncer) => *state.transcripts_watcher.lock_recover() = Some(debouncer),
        Err(e) => tracing::warn!("failed to start transcripts-folder watcher: {e}"),
    }
}

/// Start at login defaults to on, once, for anyone using transcripts (the watcher is its only purpose).
/// Turning it off later sticks: the flag is never reset.
fn default_autostart(app: &AppHandle) {
    use tauri_plugin_autostart::ManagerExt;
    let state = app.state::<Arc<AppState>>();
    let mut cfg = state.config.lock_recover();
    if cfg.autostart_default_applied {
        return;
    }
    if app.autolaunch().enable().is_ok() {
        let _ = sync_tray(app, true);
        cfg.autostart_default_applied = true;
        let _ = config::save(&state.config_dir, &cfg);
    }
}

/// Starts the watcher and a full scan (new files since last launch) off the UI thread.
fn begin_transcripts(app: &AppHandle, path: &std::path::Path) {
    default_autostart(app);
    start_watching_transcripts(app, path);
    let app = app.clone();
    std::thread::spawn(move || scan_transcripts(&app));
}

/// Checked at launch and on Refresh (`refresh_plugin_drift`) — no watcher here
/// (unlike the raw/inbox counts).
/// Shared vault root is the shared-raw folder's parent, since
/// `autodetect_shared_raw` points that path at `<root>/raw`.
fn check_plugin_drift(app: &AppHandle) {
    let state = app.state::<Arc<AppState>>();
    let shared_raw_path = state.config.lock_recover().shared_raw_path.clone();
    let Some(root) = shared_raw_path.as_deref().and_then(|p| p.parent()) else {
        return;
    };
    let Some(home) = config::dirs_home() else {
        return;
    };
    let installed_path = home.join(".claude/plugins/installed_plugins.json");
    let drift = plugins::check_drift(root, &installed_path, &home.join(".claude/settings.json"));
    tracing::info!("plugin drift: {} plugin(s) behind", drift.len());
    dispatch::submit(dispatch::Category::Plugins, dispatch::Obs::Set(drift.iter().map(|d| d.key.clone()).collect()));
    *state.plugin_drift.lock_recover() = drift;
}

#[tauri::command]
fn get_config(state: State<Arc<AppState>>) -> AppConfig {
    state.config.lock_recover().clone()
}

#[tauri::command]
fn autodetect_vault() -> Option<String> {
    config::autodetect_vault().map(|p| p.to_string_lossy().to_string())
}

#[tauri::command]
fn set_vault_path(app: AppHandle, state: State<Arc<AppState>>, path: String) -> Result<(), String> {
    let path = PathBuf::from(path);
    if !config::is_valid_vault(&path) {
        return Err("That folder doesn't contain any .md files.".into());
    }

    {
        let mut cfg = state.config.lock_recover();
        cfg.vault_path = Some(path.clone());
        config::save(&state.config_dir, &cfg).map_err(|e| e.to_string())?;
    }

    *state.watcher.lock_recover() = None; // drop old watcher before starting a new one
    start_watching(&app, &path);
    reindex(&app);
    Ok(())
}

#[tauri::command]
fn refresh_plugin_drift(app: AppHandle) -> Vec<plugins::PluginDrift> {
    check_plugin_drift(&app);
    app.state::<Arc<AppState>>().plugin_drift.lock_recover().clone()
}

#[tauri::command]
fn reindex_now(app: AppHandle) {
    reindex(&app);
}

#[tauri::command]
fn autodetect_raw() -> Option<String> {
    config::autodetect_raw().map(|p| p.to_string_lossy().to_string())
}

#[tauri::command]
fn autodetect_inbox() -> Option<String> {
    config::autodetect_inbox().map(|p| p.to_string_lossy().to_string())
}

#[tauri::command]
fn autodetect_shared_raw() -> Option<String> {
    config::autodetect_shared_raw().map(|p| p.to_string_lossy().to_string())
}

#[tauri::command]
fn set_raw_path(app: AppHandle, state: State<Arc<AppState>>, path: String) -> Result<(), String> {
    let path = PathBuf::from(path);
    if !path.is_dir() {
        return Err("That folder doesn't exist.".into());
    }
    {
        let mut cfg = state.config.lock_recover();
        cfg.raw_path = Some(path.clone());
        config::save(&state.config_dir, &cfg).map_err(|e| e.to_string())?;
    }
    *state.raw_watcher.lock_recover() = None;
    start_watching_raw(&app, &path);
    recount_raw(&app);
    Ok(())
}

#[tauri::command]
fn set_inbox_path(app: AppHandle, state: State<Arc<AppState>>, path: String) -> Result<(), String> {
    let path = PathBuf::from(path);
    if !path.is_dir() {
        return Err("That folder doesn't exist.".into());
    }
    {
        let mut cfg = state.config.lock_recover();
        cfg.inbox_path = Some(path.clone());
        config::save(&state.config_dir, &cfg).map_err(|e| e.to_string())?;
    }
    *state.inbox_watcher.lock_recover() = None;
    start_watching_inbox(&app, &path);
    recount_inbox(&app);
    Ok(())
}

#[tauri::command]
fn set_shared_raw_path(app: AppHandle, state: State<Arc<AppState>>, path: String) -> Result<(), String> {
    let path = PathBuf::from(path);
    if !path.is_dir() {
        return Err("That folder doesn't exist.".into());
    }
    {
        let mut cfg = state.config.lock_recover();
        cfg.shared_raw_path = Some(path.clone());
        config::save(&state.config_dir, &cfg).map_err(|e| e.to_string())?;
    }
    *state.shared_raw_watcher.lock_recover() = None;
    start_watching_shared_raw(&app, &path);
    recount_shared_raw(&app);
    check_plugin_drift(&app);
    Ok(())
}

#[tauri::command]
fn autodetect_transcripts() -> Option<String> {
    transcripts::autodetect_folder().map(|p| p.to_string_lossy().to_string())
}

#[tauri::command]
fn set_transcripts_path(app: AppHandle, state: State<Arc<AppState>>, path: String) -> Result<(), String> {
    let path = PathBuf::from(path);
    if !path.is_dir() {
        return Err("That folder doesn't exist.".into());
    }
    {
        let mut cfg = state.config.lock_recover();
        cfg.transcripts_path = Some(path.clone());
        config::save(&state.config_dir, &cfg).map_err(|e| e.to_string())?;
    }
    *state.transcripts_watcher.lock_recover() = None;
    begin_transcripts(&app, &path);
    Ok(())
}

/// "Stop syncing": halts the watcher; converted files and state stay, so re-enabling reuses them.
#[tauri::command]
fn stop_transcripts(state: State<Arc<AppState>>) -> Result<(), String> {
    *state.transcripts_watcher.lock_recover() = None;
    let mut cfg = state.config.lock_recover();
    cfg.transcripts_path = None;
    config::save(&state.config_dir, &cfg).map_err(|e| e.to_string())
}

#[tauri::command]
fn rescan_transcripts(app: AppHandle) {
    std::thread::spawn(move || scan_transcripts(&app));
}

#[tauri::command]
fn get_transcript_categories(state: State<Arc<AppState>>) -> Vec<String> {
    let mut cats = load_rules(&state).categories;
    cats.sort_by_key(|c| c.to_lowercase());
    cats
}

/// Manual correction for one or many transcripts. Always applied locally (and remembered for
/// the series); the audit event is queued and flushed when the shared drive is reachable.
#[tauri::command]
fn set_transcript_category(app: AppHandle, state: State<Arc<AppState>>, vtts: Vec<String>, category: String) -> Result<(), String> {
    let rules = load_rules(&state);
    if !rules.categories.contains(&category) {
        return Err(format!("Unknown category: {category}"));
    }
    let _guard = state.transcripts_scan.lock_recover();
    let changes = transcripts::set_category(&state.transcripts_dir, &vtts, &category).map_err(|e| e.to_string())?;
    audit::bump(&state.transcripts_dir, "reviewed", changes.iter().filter(|c| c.from != category).count());
    if let Some(a) = audit_for(&app, rules.version) {
        let events: Vec<_> = changes
            .iter()
            .filter(|c| c.from != category)
            .map(|c| a.event("manual_change", &c.entry, Some(&c.from), Some(&category), Some(&c.auto_source)))
            .collect();
        let wrote = a.queue(&events).and_then(|_| a.flush()).map(|n| n > 0).unwrap_or_else(|e| {
            tracing::warn!("audit flush failed (queued, will retry): {e:#}");
            false
        });
        let _ = a.heartbeat(wrote);
    }
    Ok(())
}

#[tauri::command]
fn get_audit_status(app: AppHandle) -> audit::Status {
    let rules_version = load_rules(&app.state::<Arc<AppState>>()).version;
    audit_for(&app, rules_version).map(|a| a.status()).unwrap_or_else(audit::disabled_status)
}

#[tauri::command]
fn set_transcripts_hidden(state: State<Arc<AppState>>, vtts: Vec<String>, hidden: bool) -> Result<(), String> {
    let _guard = state.transcripts_scan.lock_recover();
    transcripts::set_hidden(&state.transcripts_dir, &vtts, hidden).map_err(|e| e.to_string())?;
    if hidden {
        audit::bump(&state.transcripts_dir, "hidden", vtts.len());
    }
    Ok(())
}

/// "Add to Second Brain": writes a raw-note stub per transcript and hides it. Returns (written, skipped).
#[tauri::command]
fn add_transcripts_to_raw(state: State<Arc<AppState>>, vtts: Vec<String>) -> Result<(usize, usize), String> {
    let raw = state.config.lock_recover().raw_path.clone().ok_or("Choose your raw folder in Settings first.")?;
    let _guard = state.transcripts_scan.lock_recover();
    let r = transcripts::add_to_raw(&state.transcripts_dir, &raw, &vtts).map_err(|e| format!("{e:#}"))?;
    audit::bump(&state.transcripts_dir, "added_to_raw", r.0);
    Ok(r)
}

/// Transcripts an enabled VoC rule has flagged, for the "ready for VoC" button.
#[tauri::command]
fn get_voc_ready(state: State<Arc<AppState>>) -> Vec<String> {
    let rules = state.config.lock_recover().auto_rules.clone();
    transcripts::voc_ready(&state.transcripts_dir, &rules)
}

/// The one-time "add future transcripts automatically?" offer was answered.
#[tauri::command]
fn dismiss_raw_stub_offer(state: State<Arc<AppState>>) -> Result<(), String> {
    let mut cfg = state.config.lock_recover();
    cfg.raw_stub_offer_dismissed = true;
    config::save(&state.config_dir, &cfg).map_err(|e| e.to_string())
}

/// Called after the VoC deep link opens; badge only.
/// Recorded once the user confirms the automatic-VoC consent screen.
#[tauri::command]
fn set_voc_consent(state: State<Arc<AppState>>, on: bool) -> Result<(), String> {
    let mut cfg = state.config.lock_recover();
    cfg.voc_consent = on;
    config::save(&state.config_dir, &cfg).map_err(|e| e.to_string())
}

#[tauri::command]
fn mark_transcripts_voc(state: State<Arc<AppState>>, vtts: Vec<String>) -> Result<(), String> {
    let _guard = state.transcripts_scan.lock_recover();
    transcripts::mark_voc(&state.transcripts_dir, &vtts).map_err(|e| e.to_string())?;
    audit::bump(&state.transcripts_dir, "voc_handoff", vtts.len());
    Ok(())
}

#[tauri::command]
fn set_transcripts_voc_skip(state: State<Arc<AppState>>, vtts: Vec<String>, skip: bool) -> Result<(), String> {
    let _guard = state.transcripts_scan.lock_recover();
    transcripts::set_voc_skip(&state.transcripts_dir, &vtts, skip).map_err(|e| e.to_string())
}

#[tauri::command]
fn undo_move_transcripts(state: State<Arc<AppState>>, vtts: Vec<String>) -> Result<transcripts::MoveReport, String> {
    let _guard = state.transcripts_scan.lock_recover();
    transcripts::undo_move(&state.transcripts_dir, &vtts).map_err(|e| format!("{e:#}"))
}

#[tauri::command]
fn move_transcripts(state: State<Arc<AppState>>, vtts: Vec<String>, dest: String) -> Result<transcripts::MoveReport, String> {
    let _guard = state.transcripts_scan.lock_recover();
    let r = transcripts::move_selected(&state.transcripts_dir, &vtts, std::path::Path::new(&dest)).map_err(|e| format!("{e:#}"))?;
    audit::bump(&state.transcripts_dir, "moved", r.moved);
    Ok(r)
}

/// Saves the whole ordered rule list and applies it once right away.
#[tauri::command]
fn set_auto_rules(app: AppHandle, state: State<Arc<AppState>>, rules: Vec<config::AutoRule>) -> Result<(), String> {
    let no_raw = state.config.lock_recover().raw_path.is_none();
    if let Some(bad) = rules.iter().find(|r| {
        r.actions.is_empty()
            || !r.actions.iter().all(|a| ["move", "log-it", "voc", "hide", "todo"].contains(&a.as_str()))
            || (r.has("move") && r.dest.is_none())
            || (r.has("log-it") && r.enabled && no_raw)
            || (r.scope == "series" && r.series.is_empty() && r.mode != "exclude")
    }) {
        return Err(format!("Rule {} is incomplete (pick at least one action; a move rule needs a folder; \"Add to Second Brain\" needs your raw folder set in Settings; a series rule needs a series).", bad.id));
    }
    {
        let mut cfg = state.config.lock_recover();
        cfg.auto_rules = rules;
        config::save(&state.config_dir, &cfg).map_err(|e| e.to_string())?;
    }
    std::thread::spawn(move || {
        let state = app.state::<Arc<AppState>>();
        let _guard = state.transcripts_scan.lock_recover();
        run_auto_move(&state);
        sync_raw_stubs(&state);
        let _ = app.emit("transcripts-updated", ());
    });
    Ok(())
}

#[tauri::command]
fn get_transcript_series(state: State<Arc<AppState>>) -> Vec<transcripts::SeriesInfo> {
    transcripts::series_list(&state.transcripts_dir)
}

#[tauri::command]
fn preview_auto_rule(state: State<Arc<AppState>>, rules: Vec<config::AutoRule>, idx: usize) -> Vec<(String, usize)> {
    transcripts::auto_move_preview(&state.transcripts_dir, &rules, idx)
}

#[tauri::command]
fn get_autostart(app: AppHandle) -> bool {
    use tauri_plugin_autostart::ManagerExt;
    app.autolaunch().is_enabled().unwrap_or(false)
}

/// Notification permission as the OS reports it (Settings shows it live).
#[tauri::command]
fn notify_status(app: AppHandle) -> os_notify::NotifyStatus {
    os_notify::status(&app)
}

/// Asks the OS for notification permission; first use shows the system prompt.
#[tauri::command]
fn notify_request(app: AppHandle) -> Result<os_notify::NotifyStatus, String> {
    os_notify::request(&app)
}

/// Sends one real banner and returns the OS result, so a silent failure becomes visible.
#[tauri::command]
fn notify_test(app: AppHandle) -> Result<(), String> {
    if os_notify::status(&app).state == "not_asked" {
        os_notify::request(&app)?;
    }
    // Delayed so the user can leave the Hub: the OS hides banners for the frontmost app.
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(5));
        match os_notify::send(&app, "Second Brain Hub", "Notifications are working.") {
            Ok(()) => tracing::info!("test notification handed to the OS"),
            Err(e) => tracing::warn!("test notification failed: {e}"),
        }
    });
    Ok(())
}

#[tauri::command]
fn notify_take_target() -> Option<&'static str> {
    dispatch::take_target()
}

#[tauri::command]
fn notify_prefs_get() -> dispatch::Prefs {
    dispatch::prefs()
}

#[tauri::command]
fn notify_prefs_set(prefs: dispatch::Prefs) {
    dispatch::set_prefs(prefs);
}

/// Minutes east of UTC from the window, so quiet hours follow the user's clock.
#[tauri::command]
fn notify_set_tz(minutes: i32) {
    dispatch::set_tz_offset(minutes);
}

/// Background checks that have no file watcher: cleanup age (hourly), plugin drift (hourly), a Doctor run
/// (daily, skipped when one ran in the last day) and the Hub update (6-hourly).
fn spawn_notification_ticks(app: AppHandle) {
    let a = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(3600));
        check_plugin_drift(&a);
        let stamp = a.state::<Arc<AppState>>().config.lock_recover().raw_path.as_deref().and_then(|r| r.parent()).map(|p| p.join("logs/wiki-cleanup-last-run.txt"));
        if let Some(age) = stamp.and_then(|s| cleanup_age_days(&s, chrono_today_days())) {
            dispatch::submit(dispatch::Category::Cleanup, dispatch::Obs::Age(age));
        }
    });
    let a = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(90));
        let fresh = std::fs::metadata(a.state::<Arc<AppState>>().transcripts_dir.join(audit::DOCTOR_STATUS))
            .and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|e| e.as_secs() < 86400);
        if !fresh && dispatch::prefs().enabled(dispatch::Category::Doctor) { doctor_check(&a); }
        std::thread::sleep(std::time::Duration::from_secs(86400 - 90));
    });
    std::thread::spawn(move || {
        use tauri_plugin_updater::UpdaterExt;
        std::thread::sleep(std::time::Duration::from_secs(60));
        loop {
            let version = app.updater().ok().and_then(|u| tauri::async_runtime::block_on(u.check()).ok().flatten()).map(|u| u.version);
            dispatch::submit(dispatch::Category::Update, dispatch::Obs::Set(version.into_iter().collect()));
            std::thread::sleep(std::time::Duration::from_secs(6 * 3600));
        }
    });
}

/// Start at login so the transcripts watcher keeps running. Off unless the user turns it on.
#[tauri::command]
fn set_autostart(app: AppHandle, on: bool) -> Result<(), String> {
    use tauri_plugin_autostart::ManagerExt;
    let l = app.autolaunch();
    (if on { l.enable() } else { l.disable() }).map_err(|e| e.to_string())?;
    sync_tray(&app, on).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_move_error(state: State<Arc<AppState>>) -> Option<String> {
    state.move_error.lock_recover().clone()
}

#[tauri::command]
fn get_transcripts(state: State<Arc<AppState>>) -> Vec<transcripts::Row> {
    // try_lock: never make the page wait on a running scan; the next load re-links instead.
    if let Ok(_guard) = state.transcripts_scan.try_lock() {
        transcripts::relocate_missing(&state.transcripts_dir);
    }
    transcripts::rows(&state.transcripts_dir)
}

#[tauri::command]
fn get_raw_count(state: State<Arc<AppState>>) -> Option<usize> {
    *state.raw_count.lock_recover()
}

/// Days since `/wiki-cleanup` last stamped `<vault>/logs/wiki-cleanup-last-run.txt`
/// (first line `YYYY-MM-DD`). `None` = no raw folder configured; `Some(None)` = no readable stamp.
#[tauri::command]
fn get_cleanup_age(state: State<Arc<AppState>>) -> Option<Option<i64>> {
    let raw = state.config.lock_recover().raw_path.clone()?;
    let stamp = raw.parent()?.join("logs/wiki-cleanup-last-run.txt");
    Some(cleanup_age_days(&stamp, chrono_today_days()))
}

fn chrono_today_days() -> i64 {
    (std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) / 86400) as i64
}

/// Days from civil date (Howard Hinnant's algorithm), 1970-01-01 = 0.
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    era * 146097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719468
}

/// Wiki-cleanup freshness for Doctor: green under 28 days, yellow at 28+ or when no run is recorded.
const CLEANUP_DUE_DAYS: i64 = dispatch::CLEANUP_DUE_DAYS;
fn cleanup_check(age: Option<i64>) -> (doctor::Check, Option<doctor::Finding>) {
    let due = age.is_none_or(|d| d >= CLEANUP_DUE_DAYS);
    let label = match age { Some(d) if !due => format!("Wiki cleanup: last run {d} days ago"), _ => "Wiki cleanup".into() };
    let check = doctor::Check { group: "Maintenance".into(), label, state: if due { "y" } else { "g" } };
    let finding = due.then(|| doctor::Finding {
        id: "cleanup".into(), group: "Maintenance".into(), severity: "yellow",
        title: "Wiki cleanup is overdue".into(),
        detail: match age { Some(d) => format!("Last run {d} days ago. A monthly run keeps your wikis accurate."), None => "No /wiki-cleanup run is recorded yet. A monthly run keeps your wikis accurate.".into() },
        steps: vec!["Run /wiki-cleanup in Claude.".into()],
        actions: vec![doctor::Action { kind: "claude", label: "Open in Claude".into(), arg: "/wiki-cleanup".into() }],
    });
    (check, finding)
}

fn cleanup_age_days(stamp: &std::path::Path, today: i64) -> Option<i64> {
    let text = std::fs::read_to_string(stamp).ok()?;
    let mut it = text.trim().get(..10)?.split('-').map(|n| n.parse::<i64>().ok());
    let (y, m, d) = (it.next()??, it.next()??, it.next()??);
    Some(today - days_from_civil(y, m, d))
}

#[tauri::command]
fn get_inbox_count(state: State<Arc<AppState>>) -> Option<usize> {
    *state.inbox_count.lock_recover()
}

#[tauri::command]
fn get_shared_raw_count(state: State<Arc<AppState>>) -> Option<usize> {
    *state.shared_raw_count.lock_recover()
}

/// Probes OneDrive on a worker thread (it shells out and can take a few seconds), pushes the result
/// to the UI and flags the tray tooltip. Used by the poll loop and the manual Refresh button.
fn onedrive_check(app: &AppHandle) -> onedrive::Status {
    let (vault, inbox) = {
        let cfg = app.state::<Arc<AppState>>().config.lock_recover().clone();
        (cfg.vault_path, cfg.inbox_path)
    };
    let status = onedrive::probe(vault.as_deref(), inbox.as_deref());
    let alert = status.worst == "red";
    if TRAY_ALERT.swap(alert, std::sync::atomic::Ordering::SeqCst) != alert {
        refresh_tray(app);
    }
    let _ = app.emit("onedrive-status", &status);
    dispatch::submit(dispatch::Category::Onedrive, dispatch::Obs::Set(if status.worst == "red" { vec!["red".into()] } else { vec![] }));
    status
}

/// Doctor page: the vault script's findings plus Hub-native probes (OneDrive, vault path, search index, Todos).
fn doctor_check(app: &AppHandle) -> doctor::Report {
    use doctor::{Check, Finding};
    let state = app.state::<Arc<AppState>>();
    let (vault, inbox, root) = {
        let cfg = state.config.lock_recover().clone();
        (cfg.vault_path, cfg.inbox_path, cfg.shared_raw_path.as_deref().and_then(|p| p.parent()).map(|p| p.to_path_buf()))
    };
    let script = root.as_ref().map(|r| r.join("skills-repo/scripts/doctor-scan.py"));
    let outcome = match (&root, &script) {
        (Some(r), Some(s)) if s.is_file() => match todos_setup::any_python3() {
            Some(py) => doctor::run_script(&py, s, r),
            None => doctor::Outcome::NoPython,
        },
        _ => doctor::Outcome::NoScript,
    };
    let mut native = vec![];
    let mut checks = vec![];
    let mark = |ok: bool, label: &str, sev: &'static str, id: &str, title: &str, detail: &str, steps: &[&str]| -> (Check, Option<Finding>) {
        let check = Check { group: "Hub".into(), label: label.into(), state: if ok { "g" } else if sev == "red" { "r" } else { "y" } };
        (check, (!ok).then(|| Finding { id: id.into(), group: "Hub".into(), severity: sev, title: title.into(), detail: detail.into(), steps: steps.iter().map(|s| s.to_string()).collect(), actions: vec![] }))
    };
    let (c, f) = mark(vault.as_deref().is_some_and(|v| v.is_dir()), "Vault path reachable", "red", "vault_path", "The Hub can't reach your vault folder",
        "The vault path in Settings does not exist on this computer.", &["Choose the vault folder again.", "If it is missing, check OneDrive is syncing."]); checks.push(c);
    native.extend(f.map(|mut x| { x.actions = vec![doctor::Action { kind: "page", label: "Open Settings".into(), arg: "onboarding".into() }]; x }));
    let od = onedrive::probe(vault.as_deref(), inbox.as_deref());
    checks.push(Check { group: "Hub".into(), label: "OneDrive healthy".into(), state: match od.worst { "ok" => "g", "red" => "r", _ => "y" } });
    for i in od.issues.iter().filter(|i| i.severity != "info") {
        native.push(Finding { id: format!("onedrive:{}", i.code), group: "Hub".into(), severity: i.severity, title: i.title.clone(), detail: i.detail.clone(), steps: i.steps.clone(), actions: vec![doctor::Action { kind: "page", label: "Open OneDrive page".into(), arg: "onedrive".into() }] });
    }
    let (c, f) = mark(!matches!(*state.status.lock_recover(), IndexStatus::Error), "Search index OK", "yellow", "index_error", "The search index failed to build",
        "The last rebuild hit an error, so search results may be stale.", &["Press Rebuild index.", "If it fails again, use Copy details and send them to the Second Brain owner."]); checks.push(c);
    native.extend(f.map(|mut x| { x.actions = vec![doctor::Action { kind: "reindex", label: "Rebuild index".into(), arg: String::new() }]; x }));
    // Todos are optional, so a missing setup is info (never turns the page yellow).
    if let Ok(dir) = app.path().app_data_dir() {
        let db = todos::resolve_db(&dir);
        // Same rule as the Todos page: on the shared aiwork file the skill and MCP connector are already set up outside the Hub.
        let ok = todos::is_shared_db(&db) || todos_setup::check(&dir, &db).ok;
        checks.push(Check { group: "Hub".into(), label: "Todos connected to Claude".into(), state: if ok { "g" } else { "y" } });
        if !ok { native.push(Finding { id: "todos".into(), group: "Hub".into(), severity: "info", title: "Todos are not connected to Claude".into(),
            detail: "The Todos list works, but Claude can't read or add to it yet.".into(), steps: vec!["Press Set up Todos.".into()],
            actions: vec![doctor::Action { kind: "todos_setup", label: "Set up Todos".into(), arg: String::new() }, doctor::Action { kind: "page", label: "Open Todos".into(), arg: "todos".into() }] }); }
    }
    let ns = os_notify::status(app);
    checks.push(Check { group: "Hub".into(), label: "Notifications can reach you".into(), state: if ns.state == "denied" { "y" } else { "g" } });
    if ns.state == "denied" { native.push(Finding { id: "notifications".into(), group: "Hub".into(), severity: "yellow", title: "Hub notifications are turned off".into(),
        detail: "The system is blocking banners from the Hub, so reminders and alerts only show inside the app.".into(),
        steps: vec!["Open system notification settings and allow Second Brain Hub.".into()],
        actions: vec![doctor::Action { kind: "page", label: "Open Settings".into(), arg: "settings:notifications".into() }] }); }
    // Only users with a raw folder have a cleanup stamp location (same rule as get_cleanup_age).
    let cleanup_stamp = state.config.lock_recover().raw_path.as_deref().and_then(|r| r.parent()).map(|p| p.join("logs/wiki-cleanup-last-run.txt"));
    if let Some(stamp) = cleanup_stamp {
        let (c, f) = cleanup_check(cleanup_age_days(&stamp, chrono_today_days()));
        checks.push(c);
        native.extend(f);
    }
    let report = doctor::evaluate(outcome, native, checks, od.checked_at);
    let mut codes: Vec<&str> = report.findings.iter().filter(|f| f.severity != "info").map(|f| f.id.split(':').next().unwrap_or("")).collect();
    codes.sort_unstable();
    codes.dedup();
    // OneDrive, cleanup and notifications have their own channel or are not worth a banner.
    dispatch::submit(dispatch::Category::Doctor, dispatch::Obs::Set(codes.iter().filter(|c| !matches!(**c, "onedrive" | "cleanup" | "notifications")).map(|c| c.to_string()).collect()));
    let _ = std::fs::write(state.transcripts_dir.join(audit::DOCTOR_STATUS), serde_json::json!({ "worst": report.worst, "codes": codes }).to_string());
    sync_usage(app);
    report
}

#[tauri::command]
fn get_doctor_share() -> bool {
    !audit::doctor_share_off()
}

#[tauri::command]
fn set_doctor_share(on: bool) -> Result<(), String> {
    audit::set_doctor_share(on).map_err(|e| format!("{e:#}"))
}

#[tauri::command]
async fn run_doctor(app: AppHandle) -> Result<doctor::Report, String> {
    tauri::async_runtime::spawn_blocking(move || doctor_check(&app)).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn refresh_onedrive_status(app: AppHandle) -> Result<onedrive::Status, String> {
    tauri::async_runtime::spawn_blocking(move || onedrive_check(&app)).await.map_err(|e| e.to_string())
}

fn stub_target(state: &AppState) -> Result<(PathBuf, String), String> {
    let root = state.config.lock_recover().vault_path.clone().ok_or("No vault is set up.")?;
    Ok((root, stubs::hostname().ok_or("Couldn't read this Mac's name.")?))
}

#[tauri::command]
async fn scan_stuck_copies(state: State<'_, Arc<AppState>>) -> Result<Vec<stubs::Stub>, String> {
    let (root, host) = stub_target(&state)?;
    tauri::async_runtime::spawn_blocking(move || stubs::scan(&root, &host)).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn clean_stuck_copies(state: State<'_, Arc<AppState>>) -> Result<usize, String> {
    let (root, host) = stub_target(&state)?;
    tauri::async_runtime::spawn_blocking(move || stubs::clean(&root, &host)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
fn open_onedrive() -> Result<(), String> {
    onedrive::open_app()
}

#[tauri::command]
async fn restart_onedrive() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(onedrive::restart_app).await.map_err(|e| e.to_string())?
}

#[tauri::command]
fn get_plugin_drift(state: State<Arc<AppState>>) -> Vec<plugins::PluginDrift> {
    state.plugin_drift.lock_recover().clone()
}

/// Resolved fresh on every call (same shared-vault-root logic as
/// `check_plugin_drift`) — a ~150-file walk is cheap enough that caching
/// would only risk staleness for no measurable benefit.
#[tauri::command]
fn get_skills(state: State<Arc<AppState>>) -> Vec<skills::SkillInfo> {
    let shared_raw_path = state.config.lock_recover().shared_raw_path.clone();
    let Some(root) = shared_raw_path.as_deref().and_then(|p| p.parent()) else {
        return vec![];
    };
    skills::list_skills(root)
}

/// Packs (one per plugin) with on/off state; None means the catalog is unreadable and the
/// page falls back to the flat skill list with no switches.
#[tauri::command]
fn get_packs(state: State<Arc<AppState>>) -> Option<Vec<packs::PackInfo>> {
    let shared_raw_path = state.config.lock_recover().shared_raw_path.clone();
    let root = shared_raw_path.as_deref().and_then(|p| p.parent())?;
    packs::list_packs(root, &config::dirs_home()?)
}

/// Turn a pack on or off (see `packs::set_enabled` for the rules). Returns the refreshed pack list.
#[tauri::command]
async fn set_pack_enabled(state: State<'_, Arc<AppState>>, plugin: String, enable: bool) -> Result<Vec<packs::PackInfo>, String> {
    let shared_raw_path = state.config.lock_recover().shared_raw_path.clone();
    let root = shared_raw_path.as_deref().and_then(|p| p.parent()).ok_or("No shared vault is set up.")?.to_path_buf();
    let home = config::dirs_home().ok_or("Couldn't find your home folder.")?;
    let claude = todos_setup::claude_bin();
    tauri::async_runtime::spawn_blocking(move || packs::set_enabled(&root, &home, &claude, &plugin, enable))
        .await
        .map_err(|e| e.to_string())?
}

/// Install a pack that is not installed yet (see `packs::install`). Returns the refreshed pack list.
#[tauri::command]
async fn install_pack(state: State<'_, Arc<AppState>>, plugin: String) -> Result<Vec<packs::PackInfo>, String> {
    let shared_raw_path = state.config.lock_recover().shared_raw_path.clone();
    let root = shared_raw_path.as_deref().and_then(|p| p.parent()).ok_or("No shared vault is set up.")?.to_path_buf();
    let home = config::dirs_home().ok_or("Couldn't find your home folder.")?;
    let claude = todos_setup::claude_bin();
    tauri::async_runtime::spawn_blocking(move || packs::install(&root, &home, &claude, &plugin))
        .await
        .map_err(|e| e.to_string())?
}

/// Stems of a wiki family (the hub plus its children), or None for "all wikis".
fn family_filter(state: &AppState, family: Option<String>) -> Option<std::collections::HashSet<String>> {
    let hub = family.filter(|f| !f.is_empty())?;
    let vault = state.config.lock_recover().vault_path.clone()?;
    let mut set: std::collections::HashSet<String> = graph::families(&vault).remove(&hub).unwrap_or_default().into_iter().collect();
    set.insert(hub);
    Some(set)
}

#[tauri::command]
fn suggest_query(state: State<Arc<AppState>>, query: String) -> Option<String> {
    let guard = state.tantivy.lock_recover();
    let (idx, fields) = guard.as_ref()?;
    search::suggest(idx, fields, &query).ok().flatten()
}

#[tauri::command]
fn get_synonyms() -> Vec<Vec<String>> {
    synonyms::groups()
}

#[tauri::command]
fn search_vault(state: State<Arc<AppState>>, query: String, family: Option<String>) -> Result<Vec<SearchResult>, String> {
    let allowed = family_filter(&state, family);
    let guard = state.tantivy.lock_recover();
    let Some((idx, fields)) = guard.as_ref() else {
        return Ok(vec![]);
    };
    search::search(idx, fields, &query, allowed.as_ref()).map_err(|e| e.to_string())
}

#[tauri::command]
fn recent_wikis(state: State<Arc<AppState>>, since: Option<String>, family: Option<String>, limit: Option<usize>) -> Result<search::RecentWikis, String> {
    let allowed = family_filter(&state, family);
    let guard = state.tantivy.lock_recover();
    let Some((idx, fields)) = guard.as_ref() else {
        return Ok(search::RecentWikis { items: vec![], new_count: 0 });
    };
    search::recent(idx, fields, limit.unwrap_or(5), since.as_deref(), allowed.as_ref()).map_err(|e| e.to_string())
}

#[derive(Serialize)]
struct Family {
    hub: String,
    children: usize,
}

#[tauri::command]
fn get_families(state: State<Arc<AppState>>) -> Vec<Family> {
    let vault = state.config.lock_recover().vault_path.clone();
    vault.map(|v| graph::families(&v).into_iter().map(|(hub, kids)| Family { hub, children: kids.len() }).collect()).unwrap_or_default()
}

#[tauri::command]
fn resolve_wikilink(state: State<Arc<AppState>>, target: String) -> Option<String> {
    let vault = state.config.lock_recover().vault_path.clone()?;
    graph::resolve(&vault, &target)
}

/// Only for files inside the vault, so a same-named file elsewhere never shows vault backlinks.
#[tauri::command]
fn get_backlinks(state: State<Arc<AppState>>, path: String) -> Vec<graph::Backlink> {
    let Some(vault) = state.config.lock_recover().vault_path.clone() else { return vec![] };
    let p = std::path::Path::new(&path);
    match p.file_stem().and_then(|s| s.to_str()) {
        Some(stem) if p.starts_with(&vault) => graph::backlinks(&vault, stem),
        _ => vec![],
    }
}

#[tauri::command]
fn get_vault_graph(state: State<Arc<AppState>>) -> graph::GraphData {
    let vault_path = state.config.lock_recover().vault_path.clone();
    match vault_path {
        Some(p) => graph::build_graph(&p),
        None => graph::GraphData::default(),
    }
}

#[tauri::command]
fn get_pipeline(state: State<Arc<AppState>>) -> Option<pipeline::PipelineData> {
    shared_root(&state).map(|r| pipeline::load(&r))
}

/// Reads ~900 files, so it runs off the UI thread. The page keeps the result until Refresh.
#[tauri::command]
async fn list_subscribers(state: State<'_, Arc<AppState>>) -> Result<subscribers::List, String> {
    let Some(root) = shared_root(&state) else { return Ok(Default::default()) };
    tauri::async_runtime::spawn_blocking(move || subscribers::list(&root.join("subscribers"))).await.map_err(|e| e.to_string())
}

#[tauri::command]
fn subscriber_record(state: State<Arc<AppState>>, id: String) -> Result<render::RenderedDoc, String> {
    let root = shared_root(&state).ok_or("shared vault not set")?;
    subscribers::record(&root.join("subscribers"), &id).map_err(|e| e.to_string())
}

/// Todos run on short blocking SQLite calls. The file is `todos::resolve_db` (aiwork's on Zac's machine, else app data).
fn todos_conn(app: &tauri::AppHandle) -> Result<rusqlite::Connection, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    todos::open(&todos::resolve_db(&dir)).map_err(|e| format!("{e:#}"))
}

#[tauri::command]
async fn todos_setup_check(app: tauri::AppHandle) -> Result<todos_setup::Check, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let db = todos::resolve_db(&dir);
    tauri::async_runtime::spawn_blocking(move || todos_setup::check(&dir, &db)).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn todos_setup_run(app: tauri::AppHandle, replace: Option<bool>) -> Result<String, String> {
    use tauri::path::BaseDirectory;
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let db = todos::resolve_db(&dir);
    let mut bundled = app.path().resolve("aiwork", BaseDirectory::Resource).map_err(|e| e.to_string())?;
    if !bundled.join("mcp_server.py").exists() { bundled = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("aiwork"); } // dev runs
    tauri::async_runtime::spawn_blocking(move || todos_setup::install(&dir, &bundled, &db, replace.unwrap_or(false))).await.map_err(|e| e.to_string())?
}

/// Fires due reminders as OS notifications. Skipped on the shared aiwork file, where Telegram delivers them,
/// and when no todos file exists yet, so users who never open Todos don't get a database created.
fn spawn_todo_reminders(app: tauri::AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(30));
        let Ok(dir) = app.path().app_data_dir() else { continue };
        let path = todos::resolve_db(&dir);
        if todos::is_shared_db(&path) || !path.exists() { continue }
        let Ok(conn) = todos::open(&path) else { continue };
        let Ok(due) = todos::due(&conn) else { continue };
        for t in due {
            let body = t.remind_msg.clone().filter(|m| !m.is_empty()).unwrap_or_else(|| t.title.clone());
            // Mark first: a missed notification is better than one repeating every 30 seconds.
            if todos::mark_sent(&conn, &t.id).is_ok() {
                dispatch::submit(dispatch::Category::Todo, dispatch::Obs::Reminder { title: format!("Todo {}: {}", t.id, t.title), body });
                let _ = app.emit("todos-updated", ());
            }
        }
    });
}

#[derive(Serialize)]
struct TodosInfo { path: String, shared: bool }

#[tauri::command]
fn todos_info(app: tauri::AppHandle) -> Result<TodosInfo, String> {
    let p = todos::resolve_db(&app.path().app_data_dir().map_err(|e| e.to_string())?);
    Ok(TodosInfo { shared: todos::is_shared_db(&p), path: p.display().to_string() })
}

#[tauri::command]
fn todos_list(app: tauri::AppHandle) -> Result<Vec<todos::Task>, String> {
    todos::list(&todos_conn(&app)?).map_err(|e| format!("{e:#}"))
}

#[tauri::command]
fn todos_create(app: tauri::AppHandle, title: String, note: Option<String>, status: Option<String>, remind_at: Option<String>, remind_msg: Option<String>) -> Result<todos::Task, String> {
    todos::create(&mut todos_conn(&app)?, &title, note.as_deref(), status.as_deref().unwrap_or("open"), remind_at.as_deref(), remind_msg.as_deref()).map_err(|e| format!("{e:#}"))
}

#[tauri::command]
fn todos_update(app: tauri::AppHandle, id: String, patch: todos::Patch) -> Result<todos::Task, String> {
    todos::update(&mut todos_conn(&app)?, &id, &patch).map_err(|e| format!("{e:#}"))
}

#[tauri::command]
fn todos_reorder(app: tauri::AppHandle, id: String, status: String, ids: Vec<String>) -> Result<(), String> {
    todos::reorder(&mut todos_conn(&app)?, &id, &status, &ids).map_err(|e| format!("{e:#}"))
}

#[tauri::command]
fn todos_delete(app: tauri::AppHandle, id: String) -> Result<bool, String> {
    todos::delete(&mut todos_conn(&app)?, &id).map_err(|e| format!("{e:#}"))
}

/// Manual header Refresh on Market Intel only. False: not the owner's machine, so nothing ran.
#[tauri::command]
async fn recheck_pipeline(state: State<'_, Arc<AppState>>) -> Result<bool, String> {
    let (Some(root), Some(home)) = (shared_root(&state), std::env::var_os("HOME")) else { return Ok(false) };
    let c4 = PathBuf::from(home).join("Projects/crawl4ai");
    tauri::async_runtime::spawn_blocking(move || pipeline::recheck(&root, &c4, std::time::Duration::from_secs(120)))
        .await
        .map_err(|e| e.to_string())?
}

/// Display name from this user's Second Brain roster profile (inbox/_roster/<slug>.md); None means Claim stays disabled.
#[tauri::command]
fn get_claim_name() -> Option<String> {
    let inbox = config::autodetect_inbox()?;
    let roster = inbox.parent()?.join("_roster").join(format!("{}.md", inbox.file_name()?.to_str()?));
    let text = std::fs::read_to_string(roster).ok()?;
    text.lines().find_map(|l| l.strip_prefix("name:")).map(|n| n.trim().trim_matches('"').to_string()).filter(|n| !n.is_empty())
}

#[tauri::command]
fn set_voc_marker(state: State<Arc<AppState>>, key: String, kind: String, value: String, source: Option<String>) -> Result<(), String> {
    let root = shared_root(&state).ok_or("shared vault not set")?;
    pipeline::set_marker(&root, &key, &kind, &value, source.as_deref().unwrap_or("deals"))
}

#[tauri::command]
fn get_link_health(state: State<Arc<AppState>>) -> graph::LinkHealth {
    let vault_path = state.config.lock_recover().vault_path.clone();
    vault_path.map(|p| graph::link_health(&p)).unwrap_or_default()
}

#[tauri::command]
fn log_dir_path(state: State<Arc<AppState>>) -> String {
    state.log_dir.to_string_lossy().to_string()
}

#[tauri::command]
fn get_index_status(state: State<Arc<AppState>>) -> IndexStatus {
    *state.status.lock_recover()
}

#[tauri::command]
fn render_markdown(path: String) -> Result<render::RenderedDoc, String> {
    render::render_file(std::path::Path::new(&path)).map_err(|e| e.to_string())
}

// Any local markdown file may be edited (user decision); the Edit button is only
// offered when the file is writable. `render::*_for_edit` enforce the .md extension.
#[tauri::command]
fn can_edit_markdown(path: String) -> bool {
    std::fs::metadata(&path).map(|m| m.is_file() && !m.permissions().readonly()).unwrap_or(false)
}

#[tauri::command]
fn read_for_edit(path: String) -> Result<render::EditDoc, String> {
    render::read_for_edit(std::path::Path::new(&path)).map_err(|e| e.to_string())
}

#[tauri::command]
fn write_for_edit(path: String, header: String, body: String) -> Result<(), String> {
    render::write_for_edit(std::path::Path::new(&path), &header, &body).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_launch_file_path()-> Option<String> {
    PENDING_OPEN_PATH.lock_recover().take()
}

// `None` means "can't tell" (only macOS has a real Launch Services query;
// Windows blocks programmatic default-app changes entirely since Windows 8,
// so there's no equivalent to check) — the frontend uses that to decide
// whether to show the one-click Mac UI or the guided-Settings-link Windows UI.
#[tauri::command]
fn is_default_md_handler() -> Option<bool> {
    #[cfg(target_os = "macos")]
    {
        Some(default_handler::is_default())
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

#[tauri::command]
fn set_default_md_handler() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        default_handler::set_as_default()
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("Not supported on this platform — use the Settings link instead.".into())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Must be registered first (plugin's own requirement) — handles the
        // Windows/Linux "already running" case: a second launch's argv is
        // forwarded here instead of spawning a second process. macOS routes
        // both cold-start and already-running file-opens through
        // RunEvent::Opened instead, so this is largely a no-op safety net there.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if let Some(path) = argv.get(1) {
                if std::path::Path::new(path).is_file() {
                    handle_open_file(app, path.clone());
                }
            }
            show_main(app);
        }))
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--hidden"])))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .on_window_event(|w, e| {
            use tauri_plugin_autostart::ManagerExt;
            if let tauri::WindowEvent::Focused(true) = e {
                if w.label() == "main" { dispatch::clear_unseen(); }
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = e {
                if w.label() == "main" && w.app_handle().autolaunch().is_enabled().unwrap_or(false) {
                    api.prevent_close();
                    let _ = w.hide();
                }
            }
        })
        .setup(|app| {
            let handle = app.handle();
            dispatch::init(handle);
            spawn_todo_reminders(handle.clone());
            spawn_notification_ticks(handle.clone());
            if let Some(home) = config::dirs_home() {
                let _ = audit::write_hub_info(&home, &handle.package_info().version.to_string()); // best effort: the usage hook just omits the field
            }
            {
                use tauri_plugin_autostart::ManagerExt;
                // The window starts hidden (tauri.conf.json); only a login launch (`--hidden`) keeps it that way.
                if !std::env::args().any(|a| a == "--hidden") {
                    show_main(handle);
                }
                let _ = sync_tray(handle, handle.autolaunch().is_enabled().unwrap_or(false));
            }
            let config_dir = handle.path().app_config_dir()?;
            let data_dir = handle.path().app_data_dir()?;
            let log_dir = handle.path().app_log_dir()?.join("logs");

            let log_guard = logging::init(&log_dir);

            let config = config::load(&config_dir);
            let index_dir = data_dir.join("index");
            // The AI chat (v2) was removed in v3 but left ~430 MB of downloaded models behind; nothing reads this folder.
            let _ = std::fs::remove_dir_all(data_dir.join("models"));

            let state = Arc::new(AppState {
                index_dir,
                config_dir,
                log_dir,
                tantivy: Mutex::new(None),
                config: Mutex::new(config.clone()),
                watcher: Mutex::new(None),
                raw_watcher: Mutex::new(None),
                inbox_watcher: Mutex::new(None),
                shared_raw_watcher: Mutex::new(None),
                transcripts_watcher: Mutex::new(None),
                transcripts_dir: data_dir.join("transcripts"),
                transcripts_scan: Mutex::new(()),
                move_error: Mutex::new(None),
                status: Mutex::new(IndexStatus::Idle { count: 0 }),
                raw_count: Mutex::new(None),
                inbox_count: Mutex::new(None),
                shared_raw_count: Mutex::new(None),
                plugin_drift: Mutex::new(Vec::new()),
                _log_guard: Mutex::new(Some(log_guard)),
            });
            app.manage(state);

            // Windows/Linux hand a double-clicked file to a freshly-launched
            // process as argv[1] (macOS instead uses RunEvent::Opened, below —
            // args() here is just the app binary path on that platform).
            if let Some(path) = std::env::args().nth(1) {
                if std::path::Path::new(&path).is_file() {
                    handle_open_file(handle, path);
                }
            }

            if let Some(vault_path) = config.vault_path {
                let app_handle = handle.clone();
                start_watching(&app_handle, &vault_path);
                reindex(&app_handle);
            }
            if let Some(raw_path) = config.raw_path {
                let app_handle = handle.clone();
                start_watching_raw(&app_handle, &raw_path);
                recount_raw(&app_handle);
            }
            if let Some(inbox_path) = config.inbox_path {
                let app_handle = handle.clone();
                start_watching_inbox(&app_handle, &inbox_path);
                recount_inbox(&app_handle);
            }
            if let Some(shared_raw_path) = config.shared_raw_path {
                let app_handle = handle.clone();
                start_watching_shared_raw(&app_handle, &shared_raw_path);
                recount_shared_raw(&app_handle);
            }
            if let Some(path) = config.transcripts_path {
                begin_transcripts(handle, &path);
            }
            check_plugin_drift(handle);
            let od_app = handle.clone();
            std::thread::spawn(move || loop {
                onedrive_check(&od_app);
                std::thread::sleep(std::time::Duration::from_secs(300));
            });
            let usage_app = handle.clone();
            std::thread::spawn(move || loop {
                sync_usage(&usage_app);
                std::thread::sleep(std::time::Duration::from_secs(3600));
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_config,
            todos_info,
            todos_list,
            todos_create,
            todos_update,
            todos_reorder,
            todos_delete,
            todos_setup_check,
            todos_setup_run,
            autodetect_vault,
            set_vault_path,
            reindex_now,
            search_vault,
            suggest_query,
            get_synonyms,
            recent_wikis,
            get_families,
            resolve_wikilink,
            get_backlinks,
            get_vault_graph,
            log_dir_path,
            get_index_status,
            autodetect_raw,
            autodetect_inbox,
            autodetect_shared_raw,
            set_raw_path,
            set_inbox_path,
            set_shared_raw_path,
            autodetect_transcripts,
            set_transcripts_path,
            stop_transcripts,
            rescan_transcripts,
            get_transcripts,
            set_transcripts_hidden,
            move_transcripts,
            undo_move_transcripts,
            set_auto_rules,
            preview_auto_rule,
            get_move_error,
            get_autostart,
            set_autostart,
            notify_status,
            notify_request,
            notify_test,
            notify_prefs_get,
            notify_take_target,
            notify_prefs_set,
            notify_set_tz,
            add_transcripts_to_raw,
            get_voc_ready,
            dismiss_raw_stub_offer,
            get_transcript_categories,
            set_voc_consent,
            mark_transcripts_voc,
            set_transcripts_voc_skip,
            set_transcript_category,
            get_audit_status,
            audit_count,
            log_search_miss,
            get_raw_count,
            get_cleanup_age,
            get_inbox_count,
            get_shared_raw_count,
            get_plugin_drift,
            refresh_onedrive_status,
            run_doctor, get_doctor_share, set_doctor_share,
            get_transcript_series,
            open_onedrive,
            scan_stuck_copies,
            clean_stuck_copies,
            restart_onedrive,
            refresh_plugin_drift,
            get_skills,
            get_packs,
            set_pack_enabled,
            install_pack,
            render_markdown,
            can_edit_markdown,
            get_link_health,
            get_pipeline, recheck_pipeline, get_claim_name,
            list_subscribers, subscriber_record,
            set_voc_marker,
            read_for_edit,
            write_for_edit,
            get_launch_file_path,
            is_default_md_handler,
            set_default_md_handler,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app_handle, _event| {
            // macOS open-file/open-url event — covers both a cold launch via
            // "Open With" / default-handler double-click, and a later
            // double-click while already running (macOS routes both through
            // the same running-process Apple Event, no second process).
            // `RunEvent::Opened` only exists on macOS/iOS — Windows/Linux rely
            // entirely on argv (`.setup()`'s cold-start check + the
            // single-instance plugin's forwarded argv) instead.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = _event {
                for url in urls {
                    if let Ok(path) = url.to_file_path() {
                        handle_open_file(_app_handle, path.to_string_lossy().to_string());
                    }
                }
            }
        });
}

#[cfg(test)]
mod cleanup_age_tests {
    use super::*;

    #[test]
    fn stamp_age_in_days() {
        let dir = std::env::temp_dir().join("sbh-cleanup-age-test");
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("stamp.txt");
        std::fs::write(&f, "2026-10-04\nwiki-cleanup\n").unwrap();
        let today = days_from_civil(2026, 11, 1);
        assert_eq!(cleanup_age_days(&f, today), Some(28));
        std::fs::write(&f, "garbage").unwrap();
        assert_eq!(cleanup_age_days(&f, today), None);
        assert_eq!(cleanup_age_days(&dir.join("missing"), today), None);
        assert!(cleanup_check(Some(27)).1.is_none());
        assert_eq!(cleanup_check(Some(28)).1.unwrap().severity, "yellow");
        assert!(cleanup_check(None).1.unwrap().detail.contains("No /wiki-cleanup run"));
    }
}

#[cfg(test)]
mod lock_tests {
    use super::*;

    #[test]
    fn lock_recover_survives_a_poisoned_mutex() {
        let m = Arc::new(Mutex::new(1));
        let m2 = Arc::clone(&m);
        let _ = std::thread::spawn(move || {
            let _g = m2.lock().unwrap();
            panic!("poison it");
        })
        .join();
        assert!(m.lock().is_err(), "mutex should be poisoned");
        assert_eq!(*m.lock_recover(), 1);
    }
}
