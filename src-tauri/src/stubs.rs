//! Stuck OneDrive stub copies (F-25). On a view-only folder OneDrive can leave a 0-byte copy named
//! `<name>-<HOSTNAME>.<ext>` ("can't be uploaded, no permission"). The folder and file are locked
//! (`uchg`), so a plain delete fails. This finds the safe-to-remove ones and removes them.
//! A stub qualifies only if it is a 0-byte file whose name ends in this Mac's hostname and whose
//! original (same name without the suffix) exists next to it. Anything else is never touched.
//! Cleanup is macOS only: `uchg`/`chflags` do not exist on Windows (no Windows reports yet).

use serde::Serialize;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Stub {
    pub rel: String,
    /// The folder is locked, so cleanup unlocks it and locks it again afterwards.
    pub locked: bool,
}

/// `deck-x-HOST.md` -> `deck-x.md`. None when the name has no hostname suffix.
pub fn original_name(name: &str, host: &str) -> Option<String> {
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    };
    let suffix = format!("-{host}");
    let cut = stem.len().checked_sub(suffix.len())?;
    (cut > 0 && stem.is_char_boundary(cut) && stem[cut..].eq_ignore_ascii_case(&suffix)).then(|| format!("{}{ext}", &stem[..cut]))
}

/// This Mac's short hostname, the suffix OneDrive appends.
pub fn hostname() -> Option<String> {
    let out = std::process::Command::new("hostname").arg("-s").output().ok()?;
    let h = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (!h.is_empty()).then_some(h)
}

#[cfg(target_os = "macos")]
fn is_locked(p: &Path) -> bool {
    use std::os::macos::fs::MetadataExt;
    std::fs::metadata(p).map(|m| m.st_flags() & 0x2 != 0).unwrap_or(false) // UF_IMMUTABLE
}
#[cfg(not(target_os = "macos"))]
fn is_locked(_: &Path) -> bool {
    false
}

/// Full paths of qualifying stubs under `root`.
fn find(root: &Path, host: &str) -> Vec<PathBuf> {
    WalkDir::new(root)
        .follow_links(false)
        .into_iter()
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_file())
        .filter(|e| {
            let name = e.file_name().to_string_lossy();
            e.metadata().map(|m| m.len() == 0).unwrap_or(false)
                && original_name(&name, host).is_some_and(|o| e.path().with_file_name(o).is_file())
        })
        .map(|e| e.into_path())
        .collect()
}

pub fn scan(root: &Path, host: &str) -> Vec<Stub> {
    find(root, host)
        .into_iter()
        .map(|p| Stub {
            rel: p.strip_prefix(root).unwrap_or(&p).to_string_lossy().replace(std::path::MAIN_SEPARATOR, "/"),
            locked: p.parent().is_some_and(is_locked),
        })
        .collect()
}

fn chflags(flag: &str, p: &Path) -> Result<(), String> {
    match std::process::Command::new("chflags").arg(flag).arg(p).status() {
        Ok(s) if s.success() => Ok(()),
        _ => Err(format!("chflags {flag} failed for {}", p.display())),
    }
}

/// Removes the qualifying stubs, re-checked now rather than trusting an earlier list. A locked
/// folder is unlocked for the delete and locked again even when the delete fails. Returns the count removed.
pub fn clean(root: &Path, host: &str) -> Result<usize, String> {
    if cfg!(not(target_os = "macos")) {
        return Err("Cleanup is only available on a Mac.".into());
    }
    let mut by_dir: BTreeMap<PathBuf, Vec<PathBuf>> = BTreeMap::new();
    for p in find(root, host) {
        if let Some(d) = p.parent() {
            by_dir.entry(d.to_path_buf()).or_default().push(p);
        }
    }
    let (mut removed, mut errs) = (0, Vec::new());
    for (dir, files) in by_dir {
        let locked = is_locked(&dir);
        if locked {
            if let Err(e) = chflags("nouchg", &dir) {
                errs.push(e);
                continue;
            }
        }
        for f in files {
            let _ = chflags("nouchg", &f); // the stub itself is locked too; fine if it is not
            match std::fs::remove_file(&f) {
                Ok(()) => removed += 1,
                Err(e) => errs.push(format!("{}: {e}", f.display())),
            }
        }
        if locked {
            if let Err(e) = chflags("uchg", &dir) {
                errs.push(format!("{e} (folder left unlocked, run: chflags uchg \"{}\")", dir.display()));
            }
        }
    }
    if errs.is_empty() { Ok(removed) } else { Err(format!("Removed {removed}. Problems: {}", errs.join("; "))) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names() {
        assert_eq!(original_name("deck-x-D9G9PHF4WC.md", "D9G9PHF4WC").as_deref(), Some("deck-x.md"));
        assert_eq!(original_name("FR-1-p9-20261123T012352-d9g9phf4wc.json", "D9G9PHF4WC").as_deref(), Some("FR-1-p9-20261123T012352.json"));
        assert_eq!(original_name("notes.md", "D9G9PHF4WC"), None);
        assert_eq!(original_name("-D9G9PHF4WC.md", "D9G9PHF4WC"), None); // nothing before the suffix
        assert_eq!(original_name("é", "D9G9PHF4WC"), None);
    }

    #[test]
    fn only_empty_stubs_with_an_original_qualify() {
        let t = tempfile::tempdir().unwrap();
        let d = t.path().join("deck-style");
        std::fs::create_dir(&d).unwrap();
        let w = |n: &str, c: &str| std::fs::write(d.join(n), c).unwrap();
        w("a.md", "original");
        w("a-HOST.md", ""); // stub: qualifies
        w("b-HOST.md", ""); // no original: kept
        w("c.md", "original");
        w("c-HOST.md", "has content"); // not empty: kept
        w("d.md", "original");
        w("d-OTHER.md", ""); // another machine: kept
        assert_eq!(scan(t.path(), "HOST"), vec![Stub { rel: "deck-style/a-HOST.md".into(), locked: false }]);
        if cfg!(target_os = "macos") {
            assert_eq!(clean(t.path(), "HOST"), Ok(1));
            assert!(!d.join("a-HOST.md").exists() && d.join("a.md").exists() && d.join("b-HOST.md").exists() && d.join("c-HOST.md").exists());
        } else {
            assert!(clean(t.path(), "HOST").is_err());
        }
    }
}
