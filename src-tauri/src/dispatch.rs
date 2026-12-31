//! One dispatcher for every OS notification, so all of them obey the same rules: edge not level, silent baseline
//! on first sight, re-nudge only for staleness, coalescing, quiet hours, focus suppression and the switches.
//! The decision core (`decide`, `combine`, `delivery`, `in_quiet`) is pure and unit-tested; `submit` and the
//! flush thread are the thin runtime around it. State holds counts and codes only, never names.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Manager};

pub const CLEANUP_DUE_DAYS: i64 = 28;
pub const RAW_BACKLOG: i64 = 10;
const RENUDGE_SECS: i64 = 7 * 86400;
/// Notices that arrive within this window are merged into one banner.
const COALESCE_SECS: i64 = 5;

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Category { Onedrive, Update, Doctor, Todo, Inbox, Plugins, Cleanup, Raw }

impl Category {
    pub fn key(self) -> &'static str {
        match self {
            Category::Onedrive => "onedrive", Category::Update => "update", Category::Doctor => "doctor", Category::Todo => "todo",
            Category::Inbox => "inbox", Category::Plugins => "plugins", Category::Cleanup => "cleanup", Category::Raw => "raw",
        }
    }
    // The Hub page a banner points at (Home is the fallback for merged banners): see `target`.
    /// Name shown in the tray menu.
    pub fn label(self) -> &'static str {
        match self {
            Category::Onedrive => "OneDrive", Category::Update => "App update", Category::Doctor => "Setup check", Category::Todo => "Todo reminder",
            Category::Inbox => "Inbox", Category::Plugins => "Plugin updates", Category::Cleanup => "Cleanup due", Category::Raw => "Raw notes backlog",
        }
    }
    /// The Hub page a banner or tray row points at (Home is the fallback for merged banners).
    pub fn target(self) -> &'static str {
        match self {
            Category::Onedrive => "onedrive", Category::Doctor | Category::Plugins | Category::Cleanup => "doctor",
            Category::Todo => "todos", Category::Update | Category::Inbox | Category::Raw => "home",
        }
    }
    fn default_on(self) -> bool { self != Category::Raw }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct Quiet { pub start: u8, pub end: u8 }

#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
pub struct Prefs {
    pub master: bool,
    pub categories: BTreeMap<String, bool>,
    pub quiet: Option<Quiet>,
}

impl Default for Prefs {
    fn default() -> Self { Prefs { master: true, categories: BTreeMap::new(), quiet: None } }
}

impl Prefs {
    pub fn enabled(&self, c: Category) -> bool {
        self.master && self.categories.get(c.key()).copied().unwrap_or(c.default_on())
    }
}

#[derive(Clone, Default, PartialEq, Debug, Serialize, Deserialize)]
pub struct Last { count: i64, set: Vec<String>, at: i64 }

#[derive(Clone, Default, Debug, Serialize, Deserialize)]
pub struct State {
    pub prefs: Prefs,
    last: BTreeMap<String, Last>,
}

/// What a source saw this time.
pub enum Obs {
    /// A running count (inbox): fires when it rises above the last observed value.
    Count(i64),
    /// A count and its threshold (raw backlog): fires once per crossing.
    Threshold(i64, i64),
    /// Days since something last ran (wiki cleanup).
    Age(i64),
    /// The current set of problem codes (plugins behind, Doctor codes, OneDrive red, a pending version).
    Set(Vec<String>),
    /// A reminder the user set: always fires, on its own, with its own text.
    Reminder { title: String, body: String },
}

#[derive(Clone, PartialEq, Debug)]
pub struct Notice { pub category: Category, pub title: String, pub body: String, pub immediate: bool }

const APP: &str = "Second Brain Hub";

fn plural(n: usize, one: &str, many: &str) -> String { if n == 1 { format!("1 {one}") } else { format!("{n} {many}") } }

/// Updates the remembered observation and returns the notice to raise, if any. The baseline is always
/// recorded, so a switched-off category stays quiet when it is turned back on.
pub fn decide(st: &mut State, cat: Category, obs: Obs, now: i64) -> Option<Notice> {
    let first = !st.last.contains_key(cat.key());
    let last = st.last.entry(cat.key().to_string()).or_default();
    let mk = |body: String| Notice { category: cat, title: APP.into(), body, immediate: false };
    let notice = match obs {
        Obs::Count(n) => {
            let rose = !first && n > last.count;
            let body = format!("{} in your inbox", plural((n - last.count).max(0) as usize, "new item", "new items"));
            last.count = n;
            rose.then(|| mk(body))
        }
        Obs::Threshold(n, t) => {
            let crossed = !first && n >= t && last.count < t;
            last.count = n;
            crossed.then(|| mk(format!("{n} raw notes are waiting to be processed")))
        }
        Obs::Age(days) => {
            let due = days >= CLEANUP_DUE_DAYS;
            let fire = if first { false } else { due && (last.count < CLEANUP_DUE_DAYS || now - last.at >= RENUDGE_SECS) };
            if first || fire { last.at = now; }
            last.count = days;
            fire.then(|| mk("Wiki cleanup is overdue".into()))
        }
        Obs::Set(items) => {
            let new = items.iter().filter(|i| !last.set.contains(i)).count();
            last.set = items;
            (!first && new > 0).then(|| mk(match cat {
                Category::Onedrive => "OneDrive needs attention".to_string(),
                Category::Update => "A new Hub version is ready".to_string(),
                Category::Plugins => format!("{} behind", plural(new, "skill plugin is", "skill plugins are")),
                _ => format!("Doctor found {}", plural(new, "new issue", "new issues")),
            }))
        }
        Obs::Reminder { title, body } => Some(Notice { category: cat, title, body, immediate: true }),
    };
    notice.filter(|_| st.prefs.enabled(cat))
}

/// One banner for several notices: the single notice as is, else a generic count.
pub fn combine(mut n: Vec<Notice>) -> Option<Notice> {
    n.sort_by_key(|x| x.category);
    match n.len() {
        0 => None,
        1 => n.pop(),
        k => Some(Notice { category: n[0].category, title: APP.into(), body: format!("{k} things need you in {APP}"), immediate: false }),
    }
}

/// True when `minute_of_day` falls in the quiet window (which may wrap midnight).
pub fn in_quiet(q: Quiet, minute_of_day: i64) -> bool {
    let (s, e, m) = (q.start as i64 * 60, q.end as i64 * 60, minute_of_day);
    if s == e { false } else if s < e { m >= s && m < e } else { m >= s || m < e }
}

#[derive(PartialEq, Debug)]
pub enum Delivery { Wait, Send(Notice), Discard }

/// What to do with the queued notices. Quiet hours hold them (one summary later); a focused window drops them
/// because Start here already shows the same things; otherwise wait out the coalescing window, then send one.
pub fn delivery(pending: &[(Notice, i64)], now: i64, quiet_now: bool, focused: bool) -> Delivery {
    let Some(oldest) = pending.iter().map(|p| p.1).min() else { return Delivery::Wait };
    if quiet_now || now - oldest < COALESCE_SECS { return Delivery::Wait }
    if focused { return Delivery::Discard }
    combine(pending.iter().map(|p| p.0.clone()).collect()).map_or(Delivery::Wait, Delivery::Send)
}

// ---- runtime ----

struct Runtime { app: AppHandle, state: Mutex<State>, pending: Mutex<Vec<(Notice, i64)>>, path: std::path::PathBuf, tz_min: AtomicI32, target: Mutex<Option<(&'static str, i64)>>, unseen: Mutex<Vec<Category>> }
static RT: OnceLock<Runtime> = OnceLock::new();

fn now_secs() -> i64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0) }

fn save(rt: &Runtime, st: &State) {
    if let Ok(j) = serde_json::to_string(st) { let _ = std::fs::write(&rt.path, j); }
}

fn window_focused(app: &AppHandle) -> bool {
    app.get_webview_window("main").is_some_and(|w| w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false))
}

fn send_now(rt: &Runtime, n: &Notice, target: &'static str) {
    if let Ok(mut t) = rt.target.lock() { *t = Some((target, now_secs())); }
    if let Err(e) = crate::os_notify::send(&rt.app, &n.title, &n.body) { tracing::warn!("notification failed: {e}"); }
}

pub fn init(app: &AppHandle) {
    let Ok(dir) = app.path().app_data_dir() else { return };
    let path = dir.join("notifications.json");
    let state = std::fs::read_to_string(&path).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    let rt = Runtime { app: app.clone(), state: Mutex::new(state), pending: Mutex::new(vec![]), path, tz_min: AtomicI32::new(0), target: Mutex::new(None), unseen: Mutex::new(vec![]) };
    if RT.set(rt).is_err() { return }
    std::thread::spawn(|| loop {
        std::thread::sleep(std::time::Duration::from_secs(2));
        if let Some(rt) = RT.get() { flush(rt); }
    });
}

fn flush(rt: &Runtime) {
    let now = now_secs();
    let quiet_now = rt.state.lock().ok().and_then(|s| s.prefs.quiet).is_some_and(|q| in_quiet(q, ((now + rt.tz_min.load(Ordering::Relaxed) as i64 * 60).rem_euclid(86400)) / 60));
    let Ok(mut p) = rt.pending.lock() else { return };
    match delivery(&p, now, quiet_now, window_focused(&rt.app)) {
        Delivery::Wait => {}
        Delivery::Discard => p.clear(),
        Delivery::Send(n) => {
            let target = if p.len() == 1 { n.category.target() } else { "home" };
            p.clear();
            drop(p);
            send_now(rt, &n, target);
        }
    }
}

/// Reports what a source saw. Cheap and non-blocking, safe from any thread.
pub fn submit(cat: Category, obs: Obs) {
    let Some(rt) = RT.get() else { return };
    let Ok(mut st) = rt.state.lock() else { return };
    let before = st.last.clone();
    let notice = decide(&mut st, cat, obs, now_secs());
    if st.last != before { save(rt, &st); }
    drop(st);
    // Tray dot: anything the dispatcher raised counts as unseen, even if the banner is held or dropped. A notice
    // raised while the window is already in front is seen by definition.
    if let Some(n) = &notice {
        if !window_focused(&rt.app) {
            if let Ok(mut u) = rt.unseen.lock() { if !u.contains(&n.category) { u.push(n.category); } }
            crate::refresh_tray(&rt.app);
        }
    }
    match notice {
        Some(n) if n.immediate => send_now(rt, &n, n.category.target()),
        Some(n) => { if let Ok(mut p) = rt.pending.lock() { p.push((n, now_secs())); } }
        None => {}
    }
}

/// Categories raised since the user last looked at the Hub.
pub fn unseen() -> Vec<Category> { RT.get().and_then(|rt| rt.unseen.lock().ok().map(|u| u.clone())).unwrap_or_default() }

/// The user looked at the Hub: clear the tray dot.
pub fn clear_unseen() {
    let Some(rt) = RT.get() else { return };
    let changed = rt.unseen.lock().map(|mut u| { let c = !u.is_empty(); u.clear(); c }).unwrap_or(false);
    if changed { crate::refresh_tray(&rt.app); }
}

/// A tray-menu click picked a page: route the next window focus there too (same path as a banner click).
pub fn set_target(t: &'static str) { if let Some(rt) = RT.get() { if let Ok(mut x) = rt.target.lock() { *x = Some((t, now_secs())); } } }

/// Where the last banner pointed, once, if it went out in the last 2 minutes.
pub fn take_target() -> Option<&'static str> {
    let rt = RT.get()?;
    let (t, at) = rt.target.lock().ok()?.take()?;
    (now_secs() - at <= 120).then_some(t)
}

pub fn prefs() -> Prefs { RT.get().and_then(|rt| rt.state.lock().ok().map(|s| s.prefs.clone())).unwrap_or_default() }

pub fn set_prefs(p: Prefs) {
    let Some(rt) = RT.get() else { return };
    if let Ok(mut st) = rt.state.lock() { st.prefs = p; save(rt, &st); }
}

/// Minutes east of UTC, supplied by the window (quiet hours are local time).
pub fn set_tz_offset(minutes: i32) { if let Some(rt) = RT.get() { rt.tz_min.store(minutes, Ordering::Relaxed); } }

#[cfg(test)]
mod tests {
    use super::*;
    const T: i64 = 1_000_000;

    fn st() -> State { State::default() }
    fn set(v: &[&str]) -> Obs { Obs::Set(v.iter().map(|s| s.to_string()).collect()) }

    #[test]
    fn first_observation_is_a_silent_baseline() {
        let mut s = st();
        assert!(decide(&mut s, Category::Inbox, Obs::Count(5), T).is_none());
        assert!(decide(&mut s, Category::Inbox, Obs::Count(5), T).is_none());
        let n = decide(&mut s, Category::Inbox, Obs::Count(7), T).unwrap();
        assert_eq!(n.body, "2 new items in your inbox");
    }

    #[test]
    fn count_fires_on_rise_not_on_drop_and_rearms_after() {
        let mut s = st();
        decide(&mut s, Category::Inbox, Obs::Count(3), T);
        assert!(decide(&mut s, Category::Inbox, Obs::Count(1), T).is_none());
        assert_eq!(decide(&mut s, Category::Inbox, Obs::Count(2), T).unwrap().body, "1 new item in your inbox");
    }

    #[test]
    fn threshold_fires_once_per_crossing() {
        let mut s = st();
        decide(&mut s, Category::Raw, Obs::Threshold(3, 10), T);
        s.prefs.categories.insert("raw".into(), true);
        assert!(decide(&mut s, Category::Raw, Obs::Threshold(10, 10), T).is_some());
        assert!(decide(&mut s, Category::Raw, Obs::Threshold(12, 10), T).is_none());
        decide(&mut s, Category::Raw, Obs::Threshold(2, 10), T);
        assert!(decide(&mut s, Category::Raw, Obs::Threshold(11, 10), T).is_some());
    }

    #[test]
    fn cleanup_fires_on_crossing_then_every_seven_days() {
        let mut s = st();
        decide(&mut s, Category::Cleanup, Obs::Age(10), T);
        assert!(decide(&mut s, Category::Cleanup, Obs::Age(27), T).is_none());
        assert!(decide(&mut s, Category::Cleanup, Obs::Age(28), T).is_some());
        assert!(decide(&mut s, Category::Cleanup, Obs::Age(29), T + 86400).is_none());
        assert!(decide(&mut s, Category::Cleanup, Obs::Age(35), T + 7 * 86400).is_some());
    }

    #[test]
    fn cleanup_already_overdue_at_baseline_waits_a_week() {
        let mut s = st();
        assert!(decide(&mut s, Category::Cleanup, Obs::Age(40), T).is_none());
        assert!(decide(&mut s, Category::Cleanup, Obs::Age(41), T + 86400).is_none());
        assert!(decide(&mut s, Category::Cleanup, Obs::Age(47), T + 7 * 86400).is_some());
    }

    #[test]
    fn set_fires_only_for_members_that_join() {
        let mut s = st();
        decide(&mut s, Category::Plugins, set(&["a"]), T);
        assert!(decide(&mut s, Category::Plugins, set(&["a"]), T).is_none());
        assert_eq!(decide(&mut s, Category::Plugins, set(&["a", "b", "c"]), T).unwrap().body, "2 skill plugins are behind");
        assert!(decide(&mut s, Category::Plugins, set(&["a"]), T).is_none());
        assert_eq!(decide(&mut s, Category::Plugins, set(&["a", "b"]), T).unwrap().body, "1 skill plugin is behind");
    }

    #[test]
    fn onedrive_red_fires_once_per_episode() {
        let mut s = st();
        decide(&mut s, Category::Onedrive, set(&[]), T);
        assert!(decide(&mut s, Category::Onedrive, set(&["red"]), T).is_some());
        assert!(decide(&mut s, Category::Onedrive, set(&["red"]), T).is_none());
        decide(&mut s, Category::Onedrive, set(&[]), T);
        assert!(decide(&mut s, Category::Onedrive, set(&["red"]), T).is_some());
    }

    #[test]
    fn switches_silence_but_keep_the_baseline() {
        let mut s = st();
        s.prefs.categories.insert("inbox".into(), false);
        decide(&mut s, Category::Inbox, Obs::Count(1), T);
        assert!(decide(&mut s, Category::Inbox, Obs::Count(4), T).is_none());
        s.prefs.categories.insert("inbox".into(), true);
        assert!(decide(&mut s, Category::Inbox, Obs::Count(4), T).is_none());
        assert!(decide(&mut s, Category::Inbox, Obs::Count(5), T).is_some());
        s.prefs.master = false;
        assert!(decide(&mut s, Category::Inbox, Obs::Count(9), T).is_none());
    }

    #[test]
    fn raw_backlog_is_off_by_default() {
        let mut s = st();
        decide(&mut s, Category::Raw, Obs::Threshold(1, 10), T);
        assert!(decide(&mut s, Category::Raw, Obs::Threshold(11, 10), T).is_none());
    }

    #[test]
    fn reminders_always_fire_with_their_own_text() {
        let mut s = st();
        let n = decide(&mut s, Category::Todo, Obs::Reminder { title: "T".into(), body: "B".into() }, T).unwrap();
        assert!(n.immediate && n.title == "T" && n.body == "B");
        s.prefs.master = false;
        assert!(decide(&mut s, Category::Todo, Obs::Reminder { title: "T".into(), body: "B".into() }, T).is_none());
    }

    fn notice(c: Category) -> Notice { Notice { category: c, title: APP.into(), body: "x".into(), immediate: false } }

    #[test]
    fn combine_merges_into_a_generic_count() {
        assert!(combine(vec![]).is_none());
        assert_eq!(combine(vec![notice(Category::Inbox)]).unwrap().body, "x");
        assert_eq!(combine(vec![notice(Category::Inbox), notice(Category::Onedrive), notice(Category::Doctor)]).unwrap().body, "3 things need you in Second Brain Hub");
    }

    #[test]
    fn quiet_window_handles_midnight_wrap() {
        let q = Quiet { start: 22, end: 7 };
        assert!(in_quiet(q, 23 * 60) && in_quiet(q, 6 * 60 + 59) && !in_quiet(q, 7 * 60) && !in_quiet(q, 12 * 60));
        assert!(!in_quiet(Quiet { start: 9, end: 9 }, 9 * 60));
        assert!(in_quiet(Quiet { start: 9, end: 17 }, 10 * 60) && !in_quiet(Quiet { start: 9, end: 17 }, 18 * 60));
    }

    #[test]
    fn delivery_waits_holds_discards_then_sends() {
        let p = vec![(notice(Category::Inbox), T)];
        assert_eq!(delivery(&[], T, false, false), Delivery::Wait);
        assert_eq!(delivery(&p, T + 1, false, false), Delivery::Wait, "inside the coalescing window");
        assert_eq!(delivery(&p, T + 10, true, false), Delivery::Wait, "quiet hours hold");
        assert_eq!(delivery(&p, T + 10, false, true), Delivery::Discard, "focused window");
        assert!(matches!(delivery(&p, T + 10, false, false), Delivery::Send(_)));
    }
}
