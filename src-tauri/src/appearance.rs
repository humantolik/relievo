//! What macOS's accessibility settings ask of how the window looks, where the
//! web view doesn't tell the page: WebKit has `prefers-contrast` and
//! `prefers-color-scheme`, but not `prefers-reduced-transparency` (asked of
//! both the Mac's own and Playwright's, 2026-12-22).

/// System Settings, Accessibility, Display, "Reduce transparency".
#[cfg(target_os = "macos")]
pub fn reduces_transparency() -> bool {
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    // SAFETY: NSWorkspace's two properties, as AppKit declares them; both may be
    // read from any thread.
    unsafe {
        let workspace: Retained<AnyObject> = msg_send![class!(NSWorkspace), sharedWorkspace];
        msg_send![&*workspace, accessibilityDisplayShouldReduceTransparency]
    }
}

#[cfg(not(target_os = "macos"))]
pub fn reduces_transparency() -> bool {
    false
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    /// The names are only checked when they are asked.
    #[test]
    fn macos_answers() {
        let domain = std::process::Command::new("defaults")
            .args(["read", "com.apple.universalaccess", "reduceTransparency"])
            .output()
            .map(|out| String::from_utf8_lossy(&out.stdout).trim() == "1")
            .unwrap_or(false);
        assert_eq!(super::reduces_transparency(), domain);
    }
}
