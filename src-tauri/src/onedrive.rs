#![cfg_attr(not(target_os = "macos"), allow(dead_code))]
//! OneDrive health probe for collaborators (port of the ZacAI Dashboard's `scan_onedrive`).
//!
//! macOS: process + sign-in + local sync DB (pending count) + an upload canary whose server eTag
//! revision proves a real round trip. Windows: process + sign-in + folder only; its sync state is
//! in proprietary files, so the upload test is reported as unavailable. Every probe fails open to
//! "can't verify" (yellow), never to a false green or red.

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Command;

const CANARY_NAME: &str = ".hub-onedrive-canary"; // distinct from the ZacAI Dashboard's own canary
/// At the top of the user's own OneDrive, so teammates never sync it. Also the DB lookup key.
const CANARY_DIR: &str = "Second Brain Hub (upload test)";
const CANARY_REWRITE_AFTER: u64 = 900; // s: rewrite once the last write is confirmed
const CANARY_RED_AFTER: u64 = 600; // s: write never reached the server

const STUCK_RED_MINS: u64 = 60; // pending count flat or rising this long = stuck, not just a big sync
#[cfg(target_os = "windows")]
const ICON_PLACE: &str = "system tray (bottom right, near the clock)";
#[cfg(not(target_os = "windows"))]
const ICON_PLACE: &str = "menu bar (top right)";
#[cfg(target_os = "windows")]
const OPEN_PLACE: &str = "the Start menu";
#[cfg(not(target_os = "windows"))]
const OPEN_PLACE: &str = "your Applications folder";

#[derive(Debug, Clone, PartialEq)]
pub enum Canary {
    /// No private OneDrive folder or no DB on this platform: the upload test can't run.
    Unavailable,
    Ok,
    /// Written recently, server revision not caught up yet.
    Verifying,
    Failed(u64),
    /// Canary is old but its server revision can't be read.
    Blind,
}

#[derive(Debug, Clone)]
pub struct Inputs {
    pub running: bool,
    pub signed_in: bool,
    pub folder_ok: bool,
    /// None = unreadable (blind), only meaningful where a sync DB exists.
    pub pending: Option<u32>,
    /// Minutes the pending count has not gone down; 0 when it is zero or still falling.
    pub stuck_mins: u64,
    pub canary: Canary,
    pub limited: bool,
}

#[derive(Serialize, Clone)]
pub struct Issue {
    pub code: &'static str,
    /// "red" | "yellow" | "info"
    pub severity: &'static str,
    pub title: String,
    pub detail: String,
    pub steps: Vec<String>,
    pub can_open: bool,
}

#[derive(Serialize, Clone)]
pub struct Check {
    pub label: String,
    /// "g" ok | "y" warn | "r" bad | "x" not checked
    pub state: &'static str,
}

#[derive(Serialize, Clone)]
pub struct Status {
    /// "ok" | "yellow" | "red"
    pub worst: &'static str,
    pub issues: Vec<Issue>,
    pub checks: Vec<Check>,
    pub limited: bool,
    pub checked_at: u64,
    pub platform: &'static str,
    /// Plain lines for "Copy details" only (process load, upload-test revisions); empty off macOS. Never shown as cards.
    pub facts: Vec<String>,
}

fn issue(code: &'static str, severity: &'static str, title: &str, detail: &str, steps: Vec<String>) -> Issue {
    Issue { code, severity, title: title.into(), detail: detail.into(), steps, can_open: true }
}

fn s(v: &[&str]) -> Vec<String> {
    v.iter().map(|x| x.to_string()).collect()
}

/// Pure: turns raw probe results into issues + checklist. All user-facing wording lives here.
pub fn evaluate(i: &Inputs, now: u64) -> Status {
    let mut issues = vec![];
    let mut checks = vec![];
    let place = ICON_PLACE;

    if !i.running {
        issues.push(issue(
            "not_running",
            "red",
            "The OneDrive app is not running",
            "Nothing syncs until OneDrive is open.",
            vec![
                "Open OneDrive from Applications (or the Start menu on Windows).".into(),
                format!("Wait for the cloud icon to appear in the {place}."),
                "Press Refresh here.".into(),
            ],
        ));
    } else if !i.signed_in {
        issues.push(issue(
            "signed_out",
            "red",
            "OneDrive is signed out",
            "OneDrive is running but not signed in to your Fortive account.",
            vec![
                format!("Click the OneDrive cloud icon in the {place} and choose Sign in."),
                "Use your Fortive email and password.".into(),
                "Press Refresh here.".into(),
            ],
        ));
    }
    if !i.folder_ok {
        issues.push(issue(
            "folder_missing",
            "red",
            "Second Brain folder not found",
            "The Hub can't find the shared \"SVC-Product_Management - Second Brain\" folder in OneDrive.",
            s(&[
                "Open the shared library in your browser and choose \"Add shortcut to My files\".",
                "Wait for the folder to appear under OneDrive in your file browser.",
                "Press Refresh. If it never appears, use \"Copy details\" and send them to the Second Brain owner.",
            ]),
        ));
    }
    let uploads_failing = matches!(i.canary, Canary::Failed(_));
    if let Canary::Failed(mins) = i.canary {
        issues.push(issue(
            "uploads_failing",
            "red",
            "Uploads are not reaching OneDrive",
            &format!("The Hub's test file was written {mins} minutes ago and never confirmed. Changes you make may not reach teammates, and you may be missing theirs."),
            vec![
                format!("Click the OneDrive cloud icon in the {place}. If it says \"Syncing paused\", choose Resume. If it asks you to sign in, do that."),
                "If uploads still fail, press \"Restart OneDrive\" below (or quit OneDrive and reopen it). Enter your Fortive password if asked. This is common after a password change.".into(),
                "Wait a few minutes, then press Refresh here.".into(),
                "If it still fails, unlink your account in OneDrive's settings and sign in again. If it fails after that, use \"Copy details\".".into(),
            ],
        ));
    }
    if let Some(n) = i.pending.filter(|n| *n > 0 && i.stuck_mins >= STUCK_RED_MINS) {
        issues.push(issue(
            "pending_stuck",
            "red",
            "Changes are not leaving this computer",
            &format!("{n} item(s) have waited {} minutes and the count has not gone down. You may have lost access to the shared library, or OneDrive is paused. Changes you make may not reach teammates.", i.stuck_mins),
            vec![
                format!("Click the OneDrive cloud icon in the {place} and look for \"Syncing paused\", \"Storage full\" or a sign-in warning."),
                "Open the shared Second Brain library in your browser. If it says you need access, ask the Second Brain owner to restore it.".into(),
                "If you have access, press \"Restart OneDrive\" below (or quit OneDrive and reopen it). Enter your Fortive password if asked.".into(),
                "Press Refresh here.".into(),
            ],
        ));
    } else if let Some(n) = i.pending.filter(|n| *n > 0 && !uploads_failing) {
        issues.push(issue(
            "pending",
            "yellow",
            &format!("{n} item(s) waiting to sync"),
            "OneDrive has changes it has not finished syncing. This usually clears on its own. This is only the changes OneDrive has postponed: a zero here does not mean everything is synced, and the OneDrive icon shows the full count of files still waiting.",
            vec![
                "Wait about 15 minutes, then press Refresh.".into(),
                format!("If it stays, click the OneDrive icon in the {place} and look for \"Syncing paused\" or \"Storage full\"."),
            ],
        ));
    }
    let blind = i.canary == Canary::Blind || (i.pending.is_none() && !i.limited && i.running && i.signed_in);
    if blind && !uploads_failing {
        issues.push(issue(
            "blind",
            "yellow",
            "Can't verify sync status",
            "The Hub could not read OneDrive's status (an update may have changed it). Your files may be fine; this just can't be confirmed.",
            vec![
                format!("Click the OneDrive cloud icon in the {place} and check it says \"Up to date\"."),
                "If it does, you can ignore this. Use \"Copy details\" if it keeps showing.".into(),
            ],
        ));
    }
    if i.canary == Canary::Verifying {
        issues.push(Issue {
            code: "verifying",
            severity: "info",
            title: "Verifying uploads…".into(),
            detail: "The Hub just wrote a test file and is waiting for OneDrive to confirm it. Check again in a few minutes.".into(),
            steps: vec![],
            can_open: false,
        });
    }
    if i.limited {
        issues.push(Issue {
            code: "limited",
            severity: "info",
            title: "Limited checks on Windows".into(),
            detail: format!("The Hub confirms OneDrive is running, signed in and your folder is present. It can't yet tell whether files are uploading, so a quiet failure would not show here. If teammates stop seeing your changes, open the OneDrive icon in the {place} and look for warnings."),
            steps: s(&[
                "If teammates stop seeing your changes, press \"Restart OneDrive\" below.",
                "If that does not help, press \"Copy details\" and send them, including what happened when you restarted.",
            ]),
            can_open: true,
        });
    }

    checks.push(Check { label: "OneDrive app running".into(), state: if i.running { "g" } else { "r" } });
    checks.push(Check {
        label: "Fortive account set up in OneDrive".into(),
        state: if !i.running { "x" } else if i.signed_in { "g" } else { "r" },
    });
    checks.push(Check { label: "Second Brain folder present".into(), state: if i.folder_ok { "g" } else { "r" } });
    checks.push(match &i.canary {
        _ if i.limited => Check { label: "Upload test: not available on Windows".into(), state: "x" },
        Canary::Unavailable => Check { label: "Upload test: not run".into(), state: "x" },
        Canary::Ok => Check { label: "Upload test passed".into(), state: "g" },
        Canary::Verifying => Check { label: "Upload test: verifying".into(), state: "x" },
        Canary::Failed(m) => Check { label: format!("Upload test failed ({m} min)"), state: "r" },
        Canary::Blind => Check { label: "Upload test: unreadable".into(), state: "y" },
    });

    let worst = if issues.iter().any(|x| x.severity == "red") {
        "red"
    } else if issues.iter().any(|x| x.severity == "yellow") {
        "yellow"
    } else {
        "ok"
    };
    Status { worst, issues, checks, limited: i.limited, checked_at: now, platform: std::env::consts::OS, facts: vec![] }
}

/// Pure canary state machine. `age` = seconds since the canary file was written, `expected` = the
/// server revision it asked for, `current` = the server revision the sync DB reports now.
/// Returns (state, rewrite_now).
pub fn canary_state(age: Option<u64>, expected: Option<i64>, current: Option<i64>) -> (Canary, bool) {
    let rewrite_due = age.is_none_or(|a| a > CANARY_REWRITE_AFTER);
    if age.is_none() {
        return (Canary::Verifying, true); // just written: nothing proven yet
    }
    if let (Some(a), Some(e), Some(c)) = (age, expected, current) {
        if c < e {
            return (if a > CANARY_RED_AFTER { Canary::Failed(a / 60) } else { Canary::Verifying }, false);
        }
    }
    if age.is_some_and(|a| a > CANARY_RED_AFTER) && current.is_none() {
        return (Canary::Blind, rewrite_due);
    }
    (Canary::Ok, rewrite_due)
}

fn now_secs() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// Runs a probe command with no console window flash on Windows.
fn run(cmd: &str, args: &[&str]) -> Option<String> {
    let mut c = Command::new(cmd);
    c.args(args);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let out = c.output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).to_string())
}

#[cfg(target_os = "macos")]
fn is_running() -> bool {
    run("pgrep", &["-f", "OneDrive Sync Service"]).is_some()
}
#[cfg(target_os = "windows")]
fn is_running() -> bool {
    run("tasklist", &["/FI", "IMAGENAME eq OneDrive.exe", "/NH"]).is_some_and(|o| o.to_lowercase().contains("onedrive.exe"))
}
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn is_running() -> bool {
    false
}

#[cfg(target_os = "macos")]
fn is_signed_in() -> bool {
    run("defaults", &["read", "com.microsoft.OneDrive", "IsBusinessProvisioned"]).is_some_and(|o| o.trim() == "1")
}
#[cfg(target_os = "windows")]
fn is_signed_in() -> bool {
    // A signed-in business account has a UserEmail value under Accounts\Business*.
    run("reg", &["query", r"HKCU\Software\Microsoft\OneDrive\Accounts", "/s", "/v", "UserEmail"]).is_some_and(|o| o.contains("UserEmail"))
}
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn is_signed_in() -> bool {
    false
}

/// The OneDrive account slot that is actually syncing: the settings dir whose DB was written most
/// recently. Collaborators' slot is not always `Business1`.
#[cfg(target_os = "macos")]
fn sync_db() -> Option<PathBuf> {
    let base = std::env::var_os("HOME").map(PathBuf::from)?.join("Library/Application Support/OneDrive/settings");
    pick_newest_db(&base)
}

fn pick_newest_db(base: &Path) -> Option<PathBuf> {
    std::fs::read_dir(base)
        .ok()?
        .flatten()
        .filter_map(|e| {
            let db = e.path().join("SyncEngineDatabase.db");
            let m = [db.clone(), e.path().join("SyncEngineDatabase.db-wal")]
                .iter()
                .filter_map(|p| p.metadata().ok()?.modified().ok())
                .max()?;
            db.is_file().then_some((m, db))
        })
        .max_by_key(|(m, _)| *m)
        .map(|(_, db)| db)
}

#[cfg(target_os = "macos")]
fn sql(db: &Path, q: &str) -> Option<String> {
    run("sqlite3", &["-readonly", "-cmd", ".timeout 3000", &db.to_string_lossy(), q])
}

#[cfg(target_os = "macos")]
fn pending_count(db: &Path) -> Option<u32> {
    let q = "SELECT (SELECT COUNT(*) FROM od_ClientFilePostponedChange_Records)+(SELECT COUNT(*) FROM od_ClientFolderPostponedChange_Records);";
    sql(db, q)?.trim().parse().ok()
}

/// Other synced folders can hold a file with this name (old Hubs write it to inboxes), so match on the parent too.
#[cfg(target_os = "macos")]
fn canary_revision(db: &Path, owner: &str) -> Option<i64> {
    let owner = owner.replace('\'', "''");
    let q = format!(
        "SELECT f.eTag FROM od_ClientFile_Records f JOIN od_ClientFolder_Records p ON p.resourceID=f.parentResourceID \
         WHERE f.fileName='{CANARY_NAME}' AND p.folderName='{owner}';"
    );
    parse_revision(&sql(db, &q)?)
}

/// `"{GUID},190"` -> 190. Anything but exactly one row is ambiguous, so None (reads as "can't verify", never red).
fn parse_revision(out: &str) -> Option<i64> {
    let mut rows = out.lines().map(str::trim).filter(|l| !l.is_empty());
    let row = rows.next()?;
    if rows.next().is_some() {
        return None;
    }
    row.trim_matches('"').rsplit(',').next()?.parse().ok()
}

fn dir_nonempty(p: &Path) -> bool {
    std::fs::read_dir(p).is_ok_and(|d| d.flatten().any(|e| !e.file_name().to_string_lossy().starts_with('.')))
}

/// The user's own OneDrive root under `cloud` (`~/Library/CloudStorage`). Shared libraries are synced by
/// other people and consumer OneDrive isn't the work account. Prefers the root holding the vault;
/// with several candidates and no such match, returns None rather than guess.
fn private_root(cloud: &Path, vault: Option<&Path>) -> Option<PathBuf> {
    let mut roots: Vec<PathBuf> = std::fs::read_dir(cloud)
        .ok()?
        .flatten()
        .filter(|e| {
            let n = e.file_name().to_string_lossy().into_owned();
            n.starts_with("OneDrive-") && n != "OneDrive-Personal" && !n.contains("SharedLibraries")
        })
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .collect();
    if let Some(i) = roots.iter().position(|r| vault.is_some_and(|v| v.starts_with(r))) {
        return Some(roots.swap_remove(i));
    }
    (roots.len() == 1).then(|| roots.remove(0))
}

/// Creates the private canary folder, then removes the canary that Hubs up to 0.22.1 left in the user's
/// inbox. Only that exact file: conflict copies are left for the vault sweep.
fn canary_dir(root: &Path, inbox: Option<&Path>) -> Option<PathBuf> {
    let dir = root.join(CANARY_DIR);
    if !dir.is_dir() {
        std::fs::create_dir(&dir).ok()?;
    }
    if let Some(inbox) = inbox {
        let _ = std::fs::remove_file(inbox.join(CANARY_NAME));
    }
    Some(dir)
}

/// Writes/reads the canary in the user's private canary folder. Returns the state; never raises.
#[cfg(target_os = "macos")]
fn probe_canary(vault: Option<&Path>, inbox: Option<&Path>, db: Option<&Path>) -> (Canary, Option<String>) {
    let cloud = crate::config::dirs_home().map(|h| h.join("Library/CloudStorage"));
    let (Some(dir), Some(db)) = (cloud.and_then(|c| private_root(&c, vault)).and_then(|r| canary_dir(&r, inbox)), db) else {
        return (Canary::Unavailable, None);
    };
    let file = dir.join(CANARY_NAME);
    let now = now_secs();
    let parsed = std::fs::read_to_string(&file).ok().and_then(|t| {
        let mut p = t.split_whitespace();
        Some((p.next()?.parse::<u64>().ok()?, p.next()?.parse::<i64>().ok()?))
    });
    let (age, expected) = match parsed {
        Some((ts, e)) => (Some(now.saturating_sub(ts)), Some(e)),
        None => (None, None),
    };
    let current = canary_revision(db, CANARY_DIR);
    let (state, rewrite) = canary_state(age, expected, current);
    let fact = fact_canary(age, expected, current);
    if rewrite {
        let _ = std::fs::write(&file, format!("{now} {}\n", current.unwrap_or(0) + 1));
    }
    (state, Some(fact))
}

/// Pure: the upload-test numbers a person needs to see why it is red (expected 1918, server has 1917).
fn fact_canary(age: Option<u64>, expected: Option<i64>, current: Option<i64>) -> String {
    let n = |v: Option<i64>| v.map_or("unreadable".to_string(), |x| x.to_string());
    let a = age.map_or("just written".to_string(), |s| format!("written {} min ago", s / 60));
    format!("Upload test: {a}, expects server revision {}, server has {}", n(expected), n(current))
}

/// One process line for "Copy details": pid, CPU and uptime. None when it is not running or `ps` can't read it.
#[cfg(target_os = "macos")]
fn fact_process(label: &str, name: &str) -> String {
    let line = || -> Option<String> {
        let pid = run("pgrep", &["-x", name])?.lines().next()?.trim().to_string();
        let out = run("ps", &["-o", "%cpu=,etime=", "-p", &pid])?;
        let mut p = out.split_whitespace();
        Some(format!("pid {pid}, cpu {}%, up {}", p.next()?, p.next()?))
    };
    format!("{label}: {}", line().unwrap_or_else(|| "not running".into()))
}

/// Gathers inputs from this machine. `vault` = configured wikis folder, `inbox` = the user's own inbox folder.
/// (lowest pending count seen, when it was first seen). In memory only: an app restart starts the clock over.
static PENDING_TRACK: std::sync::Mutex<(u32, u64)> = std::sync::Mutex::new((0, 0));

/// Pure: minutes the pending count has failed to fall. Zero pending or any drop restarts the clock.
fn track_stuck(track: &mut (u32, u64), pending: Option<u32>, now: u64) -> u64 {
    match pending {
        Some(n) if n > 0 => {
            if track.1 == 0 || n < track.0 {
                *track = (n, now);
            }
            now.saturating_sub(track.1) / 60
        }
        Some(_) => {
            *track = (0, 0);
            0
        }
        None => 0, // unreadable: keep the clock, report nothing
    }
}

pub fn probe(vault: Option<&Path>, inbox: Option<&Path>) -> Status {
    let running = is_running();
    let signed_in = running && is_signed_in();
    let folder_ok = vault
        .and_then(|v| v.parent().map(Path::to_path_buf))
        .or_else(crate::config::autodetect_second_brain_root)
        .is_some_and(|p| dir_nonempty(&p));

    #[cfg(target_os = "macos")]
    let (pending, canary, limited, canary_fact) = if running && signed_in {
        match sync_db() {
            Some(db) => {
                let (c, fact) = probe_canary(vault, inbox, Some(&db));
                (pending_count(&db), c, false, fact)
            }
            None => (None, Canary::Blind, false, None),
        }
    } else {
        (Some(0), Canary::Unavailable, false, None)
    };
    #[cfg(not(target_os = "macos"))]
    let (pending, canary, limited) = {
        let _ = inbox;
        (Some(0), Canary::Unavailable, true)
    };

    #[allow(unused_mut)]
    let stuck_mins = track_stuck(&mut PENDING_TRACK.lock().unwrap_or_else(|e| e.into_inner()), pending, now_secs());
    let mut inputs = Inputs { running, signed_in, folder_ok, pending, stuck_mins, canary, limited };
    #[cfg(debug_assertions)]
    debug_force(&mut inputs);
    #[allow(unused_mut)]
    let mut status = evaluate(&inputs, now_secs());
    #[cfg(target_os = "macos")]
    {
        status.facts.push(fact_process("OneDrive app", "OneDrive"));
        status.facts.push(fact_process("Sync service", "OneDrive Sync Service"));
        status.facts.extend(canary_fact);
        status.facts.push(format!("Postponed changes (partial, not the icon's file count): {}", pending.map_or("unreadable".to_string(), |n| n.to_string())));
    }
    status
}

/// Debug builds only (compiled out of releases): the first word in `<tmp>/hub-onedrive-force` forces a
/// state so every alert can be seen without breaking OneDrive. Delete the file to go back to real probes.
#[cfg(debug_assertions)]
fn debug_force(i: &mut Inputs) {
    let Ok(t) = std::fs::read_to_string(std::env::temp_dir().join("hub-onedrive-force")) else { return };
    match t.split_whitespace().next().unwrap_or("") {
        "not_running" => (i.running, i.signed_in) = (false, false),
        "signed_out" => (i.running, i.signed_in) = (true, false),
        "folder_missing" => i.folder_ok = false,
        "uploads" => (i.running, i.signed_in, i.canary) = (true, true, Canary::Failed(14)),
        "pending" => (i.running, i.signed_in, i.pending) = (true, true, Some(14)),
        "pending_stuck" => (i.running, i.signed_in, i.pending, i.stuck_mins) = (true, true, Some(14), 90),
        "blind" => (i.running, i.signed_in, i.canary) = (true, true, Canary::Blind),
        "verifying" => (i.running, i.signed_in, i.canary) = (true, true, Canary::Verifying),
        "windows" => (i.limited, i.canary) = (true, Canary::Unavailable),
        _ => {}
    }
}

/// Brings the OneDrive app forward so the user can see its own status icon/menu.
pub fn open_app() -> Result<(), String> {
    // The sync service is a separate app that can stop while the main app keeps running, and opening the
    // main app does not bring it back (seen live), so start it too. is_running() checks only the service.
    #[cfg(target_os = "macos")]
    let r = {
        let r = Command::new("open").args(["-a", "OneDrive"]).status();
        if is_signed_in() {
            run("open", &["-g", "/Applications/OneDrive.app/Contents/OneDrive Sync Service.app", "--args", "/silentConfig"]);
        }
        r
    };
    #[cfg(target_os = "windows")]
    let r = {
        use std::os::windows::process::CommandExt;
        Command::new("cmd").args(["/C", "start", "", "onedrive"]).creation_flags(0x0800_0000).status()
    };
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let r: std::io::Result<std::process::ExitStatus> = Err(std::io::Error::other("unsupported platform"));
    match r {
        Ok(st) if st.success() => Ok(()),
        Ok(_) => Err("OneDrive could not be opened. Open it from your Applications folder or Start menu.".into()),
        Err(e) => Err(e.to_string()),
    }
}

const RESTART_WAIT_SECS: u32 = 30;

/// Pure restart sequence: ask to quit, wait until stopped, reopen, wait until back. `force` runs only if the
/// quit request was ignored (a hung process cannot answer it, seen live with a SIGSTOPped service); the
/// user's click on Restart is the consent, and the background probe never calls this.
fn restart_with(
    quit: impl FnOnce(),
    force: impl FnOnce(),
    mut running: impl FnMut() -> bool,
    open: impl FnOnce() -> Result<(), String>,
    mut wait: impl FnMut(),
) -> Result<(), String> {
    quit();
    let mut until = |want: bool| {
        (0..RESTART_WAIT_SECS).any(|_| {
            let hit = running() == want;
            if !hit {
                wait();
            }
            hit
        })
    };
    if !until(false) {
        force();
        if !until(false) {
            return Err(format!("OneDrive did not quit. Quit it from its cloud icon in the {ICON_PLACE}, then open it from {OPEN_PLACE}."));
        }
    }
    open()?;
    if !until(true) {
        return Err(format!("OneDrive quit but did not come back. Open it from {OPEN_PLACE}."));
    }
    Ok(())
}

#[cfg(target_os = "macos")]
pub fn restart_app() -> Result<(), String> {
    // NSRunningApplication.terminate is a normal quit request; an AppleScript `quit` can need Automation permission.
    // The sync service is a separate app that outlives the main one, so both are asked to quit.
    const QUIT: &str = r#"ObjC.import("AppKit"); ["com.microsoft.OneDrive", "com.microsoft.SharePoint-mac"].forEach(id => $.NSRunningApplication.runningApplicationsWithBundleIdentifier(id).js.forEach(a => a.terminate))"#;
    // Either process still alive counts as running, so we never reopen on top of a half-quit OneDrive.
    let alive = || ["OneDrive", "OneDrive Sync Service"].iter().any(|n| run("pgrep", &["-x", n]).is_some());
    let mut quitting = true;
    restart_with(
        || {
            run("osascript", &["-l", "JavaScript", "-e", QUIT]);
        },
        // Quit request ignored after 30 s. SIGTERM first; the sync service handles it and a stopped one ignores
        // it (both seen live), so SIGKILL follows. Exact names only: the File Provider and everything else stay.
        || {
            let names = ["OneDrive", "OneDrive Sync Service"];
            names.iter().for_each(|n| drop(run("pkill", &["-TERM", "-x", n])));
            std::thread::sleep(std::time::Duration::from_secs(3));
            names.iter().for_each(|n| drop(run("pkill", &["-KILL", "-x", n])));
        },
        // After reopening, only the sync service proves OneDrive is back.
        move || {
            if quitting {
                quitting = alive();
                quitting
            } else {
                is_running()
            }
        },
        // open_app also starts the sync service.
        open_app,
        || std::thread::sleep(std::time::Duration::from_secs(1)),
    )
}

/// Per-user install first (the default), then per-machine. Paths are from Microsoft's docs and a third-party page; untested on a real machine.
#[cfg(target_os = "windows")]
fn onedrive_exe() -> Option<PathBuf> {
    let under = |var: &str, rest: &str| std::env::var_os(var).map(|p| PathBuf::from(p).join(rest));
    [
        under("LOCALAPPDATA", r"Microsoft\OneDrive\OneDrive.exe"),
        under("ProgramFiles", r"Microsoft OneDrive\OneDrive.exe"),
        under("ProgramFiles(x86)", r"Microsoft OneDrive\OneDrive.exe"),
    ]
    .into_iter()
    .flatten()
    .find(|p| p.is_file())
}

/// shortcut: `/shutdown` is not in Microsoft docs we could find (unverified); if it does nothing the restart reports "did not quit" and reopens nothing.
#[cfg(target_os = "windows")]
pub fn restart_app() -> Result<(), String> {
    let exe = onedrive_exe().ok_or_else(|| format!("Could not find OneDrive.exe. Quit OneDrive from the {ICON_PLACE}, then open it from {OPEN_PLACE}."))?;
    let path = exe.to_string_lossy().into_owned();
    restart_with(
        || {
            run(&path, &["/shutdown"]);
        },
        || {}, // no force step on Windows (unverified there)
        is_running,
        || {
            Command::new(&exe)
                .spawn()
                .map(|_| ())
                .map_err(|e| format!("OneDrive quit but could not be reopened ({e}). Open it from {OPEN_PLACE}."))
        },
        || std::thread::sleep(std::time::Duration::from_secs(1)),
    )
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn restart_app() -> Result<(), String> {
    Err("Restart is not available on this system.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failed_upload_card_hides_the_yellow_pending_and_blind_cards() {
        let codes = |i: Inputs| evaluate(&i, 1).issues.iter().map(|x| x.code).collect::<Vec<_>>();
        let failed = || Inputs { canary: Canary::Failed(14), ..healthy() };
        assert_eq!(codes(Inputs { pending: Some(3), ..failed() }), ["uploads_failing"]);
        assert_eq!(codes(Inputs { pending: None, ..failed() }), ["uploads_failing"]);
        assert_eq!(codes(Inputs { pending: Some(3), ..healthy() }), ["pending"]);
        assert_eq!(codes(Inputs { pending: None, ..healthy() }), ["blind"]);
        assert_eq!(codes(Inputs { pending: Some(3), stuck_mins: 90, ..failed() }), ["uploads_failing", "pending_stuck"]);
    }

    #[test]
    fn restart_never_reopens_until_quit_and_reports_each_failure() {
        let run_case = |states: &[bool]| {
            let mut it = states.iter().copied();
            let last = *states.last().unwrap();
            let opened = std::cell::Cell::new(false);
            let r = restart_with(|| {}, || {}, || it.next().unwrap_or(last), || { opened.set(true); Ok(()) }, || {});
            (r, opened.get())
        };
        assert_eq!(run_case(&[true, false, false, true]), (Ok(()), true));
        let (r, opened) = run_case(&[true]);
        assert!(r.unwrap_err().contains("did not quit") && !opened);
        let (r, opened) = run_case(&[false]);
        assert!(r.unwrap_err().contains("did not come back") && opened);
        let r = restart_with(|| {}, || {}, || false, || Err("no".into()), || {});
        assert_eq!(r, Err("no".into()));
    }

    #[test]
    fn canary_fact_shows_both_revisions_and_survives_unreadable_ones() {
        assert_eq!(
            fact_canary(Some(840), Some(1918), Some(1917)),
            "Upload test: written 14 min ago, expects server revision 1918, server has 1917"
        );
        assert_eq!(fact_canary(None, None, None), "Upload test: just written, expects server revision unreadable, server has unreadable");
    }

    #[test]
    fn restart_forces_only_when_the_quit_request_is_ignored() {
        // `stays_up` = the process survives the quit request; `force_works` = the force step stops it.
        let case = |stays_up: bool, force_works: bool| {
            let (forced, opened) = (std::cell::Cell::new(false), std::cell::Cell::new(false));
            let running = || opened.get() || (stays_up && !(forced.get() && force_works));
            let r = restart_with(|| {}, || forced.set(true), running, || { opened.set(true); Ok(()) }, || {});
            (r.is_ok(), forced.get())
        };
        assert_eq!(case(false, false), (true, false)); // quit worked: nothing is force-stopped
        assert_eq!(case(true, true), (true, true)); // quit ignored, force stops it, restart completes
        assert_eq!(case(true, false), (false, true)); // force did not help: reported, never reopened
    }

    #[test]
    fn private_root_never_picks_a_shared_or_consumer_onedrive() {
        let tmp = tempfile::tempdir().unwrap();
        let cloud = tmp.path();
        let mk = |n: &str| {
            let p = cloud.join(n);
            std::fs::create_dir_all(&p).unwrap();
            p
        };
        let shared = mk("OneDrive-SharedLibraries-Acme");
        mk("OneDrive-Personal");
        mk("Dropbox");
        assert_eq!(private_root(cloud, Some(&shared.join("Brain/wikis"))), None);
        let own = mk("OneDrive-Acme");
        assert_eq!(private_root(cloud, Some(&shared.join("Brain/wikis"))), Some(own.clone()));
        let other = mk("OneDrive-Other");
        assert_eq!(private_root(cloud, None), None, "two candidates: don't guess");
        assert_eq!(private_root(cloud, Some(&other.join("Brain/wikis"))), Some(other));
    }

    #[test]
    fn canary_dir_removes_only_the_old_inbox_canary() {
        let tmp = tempfile::tempdir().unwrap();
        let (root, inbox) = (tmp.path().join("own"), tmp.path().join("inbox/me"));
        std::fs::create_dir_all(&inbox).unwrap();
        let keep = ["-LTLC7L5024.hub-onedrive-canary", "note.md"];
        for n in keep.iter().chain([&CANARY_NAME]) {
            std::fs::write(inbox.join(n), "x").unwrap();
        }
        assert_eq!(canary_dir(&root, Some(&inbox)), None);
        assert!(inbox.join(CANARY_NAME).exists(), "old canary stays until the new folder exists");
        std::fs::create_dir(&root).unwrap();
        assert_eq!(canary_dir(&root, Some(&inbox)), Some(root.join(CANARY_DIR)));
        assert!(!inbox.join(CANARY_NAME).exists());
        assert!(keep.iter().all(|n| inbox.join(n).exists()));
        assert!(canary_dir(&root, Some(&inbox)).is_some(), "repeat run is harmless");
    }

    fn healthy() -> Inputs {
        Inputs { running: true, signed_in: true, folder_ok: true, pending: Some(0), stuck_mins: 0, canary: Canary::Ok, limited: false }
    }

    #[test]
    fn healthy_is_ok() {
        let s = evaluate(&healthy(), 1);
        assert_eq!(s.worst, "ok");
        assert!(s.issues.is_empty());
    }

    #[test]
    fn not_running_is_red_and_hides_signed_out() {
        let s = evaluate(&Inputs { running: false, signed_in: false, ..healthy() }, 1);
        assert_eq!(s.worst, "red");
        assert_eq!(s.issues.len(), 1);
        assert_eq!(s.issues[0].code, "not_running");
    }

    #[test]
    fn signed_out_missing_folder_and_failed_upload_are_red() {
        assert_eq!(evaluate(&Inputs { signed_in: false, ..healthy() }, 1).issues[0].code, "signed_out");
        assert_eq!(evaluate(&Inputs { folder_ok: false, ..healthy() }, 1).issues[0].code, "folder_missing");
        assert_eq!(evaluate(&Inputs { canary: Canary::Failed(14), ..healthy() }, 1).issues[0].code, "uploads_failing");
    }

    #[test]
    fn stuck_pending_is_red_only_after_an_hour() {
        let p = |m| Inputs { pending: Some(14), stuck_mins: m, ..healthy() };
        let s = evaluate(&p(STUCK_RED_MINS - 1), 1);
        assert_eq!((s.worst, s.issues[0].code), ("yellow", "pending"));
        let s = evaluate(&p(STUCK_RED_MINS), 1);
        assert_eq!((s.worst, s.issues[0].code), ("red", "pending_stuck"));
        assert_eq!(s.issues.len(), 1, "stuck replaces the plain pending warning");
        assert_eq!(evaluate(&Inputs { pending: Some(0), stuck_mins: 500, ..healthy() }, 1).worst, "ok");
    }

    #[test]
    fn track_stuck_clock_restarts_on_progress_or_empty() {
        let mut t = (0, 0);
        assert_eq!(track_stuck(&mut t, Some(5), 1000), 0);
        assert_eq!(track_stuck(&mut t, Some(5), 1000 + 3600), 60, "flat for an hour");
        assert_eq!(track_stuck(&mut t, Some(9), 1000 + 4200), 70, "growing does not reset");
        assert_eq!(track_stuck(&mut t, None, 1000 + 7200), 0, "unreadable reports nothing, keeps the clock");
        assert_eq!(track_stuck(&mut t, Some(4), 1000 + 7200), 0, "a drop restarts the clock");
        assert_eq!(track_stuck(&mut t, Some(4), 1000 + 7260), 1);
        assert_eq!(track_stuck(&mut t, Some(0), 1000 + 9000), 0);
        assert_eq!(t, (0, 0), "empty clears the track");
    }

    #[test]
    fn pending_and_blind_are_yellow_never_red() {
        assert_eq!(evaluate(&Inputs { pending: Some(14), ..healthy() }, 1).worst, "yellow");
        assert_eq!(evaluate(&Inputs { pending: None, ..healthy() }, 1).worst, "yellow");
        assert_eq!(evaluate(&Inputs { canary: Canary::Blind, ..healthy() }, 1).worst, "yellow");
    }

    #[test]
    fn verifying_and_windows_limited_are_info_only() {
        assert_eq!(evaluate(&Inputs { canary: Canary::Verifying, ..healthy() }, 1).worst, "ok");
        let w = evaluate(&Inputs { canary: Canary::Unavailable, limited: true, pending: Some(0), ..healthy() }, 1);
        assert_eq!(w.worst, "ok");
        assert!(w.limited && w.issues.iter().any(|i| i.code == "limited"));
        assert!(w.issues.iter().any(|i| i.code == "limited" && i.can_open && !i.steps.is_empty()), "Windows card offers restart and copy details");
    }

    #[test]
    fn canary_thresholds() {
        assert_eq!(canary_state(None, None, Some(3)), (Canary::Verifying, true)); // first run: write one, nothing proven yet
        assert_eq!(canary_state(Some(60), Some(4), Some(3)), (Canary::Verifying, false));
        assert_eq!(canary_state(Some(660), Some(4), Some(3)), (Canary::Failed(11), false));
        assert_eq!(canary_state(Some(1000), Some(4), Some(4)), (Canary::Ok, true));
        assert_eq!(canary_state(Some(700), Some(4), None), (Canary::Blind, false));
        assert_eq!(canary_state(Some(30), Some(4), None), (Canary::Ok, false)); // too young to judge
    }

    #[test]
    fn parses_exactly_one_revision_row() {
        assert_eq!(parse_revision("\"{504A},190\"\n"), Some(190));
        assert_eq!(parse_revision(""), None);
        // several collaborators' canaries -> ambiguous, never picks one
        assert_eq!(parse_revision("\"{A},190\"\n\"{B},9\"\n\"{C},1\"\n"), None);
    }

    #[test]
    fn picks_the_slot_with_the_newest_db() {
        let d = tempfile::tempdir().unwrap();
        for slot in ["Business1", "Business2"] {
            std::fs::create_dir_all(d.path().join(slot)).unwrap();
        }
        std::fs::write(d.path().join("Business1/SyncEngineDatabase.db"), "x").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(1100));
        std::fs::write(d.path().join("Business2/SyncEngineDatabase.db"), "x").unwrap();
        assert!(pick_newest_db(d.path()).unwrap().to_string_lossy().contains("Business2"));
        assert!(pick_newest_db(&d.path().join("nope")).is_none());
    }

    /// Manual: `cargo test live_probe -- --ignored --nocapture` prints this machine's real status (writes the canary into your
    /// private canary folder). Passes no inbox, so it never deletes an old inbox canary.
    #[test]
    #[ignore]
    fn live_probe() {
        let s = probe(None, None);
        println!("worst={} limited={}", s.worst, s.limited);
        for c in &s.checks {
            println!("[{}] {}", c.state, c.label);
        }
        for i in &s.issues {
            println!("({}) {}: {}", i.severity, i.code, i.title);
        }
    }
}
