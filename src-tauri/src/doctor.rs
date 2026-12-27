//! Doctor page: runs the shared vault's `doctor-scan.py` and renders its JSON, plus a few Hub-native checks.
//! One source of truth for scripted checks: a new check in the script shows up here with no Hub release.
//! `evaluate` is pure (script outcome + native findings in, report out); `run_script` does the process work.
use serde::Serialize;
use serde_json::Value;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const SCRIPT_SCHEMA: i64 = 1;
const SCRIPT_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Finding {
    pub id: String,
    pub group: String,
    /// "red" | "yellow" | "info"
    pub severity: &'static str,
    pub title: String,
    pub detail: String,
    pub steps: Vec<String>,
    /// Buttons on the card: a one-click fix and/or a link to the Hub page that owns the thing.
    pub actions: Vec<Action>,
}

/// `kind`: "claude" (open Claude with `arg` as the prompt), "page" (open Hub view `arg`), "reindex", "todos_setup".
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Action {
    pub kind: &'static str,
    pub label: String,
    pub arg: String,
}

/// Plugins card button: names come from detail lines like "drifted: sc-doc-skills installed 1, repo 2".
fn plugin_actions(detail: &str) -> Vec<Action> {
    let names: Vec<&str> = detail.lines().filter_map(|l| l.split_once(": ")).filter_map(|(_, r)| r.split_whitespace().next()).collect();
    let missing = detail.starts_with("missing:");
    if names.is_empty() {
        return vec![];
    }
    let verb = if missing { "Install" } else { "Update" };
    vec![
        Action { kind: "claude", label: format!("{verb} in Claude"), arg: format!("{verb} these Second Brain plugins: {}", names.join(", ")) },
        Action { kind: "page", label: "Open Skills page".into(), arg: "skills".into() },
    ]
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Check {
    pub group: String,
    pub label: String,
    /// "g" ok | "y" warn | "r" bad | "i" info (shown as a card, not counted, not listed as passed)
    pub state: &'static str,
}

#[derive(Serialize, Clone, Debug)]
pub struct Report {
    /// "ok" | "yellow" | "red"
    pub worst: &'static str,
    pub findings: Vec<Finding>,
    pub checks: Vec<Check>,
    pub platform: &'static str,
    pub checked_at: u64,
}

pub enum Outcome {
    Ok(String),
    NoPython,
    NoScript,
    Failed(String),
}

/// Script check key -> (group, label when it passes, severity of a raw item). `self_check` is owner-only and not shown.
const KEYS: [(&str, &str, &str, &str); 11] = [
    ("claude_cli", "Claude setup", "Claude CLI found", "red"),
    ("marketplace", "Claude setup", "Plugin marketplace registered", "red"),
    ("hook", "Claude setup", "Inbox hook wired", "yellow"),
    ("usage_hook", "Claude setup", "Usage hook healthy", "yellow"),
    ("plugins", "Plugins", "Plugins installed and current", "yellow"),
    ("template", "Vault", "CLAUDE.md matches the template", "yellow"),
    ("vault_folders", "Vault", "Vault folders present", "red"),
    ("inbox", "Claude setup", "Inbox profile set up", "yellow"),
    ("windows", "Claude setup", "Windows setup (unverified)", "yellow"),
    ("tools", "Claude setup", "RTK installed and wired", "yellow"),
    ("conflicts", "Vault", "No OneDrive conflict copies", "info"),
];

fn f(id: &str, group: &str, severity: &'static str, title: &str, detail: &str, steps: &[&str]) -> Finding {
    Finding { id: id.into(), group: group.into(), severity, title: title.into(), detail: detail.into(), steps: steps.iter().map(|s| s.to_string()).collect(), actions: vec![] }
}

pub const RUN_DOCTOR: &str = "Press Run full doctor in Claude.";

/// Pure. Fallbacks keep an old or newer script from breaking the page: an item without `title`/`steps` becomes a generic
/// yellow finding showing its raw text; an unknown `schema` adds a yellow "update the Hub" note but still lists items.
pub fn evaluate(outcome: Outcome, mut native: Vec<Finding>, native_checks: Vec<Check>, now: u64) -> Report {
    let mut findings = vec![];
    let mut checks = vec![];
    match outcome {
        Outcome::NoPython => findings.push(f("no_python", "Doctor", "yellow", "Doctor checks need Python 3",
            "The vault scan is a Python script. The Hub's own checks below still ran.",
            &["Install Python 3 from python.org (on Windows tick \"Add python.exe to PATH\").", "Press Refresh at the top.", RUN_DOCTOR])),
        Outcome::NoScript => findings.push(f("no_script", "Doctor", "red", "Doctor script not found in the shared vault",
            "skills-repo/scripts/doctor-scan.py is missing, so the vault may not be synced yet.",
            &["Check OneDrive is syncing the Second Brain folder.", "Press Refresh at the top.", RUN_DOCTOR])),
        Outcome::Failed(why) => findings.push(f("scan_failed", "Doctor", "red", "Doctor scan failed", &why,
            &["Press Refresh at the top.", "If it keeps failing, use Copy details and send them to the Second Brain owner."])),
        Outcome::Ok(text) => match serde_json::from_str::<Value>(&text) {
            Ok(Value::Object(map)) => {
                if map.get("schema").and_then(Value::as_i64).unwrap_or(0) != SCRIPT_SCHEMA {
                    findings.push(f("schema", "Doctor", "yellow", "This Hub is older than the doctor script",
                        "Some findings below show raw text.", &["Update the Hub from Settings."]));
                }
                for (key, group, label, sev) in KEYS {
                    let Some(chk) = map.get(key) else { continue };
                    let items: Vec<&str> = chk.get("items").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
                    let rich = chk.get("findings").and_then(Value::as_array);
                    for (n, raw) in items.iter().enumerate() {
                        let r = rich.and_then(|a| a.get(n));
                        let title = r.and_then(|r| r.get("title")).and_then(Value::as_str);
                        let steps: Vec<String> = r.and_then(|r| r.get("steps")).and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect()).unwrap_or_default();
                        // A missing plugin is a real gap; drift and empty caches are yellow.
                        let sev = if key == "plugins" && raw.starts_with("missing:") { "red" } else { sev };
                        // Same check, same title (e.g. a dozen missing template sections): one card, one line per item.
                        if let Some(prev) = findings.iter_mut().find(|p| p.id.starts_with(&format!("{key}:")) && p.severity == sev && Some(p.title.as_str()) == title) {
                            prev.detail.push('\n');
                            prev.detail.push_str(raw);
                            continue;
                        }
                        findings.push(match title {
                            Some(t) if !steps.is_empty() => Finding { id: format!("{key}:{n}"), group: group.into(), severity: sev, title: t.into(), detail: (*raw).into(), steps, actions: vec![] },
                            _ => f(&format!("{key}:{n}"), group, "yellow", &format!("{label}: needs a look"), raw, &[RUN_DOCTOR]),
                        });
                    }
                    checks.push(Check { group: group.into(), label: label.into(), state: if items.is_empty() { "g" } else if sev == "info" { "i" } else if sev == "red" { "r" } else { "y" } });
                }
            }
            _ => findings.push(f("scan_failed", "Doctor", "red", "Doctor scan failed", "The script's output could not be read.", &["Press Refresh at the top."])),
        },
    }
    for x in findings.iter_mut().filter(|x| x.id.starts_with("plugins:")) {
        x.actions = plugin_actions(&x.detail);
    }
    for x in findings.iter_mut().filter(|x| x.id.starts_with("conflicts:")) {
        x.actions = vec![
            Action { kind: "claude", label: "Run full doctor in Claude".into(), arg: "/second-brain-skills:second-brain-doctor".into() },
            Action { kind: "page", label: "Open OneDrive page".into(), arg: "onedrive".into() },
        ];
    }
    findings.append(&mut native);
    checks.extend(native_checks);
    dedupe_steps(&mut findings);
    let worst = if findings.iter().any(|x| x.severity == "red") { "red" } else if findings.iter().any(|x| x.severity == "yellow") { "yellow" } else { "ok" };
    Report { worst, findings, checks, platform: if cfg!(windows) { "windows" } else if cfg!(target_os = "macos") { "macos" } else { "other" }, checked_at: now }
}

/// A step that only says "press <button>" repeats a button the card already shows. Drop it. The shared "Run full doctor"
/// step also becomes that button, so cards without another fix get it too. A card left with no steps shows no "What to do".
fn dedupe_steps(findings: &mut [Finding]) {
    for x in findings.iter_mut() {
        if x.steps.iter().any(|t| t == RUN_DOCTOR) && !x.actions.iter().any(|a| a.kind == "claude") {
            x.actions.push(Action { kind: "claude", label: "Run full doctor in Claude".into(), arg: "/second-brain-skills:second-brain-doctor".into() });
        }
        let labels: Vec<String> = x.actions.iter().map(|a| format!("Press {}.", a.label)).collect();
        x.steps.retain(|t| !labels.contains(t) && t != RUN_DOCTOR);
    }
}

/// Runs the script with a timeout and no console flash on Windows. Callers run this off the main thread.
pub fn run_script(python: &str, script: &Path, vault: &Path) -> Outcome {
    let mut c = Command::new(python);
    c.arg("-I").arg(script).arg(vault).stdout(Stdio::piped()).stderr(Stdio::piped());
    // A Hub started from Finder or login has no shell env; Claude Code gets this from settings.json, so do the same.
    if std::env::var_os("SECOND_BRAIN_VAULT_ROOT").is_none() {
        let root = crate::config::dirs_home()
            .and_then(|h| std::fs::read_to_string(h.join(".claude/settings.json")).ok())
            .and_then(|t| serde_json::from_str::<Value>(&t).ok())
            .and_then(|v| v["env"]["SECOND_BRAIN_VAULT_ROOT"].as_str().map(String::from));
        if let Some(r) = root {
            c.env("SECOND_BRAIN_VAULT_ROOT", r);
        }
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let Ok(mut child) = c.spawn() else { return Outcome::Failed("Could not start Python.".into()) };
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if start.elapsed() > SCRIPT_TIMEOUT => { let _ = child.kill(); return Outcome::Failed("The scan took longer than a minute.".into()) }
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(e) => return Outcome::Failed(e.to_string()),
        }
    }
    let Ok(out) = child.wait_with_output() else { return Outcome::Failed("Could not read the scan output.".into()) };
    if out.status.success() {
        Outcome::Ok(String::from_utf8_lossy(&out.stdout).into())
    } else {
        let err = String::from_utf8_lossy(&out.stderr);
        Outcome::Failed(err.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("The script exited with an error.").to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const OK: &str = r#"{"schema":1,"claude_cli":{"status":"ok","items":[],"findings":[]},"plugins":{"status":"issue","items":["drifted: a installed 1, repo 2"],"findings":[{"text":"x","title":"a is behind the vault","steps":["Update a."]}]},"self_check":{"status":"issue","items":["owner only"],"findings":[]}}"#;
    fn ev(o: Outcome) -> Report { evaluate(o, vec![], vec![], 1) }

    #[test]
    fn plugin_items_share_one_card_with_update_and_page_buttons() {
        let f = r#"{"text":"","title":"Plugins are behind the vault","steps":["Update."]}"#;
        let j = format!(r#"{{"schema":1,"plugins":{{"status":"issue","items":["drifted: a installed 1, repo 2","drifted: b installed 1, repo 3"],"findings":[{f},{f}]}}}}"#);
        let r = ev(Outcome::Ok(j));
        assert_eq!(r.findings.len(), 1);
        assert_eq!(r.findings[0].actions[0].arg, "Update these Second Brain plugins: a, b");
        assert_eq!(r.findings[0].actions[1].arg, "skills");
    }

    #[test]
    fn steps_that_repeat_a_button_are_dropped() {
        let mut v = vec![
            f("a", "g", "yellow", "t", "d", &[RUN_DOCTOR]),
            f("b", "g", "yellow", "t", "d", &["Do this.", RUN_DOCTOR]),
            f("c", "g", "yellow", "t", "d", &["Press Rebuild index."]),
        ];
        v[2].actions = vec![Action { kind: "reindex", label: "Rebuild index".into(), arg: String::new() }];
        dedupe_steps(&mut v);
        assert!(v[0].steps.is_empty() && v[0].actions[0].label == "Run full doctor in Claude");
        assert_eq!(v[1].steps, vec!["Do this."]);
        assert!(v[2].steps.is_empty() && v[2].actions.len() == 1);
    }

    #[test]
    fn items_with_the_same_check_and_title_share_one_card() {
        let j = r#"{"schema":1,"template":{"status":"issue","items":["missing section: A","missing section: B"],"findings":[{"text":"","title":"CLAUDE.md differs","steps":["Run it."]},{"text":"","title":"CLAUDE.md differs","steps":["Run it."]}]}}"#;
        let r = ev(Outcome::Ok(j.into()));
        assert_eq!(r.findings.len(), 1);
        assert_eq!(r.findings[0].detail, "missing section: A\nmissing section: B");
    }

    #[test]
    fn script_findings_become_cards_and_owner_check_is_hidden() {
        let r = ev(Outcome::Ok(OK.into()));
        assert_eq!(r.worst, "yellow");
        assert_eq!(r.findings.len(), 1);
        assert_eq!(r.findings[0].title, "a is behind the vault");
        assert_eq!(r.checks.iter().map(|c| c.state).collect::<Vec<_>>(), vec!["g", "y"]);
    }
    #[test]
    fn old_script_without_titles_still_lists_raw_text_and_unknown_schema_warns() {
        let r = ev(Outcome::Ok(r#"{"hook":{"status":"issue","items":["missing: hook"]}}"#.into()));
        assert_eq!(r.findings.len(), 2);
        assert!(r.findings.iter().any(|x| x.id == "schema"));
        assert!(r.findings.iter().any(|x| x.detail == "missing: hook" && x.severity == "yellow"));
    }
    #[test]
    fn failures_never_give_a_blank_page() {
        assert_eq!(ev(Outcome::NoPython).findings[0].id, "no_python");
        assert_eq!(ev(Outcome::NoScript).worst, "red");
        assert_eq!(ev(Outcome::Failed("boom".into())).findings[0].detail, "boom");
        assert_eq!(ev(Outcome::Ok("not json".into())).findings[0].id, "scan_failed");
    }
    #[test]
    fn missing_plugin_is_red_and_native_findings_count() {
        let r = ev(Outcome::Ok(r#"{"schema":1,"plugins":{"status":"issue","items":["missing: b"],"findings":[{"text":"missing: b","title":"b not installed","steps":["Install b."]}]}}"#.into()));
        assert_eq!(r.worst, "red");
        let n = evaluate(Outcome::Ok(r#"{"schema":1}"#.into()), vec![f("idx", "Hub", "yellow", "t", "d", &["s"])], vec![], 1);
        assert_eq!(n.worst, "yellow");
        assert!(n.findings.iter().any(|x| x.id == "idx"));
    }
}
