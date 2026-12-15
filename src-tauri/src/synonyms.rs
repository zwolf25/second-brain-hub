//! Query-time synonym groups. Defaults are bundled; `<vault>/_status/search-synonyms.json`
//! (a JSON array of string arrays) replaces them when present and valid.
use std::path::Path;
use std::sync::RwLock;

static GROUPS: RwLock<Vec<Vec<Vec<String>>>> = RwLock::new(Vec::new());
const DEFAULT: &str = include_str!("default-synonyms.json");

/// Each member is a token sequence ("work order" -> ["work","order"]).
fn parse(json: &str) -> Option<Vec<Vec<Vec<String>>>> {
    let raw: Vec<Vec<String>> = serde_json::from_str(json).ok()?;
    Some(
        raw.into_iter()
            .map(|g| g.iter().map(|m| m.split_whitespace().map(str::to_lowercase).collect::<Vec<_>>()).filter(|m| !m.is_empty()).collect())
            .collect(),
    )
}

pub fn load(vault: &Path) {
    let groups = std::fs::read_to_string(vault.join("_status").join("search-synonyms.json"))
        .ok()
        .and_then(|s| parse(&s))
        .or_else(|| parse(DEFAULT))
        .unwrap_or_default();
    if let Ok(mut g) = GROUPS.write() {
        *g = groups;
    }
}

/// Groups as plain strings, for the frontend's small searches.
pub fn groups() -> Vec<Vec<String>> {
    let g = GROUPS.read().map(|g| g.clone()).unwrap_or_default();
    let g = if g.is_empty() { parse(DEFAULT).unwrap_or_default() } else { g };
    g.into_iter().map(|grp| grp.into_iter().map(|m| m.join(" ")).collect()).collect()
}

/// Alternatives (token sequences) for every 1- or 2-token span of `tokens` that is a group member.
pub fn expand(tokens: &[String]) -> Vec<Vec<String>> {
    let mut groups = GROUPS.read().map(|g| g.clone()).unwrap_or_default();
    if groups.is_empty() {
        groups = parse(DEFAULT).unwrap_or_default(); // not loaded yet (tests, early start)
    }
    let mut out: Vec<Vec<String>> = vec![];
    for span in 1..=2usize {
        for w in tokens.windows(span) {
            for g in &groups {
                if g.iter().any(|m| m.as_slice() == w) {
                    out.extend(g.iter().filter(|m| m.as_slice() != w).cloned());
                }
            }
        }
    }
    out.sort();
    out.dedup();
    out
}

#[cfg(test)]
mod tests {
    #[test]
    fn expands_single_and_two_token_members() {
        let e = super::expand(&["wo".to_string()]);
        assert!(e.contains(&vec!["work".to_string(), "order".to_string()]));
        let e = super::expand(&["work".to_string(), "order".to_string()]);
        assert!(e.contains(&vec!["wo".to_string()]));
    }
}
