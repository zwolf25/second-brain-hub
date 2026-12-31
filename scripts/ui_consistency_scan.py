#!/usr/bin/env python3
"""Static UI consistency scan for hub-release step 5b (stdlib only, read-only).

  python3 scripts/ui_consistency_scan.py [--root DIR] [--selftest]

JSON on stdout. Checks src/styles.css, src/index.html, src/*.js:
  hardcoded_colors  color literals outside :root token blocks (in_diff = line added since HEAD)
  undefined_tokens  var(--x) with no `--x:` declaration anywhere in src (fallback noted)
  dark_gaps         tokens set in a light :root but not in any dark-mode :root
  scales            distinct font-size / border-radius values with counts, raw (non-token) values listed
  controls          key properties per rule for inputs, selects, buttons, pills/chips, dialogs
  inline_styles     style="..." counts in index.html and js templates
  modals            <dialog> vs modal-like div counts
Static only: says nothing about rendering. Judgment (fix now vs defer) stays with the reader.
"""
import json
import re
import subprocess
import sys
import tempfile
from collections import Counter
from pathlib import Path

COLOR = re.compile(r"#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(")
CTRL = re.compile(r"input|select|textarea|button|\.btn|pill|chip|badge|dialog|modal|checkbox|radio", re.I)
PROPS = ("font-size", "border-radius", "padding", "height", "border", "background", "color")


def blocks(css):
    """Yield (line, selector, body, in_media_dark, depth) for each leaf rule."""
    css = re.sub(r"/\*.*?\*/", lambda m: "\n" * m.group(0).count("\n"), css, flags=re.S)
    stack, buf, line, start = [], "", 1, 1
    for ch in css:
        if ch == "{":
            stack.append((buf.strip(), start))
            buf = ""
        elif ch == "}":
            if stack:
                sel, ln = stack.pop()
                dark = any("prefers-color-scheme: dark" in s for s, _ in stack)
                if "{" not in buf and ";" in buf or buf.strip().count(":"):
                    yield ln, sel, buf, dark
            buf = ""
        else:
            if not buf.strip() and ch.strip():
                start = line
            buf += ch
        if ch == "\n":
            line += 1


def decls(body):
    return [(k.strip(), v.strip()) for k, _, v in (d.partition(":") for d in body.split(";")) if k.strip() and v.strip()]


def added_lines(root, rel):
    try:
        out = subprocess.run(["git", "diff", "-U0", "HEAD", "--", rel], cwd=root, capture_output=True, text=True).stdout
    except OSError:
        return set()
    s = set()
    for m in re.finditer(r"^@@ -\S+ \+(\d+)(?:,(\d+))? @@", out, re.M):
        a, n = int(m.group(1)), int(m.group(2) or 1)
        s.update(range(a, a + n))
    return s


def scan(root):
    root = Path(root)
    css = (root / "src/styles.css").read_text(encoding="utf-8")
    html = (root / "src/index.html").read_text(encoding="utf-8")
    js = {p.name: p.read_text(encoding="utf-8") for p in (root / "src").glob("*.js") if not p.name.endswith(".test.js")}
    diff = added_lines(root, "src/styles.css")
    r = {"hardcoded_colors": [], "undefined_tokens": [], "dark_gaps": [], "controls": [], "modals": {}}
    light, dark, fs, br = set(), set(), Counter(), Counter()
    raw_fs, raw_br = Counter(), Counter()
    for ln, sel, body, is_dark in blocks(css):
        ds = decls(body)
        if sel == ":root":
            (dark if is_dark else light).update(k for k, _ in ds if k.startswith("--"))
        for k, v in ds:
            if sel != ":root" and COLOR.search(v):
                r["hardcoded_colors"].append({"line": ln, "selector": sel, "prop": k, "value": v, "dark_block": is_dark, "in_diff": ln in diff})
            if k == "font-size":
                fs[v] += 1
                raw_fs[v] += not v.startswith("var(")
            if k == "border-radius":
                br[v] += 1
                raw_br[v] += not v.startswith("var(")
        if sel != ":root" and CTRL.search(sel):
            keep = {k: v for k, v in ds if k in PROPS}
            if keep:
                r["controls"].append({"line": ln, "selector": sel, "dark_block": is_dark, **keep})
    declared = set(re.findall(r"(--[\w-]+)\s*:", css + html + "".join(js.values()))) | set(re.findall(r"setProperty\(\s*[\"'](--[\w-]+)", "".join(js.values())))
    for m in re.finditer(r"var\((--[\w-]+)\s*(,[^)]*)?\)", css):
        if m.group(1) not in declared:
            r["undefined_tokens"].append({"token": m.group(1), "line": css.count("\n", 0, m.start()) + 1, "fallback": bool(m.group(2))})
    r["dark_gaps"] = {"dark_only": sorted(dark - light), "light_only_count": len(light - dark)}
    r["scales"] = {"font_size": dict(fs), "border_radius": dict(br), "raw_font_size": {k: v for k, v in raw_fs.items() if v}, "raw_border_radius": {k: v for k, v in raw_br.items() if v},
                   "distinct_font_size": len(fs), "distinct_border_radius": len(br)}
    r["inline_styles"] = {"index.html": len(re.findall(r'\sstyle="', html)), **{n: c for n, t in js.items() if (c := len(re.findall(r'style=\\?"', t)))}}
    r["modals"] = {"dialog_elements": len(re.findall(r"<dialog\b", html)), "modal_divs": len(re.findall(r'<div[^>]*class="(?:[^"]*\s)?modal(?:-overlay)?[\s"]', html)),
                   "js_showModal": sum(t.count("showModal(") for t in js.values())}
    r["summary"] = {k: (len(v) if isinstance(v, list) else v) for k, v in r.items() if k in ("hardcoded_colors", "undefined_tokens")}
    r["summary"]["hardcoded_in_diff"] = sum(c["in_diff"] for c in r["hardcoded_colors"])
    return r


def selftest():
    with tempfile.TemporaryDirectory() as d:
        (Path(d) / "src").mkdir()
        (Path(d) / "src/styles.css").write_text(":root { --a: #fff; }\n@media (prefers-color-scheme: dark) {\n  :root { --a: #000; --d: #111; }\n}\n"
            ".x { color: #abc; font-size: 13px; border-radius: var(--r, 4px); }\n.pill { padding: 2px; background: var(--a); }\n")
        (Path(d) / "src/index.html").write_text('<dialog></dialog><div style="x">')
        r = scan(d)
        assert [c["line"] for c in r["hardcoded_colors"]] == [5], r["hardcoded_colors"]
        assert r["undefined_tokens"] == [{"token": "--r", "line": 5, "fallback": True}], r["undefined_tokens"]
        assert r["dark_gaps"]["dark_only"] == ["--d"]
        assert r["scales"]["raw_font_size"] == {"13px": 1} and r["scales"]["raw_border_radius"] == {}
        assert [c["selector"] for c in r["controls"]] == [".pill"]
        assert r["inline_styles"]["index.html"] == 1 and r["modals"]["dialog_elements"] == 1
    print("ui_consistency_scan selftest ok")


if __name__ == "__main__":
    a = sys.argv[1:]
    if a[:1] == ["--selftest"]:
        selftest()
    else:
        print(json.dumps(scan(a[a.index("--root") + 1] if "--root" in a else Path(__file__).resolve().parent.parent), indent=1))
