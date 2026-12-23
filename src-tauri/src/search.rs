use crate::index::Fields;
use anyhow::Result;
use serde::Serialize;
use std::collections::HashSet;
use tantivy::collector::TopDocs;
use tantivy::query::{BooleanQuery, BoostQuery, FuzzyTermQuery, Occur, PhraseQuery, Query, RegexQuery, TermQuery};
use tantivy::schema::document::TantivyDocument;
use tantivy::schema::{IndexRecordOption, Value};
use tantivy::snippet::SnippetGenerator;
use tantivy::{Index, Term};

#[derive(Debug, Serialize)]
pub struct SearchResult {
    pub path: String,
    pub title: String,
    pub snippet: String,
    pub updated: String,
    pub topics: Vec<String>,
    /// Best-matching `## ` section ("" if the hit is before the first heading).
    pub section: String,
    /// Up to two other matching sections of the same file.
    pub also_in: Vec<String>,
}

/// Topic list for the result filter, read back from a stored doc.
fn topics_of(doc: &TantivyDocument, fields: &Fields) -> Vec<String> {
    doc.get_first(fields.topic_list).and_then(|v| v.as_str()).unwrap_or("").lines().map(String::from).collect()
}

const MAX_RESULTS: usize = 30;

// Query-side only (the tantivy tokenizer that indexes title/topics/body keeps
// stopwords, so exact/phrase matching against them still works) — this list
// just keeps fuzzy noise words like "how"/"do"/"i" from diluting ranking on
// natural-language queries, which is the query style people lean on now that
// there's no AI Search box to ask a question in instead.
const STOPWORDS: &[&str] = &[
    "a", "an", "and", "are", "as", "at", "be", "but", "by", "do", "does", "for", "from", "how",
    "i", "if", "in", "into", "is", "it", "of", "on", "or", "that", "the", "this", "to", "was",
    "what", "when", "where", "which", "who", "why", "will", "with", "you",
];

fn is_stopword(token: &str) -> bool {
    STOPWORDS.contains(&token)
}

/// Tokenize like the index does (lowercase, optionally stemmed).
fn analyze(text: &str, stem: bool) -> Vec<String> {
    let mut a = crate::index::analyzer(stem);
    let mut stream = a.token_stream(text);
    let mut out = vec![];
    while stream.advance() {
        out.push(stream.token().text.clone());
    }
    out
}

/// "YYYY-MM-DD" for `days` since the Unix epoch (proleptic Gregorian).
pub fn ymd(days: i64) -> String {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    format!("{:04}-{:02}-{:02}", yoe + era * 400 + i64::from(m <= 2), m, d)
}

const RECENT_DAYS: i64 = 90;
/// Small enough that an exact title/phrase match still wins.
const RECENT_BOOST: f32 = 1.08;

/// File stem of an indexed path — the wiki's id in `graph.rs` and family sets.
fn stem(path: &str) -> &str {
    std::path::Path::new(path).file_stem().and_then(|s| s.to_str()).unwrap_or("")
}

/// `allowed` (a wiki family's stems) restricts results; it is applied after ranking,
/// so more candidates are fetched to still fill the page.
/// The frontend sets snippets via `innerHTML`; tantivy's `to_html()` already escapes, so plain-text fallbacks must too.
fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

pub fn search(index: &Index, fields: &Fields, query_text: &str, allowed: Option<&HashSet<String>>) -> Result<Vec<SearchResult>> {
    let query_text = query_text.trim();
    if query_text.is_empty() {
        return Ok(vec![]);
    }

    let reader = index.reader()?;
    let searcher = reader.searcher();

    // `words` keep the typed form (stopwords, prefix); `stems` match the stemmed index terms.
    let words = analyze(query_text, false);
    let all_tokens = analyze(query_text, true);
    if words.is_empty() {
        return Ok(vec![]);
    }
    // A query that's entirely stopwords (rare, but possible) still needs
    // something to search on — fall back to the unfiltered list rather than
    // producing zero clauses.
    let mut pairs: Vec<(&String, &String)> =
        words.iter().zip(all_tokens.iter()).filter(|(w, _)| !is_stopword(w)).collect();
    if pairs.is_empty() {
        pairs = words.iter().zip(all_tokens.iter()).collect();
    }

    // The user may still be typing the last word, so it also matches as a prefix.
    let last_word = words.last().cloned().unwrap_or_default();
    let mut clauses: Vec<(Occur, Box<dyn Query>)> = vec![];
    for (word, token) in pairs {
        // Tokens are alphanumeric, so the pattern is regex-safe. Typed form or its stem, since the
        // index holds stems ("retenti" is not a prefix of "retent"). Boosts sit below the exact clauses.
        if *word == last_word && word.chars().count() >= 3 {
            for (field, boost) in [(fields.title, 2.5), (fields.topics, 1.5), (fields.body, 1.0)] {
                if let Ok(q) = RegexQuery::from_pattern(&format!("({word}|{token}).*"), field) {
                    clauses.push((Occur::Should, Box::new(BoostQuery::new(Box::new(q), boost))));
                }
            }
        }
        // Edit distance 2 for longer tokens, 1 for short ones, to avoid noisy matches.
        let distance = if token.chars().count() > 5 { 2 } else { 1 };

        // Exact (non-fuzzy) term clauses are boosted above their fuzzy
        // siblings so a precise match always outranks a same-field typo
        // match instead of tying with it.
        let title_term = Term::from_field_text(fields.title, token);
        clauses.push((
            Occur::Should,
            Box::new(BoostQuery::new(
                Box::new(TermQuery::new(title_term.clone(), IndexRecordOption::Basic)),
                3.0,
            )),
        ));
        clauses.push((
            Occur::Should,
            Box::new(BoostQuery::new(Box::new(FuzzyTermQuery::new(title_term, distance, true)), 2.0)),
        ));

        let topics_term = Term::from_field_text(fields.topics, token);
        clauses.push((
            Occur::Should,
            Box::new(BoostQuery::new(
                Box::new(TermQuery::new(topics_term.clone(), IndexRecordOption::Basic)),
                2.0,
            )),
        ));
        clauses.push((
            Occur::Should,
            Box::new(BoostQuery::new(Box::new(FuzzyTermQuery::new(topics_term, distance, true)), 1.5)),
        ));

        let body_term = Term::from_field_text(fields.body, token);
        clauses.push((
            Occur::Should,
            Box::new(BoostQuery::new(
                Box::new(TermQuery::new(body_term.clone(), IndexRecordOption::Basic)),
                1.5,
            )),
        ));
        clauses.push((Occur::Should, Box::new(FuzzyTermQuery::new(body_term, distance, true))));
    }

    // Synonym alternatives sit just under the exact clauses (single words) or as phrases (multi-word).
    for alt in crate::synonyms::expand(&words).into_iter().map(|a| a.iter().map(|w| analyze(w, true).join(" ")).collect::<Vec<_>>().join(" ").split_whitespace().map(String::from).collect::<Vec<_>>()) {
        if alt.is_empty() { continue; }
        if alt.len() == 1 {
            for (field, boost) in [(fields.title, 2.1), (fields.topics, 1.4), (fields.body, 1.05)] {
                let t = Term::from_field_text(field, &alt[0]);
                clauses.push((Occur::Should, Box::new(BoostQuery::new(Box::new(TermQuery::new(t, IndexRecordOption::Basic)), boost))));
            }
        } else {
            for (field, boost) in [(fields.title, 2.1), (fields.body, 1.05)] {
                let terms: Vec<Term> = alt.iter().map(|w| Term::from_field_text(field, w)).collect();
                clauses.push((Occur::Should, Box::new(BoostQuery::new(Box::new(PhraseQuery::new(terms)), boost))));
            }
        }
    }

    // Literal-phrase boost: a page containing the exact multi-word phrase
    // (e.g. a distinctive feature name) jumps above pages that only match
    // scattered individual terms. Built from every original token, stopwords
    // included, since that's what's actually indexed in the body field.
    if all_tokens.len() >= 2 {
        let phrase_terms: Vec<Term> =
            all_tokens.iter().map(|t| Term::from_field_text(fields.body, t)).collect();
        clauses.push((
            Occur::Should,
            Box::new(BoostQuery::new(Box::new(PhraseQuery::new(phrase_terms)), 5.0)),
        ));
    }

    let query = BooleanQuery::new(clauses);
    // Several sections of one file can hit, so over-fetch before collapsing by path.
    let fetch = if allowed.is_some() { 1000 } else { MAX_RESULTS * 5 };
    let mut top_docs = searcher.search(&query, &TopDocs::with_limit(fetch).order_by_score())?;

    // Recency nudge: re-rank candidates whose frontmatter `updated` is within RECENT_DAYS.
    let today = (std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs()) / 86_400) as i64;
    let cutoff = ymd(today - RECENT_DAYS);
    for (score, addr) in top_docs.iter_mut() {
        let doc: TantivyDocument = searcher.doc(*addr)?;
        let updated = doc.get_first(fields.updated).and_then(|v| v.as_str()).unwrap_or("");
        if !updated.is_empty() && updated >= cutoff.as_str() {
            *score *= RECENT_BOOST;
        }
    }
    top_docs.sort_by(|a, b| b.0.total_cmp(&a.0));

    let snippet_generator = SnippetGenerator::create(&searcher, &query, fields.body).ok();

    let mut results: Vec<SearchResult> = Vec::with_capacity(top_docs.len());
    for (_score, doc_address) in top_docs {
        let doc: TantivyDocument = searcher.doc(doc_address)?;

        let get = |f| doc.get_first(f).and_then(|v| v.as_str()).unwrap_or("").to_string();
        if allowed.is_some_and(|a| !a.contains(stem(&get(fields.path)))) {
            continue;
        }

        // Best section wins; later hits on the same file become "also in".
        if let Some(prev) = results.iter_mut().find(|r| r.path == get(fields.path)) {
            let sec = get(fields.section);
            if !sec.is_empty() && sec != prev.section && prev.also_in.len() < 2 && !prev.also_in.contains(&sec) {
                prev.also_in.push(sec);
            }
            continue;
        }

        let snippet = snippet_generator
            .as_ref()
            .map(|g| g.snippet_from_doc(&doc).to_html())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| {
                let body = get(fields.body);
                escape_html(&body.chars().take(220).collect::<String>())
            });

        let topics = topics_of(&doc, fields);
        results.push(SearchResult {
            path: get(fields.path),
            title: get(fields.title),
            snippet,
            updated: get(fields.updated),
            topics,
            section: get(fields.section),
            also_in: vec![],
        });
    }

    results.truncate(MAX_RESULTS);
    Ok(results)
}

fn edit_distance(a: &str, b: &str) -> usize {
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    for i in 1..=a.len() {
        let mut cur = vec![i];
        for j in 1..=b.len() {
            cur.push((prev[j] + 1).min(cur[j - 1] + 1).min(prev[j - 1] + usize::from(a[i - 1] != b[j - 1])));
        }
        prev = cur;
    }
    prev[b.len()]
}

/// "Did you mean": for query words absent from the index, the closest title/topic word
/// (edit distance <= 2). None when every word is known or nothing is close.
pub fn suggest(index: &Index, fields: &Fields, query_text: &str) -> Result<Option<String>> {
    let searcher = index.reader()?.searcher();
    let words = analyze(query_text, false);
    let stems = analyze(query_text, true);
    let mut vocab: HashSet<String> = HashSet::new();
    for (_s, addr) in searcher.search(&tantivy::query::AllQuery, &TopDocs::with_limit(100_000).order_by_score())? {
        let doc: TantivyDocument = searcher.doc(addr)?;
        for f in [fields.title, fields.topic_list] {
            vocab.extend(analyze(doc.get_first(f).and_then(|v| v.as_str()).unwrap_or(""), false));
        }
    }
    let mut changed = false;
    let out: Vec<String> = words
        .iter()
        .zip(&stems)
        .map(|(w, st)| {
            let known = searcher.doc_freq(&Term::from_field_text(fields.body, st)).unwrap_or(0) > 0
                || searcher.doc_freq(&Term::from_field_text(fields.title, st)).unwrap_or(0) > 0;
            if known || is_stopword(w) || w.chars().count() < 4 {
                return w.clone();
            }
            match vocab.iter().map(|v| (edit_distance(w, v), v)).filter(|(d, _)| *d <= 2).min_by_key(|(d, v)| (*d, v.len())) {
                Some((_, v)) if v != w => {
                    changed = true;
                    v.clone()
                }
                _ => w.clone(),
            }
        })
        .collect();
    Ok(changed.then(|| out.join(" ")))
}

#[derive(Serialize)]
pub struct RecentWikis {
    pub items: Vec<SearchResult>,
    /// Docs with `updated` later than `since` (all of them, not just the page shown).
    pub new_count: usize,
}

/// Newest `n` docs by frontmatter `updated` (ISO strings sort lexically; docs
/// without one sort last). Shown on the empty search page.
pub fn recent(index: &Index, fields: &Fields, n: usize, since: Option<&str>, allowed: Option<&HashSet<String>>) -> Result<RecentWikis> {
    let searcher = index.reader()?.searcher();
    let mut all = Vec::new();
    for (_s, addr) in searcher.search(&tantivy::query::AllQuery, &TopDocs::with_limit(100_000).order_by_score())? {
        let doc: TantivyDocument = searcher.doc(addr)?;
        let get = |f| doc.get_first(f).and_then(|v| v.as_str()).unwrap_or("").to_string();
        if doc.get_first(fields.sec_no).and_then(|v| v.as_u64()) != Some(0) {
            continue; // one entry per file
        }
        let path = get(fields.path);
        if allowed.is_some_and(|a| !a.contains(stem(&path))) {
            continue;
        }
        let body = get(fields.body);
        let prose = body
            .lines()
            .map(str::trim)
            .find(|l| !l.is_empty() && !l.starts_with('#') && !l.starts_with('>'))
            .unwrap_or("");
        let snippet = escape_html(&prose.chars().take(220).collect::<String>());
        let topics = topics_of(&doc, fields);
        all.push(SearchResult { path, title: get(fields.title), snippet, updated: get(fields.updated), topics, section: String::new(), also_in: vec![] });
    }
    all.sort_by(|a, b| b.updated.cmp(&a.updated));
    let new_count = since.map_or(0, |s| all.iter().filter(|r| !r.updated.is_empty() && r.updated.as_str() > s).count());
    all.truncate(n);
    Ok(RecentWikis { items: all, new_count })
}

#[cfg(test)]
mod tests {
    use crate::index;

    #[test]
    fn fallback_snippet_escape_neutralizes_markup() {
        assert_eq!(super::escape_html("<img src=x onerror=1> & \"q\""), "&lt;img src=x onerror=1&gt; &amp; \"q\"");
    }

    #[test]
    fn exact_match_outranks_fuzzy_typo_match() {
        let vault = tempfile::tempdir().unwrap();
        let index_dir = tempfile::tempdir().unwrap();

        std::fs::write(
            vault.path().join("exact.md"),
            "---\ntype: wiki\n---\n# Exact\n\nAll about refrigerant tracking compliance.",
        )
        .unwrap();
        std::fs::write(
            vault.path().join("typo.md"),
            "---\ntype: wiki\n---\n# Typo\n\nAll about refrigirant systems (misspelled on purpose).",
        )
        .unwrap();

        index::rebuild(index_dir.path(), vault.path()).unwrap();
        let (idx, fields) = index::open(index_dir.path()).unwrap();

        let results = super::search(&idx, &fields, "refrigerant", None).unwrap();
        assert!(!results.is_empty());
        assert_eq!(results[0].title, "Exact", "exact term match should outrank a fuzzy typo match");
    }

    #[test]
    fn stopword_heavy_natural_language_query_still_surfaces_the_right_doc() {
        let vault = tempfile::tempdir().unwrap();
        let index_dir = tempfile::tempdir().unwrap();

        std::fs::write(
            vault.path().join("rate-validation.md"),
            "---\ntype: wiki\n---\n# Rate Validation\n\nSteps to enable rate validation for a provider.",
        )
        .unwrap();
        std::fs::write(
            vault.path().join("unrelated.md"),
            "---\ntype: wiki\n---\n# Unrelated\n\nNothing about that topic here.",
        )
        .unwrap();

        index::rebuild(index_dir.path(), vault.path()).unwrap();
        let (idx, fields) = index::open(index_dir.path()).unwrap();

        let results = super::search(&idx, &fields, "how do I enable rate validation", None).unwrap();
        assert!(!results.is_empty());
        assert_eq!(results[0].title, "Rate Validation");
    }

    #[test]
    fn prefix_of_last_token_finds_doc_and_exact_still_wins() {
        let vault = tempfile::tempdir().unwrap();
        let index_dir = tempfile::tempdir().unwrap();
        std::fs::write(vault.path().join("a.md"), "---\ntype: wiki\n---\n# Retention\n\nCustomer retention playbook.").unwrap();
        std::fs::write(vault.path().join("b.md"), "---\ntype: wiki\n---\n# Other\n\nNothing relevant.").unwrap();
        index::rebuild(index_dir.path(), vault.path()).unwrap();
        let (idx, fields) = index::open(index_dir.path()).unwrap();
        let r = super::search(&idx, &fields, "reten", None).unwrap();
        assert_eq!(r.first().map(|x| x.title.as_str()), Some("Retention"));
        let r = super::search(&idx, &fields, "retention", None).unwrap();
        assert_eq!(r[0].title, "Retention");
    }

    #[test]
    fn synonym_surfaces_doc_that_only_uses_the_long_form() {
        let vault = tempfile::tempdir().unwrap();
        let index_dir = tempfile::tempdir().unwrap();
        std::fs::write(vault.path().join("a.md"), "---\ntype: wiki\n---\n# Dispatch\n\nHow a work order gets assigned.").unwrap();
        std::fs::write(vault.path().join("b.md"), "---\ntype: wiki\n---\n# Other\n\nNothing relevant.").unwrap();
        index::rebuild(index_dir.path(), vault.path()).unwrap();
        let (idx, fields) = index::open(index_dir.path()).unwrap();
        let r = super::search(&idx, &fields, "WO", None).unwrap();
        assert_eq!(r.first().map(|x| x.title.as_str()), Some("Dispatch"));
    }

    #[test]
    fn long_wiki_reports_the_section_that_matched() {
        let vault = tempfile::tempdir().unwrap();
        let index_dir = tempfile::tempdir().unwrap();
        std::fs::write(
            vault.path().join("big.md"),
            "---\ntype: wiki\n---\n# Big\n\nIntro text.\n\n## Pricing\n\nTiers and discounts.\n\n## Compliance\n\nRefrigerant leak rules.\n\n## Appendix\n\nMore refrigerant notes.",
        )
        .unwrap();
        index::rebuild(index_dir.path(), vault.path()).unwrap();
        let (idx, fields) = index::open(index_dir.path()).unwrap();
        let r = super::search(&idx, &fields, "refrigerant", None).unwrap();
        assert_eq!(r.len(), 1, "sections of one file collapse to one result");
        // BM25 picks the shorter matching section; the other is listed as "also in".
        let mut both = vec![r[0].section.clone(), r[0].also_in[0].clone()];
        both.sort();
        assert_eq!(both, vec!["Appendix", "Compliance"]);
        let leak = super::search(&idx, &fields, "leak", None).unwrap();
        assert_eq!(leak[0].section, "Compliance");
        let rec = super::recent(&idx, &fields, 10, None, None).unwrap();
        assert_eq!(rec.items.len(), 1, "recent() lists one entry per file");
    }

    fn fixture(files: &[(&str, &str, &str)]) -> (tempfile::TempDir, tantivy::Index, crate::index::Fields) {
        let vault = tempfile::tempdir().unwrap();
        let index_dir = tempfile::tempdir().unwrap();
        for (file, title, body) in files {
            std::fs::write(vault.path().join(file), format!("---\ntype: wiki\n---\n# {title}\n\n{body}")).unwrap();
        }
        index::rebuild(index_dir.path(), vault.path()).unwrap();
        let (idx, fields) = index::open(index_dir.path()).unwrap();
        (index_dir, idx, fields)
    }

    #[test]
    fn plural_and_singular_match_via_stemming() {
        let (_d, idx, f) = fixture(&[("a.md", "Provider Network", "Onboarding for each provider."), ("b.md", "Other", "Nothing.")]);
        assert_eq!(super::search(&idx, &f, "providers", None).unwrap()[0].title, "Provider Network");
        assert_eq!(super::search(&idx, &f, "networks", None).unwrap()[0].title, "Provider Network");
    }

    #[test]
    fn did_you_mean_corrects_a_typo_and_stays_quiet_when_all_words_known() {
        let (_d, idx, f) = fixture(&[("a.md", "Refrigerant Tracking", "Leak rules.")]);
        assert_eq!(super::suggest(&idx, &f, "refrigirant tracking").unwrap().as_deref(), Some("refrigerant tracking"));
        assert_eq!(super::suggest(&idx, &f, "refrigerant").unwrap(), None);
    }

    #[test]
    fn ymd_known_dates() {
        assert_eq!(super::ymd(0), "1970-01-01");
        assert_eq!(super::ymd(20_000), "2024-10-04");
    }

    /// Relevance regression set: query -> expected top result title. Add real queries as they fail.
    #[test]
    fn regression_set_top_results() {
        let (_d, idx, f) = fixture(&[
            ("wo.md", "Work Order Management", "Creating, dispatching and closing a work order."),
            ("ret.md", "Customer Retention", "Churn, renewals and retention playbook."),
            ("ref.md", "Refrigerant Tracking", "EPA leak rate compliance for refrigerant."),
            ("prov.md", "Provider Network", "Provider onboarding and compliance documents."),
            ("pricing.md", "Pricing and Packaging", "## Tiers\n\nGood, better, best.\n\n## Discounts\n\nVolume discounts for enterprise."),
            ("fm.md", "Facility Manager Persona", "Goals and pain points of a facilities manager."),
        ]);
        let cases = [
            ("work order", "Work Order Management"),
            ("WO", "Work Order Management"),
            ("reten", "Customer Retention"),
            ("renewals", "Customer Retention"),
            ("refrigerant", "Refrigerant Tracking"),
            ("refrigirant", "Refrigerant Tracking"),
            ("providers", "Provider Network"),
            ("provider onboarding", "Provider Network"),
            ("volume discount", "Pricing and Packaging"),
            ("how do I close a work order", "Work Order Management"),
            ("fm", "Facility Manager Persona"),
            ("EPA", "Refrigerant Tracking"),
        ];
        for (q, want) in cases {
            let r = super::search(&idx, &f, q, None).unwrap();
            assert_eq!(r.first().map(|x| x.title.as_str()), Some(want), "query {q:?}");
        }
    }
}
