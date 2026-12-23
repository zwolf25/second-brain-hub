#!/usr/bin/env python3
"""Watch the CI run for a pushed Hub release and verify it is live (hub-release step 8). Stdlib + gh + curl.

  python3 scripts/release_watch.py [--sha SHA] [--timeout SECONDS] [--once]
  python3 scripts/release_watch.py --selftest

Finds the Build run for the commit (default HEAD), waits for it to finish, then checks EVERY job:
a cancelled or skipped job counts as a failed release (the `manifest` job writes latest.json and is
skipped when any build fails). Then checks that latest.json returns 200 and carries the version in
tauri.conf.json. On failure it adds the last decisive log lines. Exit 0 only when `ok` is true.
--once takes one snapshot and does not wait. A full run takes about 10-25 minutes, so launch it
with run_in_background, not in the foreground. Never retries or cancels; a job queued over ~30 min
is reported as `stuck_queued` and the decision (gh run cancel, rerun --failed) stays with you.
"""
import json
import re
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LATEST = "https://github.com/zwolf25/second-brain-hub/releases/latest/download/latest.json"
STUCK_S = 1800


def sh(*a):
    return subprocess.run(list(a), cwd=ROOT, capture_output=True, text=True)


def judge(run):
    """run: gh `--json status,conclusion,jobs`. Returns (done, ok, bad_jobs)."""
    jobs = run.get("jobs", [])
    done = run.get("status") == "completed"
    bad = [f'{j["name"]}: {j.get("conclusion") or j.get("status")}' for j in jobs if j.get("conclusion") != "success"]
    return done, done and run.get("conclusion") == "success" and bool(jobs) and not bad, bad


def find_run(sha, wait_s):
    end = time.time() + wait_s
    while True:
        r = sh("gh", "run", "list", "--commit", sha, "--workflow", "Build", "--json", "databaseId", "--limit", "1")
        runs = json.loads(r.stdout or "[]")
        if runs or time.time() > end:
            return runs[0]["databaseId"] if runs else None
        time.sleep(10)


def log_tail(rid):
    t = sh("gh", "run", "view", str(rid), "--log-failed").stdout.splitlines()
    hits = [l for l in t if re.search(r"error|failed|panic|denied|exit code", l, re.I)]
    return [re.sub(r"^\S+\s+\S+\s+\S+\s+", "", l)[:240] for l in (hits or t)[-6:]]


def live_check(version):
    try:
        with urllib.request.urlopen(LATEST, timeout=30) as r:
            body = json.loads(r.read())
            return {"status": r.status, "latest_json_version": body.get("version"), "matches": body.get("version") == version}
    except Exception as ex:
        return {"status": None, "error": str(ex)[:200], "matches": False}


def watch(sha, timeout, once):
    version = json.loads((ROOT / "src-tauri/tauri.conf.json").read_text())["version"]
    rid = find_run(sha, 0 if once else 120)
    if rid is None:
        return {"ok": False, "reason": "no Build run for this commit (not pushed, or CI not started)", "sha": sha}
    end, started = time.time() + timeout, time.time()
    while True:
        run = json.loads(sh("gh", "run", "view", str(rid), "--json", "status,conclusion,jobs,url").stdout or "{}")
        done, ok, bad = judge(run)
        queued = [j["name"] for j in run.get("jobs", []) if j.get("status") == "queued"]
        if done or once or time.time() > end:
            break
        if queued and time.time() - started > STUCK_S and len(queued) == len(run.get("jobs", [])):
            return {"ok": False, "reason": "stuck_queued", "run": rid, "queued": queued, "url": run.get("url"),
                    "hint": f"gh run cancel {rid}; gh run rerun {rid} --failed"}
        time.sleep(30)
    out = {"ok": False, "run": rid, "url": run.get("url"), "status": run.get("status"), "version": version, "bad_jobs": bad}
    if not done:
        out["reason"] = "still running" if once else "timeout"
    elif not ok:
        out["reason"], out["log_tail"] = "failed", log_tail(rid)
    else:
        out["live"] = live_check(version)
        out["ok"] = out["live"]["status"] == 200 and out["live"]["matches"]
        if not out["ok"]:
            out["reason"] = "latest.json not live or wrong version (can lag a minute after the run)"
    return out


def selftest():
    j = lambda *c: {"status": "completed", "conclusion": c[0], "jobs": [{"name": f"j{i}", "conclusion": x} for i, x in enumerate(c[1:])]}
    assert judge(j("success", "success", "success", "success"))[1]
    d, ok, bad = judge(j("success", "success", "skipped"))
    assert d and not ok and bad == ["j1: skipped"], "skipped job must fail the release"
    assert not judge(j("success", "cancelled"))[1] and not judge(j("success"))[1], "no jobs is not a pass"
    assert judge({"status": "in_progress", "jobs": [{"name": "a", "status": "in_progress"}]})[0] is False
    print("release_watch selftest ok")


if __name__ == "__main__":
    a = sys.argv[1:]
    if a[:1] == ["--selftest"]:
        selftest()
    else:
        arg = lambda k, d: a[a.index(k) + 1] if k in a else d  # noqa: E731
        res = watch(arg("--sha", sh("git", "rev-parse", "HEAD").stdout.strip()), int(arg("--timeout", 3000)), "--once" in a)
        print(json.dumps(res, indent=1))
        sys.exit(0 if res["ok"] else 1)
