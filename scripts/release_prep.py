#!/usr/bin/env python3
"""Release prep for hub-release steps 1, 5 and 6 (stdlib only).

  python3 scripts/release_prep.py                         report only, writes nothing
  python3 scripts/release_prep.py --bump patch|minor|major|X.Y.Z [--write]
  python3 scripts/release_prep.py --selftest

JSON: branch, ahead/behind, changed files, diffstat, whether src/ UI files changed (step 5a/5b
needed), version in tauri.conf.json and package.json (and whether they match), the proposed next
version, whether CHANGELOG.md / RELEASE_NOTES.md / BACKLOG.md are touched, and the top CHANGELOG
heading. `nothing_to_release: true` means stop (step 1). --write bumps BOTH version files in place;
Cargo.toml is not used for releases and is left alone.
"""
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
VFILES = ("src-tauri/tauri.conf.json", "package.json")
VRE = re.compile(r'("version"\s*:\s*")(\d+\.\d+\.\d+)(")')


def git(*a, root=ROOT):
    return subprocess.run(["git", *a], cwd=root, capture_output=True, text=True).stdout


def next_version(cur, how):
    if re.fullmatch(r"\d+\.\d+\.\d+", how):
        return how
    x, y, z = map(int, cur.split("."))
    return {"patch": f"{x}.{y}.{z + 1}", "minor": f"{x}.{y + 1}.0", "major": f"{x + 1}.0.0"}[how]


def read_version(root, rel):
    m = VRE.search((Path(root) / rel).read_text(encoding="utf-8"))
    return m.group(2) if m else None


def write_version(root, rel, new):
    p = Path(root) / rel
    s, n = VRE.subn(lambda m: m.group(1) + new + m.group(3), p.read_text(encoding="utf-8"), count=1)
    assert n == 1, f"no version field in {rel}"
    p.write_text(s, encoding="utf-8")


def add_release(root, version, today=None):
    """Prepend {version, date, notes} to src/releases.json (the Hub's Past releases list); replaces the same version, keeps 10."""
    import datetime
    f = Path(root) / "src/releases.json"
    rows = json.loads(f.read_text(encoding="utf-8")) if f.exists() else []
    notes = (Path(root) / "RELEASE_NOTES.md").read_text(encoding="utf-8").strip()
    rows = [{"version": version, "date": today or datetime.date.today().isoformat(), "notes": notes}] + [r for r in rows if r["version"] != version]
    f.write_text(json.dumps(rows[:10], indent=1, ensure_ascii=False) + "\n", encoding="utf-8")


def report(root, bump=None, write=False):
    root = Path(root)
    porcelain = [l for l in git("status", "--porcelain", root=root).splitlines() if l.strip()]
    files = [l[3:] for l in porcelain]
    v = {rel: read_version(root, rel) for rel in VFILES}
    cur = v[VFILES[0]]
    out = {"branch": git("branch", "--show-current", root=root).strip(), "changed": porcelain,
           "nothing_to_release": not porcelain, "versions": v, "versions_match": len(set(v.values())) == 1,
           "ui_touched": any(re.match(r"src/.*\.(html|css|js)$", f) and not f.endswith(".test.js") for f in files)}
    ab = git("rev-list", "--left-right", "--count", "@{u}...HEAD", root=root).split()
    out["behind_ahead"] = [int(n) for n in ab] if len(ab) == 2 else None
    out["diffstat"] = git("diff", "--stat", "HEAD", root=root).strip().splitlines()[-1:] or []
    for key, f in (("changelog", "CHANGELOG.md"), ("release_notes", "RELEASE_NOTES.md"), ("backlog", "BACKLOG.md")):
        out[f"{key}_touched"] = f in files
    m = re.search(r"^## (\S+)", (root / "CHANGELOG.md").read_text(encoding="utf-8"), re.M)
    out["changelog_top"] = m.group(1) if m else None
    if bump:
        new = next_version(cur, bump)
        out["next_version"] = new
        out["changelog_has_next"] = out["changelog_top"] == new
        if write:
            for rel in VFILES:
                write_version(root, rel, new)
            add_release(root, new)
            out["wrote"] = list(VFILES) + ["src/releases.json"]
    return out


def selftest():
    assert [next_version("0.28.1", h) for h in ("patch", "minor", "major", "1.2.3")] == ["0.28.2", "0.29.0", "1.0.0", "1.2.3"]
    with tempfile.TemporaryDirectory() as d:
        subprocess.run(["git", "init", "-q"], cwd=d)
        (Path(d) / "src-tauri").mkdir()
        (Path(d) / "src").mkdir()
        (Path(d) / "src-tauri/tauri.conf.json").write_text('{\n  "version": "0.1.0",\n  "x": {"version": "9.9.9"}\n}\n')
        (Path(d) / "package.json").write_text('{\n  "version": "0.1.0"\n}\n')
        (Path(d) / "CHANGELOG.md").write_text("# Log\n## 0.1.1\n- x\n")
        (Path(d) / "RELEASE_NOTES.md").write_text("Notes one.\n")
        r = report(d, "patch")
        assert r["versions_match"] and r["next_version"] == "0.1.1" and r["changelog_has_next"] and not r["nothing_to_release"]
        r = report(d, "patch", write=True)
        assert read_version(d, VFILES[0]) == read_version(d, VFILES[1]) == "0.1.1"
        rel = json.loads((Path(d) / "src/releases.json").read_text())
        assert rel[0]["version"] == "0.1.1" and rel[0]["notes"] == "Notes one."
        add_release(d, "0.1.1")
        assert len(json.loads((Path(d) / "src/releases.json").read_text())) == 1, "same version replaces, not duplicates"
        assert '"9.9.9"' in (Path(d) / VFILES[0]).read_text(), "only the first version field may change"
    print("release_prep selftest ok")


if __name__ == "__main__":
    a = sys.argv[1:]
    if a[:1] == ["--selftest"]:
        selftest()
    else:
        print(json.dumps(report(ROOT, a[a.index("--bump") + 1] if "--bump" in a else None, "--write" in a), indent=1))
