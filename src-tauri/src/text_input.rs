//! macOS rewrites text typed into a web view by the system's text
//! settings: "smart quotes" turned `"` into « » and "smart dashes" turned
//! `--` into —, inside the Markdown, and the editor read the swapped text
//! back scrambled (`She said "hello"` + typing → `She said « hzpgello"q`;
//! black-box report 2026-11-24, BB-02). Text replacements (the person's own
//! list in System Settings) rewrite typed text the same way, and "Correct
//! spelling automatically" changed a page name typed into Rename
//! (`Ünïcödé 13` was saved `Ünïcodé 13`, so links followed another name).
//! What is typed is what the file gets, as in Obsidian.
//!
//! WebKit reads these as the app's defaults (`WebAutomatic…Enabled`), from
//! the app's own domain or, failing that, the global one (System Settings
//! keeps `WebAutomaticSpellingCorrectionEnabled` there), and only then falls
//! back to the system setting. So the app sets them to `false` in its own
//! domain, which comes before the global one, before the window is made.
//! Red underlines for misspelled words (continuous spell checking) are left
//! as they are.

/// The WebKit defaults turned off, each one a way typed text is rewritten.
/// (Smart Links turns a typed web address into a link, which the Markdown
/// would then hold as link syntax.) The context menu's Substitutions can
/// still turn one back on; that lasts until the next launch.
pub const TURNED_OFF: [&str; 5] = [
    "WebAutomaticQuoteSubstitutionEnabled",
    "WebAutomaticDashSubstitutionEnabled",
    "WebAutomaticTextReplacementEnabled",
    "WebAutomaticSpellingCorrectionEnabled",
    "WebAutomaticLinkDetectionEnabled",
];

/// Sets every key in [`TURNED_OFF`] to `false` in the app's own defaults.
#[cfg(target_os = "macos")]
pub fn turn_off_text_substitutions() {
    turn_off_in(&objc2_foundation::NSUserDefaults::standardUserDefaults());
}

#[cfg(target_os = "macos")]
fn turn_off_in(defaults: &objc2_foundation::NSUserDefaults) {
    use objc2_foundation::NSString;
    for key in TURNED_OFF {
        defaults.setBool_forKey(false, &NSString::from_str(key));
    }
}

#[cfg(not(target_os = "macos"))]
pub fn turn_off_text_substitutions() {}

// No unit test: macOS keeps every defaults domain, a test's own too, as a
// file in the person's real ~/Library/Preferences (whatever HOME says), and
// writes it again after the test deletes it. The black-box tests check the
// app itself: BB-02 (smart quotes and dashes) and the `teh notes` page name
// (spelling correction).
