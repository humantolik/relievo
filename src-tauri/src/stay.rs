//! The window shows the app and never anything else. The webview follows a
//! link, a dropped file or its own menu's Open Link and Reload by itself, and
//! Tauri lets it unless a handler says no: a website, or the app started
//! afresh, then took the place of the notebook, with no way back. The page
//! stops all it can see (src/ui/useStayInApp.ts); this refuses the rest.
//!
//! Reload has the address of the app itself, so addresses can't tell: once the
//! app's page has come up, nothing else is let in.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Manager, Runtime, Url};

/// Whether the app's page is up.
#[derive(Clone, Default)]
pub struct Stay(Arc<AtomicBool>);

impl Stay {
    /// A page came up at `url`. (An empty one, which a webview may start with,
    /// isn't the app's: refusing what follows it would leave the window blank.)
    fn came_up(&self, url: &Url) {
        if url.scheme() != "about" {
            self.0.store(true, Ordering::SeqCst);
        }
    }

    /// The process that shows the page ended (it crashed, or macOS stopped it):
    /// the page may be loaded again.
    pub fn went_down(&self) {
        self.0.store(false, Ordering::SeqCst);
    }

    /// Whether the window may go to `url`. `dev`: the development server, which
    /// loads the page again when its code changes.
    fn may_go(&self, url: &Url, dev: Option<&Url>) -> bool {
        !self.0.load(Ordering::SeqCst) || dev.is_some_and(|dev| dev.origin() == url.origin())
    }

    pub fn plugin<R: Runtime>(&self) -> TauriPlugin<R> {
        let (stay, going) = (self.clone(), self.clone());
        Builder::new("stay")
            .on_page_load(move |_, page| stay.came_up(page.url()))
            .on_navigation(move |webview, url| {
                let dev = webview.config().build.dev_url.as_ref().filter(|_| tauri::is_dev());
                going.may_go(url, dev)
            })
            .build()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const APP: &str = "tauri://localhost/";

    fn url(text: &str) -> Url {
        text.parse().unwrap()
    }

    #[test]
    fn once_the_app_is_up_the_window_goes_nowhere_not_even_to_the_app_again() {
        let stay = Stay::default();
        assert!(stay.may_go(&url(APP), None), "the app itself has to load");
        stay.came_up(&url(APP));
        for to in [
            APP, // Reload
            "tauri://localhost/Projects/Client%20A.md", // Open Link on a link to a page
            "https://example.com/",
            "file:///Users/someone/Desktop/dropped.pdf",
            "data:text/html,x",
            "about:blank",
        ] {
            assert!(!stay.may_go(&url(to), None), "{to}");
        }
    }

    #[test]
    fn an_empty_page_before_the_app_keeps_nothing_out() {
        let stay = Stay::default();
        stay.came_up(&url("about:blank"));
        assert!(stay.may_go(&url(APP), None));
    }

    #[test]
    fn the_app_comes_back_after_its_page_went_down_and_then_stays_again() {
        let stay = Stay::default();
        stay.came_up(&url(APP));
        stay.went_down();
        assert!(stay.may_go(&url(APP), None));
        stay.came_up(&url(APP));
        assert!(!stay.may_go(&url(APP), None));
    }

    #[test]
    fn only_the_development_server_may_load_the_page_again() {
        let stay = Stay::default();
        let dev = url("http://localhost:1420");
        stay.came_up(&dev);
        assert!(stay.may_go(&url("http://localhost:1420/"), Some(&dev)));
        for to in ["http://localhost:3000/", "https://example.com/", "file:///dropped.pdf"] {
            assert!(!stay.may_go(&url(to), Some(&dev)), "{to}");
        }
    }
}
