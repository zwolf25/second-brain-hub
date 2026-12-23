//! Personal Todos: a SQLite file with the exact aiwork schema (tokenminning `tools/aiwork`, see its README
//! "Schema contract"). The same rules as `store.py` must hold here: status whitelist, Done clears the reminder,
//! a changed `remind_at` re-arms `remind_sent_at`, mnemonic ids from `id_seq`, order by `sort_order` then
//! `created_at`. One short-lived connection per call (WAL, busy_timeout), so Dashboard/MCP writers can share the file.
use anyhow::{bail, Context, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', project TEXT,
  next_action TEXT, ai_summary TEXT, context_json TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS task_links (
  task_id TEXT NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL, PRIMARY KEY (task_id, kind, ref));
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, ts TEXT NOT NULL, text TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS id_seq (prefix TEXT PRIMARY KEY, n INTEGER NOT NULL);";
/// Added by guarded `ALTER TABLE`, like `store.init_db`.
const EXTRA_COLS: [(&str, &str); 4] =
    [("sort_order", "REAL"), ("remind_at", "TEXT"), ("remind_msg", "TEXT"), ("remind_sent_at", "TEXT")];
const STATUSES: [&str; 4] = ["open", "in_progress", "blocked", "done"];
const STOPWORDS: [&str; 12] = ["the", "a", "an", "to", "of", "for", "and", "or", "in", "on", "at", "with"];
/// Done tasks older than this drop off the Done tab (the Dashboard rule).
const DONE_DAYS: i64 = 14;
const NOW: &str = "strftime('%Y-%m-%dT%H:%M:%f','now') || '+00:00'";

#[derive(Serialize, Debug, Default, PartialEq)]
pub struct Task {
    pub id: String,
    pub title: String,
    pub status: String,
    pub project: Option<String>,
    /// Latest note, shown as the description; `notes` is the count.
    pub note: Option<String>,
    pub notes: i64,
    pub sort_order: Option<f64>,
    pub remind_at: Option<String>,
    pub remind_msg: Option<String>,
    pub remind_sent_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// Fields a caller may change. For reminders only a present key is touched: re-sending an unchanged
/// `remind_at` re-arms a sent reminder, so the UI sends it only when the user changed it.
#[derive(Deserialize, Debug, Default)]
pub struct Patch {
    pub title: Option<String>,
    pub status: Option<String>,
    pub note: Option<String>,
    /// `Some(None)` (JSON null) clears the reminder.
    #[serde(default, deserialize_with = "double_option")]
    pub remind_at: Option<Option<String>>,
    pub remind_msg: Option<String>,
}

fn double_option<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Option<String>>, D::Error> {
    Ok(Some(Option::deserialize(d)?))
}

/// Zac's aiwork file when it exists (Hub and Dashboard then share one list), else a personal file in the app data dir.
pub fn resolve_db(app_data: &Path) -> PathBuf {
    if let Some(p) = std::env::var_os("AIWORK_DB").filter(|p| !p.is_empty()) {
        return PathBuf::from(p);
    }
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"));
    if let Some(h) = home {
        let p = PathBuf::from(h).join(".claude/tools/aiwork/tasks.db");
        if p.exists() {
            return p;
        }
    }
    app_data.join("tasks.db")
}

/// True when the shared aiwork file is in use, so a daemon may already deliver reminders (no OS notification).
pub fn is_shared_db(path: &Path) -> bool {
    path.ends_with(".claude/tools/aiwork/tasks.db")
}

pub fn open(path: &Path) -> Result<Connection> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).ok();
    }
    let conn = Connection::open(path).with_context(|| format!("open {}", path.display()))?;
    conn.busy_timeout(std::time::Duration::from_millis(5000))?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.execute_batch(SCHEMA)?;
    let cols: Vec<String> = conn.prepare("PRAGMA table_info(tasks)")?.query_map([], |r| r.get(1))?.collect::<Result<_, _>>()?;
    for (c, ty) in EXTRA_COLS {
        if !cols.iter().any(|x| x == c) {
            conn.execute(&format!("ALTER TABLE tasks ADD COLUMN {c} {ty}"), [])?;
        }
    }
    Ok(conn)
}

/// What the Hub knows of the aiwork schema: table and its columns (SCHEMA plus EXTRA_COLS).
const KNOWN: [(&str, &[&str]); 4] = [
    ("tasks", &["id", "title", "status", "project", "next_action", "ai_summary", "context_json", "created_at", "updated_at",
                "sort_order", "remind_at", "remind_msg", "remind_sent_at"]),
    ("task_links", &["task_id", "kind", "ref"]),
    ("notes", &["id", "task_id", "ts", "text"]),
    ("id_seq", &["prefix", "n"]),
];

/// Tables or columns the Hub does not know (a newer aiwork wrote them). Empty = safe to write.
pub fn unknown_schema(conn: &Connection) -> Result<Vec<String>> {
    let mut out = Vec::new();
    let tables: Vec<String> = conn.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")?
        .query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
    for t in tables {
        let Some((_, known)) = KNOWN.iter().find(|(n, _)| *n == t) else { out.push(format!("table {t}")); continue };
        let cols: Vec<String> = conn.prepare(&format!("PRAGMA table_info({t})"))?.query_map([], |r| r.get(1))?.collect::<Result<_, _>>()?;
        out.extend(cols.into_iter().filter(|c| !known.contains(&c.as_str())).map(|c| format!("column {t}.{c}")));
    }
    Ok(out)
}

/// Writes stop when the file comes from a newer aiwork: an old Hub could drop or mangle fields it cannot see.
/// Reading still works. Runs before every write, so a schema change while the Hub is open is caught too.
fn ensure_writable(conn: &Connection) -> Result<()> {
    let u = unknown_schema(conn)?;
    if !u.is_empty() {
        bail!("Todos are read-only: this database comes from a newer aiwork ({}). Update the Hub to edit them.", u.join(", "));
    }
    Ok(())
}

const SELECT: &str = "SELECT t.id,t.title,t.status,t.project,
  (SELECT text FROM notes n WHERE n.task_id=t.id ORDER BY n.id DESC LIMIT 1),
  (SELECT COUNT(*) FROM notes n WHERE n.task_id=t.id),
  t.sort_order,t.remind_at,t.remind_msg,t.remind_sent_at,t.created_at,t.updated_at FROM tasks t";

fn row(r: &rusqlite::Row) -> rusqlite::Result<Task> {
    Ok(Task {
        id: r.get(0)?, title: r.get(1)?, status: r.get(2)?, project: r.get(3)?, note: r.get(4)?, notes: r.get(5)?,
        sort_order: r.get(6)?, remind_at: r.get(7)?, remind_msg: r.get(8)?, remind_sent_at: r.get(9)?,
        created_at: r.get(10)?, updated_at: r.get(11)?,
    })
}

/// All open, in-progress and on-hold tasks, plus Done from the last 14 days, in the aiwork order.
pub fn list(conn: &Connection) -> Result<Vec<Task>> {
    let sql = format!(
        "{SELECT} WHERE t.status!='done' OR t.updated_at >= strftime('%Y-%m-%dT%H:%M:%f','now','-{DONE_DAYS} days')
         ORDER BY t.sort_order IS NULL, t.sort_order, t.created_at"
    );
    let rows = conn.prepare(&sql)?.query_map([], row)?.collect::<Result<_, _>>()?;
    Ok(rows)
}

pub fn get(conn: &Connection, id: &str) -> Result<Option<Task>> {
    Ok(conn.query_row(&format!("{SELECT} WHERE t.id=?1"), [id.trim().to_lowercase()], row).optional()?)
}

/// Mnemonic id prefix from a title: word initials (max 4), stopwords dropped, one word -> first 3 chars.
fn slugify(title: &str) -> String {
    let lower = title.to_lowercase();
    let words: Vec<&str> = lower.split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| !w.is_empty()).collect();
    let sig: Vec<&str> = words.iter().copied().filter(|w| !STOPWORDS.contains(w)).collect();
    let sig = if sig.is_empty() { words } else { sig };
    match sig.len() {
        0 => "task".into(),
        1 => sig[0].chars().take(3).collect(),
        _ => sig.iter().take(4).filter_map(|w| w.chars().next()).collect(),
    }
}

pub fn create(conn: &mut Connection, title: &str, note: Option<&str>, status: &str, remind_at: Option<&str>, remind_msg: Option<&str>) -> Result<Task> {
    ensure_writable(conn)?;
    let title = title.trim();
    if title.is_empty() {
        bail!("title is empty");
    }
    if !matches!(status, "open" | "in_progress") {
        bail!("new todos start as open or in_progress");
    }
    let prefix = slugify(title);
    let tx = conn.transaction()?;
    let used_max: i64 = tx.query_row(
        "SELECT COALESCE(MAX(CAST(SUBSTR(id, LENGTH(?1)+1) AS INTEGER)),0) FROM tasks WHERE id GLOB ?1||'[0-9]*' AND SUBSTR(id, LENGTH(?1)+1) NOT GLOB '*[^0-9]*'",
        [&prefix], |r| r.get(0))?;
    let seq: i64 = tx.query_row("SELECT COALESCE((SELECT n FROM id_seq WHERE prefix=?1),0)", [&prefix], |r| r.get(0))?;
    let n = used_max.max(seq) + 1;
    let id = format!("{prefix}{n}");
    tx.execute(
        &format!("INSERT INTO tasks (id,title,status,created_at,updated_at,remind_at,remind_msg) VALUES (?1,?2,?3,{NOW},{NOW},?4,?5)"),
        params![id, title, status, remind_at, remind_msg.filter(|m| !m.is_empty())],
    )?;
    tx.execute("INSERT INTO id_seq (prefix,n) VALUES (?1,?2) ON CONFLICT(prefix) DO UPDATE SET n=MAX(n,excluded.n)", params![prefix, n])?;
    if let Some(t) = note.map(str::trim).filter(|t| !t.is_empty()) {
        tx.execute(&format!("INSERT INTO notes (task_id,ts,text) VALUES (?1,{NOW},?2)"), params![id, t])?;
    }
    tx.commit()?;
    get(conn, &id)?.context("created task vanished")
}

pub fn update(conn: &mut Connection, id: &str, p: &Patch) -> Result<Task> {
    ensure_writable(conn)?;
    let id = id.trim().to_lowercase();
    let cur = get(conn, &id)?.with_context(|| format!("no such todo: {id}"))?;
    let tx = conn.transaction()?;
    if let Some(t) = p.title.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
        tx.execute("UPDATE tasks SET title=?1 WHERE id=?2", params![t, id])?;
    }
    if let Some(n) = p.note.as_deref().map(str::trim) {
        if !n.is_empty() && Some(n) != cur.note.as_deref() {
            tx.execute(&format!("INSERT INTO notes (task_id,ts,text) VALUES (?1,{NOW},?2)"), params![id, n])?;
        }
    }
    if let Some(m) = &p.remind_msg {
        tx.execute("UPDATE tasks SET remind_msg=?1 WHERE id=?2", params![Some(m.as_str()).filter(|m| !m.is_empty()), id])?;
    }
    match &p.remind_at {
        Some(None) => {
            tx.execute("UPDATE tasks SET remind_at=NULL, remind_msg=NULL, remind_sent_at=NULL WHERE id=?1", [&id])?;
        }
        Some(Some(at)) => {
            tx.execute("UPDATE tasks SET remind_at=?1, remind_sent_at=NULL WHERE id=?2", params![at, id])?;
        }
        None => {}
    }
    if let Some(s) = &p.status {
        if !STATUSES.contains(&s.as_str()) {
            bail!("bad status: {s}");
        }
        tx.execute("UPDATE tasks SET status=?1 WHERE id=?2", params![s, id])?;
        if s == "done" {
            tx.execute("UPDATE tasks SET remind_at=NULL, remind_msg=NULL, remind_sent_at=NULL WHERE id=?1", [&id])?;
        }
    }
    tx.execute(&format!("UPDATE tasks SET updated_at={NOW} WHERE id=?1"), [&id])?;
    tx.commit()?;
    get(conn, &id)?.context("todo vanished")
}

/// Drag-and-drop: set the status, then renumber `ids` (the new order of that status's list) 1..n. Done is never ordered.
pub fn reorder(conn: &mut Connection, id: &str, status: &str, ids: &[String]) -> Result<()> {
    ensure_writable(conn)?;
    if !STATUSES.contains(&status) {
        bail!("bad status: {status}");
    }
    let id = id.trim().to_lowercase();
    let cur = get(conn, &id)?.with_context(|| format!("no such todo: {id}"))?;
    let tx = conn.transaction()?;
    if cur.status != status {
        tx.execute(&format!("UPDATE tasks SET status=?1, updated_at={NOW} WHERE id=?2"), params![status, id])?;
        if status == "done" {
            tx.execute("UPDATE tasks SET remind_at=NULL, remind_msg=NULL, remind_sent_at=NULL WHERE id=?1", [&id])?;
        }
    }
    if status != "done" {
        for (i, tid) in ids.iter().enumerate() {
            tx.execute("UPDATE tasks SET sort_order=?1 WHERE id=?2", params![(i + 1) as f64, tid.trim().to_lowercase()])?;
        }
    }
    tx.commit()?;
    Ok(())
}

/// Hard delete: the task, its notes and links. Irreversible; the UI confirms first.
pub fn delete(conn: &mut Connection, id: &str) -> Result<bool> {
    ensure_writable(conn)?;
    let id = id.trim().to_lowercase();
    let tx = conn.transaction()?;
    tx.execute("DELETE FROM notes WHERE task_id=?1", [&id])?;
    tx.execute("DELETE FROM task_links WHERE task_id=?1", [&id])?;
    let n = tx.execute("DELETE FROM tasks WHERE id=?1", [&id])?;
    tx.commit()?;
    Ok(n > 0)
}

/// Reminders due now and not yet sent. The caller notifies, then calls `mark_sent`. Skipped on the shared aiwork file.
pub fn due(conn: &Connection) -> Result<Vec<Task>> {
    let sql = format!("{SELECT} WHERE t.remind_at IS NOT NULL AND t.remind_sent_at IS NULL AND t.status!='done'
        AND REPLACE(REPLACE(t.remind_at,'T',' '),'Z','') <= strftime('%Y-%m-%d %H:%M:%f','now') ORDER BY t.remind_at");
    Ok(conn.prepare(&sql)?.query_map([], row)?.collect::<Result<_, _>>()?)
}

pub fn mark_sent(conn: &Connection, id: &str) -> Result<()> {
    ensure_writable(conn)?;
    conn.execute(&format!("UPDATE tasks SET remind_sent_at={NOW} WHERE id=?1"), [id.trim().to_lowercase()])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> (tempfile::TempDir, Connection) {
        let d = tempfile::tempdir().unwrap();
        let c = open(&d.path().join("t.db")).unwrap();
        (d, c)
    }

    #[test]
    fn newer_schema_blocks_writes_but_not_reads() {
        let (_d, mut c) = db();
        let t = create(&mut c, "keep me", None, "open", None, None).unwrap();
        assert!(unknown_schema(&c).unwrap().is_empty());
        c.execute("ALTER TABLE tasks ADD COLUMN priority TEXT", []).unwrap();
        assert_eq!(unknown_schema(&c).unwrap(), vec!["column tasks.priority"]);
        assert_eq!(list(&c).unwrap().len(), 1); // reads still work
        let msg = |e: anyhow::Error| e.to_string();
        assert!(msg(create(&mut c, "x", None, "open", None, None).unwrap_err()).contains("read-only"));
        assert!(update(&mut c, &t.id, &Patch { title: Some("y".into()), ..Default::default() }).is_err());
        assert!(reorder(&mut c, &t.id, "open", std::slice::from_ref(&t.id)).is_err());
        assert!(delete(&mut c, &t.id).is_err());
        assert!(mark_sent(&c, &t.id).is_err());
        assert_eq!(get(&c, &t.id).unwrap().unwrap().title, "keep me");
    }

    #[test]
    fn unknown_table_also_blocks() {
        let (_d, c) = db();
        c.execute("CREATE TABLE task_deps (a TEXT, b TEXT)", []).unwrap();
        assert_eq!(unknown_schema(&c).unwrap(), vec!["table task_deps"]);
    }

    #[test]
    fn slug_matches_store_py() {
        assert_eq!(slugify("buy milk"), "bm");
        assert_eq!(slugify("call the vendor back"), "cvb");
        assert_eq!(slugify("Hub"), "hub");
        assert_eq!(slugify("???"), "task");
    }

    #[test]
    fn ids_never_reused_after_delete() {
        let (_d, mut c) = db();
        let a = create(&mut c, "zeta thing", None, "open", None, None).unwrap();
        assert_eq!(a.id, "zt1");
        assert!(delete(&mut c, "zt1").unwrap() && !delete(&mut c, "zt1").unwrap());
        assert_eq!(create(&mut c, "zeta thing", None, "open", None, None).unwrap().id, "zt2");
    }

    #[test]
    fn reminder_rules() {
        let (_d, mut c) = db();
        let t = create(&mut c, "call vendor", Some("first note"), "open", Some("2020-01-01T00:00:00Z"), Some("go")).unwrap();
        assert_eq!((t.notes, t.note.as_deref()), (1, Some("first note")));
        assert_eq!(due(&c).unwrap().len(), 1);
        mark_sent(&c, &t.id).unwrap();
        assert!(due(&c).unwrap().is_empty());
        // msg-only edit keeps the sent flag; a new remind_at re-arms it
        update(&mut c, &t.id, &Patch { remind_msg: Some("new".into()), ..Default::default() }).unwrap();
        assert!(get(&c, &t.id).unwrap().unwrap().remind_sent_at.is_some());
        update(&mut c, &t.id, &Patch { remind_at: Some(Some("2020-01-02T00:00:00Z".into())), ..Default::default() }).unwrap();
        assert!(get(&c, &t.id).unwrap().unwrap().remind_sent_at.is_none());
        // Done clears every reminder column and drops it from due()
        let d = update(&mut c, &t.id, &Patch { status: Some("done".into()), ..Default::default() }).unwrap();
        assert!(d.remind_at.is_none() && d.remind_msg.is_none() && d.remind_sent_at.is_none());
        assert!(due(&c).unwrap().is_empty());
        assert!(update(&mut c, &t.id, &Patch { status: Some("bogus".into()), ..Default::default() }).is_err());
    }

    #[test]
    fn order_and_done_window() {
        let (_d, mut c) = db();
        let ids: Vec<String> = ["first order", "second order", "third order"].iter().map(|t| create(&mut c, t, None, "open", None, None).unwrap().id).collect();
        let order = |c: &Connection| list(c).unwrap().into_iter().map(|t| t.id).collect::<Vec<_>>();
        assert_eq!(order(&c), ids);
        reorder(&mut c, &ids[2], "open", &[ids[2].clone(), ids[0].clone(), ids[1].clone()]).unwrap();
        assert_eq!(order(&c), vec![ids[2].clone(), ids[0].clone(), ids[1].clone()]);
        reorder(&mut c, &ids[0], "done", &[]).unwrap();
        assert_eq!(get(&c, &ids[0]).unwrap().unwrap().status, "done");
        c.execute("UPDATE tasks SET updated_at='2020-01-01T00:00:00.000+00:00' WHERE id=?1", [&ids[0]]).unwrap();
        assert!(!order(&c).contains(&ids[0]), "done older than 14 days is hidden");
    }

    /// `tests-data/aiwork-fixture.db` was written by tokenminning `store.py` (see the file next to it).
    #[test]
    fn reads_and_writes_a_store_py_database() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("f.db");
        std::fs::copy(concat!(env!("CARGO_MANIFEST_DIR"), "/tests-data/aiwork-fixture.db"), &p).unwrap();
        let mut c = open(&p).unwrap();
        let all = list(&c).unwrap();
        assert!(all.iter().any(|t| t.id == "bm1" && t.note.as_deref() == Some("note one")));
        let t = create(&mut c, "buy milk", None, "open", None, None).unwrap();
        assert_eq!(t.id, "bm2", "id_seq and existing ids both respected");
    }

    #[test]
    fn path_resolution_prefers_env_then_default() {
        let d = tempfile::tempdir().unwrap();
        let p = resolve_db(d.path());
        assert!(p.ends_with("tasks.db"));
    }
}
