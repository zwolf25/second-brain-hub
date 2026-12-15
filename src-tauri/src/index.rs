use crate::frontmatter;
use anyhow::{Context, Result};
use std::path::Path;
use tantivy::schema::{Field, IndexRecordOption, Schema, TextFieldIndexing, TextOptions, STORED, STRING};
use tantivy::tokenizer::{Language, LowerCaser, RemoveLongFilter, SimpleTokenizer, Stemmer, TextAnalyzer};
use tantivy::{doc, Index, IndexWriter};
use walkdir::WalkDir;

#[derive(Clone, Copy)]
pub struct Fields {
    pub path: Field,
    pub title: Field,
    pub body: Field,
    pub topics: Field,
    pub updated: Field,
    /// Topics joined by '\n', stored only (the searchable form is `topics`).
    pub topic_list: Field,
    /// Heading of the section this doc holds ("" for the text before the first `## `).
    pub section: Field,
    /// Position of the section in its file; 0 = first (the one `recent()` reads).
    pub sec_no: Field,
}

pub const STEM_TOKENIZER: &str = "en_stem";

/// Lowercasing tokenizer, with English stemming when `stem` is set (same chain the index uses).
pub fn analyzer(stem: bool) -> TextAnalyzer {
    let b = TextAnalyzer::builder(SimpleTokenizer::default()).filter(RemoveLongFilter::limit(40)).filter(LowerCaser);
    if stem { b.filter(Stemmer::new(Language::English)).build() } else { b.build() }
}

fn stemmed_text() -> TextOptions {
    TextOptions::default()
        .set_indexing_options(TextFieldIndexing::default().set_tokenizer(STEM_TOKENIZER).set_index_option(IndexRecordOption::WithFreqsAndPositions))
        .set_stored()
}

pub fn build_schema() -> (Schema, Fields) {
    let mut builder = Schema::builder();
    let path = builder.add_text_field("path", STRING | STORED);
    let title = builder.add_text_field("title", stemmed_text());
    let body = builder.add_text_field("body", stemmed_text());
    let topics = builder.add_text_field("topics", stemmed_text());
    let updated = builder.add_text_field("updated", STRING | STORED);
    let topic_list = builder.add_text_field("topic_list", STORED);
    let section = builder.add_text_field("section", STORED);
    let sec_no = builder.add_u64_field("sec_no", STORED);
    let schema = builder.build();
    (schema, Fields { path, title, body, topics, updated, topic_list, section, sec_no })
}

/// Full rebuild: wipes and recreates the on-disk index, then walks the vault
/// and indexes every .md file. Simple over incremental — fine at vault sizes
/// this small (under a second for ~100 files).
pub fn rebuild(index_dir: &Path, vault_path: &Path) -> Result<usize> {
    if index_dir.exists() {
        std::fs::remove_dir_all(index_dir).context("clearing old index dir")?;
    }
    std::fs::create_dir_all(index_dir).context("creating index dir")?;

    let (schema, fields) = build_schema();
    let index = Index::create_in_dir(index_dir, schema).context("creating tantivy index")?;
    index.tokenizers().register(STEM_TOKENIZER, analyzer(true));
    let mut writer: IndexWriter = index.writer(50_000_000)?;

    let mut count = 0usize;
    for entry in WalkDir::new(vault_path)
        .into_iter()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_file())
    {
        let path = entry.path();
        let Some(ext) = path.extension() else { continue };
        if !ext.eq_ignore_ascii_case("md") {
            continue;
        }
        let filename = path.file_stem().and_then(|s| s.to_str()).unwrap_or("untitled");
        // Skip OneDrive transient/lock artifacts.
        if filename.starts_with("~$") {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(path) else { continue };

        let parsed = frontmatter::parse(&raw, filename);
        let rel_path = path.to_string_lossy().to_string();

        // One doc per `## ` section; title/topics are copied so every section can match them.
        let topic_list = parsed.topic_list.join("\n");
        for (n, (heading, text)) in split_sections(&parsed.body).into_iter().enumerate() {
            writer.add_document(doc!(
                fields.path => rel_path.clone(),
                fields.title => parsed.title.clone(),
                fields.body => text,
                fields.topics => parsed.topics.clone(),
                fields.updated => parsed.updated.clone(),
                fields.topic_list => topic_list.clone(),
                fields.section => heading,
                fields.sec_no => n as u64,
            ))?;
        }
        count += 1;
    }

    writer.commit()?;
    Ok(count)
}

/// Split markdown on `## ` headings (outside code fences) into (heading, text) pairs.
/// Always returns at least one entry; the first is the text before any heading.
fn split_sections(body: &str) -> Vec<(String, String)> {
    let mut out = vec![(String::new(), String::new())];
    let mut fenced = false;
    for line in body.lines() {
        if line.trim_start().starts_with("```") {
            fenced = !fenced;
        }
        if !fenced && line.starts_with("## ") {
            out.push((line[3..].trim().to_string(), String::new()));
        }
        let cur = &mut out.last_mut().unwrap().1;
        cur.push_str(line);
        cur.push('\n');
    }
    // Drop an empty preamble unless it is the only section.
    if out.len() > 1 && out[0].1.trim().is_empty() {
        out.remove(0);
    }
    out
}

pub fn open(index_dir: &Path) -> Result<(Index, Fields)> {
    let (_, fields) = build_schema();
    let index = Index::open_in_dir(index_dir).context("opening tantivy index")?;
    index.tokenizers().register(STEM_TOKENIZER, analyzer(true));
    Ok((index, fields))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::search;

    #[test]
    fn rebuild_and_fuzzy_search_round_trip() {
        let vault = tempfile::tempdir().unwrap();
        let index_dir = tempfile::tempdir().unwrap();

        std::fs::write(
            vault.path().join("refrigerant-tracking.md"),
            "---\ntype: wiki\ntopics:\n  - \"[[work-order-management]]\"\nupdated: 2026-07-01T00:00:00Z\n---\n\
             # Refrigerant Tracking\n\nRelated Feature Flags: FF_REFRIGERANT_LOG, FF_EPA_COMPLIANCE.",
        )
        .unwrap();
        std::fs::write(
            vault.path().join("unrelated.md"),
            "---\ntype: wiki\nupdated: 2026-06-01T00:00:00Z\n---\n\
             # Unrelated Topic\n\nNothing about cooling equipment here.",
        )
        .unwrap();

        let count = rebuild(index_dir.path(), vault.path()).unwrap();
        assert_eq!(count, 2);

        let (idx, fields) = open(index_dir.path()).unwrap();

        let results = search::search(&idx, &fields, "refrigerant", None).unwrap();
        assert!(!results.is_empty(), "expected at least one match for 'refrigerant'");
        assert_eq!(results[0].title, "Refrigerant Tracking");
        assert!(!results[0].snippet.is_empty());
        assert_eq!(results[0].topics, vec!["work-order-management"]);

        let recent = search::recent(&idx, &fields, 1, Some("2026-06-15"), None).unwrap();
        assert_eq!(recent.items.len(), 1);
        assert_eq!(recent.items[0].title, "Refrigerant Tracking");
        assert_eq!(recent.new_count, 1, "only refrigerant-tracking is newer than 2026-06-15");

        let family: std::collections::HashSet<String> = ["unrelated".to_string()].into();
        let only = search::search(&idx, &fields, "refrigerant", Some(&family)).unwrap();
        assert!(only.is_empty(), "family filter must exclude pages outside the family");
        let rec = search::recent(&idx, &fields, 5, None, Some(&family)).unwrap();
        assert_eq!(rec.items.len(), 1);
        assert_eq!(rec.items[0].title, "Unrelated Topic");

        // Fuzzy: a typo should still match via edit-distance term query.
        let typo_results = search::search(&idx, &fields, "refrigirant", None).unwrap();
        assert!(!typo_results.is_empty(), "expected fuzzy match despite typo");
        assert_eq!(typo_results[0].title, "Refrigerant Tracking");
    }

    /// Timing probe for backlog TD-9: `cargo test real_vault_rebuild_time -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn real_vault_rebuild_time() {
        let vault = crate::config::autodetect_vault().expect("no shared vault on this machine");
        let dir = tempfile::tempdir().unwrap();
        let t = std::time::Instant::now();
        let n = rebuild(dir.path(), &vault).unwrap();
        println!("rebuilt {n} docs in {} ms", t.elapsed().as_millis());
    }
}
