//! Subscribers page data: slim list rows from `<shared>/subscribers/data/<id>.json`, and one record's
//! readable markdown. Rows never carry contacts, users, notes or emails, and nothing here is logged or indexed (the UI keeps a bare count of record opens).
use anyhow::{bail, Context, Result};
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::Path;

use crate::render;

#[derive(Serialize, Debug, Default)]
pub struct Row {
    pub id: String,
    pub name: String,
    pub industry: Option<String>,
    pub segment: Option<String>,
    pub stage: Option<String>,
    pub churn: Option<String>,
    pub health: Option<f64>,
    pub risk: Option<String>,
    pub nps: Option<f64>,
    pub am: Option<String>,
    pub csm: Option<String>,
    pub phase: Option<String>,
    pub scm2: Option<bool>,
    pub parent: Option<String>,
    pub locations: Option<f64>,
    pub wos: Option<f64>,
    pub providers: Option<f64>,
    pub invoiced: Option<f64>,
    pub users: Option<f64>,
    pub tickets: Option<f64>,
    pub arr: Option<f64>,
    pub renewal: Option<String>,
    pub rstage: Option<String>,
    pub prob: Option<String>,
    pub updated: Option<String>,
    /// Written by the vault sync (subscriber_kind_report.py): child, merged, standalone, unscored, demo_test or internal.
    pub kind: Option<String>,
    pub tags: Vec<String>,
    /// Head SubId, or "v:<name>" when the parent has no record.
    pub family: Option<String>,
    pub family_name: Option<String>,
    /// The record's own name when `name` shows a display name.
    pub record_name: Option<String>,
    /// Other names the account is known by (Jira, Gainsight, SFDC, Zendesk, parent, brand). Excludes `review` entries.
    pub aliases: Vec<String>,
    /// Add-on module name to "Enabled" or "Not enabled" (feature flags only). Empty without flag data.
    pub modules: BTreeMap<String, String>,
}

#[derive(Serialize, Debug, Default)]
pub struct List {
    /// False when the folder is not there, so the page can explain how to set it.
    pub found: bool,
    pub rows: Vec<Row>,
    pub skipped: usize,
}

/// Role names the source uses where no person is assigned.
const CSM_PLACEHOLDERS: [&str; 2] = ["Standard Success", "Customer Success"];

fn text(v: &Value) -> Option<String> {
    v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

/// Same display fixes as the generator's `_show`; the JSON keeps the raw values.
fn shown(v: &Value) -> Option<String> {
    text(v).map(|s| match s.as_str() {
        "Cant Save" => "Can't Save".to_string(),
        "Lost- Given Notice" => "Lost - Given Notice".to_string(),
        _ => s,
    })
}

fn churn_label(v: &Value) -> Option<String> {
    text(v).map(|s| {
        let words = s.replace('_', " ");
        let mut c = words.chars();
        c.next().map(|f| f.to_uppercase().chain(c).collect()).unwrap_or_default()
    })
}

/// Missing values stay `None` (shown as "—"), never zero.
fn row_from(d: &Value) -> Option<Row> {
    let x = &d["extra"];
    let cs = &x["gainsight_cs"];
    let (overall, details, renew) = (&cs["overall"], &cs["customer_details"], &cs["renew_info"]);
    let tickets = {
        let t = &x["support_tickets"];
        match (t["open"].as_f64(), t["pending"].as_f64(), t["on_hold"].as_f64()) {
            (Some(a), Some(b), Some(c)) => Some(a + b + c),
            _ => None,
        }
    };
    let record_name = text(&d["subscriber_name"])?;
    let display = text(&d["display_name"]);
    Some(Row {
        id: text(&d["subscriber_id"])?,
        name: display.clone().unwrap_or_else(|| record_name.clone()),
        record_name: display.map(|_| record_name),
        kind: text(&d["kind"]),
        tags: d["kind_tags"].as_array().map(|a| a.iter().filter_map(text).collect()).unwrap_or_default(),
        family: text(&d["family"]),
        family_name: text(&d["parent_ref"]["name"]),
        industry: text(&details["industry"]).or_else(|| text(&d["industry_segment"])),
        segment: text(&details["customer_segment"]),
        stage: text(&overall["stage"]),
        churn: churn_label(&x["lifecycle"]["state"]),
        health: overall["health_score"].as_f64(),
        risk: shown(&overall["risk_level"]),
        nps: overall["average_nps"].as_f64(),
        am: text(&overall["account_manager"]).or_else(|| text(&d["account_manager"])),
        csm: text(&overall["customer_success"])
            .or_else(|| text(&d["success_manager"]))
            .filter(|s| !CSM_PLACEHOLDERS.contains(&s.as_str())),
        phase: text(&details["release_phase"]),
        scm2: d["scm2_billable"].as_bool(),
        parent: text(&d["parent_account_name"]),
        locations: d["location_count"].as_f64(),
        wos: d["wo_count_365d"].as_f64(),
        providers: d["providers_with_wo_365d"].as_f64(),
        invoiced: d["invoice_amount_365d_usd"].as_f64(),
        users: x["gainsight_px"]["active_user_count"].as_f64(),
        tickets,
        arr: renew["arr_standard"].as_f64(),
        renewal: text(&renew["gs_renewal_date"]),
        rstage: shown(&renew["renewal_stage"]),
        prob: shown(&renew["renewal_probability"]),
        updated: text(&d["last_updated"]),
        aliases: d["aliases"].as_array()
            .map(|a| a.iter().filter(|e| e["confidence"].as_str() != Some("review")).filter_map(|e| text(&e["name"])).collect())
            .unwrap_or_default(),
        modules: x["upsell_modules"].as_object()
            .map(|m| m.iter().filter_map(|(k, v)| Some((k.clone(), text(&v["status"])?))).collect())
            .unwrap_or_default(),
    })
}

/// `dir` is the vault's `subscribers/` folder. A file that cannot be read or parsed is counted, not fatal.
pub fn list(dir: &Path) -> List {
    let Ok(entries) = std::fs::read_dir(dir.join("data")) else { return List::default() };
    let mut out = List { found: true, ..Default::default() };
    for path in entries.flatten().map(|e| e.path()) {
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or_default();
        if !name.ends_with(".json") || name.starts_with(['.', '_']) {
            continue;
        }
        let row = std::fs::read_to_string(&path).ok().and_then(|s| serde_json::from_str::<Value>(&s).ok()).and_then(|v| row_from(&v));
        match row {
            Some(r) => out.rows.push(r),
            None => out.skipped += 1,
        }
    }
    out
}

/// Drops a `## Raw data` section left in a stale file. It was always the last section.
fn cut_raw_data(body: &str) -> &str {
    if body.starts_with("## Raw data") {
        return "";
    }
    body.find("\n## Raw data").map_or(body, |i| &body[..i])
}

/// The record named `<Name> - <id>.md`. Only a digits-only id is accepted, so it cannot leave the folder.
pub fn record(dir: &Path, id: &str) -> Result<render::RenderedDoc> {
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_digit()) {
        bail!("Invalid subscriber ID");
    }
    let suffix = format!(" - {id}.md");
    let path = std::fs::read_dir(dir)
        .context("reading the subscribers folder")?
        .flatten()
        .map(|e| e.path())
        .find(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.ends_with(&suffix)))
        .context("No record file for this subscriber")?;
    let raw = std::fs::read_to_string(&path).context("reading the record")?;
    let title = path.file_stem().and_then(|s| s.to_str()).unwrap_or(id).trim_end_matches(&format!(" - {id}")).to_string();
    Ok(render::RenderedDoc { html: render::markdown_to_html(cut_raw_data(&raw)), title, source_path: path.to_string_lossy().to_string() })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;

    #[test]
    fn maps_rows_with_precedence_and_blanks() {
        let r = row_from(&json!({
            "subscriber_id": "9", "subscriber_name": "Test Co", "industry_segment": "Old", "account_manager": "Top AM",
            "success_manager": "Standard Success", "wo_count_365d": 0,
            "extra": {"lifecycle": {"state": "churn_pending"},
                      "gainsight_cs": {"overall": {"risk_level": "Cant Save", "account_manager": "CS AM", "stage": ""},
                                       "customer_details": {"industry": "Retail", "email": "a@b.com"},
                                       "renew_info": {"renewal_stage": "Lost- Given Notice", "gs_renewal_date": ""}}}
        }))
        .unwrap();
        assert_eq!((r.industry.as_deref(), r.am.as_deref()), (Some("Retail"), Some("CS AM")));
        assert_eq!((r.risk.as_deref(), r.rstage.as_deref(), r.churn.as_deref()), (Some("Can't Save"), Some("Lost - Given Notice"), Some("Churn pending")));
        assert_eq!((r.csm, r.stage, r.renewal, r.tickets, r.wos), (None, None, None, None, Some(0.0)));
        assert!(row_from(&json!({"subscriber_name": "No id"})).is_none());
        assert!(r.modules.is_empty());
        let m = row_from(&json!({"subscriber_id": "1", "subscriber_name": "M",
            "extra": {"upsell_modules": {"Projects": {"status": "Partial", "missing": ["X"]}}}})).unwrap();
        assert_eq!(m.modules.get("Projects").map(String::as_str), Some("Partial"));
        assert_eq!((r.kind, r.tags.len(), r.family, r.record_name), (None, 0, None, None));
    }

    #[test]
    fn maps_kind_family_and_display_name() {
        let r = row_from(&json!({
            "subscriber_id": "5", "subscriber_name": "WS STORES", "display_name": "Williams-Sonoma", "kind": "merged",
            "kind_tags": ["uc_copy", ""], "family": "v:acme", "parent_ref": {"subscriber_id": null, "name": "Acme", "source": "gainsight"}
        }))
        .unwrap();
        assert_eq!((r.name.as_str(), r.record_name.as_deref(), r.kind.as_deref()), ("Williams-Sonoma", Some("WS STORES"), Some("merged")));
        assert_eq!((r.tags, r.family.as_deref(), r.family_name.as_deref()), (vec!["uc_copy".to_string()], Some("v:acme"), Some("Acme")));
    }

    #[test]
    fn maps_aliases_without_review_entries() {
        let r = row_from(&json!({"subscriber_id": "7", "subscriber_name": "A", "aliases": [
            {"name": "Alpha", "source": "jira", "confidence": "confirmed"}, {"name": "Maybe", "source": "jira", "confidence": "review"}]})).unwrap();
        assert_eq!(r.aliases, vec!["Alpha".to_string()]);
        assert!(row_from(&json!({"subscriber_id": "8", "subscriber_name": "B"})).unwrap().aliases.is_empty());
    }

    #[test]
    fn list_counts_bad_files_and_reports_a_missing_folder() {
        let t = tempfile::tempdir().unwrap();
        assert!(!list(t.path()).found);
        fs::create_dir(t.path().join("data")).unwrap();
        fs::write(t.path().join("data/1.json"), r#"{"subscriber_id":"1","subscriber_name":"A","extra":{"support_tickets":{"open":1,"pending":2,"on_hold":3}}}"#).unwrap();
        fs::write(t.path().join("data/2.json"), "{not json").unwrap();
        fs::write(t.path().join("data/_other.json"), "{}").unwrap();
        let l = list(t.path());
        assert_eq!((l.found, l.rows.len(), l.skipped, l.rows[0].tickets), (true, 1, 1, Some(6.0)));
    }

    #[test]
    fn record_rejects_bad_ids_and_cuts_raw_data() {
        let t = tempfile::tempdir().unwrap();
        fs::write(t.path().join("A - B - 12.md"), "# A - B\n\ntext\n\n## Raw data\n\nsecret@x.com\n").unwrap();
        fs::write(t.path().join("Other - 112.md"), "# Other\n").unwrap();
        let doc = record(t.path(), "12").unwrap();
        assert_eq!(doc.title, "A - B");
        assert!(doc.html.contains("text") && !doc.html.contains("secret") && !doc.html.contains("Raw data"));
        for bad in ["", "../12", "12.md", "1 - 2", "99"] {
            assert!(record(t.path(), bad).is_err(), "{bad}");
        }
    }
}
