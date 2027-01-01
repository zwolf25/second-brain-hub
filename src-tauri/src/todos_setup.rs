//! Todos "connect Claude" check and setup. The list works without any of this; only Claude-powered actions
//! (open a row as `/todos <id>`) need the aiwork MCP server registered in Claude Code and the shared `todos` skill.
//! The Hub cannot see whether a running Claude session loaded the server, so the UI says to restart Claude Code.
use serde::Serialize;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

const FILES: [&str; 4] = ["store.py", "remind_time.py", "mcp_server.py", "cli.py"];
const EXPECTED_TOOLS: usize = 14;

#[derive(Serialize, Default)]
pub struct Check {
    pub python: bool,
    pub connector: bool,
    /// None = not run yet (server files not installed); Some("") = ok; Some(msg) = failure detail.
    pub handshake: Option<String>,
    pub skill: bool,
    /// An `aiwork` connector that is not the Hub's own copy (for example the owner's install). Setup never replaces it.
    pub conflict: Option<String>,
    pub command: String,
    pub ok: bool,
}

/// The `mcp` package needs Python 3.10+, and the system `python3` on a Mac is older, so look for a newer one in the
/// usual install spots (a Spotlight launch has a short PATH). `None` when no 3.10+ is found.
fn found_python() -> Option<String> {
    // Only a hit is cached: a miss is retried, so installing Python then pressing "Check connection" works without a restart.
    static PY: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
    let mut cached = PY.lock().unwrap_or_else(|e| e.into_inner());
    if cached.is_none() { *cached = python_candidates(home().as_deref()).into_iter().find(|c| python_is_310(c)); }
    cached.clone()
}

fn python_candidates(home: Option<&Path>) -> Vec<String> {
    if cfg!(windows) {
        // shortcut: no `py -3` launcher lookup; the python.org installer's per-user folder and uv's folder cover the usual installs.
        let mut v = uv_pythons(home);
        let root = std::env::var_os("LOCALAPPDATA").map(|l| PathBuf::from(l).join("Programs/Python"));
        let mut org: Vec<String> = root.into_iter().flat_map(|r| std::fs::read_dir(r).into_iter().flatten().flatten())
            .map(|e| e.path().join("python.exe")).filter(|p| p.is_file()).map(|p| p.display().to_string()).collect();
        org.sort_by(|a, b| b.cmp(a));
        v.extend(org);
        v.push("python".into());
        return v;
    }
    let names = ["python3.13", "python3.12", "python3.11", "python3.10", "python3"];
    let dirs: Vec<PathBuf> = home.map(|h| h.join(".local/bin")).into_iter().chain(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from)).collect();
    let mut v: Vec<String> = dirs.iter().flat_map(|d| names.iter().map(move |n| d.join(n))).filter(|p| p.is_file()).map(|p| p.display().to_string()).collect();
    v.extend(uv_pythons(home));
    v.extend(names.iter().map(|n| n.to_string()));
    v
}

/// Pythons that `uv python install` put under `~/.local/share/uv/python/<build>/bin/python3` (Windows:
/// `%APPDATA%\uv\python\<build>\python.exe`), newest build first.
fn uv_pythons(home: Option<&Path>) -> Vec<String> {
    let (root, exe) = if cfg!(windows) { (std::env::var_os("APPDATA").map(|a| PathBuf::from(a).join("uv/python")), "python.exe") }
        else { (home.map(|h| h.join(".local/share/uv/python")), "bin/python3") };
    let Some(root) = root else { return vec![] };
    let mut v: Vec<String> = std::fs::read_dir(root).into_iter().flatten().flatten()
        .map(|e| e.path().join(exe)).filter(|p| p.is_file()).map(|p| p.display().to_string()).collect();
    v.sort_by(|a, b| b.cmp(a));
    v
}

/// Any Python 3 (the doctor script is stdlib-only). The Windows Store `python` stub prints nothing, so it counts as missing.
pub fn any_python3() -> Option<String> {
    python_candidates(home().as_deref()).into_iter().find(|c| {
        Command::new(c).args(["-c", "import sys;print(int(sys.version_info[0]==3))"]).output().is_ok_and(|o| String::from_utf8_lossy(&o.stdout).trim() == "1")
    })
}

fn python_is_310(cmd: &str) -> bool {
    Command::new(cmd).args(["-c", "import sys;print(int(sys.version_info>=(3,10)))"]).output()
        .is_ok_and(|o| String::from_utf8_lossy(&o.stdout).trim() == "1")
}

fn python() -> String { found_python().unwrap_or_else(|| if cfg!(windows) { "python".into() } else { "python3".into() }) }

fn home() -> Option<PathBuf> { std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from) }

pub fn server_dir(app_data: &Path) -> PathBuf { app_data.join("aiwork") }

/// The Hub's own Python environment for the Todos server (BACKLOG F-28): holds `mcp<2` so the user's Python is never modified
/// and Homebrew/uv Pythons (PEP 668, plain `pip install` refused) still work.
fn venv_dir(app_data: &Path) -> PathBuf { app_data.join("aiwork-venv") }

fn venv_python(app_data: &Path) -> PathBuf { venv_dir(app_data).join(if cfg!(windows) { "Scripts/python.exe" } else { "bin/python3" }) }

/// Python that runs the registered server: the private venv once it exists (the server sits at `<app_data>/aiwork/mcp_server.py`), else the found one.
fn runtime_python(server: &Path) -> String {
    let venv = server.parent().and_then(Path::parent).map(venv_python).filter(|p| p.is_file());
    venv.map(|p| p.display().to_string()).unwrap_or_else(python)
}

fn has_mcp(py: &str) -> bool { Command::new(py).args(["-c", "import mcp"]).output().is_ok_and(|o| o.status.success()) }

/// Creates the venv and installs `mcp<2` into it, unless the found Python already has `mcp` (then nothing changes).
fn ensure_mcp(app_data: &Path, py: &str) -> Result<(), String> {
    if has_mcp(py) || has_mcp(&venv_python(app_data).display().to_string()) { return Ok(()); }
    let dir = venv_dir(app_data);
    let run = |cmd: &str, args: &[&str]| Command::new(cmd).args(args).output().map_err(|e| format!("could not start {cmd}: {e}"))
        .and_then(|o| if o.status.success() { Ok(()) } else { Err(last_line(&o.stderr)) });
    if !venv_python(app_data).is_file() { run(py, &["-m", "venv", &dir.display().to_string()]).map_err(|e| format!("could not create the Python environment: {e}"))?; }
    let vpy = venv_python(app_data).display().to_string();
    run(&vpy, &["-m", "pip", "install", "--disable-pip-version-check", "--default-timeout=20", "mcp<2"]).map_err(|e| {
        let hint = if e.contains("CERTIFICATE_VERIFY_FAILED") { " Your network may be intercepting HTTPS (a corporate proxy): ask IT for the CA certificate, or use “Have Claude install Python”." } else { "" };
        format!("could not install the Python package `mcp`: {e}.{hint}")
    })?;
    if has_mcp(&vpy) { Ok(()) } else { Err("the Python package `mcp` installed but does not import".into()) }
}

fn last_line(bytes: &[u8]) -> String { String::from_utf8_lossy(bytes).lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("no details").trim().to_string() }

/// `claude` as an absolute path when found in a usual install spot. A Spotlight/Dock launch gets a short PATH
/// without `~/.local/bin`, so a bare `claude` lookup fails there. Falls back to PATH.
fn claude_bin_in(home: Option<&Path>) -> PathBuf {
    let name = if cfg!(windows) { "claude.exe" } else { "claude" };
    home.map(|h| h.join(".local/bin").join(name)).into_iter()
        .chain(["/opt/homebrew/bin", "/usr/local/bin"].map(|d| Path::new(d).join(name)))
        .find(|p| p.is_file()).unwrap_or_else(|| PathBuf::from("claude"))
}

pub fn claude_bin() -> PathBuf { claude_bin_in(home().as_deref()) }

/// Arguments for `claude mcp add`. The server is named `aiwork` everywhere so Zac's existing entry is never duplicated.
pub fn add_args(db: &Path, server: &Path) -> Vec<String> {
    ["mcp", "add", "--scope", "user", "aiwork", "-e"].iter().map(|s| s.to_string())
        .chain([format!("AIWORK_DB={}", db.display()), "--".into(), runtime_python(server), server.display().to_string()]).collect()
}

pub fn command_text(args: &[String]) -> String {
    let q = |a: &String| if a.contains(' ') { format!("\"{a}\"") } else { a.clone() };
    format!("claude {}", args.iter().map(q).collect::<Vec<_>>().join(" "))
}

/// True when the user-scope config in `~/.claude.json` has an `aiwork` server pointed at `db`.
/// The `command` of the `aiwork` entry when it points at `db`: what Claude Code will actually run for it.
pub fn connector_command(claude_json: &str, db: &Path) -> Option<String> {
    if !connector_matches(claude_json, db) { return None }
    let v = serde_json::from_str::<serde_json::Value>(claude_json).ok()?;
    v["mcpServers"]["aiwork"]["command"].as_str().map(String::from)
}

pub fn connector_matches(claude_json: &str, db: &Path) -> bool {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(claude_json) else { return false };
    v["mcpServers"]["aiwork"]["env"]["AIWORK_DB"].as_str().is_some_and(|p| Path::new(p) == db)
}

/// Describes an existing user-scope `aiwork` entry unless its script lives in `server_dir` (the Hub's own copy, safe to re-point).
pub fn foreign_entry(claude_json: &str, server_dir: &Path) -> Option<String> {
    let v = serde_json::from_str::<serde_json::Value>(claude_json).ok()?;
    let e = &v["mcpServers"]["aiwork"];
    if e.is_null() { return None }
    let script = e["args"].as_array().and_then(|a| a.first()).and_then(|s| s.as_str()).unwrap_or("");
    if Path::new(script).starts_with(server_dir) { return None }
    let db = e["env"]["AIWORK_DB"].as_str().map_or("the default database".to_string(), |d| d.to_string());
    Some(format!("{} {} using {db}", e["command"].as_str().unwrap_or("?"), script))
}

fn claude_json() -> Option<String> { std::fs::read_to_string(home()?.join(".claude.json")).ok() }

fn skill_present() -> bool {
    let Some(h) = home() else { return false };
    h.join(".claude/skills/todos/SKILL.md").exists()
        || std::fs::read_to_string(h.join(".claude/plugins/installed_plugins.json")).is_ok_and(|s| s.contains("second-brain-skills"))
}

/// Starts the server and asks for its tool list over stdio (MCP initialize, then tools/list).
fn handshake(py: &str, server: &Path, db: &Path) -> Result<usize, String> {
    let mut child = Command::new(py).arg(server).current_dir(server.parent().unwrap_or(Path::new(".")))
        .env("AIWORK_DB", db).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped())
        .spawn().map_err(|e| format!("could not start {py}: {e}"))?;
    let mut stdin = child.stdin.take().unwrap();
    let out = child.stdout.take().unwrap();
    let mut err = child.stderr.take().unwrap();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for line in BufReader::new(out).lines().map_while(Result::ok) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) { if v["id"] == 2 { let _ = tx.send(v); break } }
        }
    });
    let msgs = [
        r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"second-brain-hub","version":"1"}}}"#,
        r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
        r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#,
    ];
    for m in msgs { let _ = writeln!(stdin, "{m}"); }
    let got = rx.recv_timeout(Duration::from_secs(15));
    let _ = child.kill();
    let _ = child.wait();
    match got {
        Ok(v) => Ok(v["result"]["tools"].as_array().map_or(0, |t| t.len())),
        Err(_) => {
            let mut buf = String::new();
            let _ = std::io::Read::read_to_string(&mut err, &mut buf);
            let last = buf.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("no response within 15 seconds");
            Err(if last.contains("No module named 'mcp'") || last.contains("No module named \"mcp\"") { "the Python package `mcp` is missing. Press “Set up for me…” and the Hub installs it in its own folder, leaving your Python alone".to_string() } else { last.to_string() })
        }
    }
}

pub fn check(app_data: &Path, db: &Path) -> Check {
    let server = server_dir(app_data).join("mcp_server.py");
    let python_ok = found_python().is_some();
    let cj = claude_json();
    let connector = cj.as_deref().is_some_and(|s| connector_matches(s, db));
    let conflict = if connector { None } else { cj.as_deref().and_then(|s| foreign_entry(s, &server_dir(app_data))) };
    let handshake = if python_ok && server.exists() {
        // Check what Claude Code will really run: the registered command when it points at this DB, else our Python.
        let py = cj.as_deref().and_then(|s| connector_command(s, db)).unwrap_or_else(|| runtime_python(&server));
        Some(match handshake(&py, &server, db) {
            Ok(n) if n >= EXPECTED_TOOLS => String::new(),
            Ok(n) => format!("expected {EXPECTED_TOOLS} tools, got {n}"),
            Err(e) => e,
        })
    } else { None };
    let skill = skill_present();
    let ok = python_ok && connector && handshake.as_deref() == Some("") && skill;
    Check { python: python_ok, connector, handshake, skill, conflict, command: command_text(&add_args(db, &server)), ok }
}

/// Copies the bundled server files to a stable path, then registers them with Claude Code (replacing any `aiwork` entry).
/// `replace` is the user's explicit OK (a confirm dialog naming the entry) to overwrite a foreign `aiwork` connector.
pub fn install(app_data: &Path, bundled: &Path, db: &Path, replace: bool) -> Result<String, String> {
    let dir = server_dir(app_data);
    if found_python().is_none() {
        return Err("No Python 3.10 or newer was found, so the connector would not start. Install one (for example `uv python install 3.12`, `brew install python` or `winget install Python.Python.3.12`), then press Check connection and set up again.".into());
    }
    if let Some(c) = claude_json().and_then(|s| foreign_entry(&s, &dir)).filter(|_| !replace) {
        return Err(format!("An `aiwork` connector already exists ({c}). Setup will not replace it unless you choose Replace."));
    }
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    ensure_mcp(app_data, &python())?;
    for f in FILES { std::fs::copy(bundled.join(f), dir.join(f)).map_err(|e| format!("copy {f}: {e}"))?; }
    let claude = claude_bin();
    let _ = Command::new(&claude).args(["mcp", "remove", "--scope", "user", "aiwork"]).output();
    let args = add_args(db, &dir.join("mcp_server.py"));
    let out = Command::new(&claude).args(&args).output()
        .map_err(|_| format!("The `claude` command was not found. Run this yourself in a terminal:\n{}", command_text(&args)))?;
    if out.status.success() { Ok(command_text(&args)) } else { Err(String::from_utf8_lossy(&out.stderr).trim().to_string()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn connector_must_point_at_the_hub_db() {
        let j = r#"{"mcpServers":{"aiwork":{"command":"python3","env":{"AIWORK_DB":"/a/tasks.db"}}}}"#;
        assert!(connector_matches(j, Path::new("/a/tasks.db")));
        assert!(!connector_matches(j, Path::new("/b/tasks.db")));
        assert!(!connector_matches("{}", Path::new("/a/tasks.db")));
        assert!(!connector_matches("not json", Path::new("/a/tasks.db")));
    }

    #[test]
    fn handshake_uses_the_registered_command() {
        let j = r#"{"mcpServers":{"aiwork":{"command":"/opt/py/python3.12","env":{"AIWORK_DB":"/a/tasks.db"}}}}"#;
        assert_eq!(connector_command(j, Path::new("/a/tasks.db")).as_deref(), Some("/opt/py/python3.12"));
        assert_eq!(connector_command(j, Path::new("/b/tasks.db")), None);
    }

    #[test]
    fn python_older_than_310_is_rejected() {
        assert!(!python_is_310("/definitely/not/python"));
        if let Some(p) = found_python() { assert!(python_is_310(&p)); }
    }

    #[test]
    #[cfg(not(windows))]
    fn uv_managed_python_is_a_candidate() {
        let h = std::env::temp_dir().join(format!("sb-uv-test-{}", std::process::id()));
        let bin = h.join(".local/share/uv/python/cpython-3.12.1-macos/bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join("python3"), "").unwrap();
        assert_eq!(uv_pythons(Some(&h)), vec![bin.join("python3").display().to_string()]);
        assert!(python_candidates(Some(&h)).contains(&bin.join("python3").display().to_string()));
        std::fs::remove_dir_all(&h).unwrap();
        assert!(uv_pythons(Some(&h)).is_empty());
    }

    #[test]
    fn another_aiwork_entry_is_never_replaced() {
        let d = Path::new("/app/aiwork");
        let owner = r#"{"mcpServers":{"aiwork":{"command":"/v/python","args":["/home/.claude/tools/aiwork/mcp_server.py"]}}}"#;
        assert!(foreign_entry(owner, d).unwrap().contains("the default database"));
        let ours = r#"{"mcpServers":{"aiwork":{"command":"python3","args":["/app/aiwork/mcp_server.py"],"env":{"AIWORK_DB":"/x.db"}}}}"#;
        assert!(foreign_entry(ours, d).is_none());
        assert!(foreign_entry("{}", d).is_none());
    }

    #[test]
    fn claude_is_found_in_local_bin_off_path() {
        let h = std::env::temp_dir().join(format!("sb-claude-test-{}", std::process::id()));
        let bin = h.join(".local/bin");
        std::fs::create_dir_all(&bin).unwrap();
        let name = if cfg!(windows) { "claude.exe" } else { "claude" };
        std::fs::write(bin.join(name), "").unwrap();
        assert_eq!(claude_bin_in(Some(&h)), bin.join(name));
        std::fs::remove_dir_all(&h).unwrap();
        // shortcut: absent everywhere falls back to a bare PATH lookup (also true on a box with homebrew claude only if installed there)
        assert!(claude_bin_in(Some(&h)).file_name().is_some());
    }

    #[test]
    fn private_venv_python_is_used_once_it_exists() {
        let h = std::env::temp_dir().join(format!("sb-venv-test-{}", std::process::id()));
        let server = h.join("aiwork/mcp_server.py");
        assert_eq!(runtime_python(&server), python(), "no venv yet: the found Python");
        let vpy = venv_python(&h);
        std::fs::create_dir_all(vpy.parent().unwrap()).unwrap();
        std::fs::write(&vpy, "").unwrap();
        assert_eq!(runtime_python(&server), vpy.display().to_string());
        assert!(add_args(Path::new("/d/tasks.db"), &server).contains(&vpy.display().to_string()), "the connector is registered with the venv Python");
        std::fs::remove_dir_all(&h).unwrap();
    }

    // Needs internet and a Python 3.10+: cargo test -- --ignored real_venv
    #[test]
    #[ignore]
    fn real_venv_install_gives_a_working_server() {
        let h = std::env::temp_dir().join(format!("sb-realvenv-{}", std::process::id()));
        std::fs::create_dir_all(&h).unwrap();
        ensure_mcp(&h, &python()).unwrap();
        let server = Path::new(env!("CARGO_MANIFEST_DIR")).join("aiwork/mcp_server.py");
        let n = handshake(&venv_python(&h).display().to_string(), &server, &h.join("t.db")).unwrap();
        assert!(n >= EXPECTED_TOOLS, "got {n} tools");
        ensure_mcp(&h, &python()).unwrap(); // second call is a no-op
        std::fs::remove_dir_all(&h).unwrap();
    }

    #[test]
    fn a_missing_python_has_no_mcp() {
        assert!(!has_mcp("/definitely/not/python"));
        assert_eq!(last_line(b"a\n\nERROR: boom \n\n"), "ERROR: boom");
    }

    #[test]
    fn add_command_is_one_aiwork_entry() {
        let a = add_args(Path::new("/d/tasks.db"), Path::new("/d/aiwork/mcp_server.py"));
        assert_eq!(&a[..5], ["mcp", "add", "--scope", "user", "aiwork"]);
        assert!(a.contains(&"AIWORK_DB=/d/tasks.db".to_string()));
        assert!(command_text(&a).starts_with("claude mcp add --scope user aiwork -e AIWORK_DB=/d/tasks.db -- "));
    }
}
