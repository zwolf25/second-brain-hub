use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// One skill pack (= one plugin) with its on/off state, read from the vault's generated
/// `skills-repo/skills-catalog.json` plus the user's own Claude Code settings. Read-only:
/// the Hub never writes `settings.json` here.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct PackInfo {
    pub plugin: String,
    pub label: String,
    pub description: String,
    pub core: bool,
    pub parent: Option<String>,
    pub prerequisites: Option<String>,
    /// "on", "off" (installed, switched off) or "not_installed".
    pub state: String,
    pub skills: Vec<PackSkill>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct PackSkill {
    pub name: String,
    pub description: String,
    /// Date the skill first appeared in the catalog; None for skills that predate it.
    pub added: Option<String>,
}

#[derive(Deserialize)]
struct Catalog {
    #[serde(default)]
    packs: Vec<CatalogPack>,
    #[serde(default)]
    skills: Vec<CatalogSkill>,
}

#[derive(Deserialize)]
struct CatalogPack {
    plugin: String,
    #[serde(default)]
    label: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    core: bool,
    parent: Option<String>,
    prerequisites: Option<String>,
}

#[derive(Deserialize)]
struct CatalogSkill {
    skill: String,
    plugin: String,
    #[serde(default)]
    description: String,
    added: Option<String>,
}

#[derive(Deserialize)]
struct Installed {
    #[serde(default)]
    plugins: HashMap<String, serde_json::Value>,
}

#[derive(Deserialize)]
struct Settings {
    #[serde(default, rename = "enabledPlugins")]
    enabled_plugins: HashMap<String, bool>,
}

/// None when the catalog is missing or unreadable: the caller shows the flat skill list
/// with no switches. A missing `settings.json` or `installed_plugins.json` is not an error:
/// a plugin is "on" unless `enabledPlugins` says false, and "not_installed" only when
/// `installed_plugins.json` is readable and lacks it.
pub fn list_packs(shared_vault_root: &Path, home: &Path) -> Option<Vec<PackInfo>> {
    let raw = std::fs::read_to_string(shared_vault_root.join("skills-repo/skills-catalog.json")).ok()?;
    let catalog: Catalog = serde_json::from_str(&raw).ok()?;
    let installed: Option<Installed> = std::fs::read_to_string(home.join(".claude/plugins/installed_plugins.json"))
        .ok()
        .and_then(|r| serde_json::from_str(&r).ok());
    let enabled: HashMap<String, bool> = std::fs::read_to_string(home.join(".claude/settings.json"))
        .ok()
        .and_then(|r| serde_json::from_str::<Settings>(&r).ok())
        .map(|s| s.enabled_plugins)
        .unwrap_or_default();

    Some(
        catalog
            .packs
            .into_iter()
            .map(|p| {
                let key = format!("{}@sc-pm-skills", p.plugin);
                let state = if installed.as_ref().is_some_and(|i| !i.plugins.contains_key(&key)) {
                    "not_installed"
                } else if enabled.get(&key) == Some(&false) {
                    "off"
                } else {
                    "on"
                };
                let skills = catalog
                    .skills
                    .iter()
                    .filter(|s| s.plugin == p.plugin)
                    .map(|s| PackSkill { name: s.skill.clone(), description: s.description.clone(), added: s.added.clone() })
                    .collect();
                PackInfo {
                    label: if p.label.is_empty() { p.plugin.clone() } else { p.label },
                    plugin: p.plugin,
                    description: p.description,
                    core: p.core,
                    parent: p.parent,
                    prerequisites: p.prerequisites,
                    state: state.to_string(),
                    skills,
                }
            })
            .collect(),
    )
}

/// Run `claude <args>` with no shell and a 30 s limit. Errors carry the exact command so the user can run it by hand.
fn run_claude(claude: &Path, args: &[&str]) -> Result<(), String> {
    let manual = format!("claude {}", args.join(" "));
    let mut cmd = Command::new(claude);
    cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn().map_err(|_| format!("The `claude` command was not found. Run this yourself in a terminal:\n{manual}"))?;
    let start = Instant::now();
    loop {
        if child.try_wait().map_err(|e| e.to_string())?.is_some() {
            break;
        }
        if start.elapsed() > Duration::from_secs(30) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("`{manual}` did not finish in 30 seconds."));
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    if !out.status.success() {
        let msg = String::from_utf8_lossy(if out.stderr.is_empty() { &out.stdout } else { &out.stderr }).trim().to_string();
        return Err(if msg.is_empty() { format!("`{manual}` failed.") } else { msg });
    }
    Ok(())
}

/// Install a catalog pack that `installed_plugins.json` does not list. Only for state "not_installed": an installed pack
/// (on or off) is never touched, so this cannot re-enable a disabled plugin or move versions. The marketplace is refreshed first
/// because a new pack is often newer than the local copy; a failed refresh is ignored (the install then reports the real problem).
pub fn install(shared_vault_root: &Path, home: &Path, claude: &Path, plugin: &str) -> Result<Vec<PackInfo>, String> {
    let packs = list_packs(shared_vault_root, home).ok_or("The pack list could not be read, so nothing was changed.")?;
    let pack = packs.iter().find(|p| p.plugin == plugin).ok_or_else(|| format!("{plugin} is not a known pack, so nothing was changed."))?;
    if pack.state != "not_installed" {
        return Err(format!("{} is already installed, so nothing was changed.", pack.label));
    }
    let _ = run_claude(claude, &["plugin", "marketplace", "update", "sc-pm-skills"]);
    run_claude(claude, &["plugin", "install", &format!("{plugin}@sc-pm-skills")])?;
    let after = list_packs(shared_vault_root, home).ok_or("The pack list could not be re-read after the install.")?;
    match after.iter().find(|p| p.plugin == plugin) {
        Some(p) if p.state != "not_installed" => Ok(after),
        _ => Err(format!("The command finished but {plugin} is still not installed. Run `claude plugin install {plugin}@sc-pm-skills` in a terminal and check its output.")),
    }
}

/// Turn a pack on or off with the Claude CLI: `claude plugin enable|disable <plugin>@sc-pm-skills`, no shell, 30 s limit.
/// The name must be a pack in the catalog (the CLI exits 0 and writes junk keys for an unknown name), Core cannot be turned
/// off, and a plugin that is not installed is refused here: `install` would re-enable a disabled plugin and change versions,
/// so only `install` below runs it, and only for a pack that is not installed. The state is re-read afterwards and returned; the Hub never writes `settings.json` itself.
pub fn set_enabled(shared_vault_root: &Path, home: &Path, claude: &Path, plugin: &str, enable: bool) -> Result<Vec<PackInfo>, String> {
    let packs = list_packs(shared_vault_root, home).ok_or("The pack list could not be read, so nothing was changed.")?;
    let pack = packs.iter().find(|p| p.plugin == plugin).ok_or_else(|| format!("{plugin} is not a known pack, so nothing was changed."))?;
    if pack.core && !enable {
        return Err("Core stays on: the doctor, inbox and skill-finder live there.".into());
    }
    if pack.state == "not_installed" {
        return Err(format!("{} is not installed. See ONBOARDING section 3a, or ask Claude to run skill-finder.", pack.label));
    }
    let target = format!("{plugin}@sc-pm-skills");
    let verb = if enable { "enable" } else { "disable" };
    run_claude(claude, &["plugin", verb, &target])?;
    let after = list_packs(shared_vault_root, home).ok_or("The pack list could not be re-read after the change.")?;
    let want = if enable { "on" } else { "off" };
    match after.iter().find(|p| p.plugin == plugin) {
        Some(p) if p.state == want => Ok(after),
        _ => Err(format!("The command finished but {plugin} is not {want}. Run `claude plugin {verb} {target}` in a terminal and check its output.")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup(settings: Option<&str>, installed: Option<&str>) -> (tempfile::TempDir, tempfile::TempDir) {
        let vault = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(vault.path().join("skills-repo")).unwrap();
        std::fs::write(
            vault.path().join("skills-repo/skills-catalog.json"),
            r#"{"packs":[
                {"plugin":"core-p","label":"Core","core":true,"description":"c"},
                {"plugin":"opt-p","label":"Optional","description":"o","prerequisites":"LibreOffice"},
                {"plugin":"new-p","label":"Newer","description":"n","parent":"opt-p"}],
               "skills":[
                {"skill":"a","plugin":"core-p","description":"da","added":null},
                {"skill":"b","plugin":"opt-p","description":"db","added":"2026-12-23"}]}"#,
        )
        .unwrap();
        let home = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(home.path().join(".claude/plugins")).unwrap();
        if let Some(s) = settings {
            std::fs::write(home.path().join(".claude/settings.json"), s).unwrap();
        }
        if let Some(i) = installed {
            std::fs::write(home.path().join(".claude/plugins/installed_plugins.json"), i).unwrap();
        }
        (vault, home)
    }

    #[test]
    fn state_on_off_and_not_installed() {
        let (v, h) = setup(
            Some(r#"{"enabledPlugins":{"opt-p@sc-pm-skills":false,"core-p@sc-pm-skills":true}}"#),
            Some(r#"{"plugins":{"core-p@sc-pm-skills":[{}],"opt-p@sc-pm-skills":[{}]}}"#),
        );
        let packs = list_packs(v.path(), h.path()).unwrap();
        let st: Vec<_> = packs.iter().map(|p| (p.plugin.as_str(), p.state.as_str())).collect();
        assert_eq!(st, vec![("core-p", "on"), ("opt-p", "off"), ("new-p", "not_installed")]);
        assert!(packs[0].core);
        assert_eq!(packs[1].prerequisites.as_deref(), Some("LibreOffice"));
        assert_eq!(packs[2].parent.as_deref(), Some("opt-p"));
        assert_eq!(packs[1].skills[0].added.as_deref(), Some("2026-12-23"));
        assert_eq!(packs[0].skills[0].added, None);
    }

    #[test]
    fn unreadable_state_files_mean_on_and_missing_catalog_means_none() {
        let (v, h) = setup(None, None);
        let packs = list_packs(v.path(), h.path()).unwrap();
        assert!(packs.iter().all(|p| p.state == "on"));
        std::fs::remove_file(v.path().join("skills-repo/skills-catalog.json")).unwrap();
        assert!(list_packs(v.path(), h.path()).is_none());
    }

    #[cfg(unix)]
    fn fake_claude(dir: &Path, body: &str) -> std::path::PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let p = dir.join("claude");
        std::fs::write(&p, format!("#!/bin/sh\n{body}\n")).unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        p
    }

    #[test]
    fn refuses_unknown_core_off_and_not_installed_without_running_anything() {
        let (v, h) = setup(None, Some(r#"{"plugins":{"core-p@sc-pm-skills":[{}],"opt-p@sc-pm-skills":[{}]}}"#));
        let never = Path::new("/nonexistent/claude");
        assert!(set_enabled(v.path(), h.path(), never, "nope", true).unwrap_err().contains("not a known pack"));
        assert!(set_enabled(v.path(), h.path(), never, "opt-p@x;rm", true).unwrap_err().contains("not a known pack"));
        assert!(set_enabled(v.path(), h.path(), never, "core-p", false).unwrap_err().contains("Core stays on"));
        assert!(set_enabled(v.path(), h.path(), never, "new-p", true).unwrap_err().contains("not installed"));
        assert!(set_enabled(v.path(), h.path(), never, "opt-p", false).unwrap_err().contains("`claude` command was not found"));
    }

    #[test]
    fn a_missing_claude_command_gives_the_manual_command() {
        let (v, h) = setup(None, Some(r#"{"plugins":{"core-p@sc-pm-skills":[{}],"opt-p@sc-pm-skills":[{}]}}"#));
        let e = set_enabled(v.path(), h.path(), Path::new("/nonexistent/claude"), "opt-p", false).unwrap_err();
        assert!(e.contains("not found") && e.contains("claude plugin disable opt-p@sc-pm-skills"), "{e}");
    }

    #[cfg(unix)]
    #[test]
    fn runs_the_cli_then_rereads_state_and_shows_failures() {
        let (v, h) = setup(None, Some(r#"{"plugins":{"core-p@sc-pm-skills":[{}],"opt-p@sc-pm-skills":[{}]}}"#));
        let settings = h.path().join(".claude/settings.json");
        let ok = fake_claude(h.path(), &format!(r#"echo '{{"enabledPlugins":{{"opt-p@sc-pm-skills":false}}}}' > {}"#, settings.display()));
        let after = set_enabled(v.path(), h.path(), &ok, "opt-p", false).unwrap();
        assert_eq!(after.iter().find(|p| p.plugin == "opt-p").unwrap().state, "off");
        // exits 0 but changed nothing: reported, not trusted
        let noop = fake_claude(h.path(), "exit 0");
        assert!(set_enabled(v.path(), h.path(), &noop, "opt-p", true).unwrap_err().contains("is not on"));
        // CLI refusal: its own stderr is shown
        let bad = fake_claude(h.path(), "echo 'Cannot disable core: needed by x' >&2; exit 1");
        assert_eq!(set_enabled(v.path(), h.path(), &bad, "opt-p", false).unwrap_err(), "Cannot disable core: needed by x");
    }

    #[cfg(unix)]
    #[test]
    fn install_only_runs_for_a_pack_that_is_not_installed() {
        let (v, h) = setup(None, Some(r#"{"plugins":{"core-p@sc-pm-skills":[{}],"opt-p@sc-pm-skills":[{}]}}"#));
        let never = Path::new("/nonexistent/claude");
        assert!(install(v.path(), h.path(), never, "nope").unwrap_err().contains("not a known pack"));
        assert!(install(v.path(), h.path(), never, "opt-p").unwrap_err().contains("already installed"));
        let installed = h.path().join(".claude/plugins/installed_plugins.json");
        let ok = fake_claude(h.path(), &format!(r#"[ "$2" = install ] && echo '{{"plugins":{{"core-p@sc-pm-skills":[{{}}],"opt-p@sc-pm-skills":[{{}}],"new-p@sc-pm-skills":[{{}}]}}}}' > {}"#, installed.display()));
        let after = install(v.path(), h.path(), &ok, "new-p").unwrap();
        assert_eq!(after.iter().find(|p| p.plugin == "new-p").unwrap().state, "on");
        // exits 0 but nothing installed: reported, not trusted
        let (v2, h2) = setup(None, Some(r#"{"plugins":{"core-p@sc-pm-skills":[{}]}}"#));
        let noop = fake_claude(h2.path(), "exit 0");
        assert!(install(v2.path(), h2.path(), &noop, "new-p").unwrap_err().contains("still not installed"));
    }
}
