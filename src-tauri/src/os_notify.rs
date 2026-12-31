//! OS notification delivery. macOS uses UNUserNotificationCenter (the legacy NSUserNotification path the
//! notification plugin wraps never registered the Hub in Notification Center); other platforms use the plugin.

use serde::Serialize;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct NotifyStatus {
    /// "allowed" | "denied" | "not_asked" | "unknown"
    pub state: &'static str,
    pub detail: String,
}

#[cfg(target_os = "macos")]
mod mac {
    use super::NotifyStatus;
    use block2::RcBlock;
    use objc2::runtime::Bool;
    use objc2_foundation::{NSBundle, NSError, NSString};
    use objc2_user_notifications::*;
    use std::ptr::NonNull;
    use std::sync::mpsc;
    use std::time::Duration;

    const WAIT: Duration = Duration::from_secs(5);

    /// UNUserNotificationCenter raises an exception without a bundle (dev runs), so check first.
    fn bundled() -> bool {
        NSBundle::mainBundle().bundleIdentifier().is_some()
    }

    pub fn status() -> NotifyStatus {
        if !bundled() {
            return NotifyStatus { state: "unknown", detail: "Not running from an installed app bundle.".into() };
        }
        let (tx, rx) = mpsc::channel();
        let center = UNUserNotificationCenter::currentNotificationCenter();
        let block = RcBlock::new(move |s: NonNull<UNNotificationSettings>| {
            let st = unsafe { s.as_ref() }.authorizationStatus();
            let _ = tx.send(st);
        });
        center.getNotificationSettingsWithCompletionHandler(&block);
        let got = rx.recv_timeout(WAIT);
        tracing::info!("notification authorization status raw: {:?}", got.as_ref().map(|s| s.0));
        match got {
            Ok(st) if st == UNAuthorizationStatus::NotDetermined => NotifyStatus { state: "not_asked", detail: String::new() },
            Ok(st) if st == UNAuthorizationStatus::Denied => NotifyStatus { state: "denied", detail: "Turned off in System Settings > Notifications.".into() },
            Ok(_) => NotifyStatus { state: "allowed", detail: String::new() },
            Err(_) => NotifyStatus { state: "unknown", detail: "macOS did not answer in time.".into() },
        }
    }

    pub fn request() -> Result<bool, String> {
        if !bundled() {
            return Err("Not running from an installed app bundle.".into());
        }
        let (tx, rx) = mpsc::channel();
        let center = UNUserNotificationCenter::currentNotificationCenter();
        let block = RcBlock::new(move |granted: Bool, err: *mut NSError| {
            let msg = if err.is_null() { None } else { Some(unsafe { &*err }.localizedDescription().to_string()) };
            let _ = tx.send((granted.as_bool(), msg));
        });
        center.requestAuthorizationWithOptions_completionHandler(
            UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound | UNAuthorizationOptions::Badge,
            &block,
        );
        match rx.recv_timeout(Duration::from_secs(60)) {
            Ok((granted, None)) => Ok(granted),
            Ok((_, Some(e))) => Err(e),
            Err(_) => Err("No answer to the permission prompt.".into()),
        }
    }

    pub fn send(title: &str, body: &str) -> Result<(), String> {
        if !bundled() {
            return Err("Not running from an installed app bundle.".into());
        }
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(title));
        content.setBody(&NSString::from_str(body));
        let id = NSString::from_str(&format!("hub-{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)));
        let req = UNNotificationRequest::requestWithIdentifier_content_trigger(&id, &content, None);
        let (tx, rx) = mpsc::channel();
        let block = RcBlock::new(move |err: *mut NSError| {
            let msg = if err.is_null() { None } else { Some(unsafe { &*err }.localizedDescription().to_string()) };
            let _ = tx.send(msg);
        });
        UNUserNotificationCenter::currentNotificationCenter().addNotificationRequest_withCompletionHandler(&req, Some(&block));
        match rx.recv_timeout(WAIT) {
            Ok(None) => Ok(()),
            Ok(Some(e)) => Err(e),
            Err(_) => Err("macOS did not confirm delivery in time.".into()),
        }
    }
}

#[cfg(target_os = "macos")]
pub fn status(_app: &tauri::AppHandle) -> NotifyStatus {
    mac::status()
}

#[cfg(not(target_os = "macos"))]
pub fn status(app: &tauri::AppHandle) -> NotifyStatus {
    use tauri_plugin_notification::{NotificationExt, PermissionState};
    match app.notification().permission_state() {
        Ok(PermissionState::Granted) => NotifyStatus { state: "allowed", detail: String::new() },
        Ok(PermissionState::Denied) => NotifyStatus { state: "denied", detail: "Turned off in Windows Settings > Notifications.".into() },
        Ok(_) => NotifyStatus { state: "not_asked", detail: String::new() },
        Err(e) => NotifyStatus { state: "unknown", detail: e.to_string() },
    }
}

/// Asks the OS for permission (first use only); returns the status afterwards.
pub fn request(app: &tauri::AppHandle) -> Result<NotifyStatus, String> {
    #[cfg(target_os = "macos")]
    mac::request()?;
    #[cfg(not(target_os = "macos"))]
    {
        use tauri_plugin_notification::NotificationExt;
        app.notification().request_permission().map_err(|e| e.to_string())?;
    }
    Ok(status(app))
}

/// Shows one banner and reports the real result instead of swallowing it.
pub fn send(app: &tauri::AppHandle, title: &str, body: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        mac::send(title, body)
    }
    #[cfg(not(target_os = "macos"))]
    {
        use tauri_plugin_notification::NotificationExt;
        app.notification().builder().title(title).body(body).show().map_err(|e| e.to_string())
    }
}
