use anyhow::Result;
use notify::RecursiveMode;
use notify_debouncer_mini::{new_debouncer, DebounceEventResult, DebouncedEventBatch, Debouncer};
use std::path::Path;
use std::time::Duration;

/// Watches the vault folder and invokes `on_change` (debounced ~400ms) after any
/// filesystem event. Caller must keep the returned Debouncer alive for the
/// app's lifetime (e.g. in Tauri managed state) or watching stops.
pub fn start(vault_path: &Path, on_change: impl Fn() + Send + 'static) -> Result<Debouncer<notify::RecommendedWatcher>> {
    let mut debouncer = new_debouncer(Duration::from_millis(400), move |res: DebounceEventResult| {
        match res {
            Ok(DebouncedEventBatch::Events(events)) if events.is_empty() => {}
            // Includes Rescan (events may have been missed), so refresh.
            Ok(_) => on_change(),
            Err(e) => tracing::warn!("file watcher error: {e}"),
        }
    })?;

    debouncer
        .watcher()
        .watch(vault_path, RecursiveMode::NonRecursive)?;

    Ok(debouncer)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Guards notify upgrades: unit tests elsewhere never start a real watcher.
    #[test]
    fn calls_on_change_when_a_file_is_written() {
        let dir = tempfile::tempdir().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let _watcher = start(dir.path(), move || { let _ = tx.send(()); }).unwrap();
        std::fs::write(dir.path().join("a.md"), "x").unwrap();
        rx.recv_timeout(Duration::from_secs(10)).expect("no change event");
    }
}
