//! File → Print… (⌘P): the open page as src/paper.css has it, through the Mac's own
//! print panel, which has "Save as PDF" too.
//!
//! `window.print()` does nothing in a Mac webview, and the webview's own call for it
//! (wry's) prints without margins, up to the paper's edge: this is that call, with them,
//! and with the page's name for the job, which is the PDF's name.

/// Free above and below, and at the sides, in points (an inch has 72). The page keeps
/// 28 px of its own at each side, so that is about 2 cm all round.
#[cfg(target_os = "macos")]
const ENDS: f64 = 54.0;
#[cfg(target_os = "macos")]
const SIDES: f64 = 36.0;

/// Opens the print panel on the window; resolves once it was asked for. False where
/// this isn't done here (off the Mac): the page then prints itself.
#[cfg(target_os = "macos")]
pub fn page(window: &tauri::WebviewWindow, title: String) -> tauri::Result<bool> {
    window.with_webview(move |webview| {
        use objc2::rc::Retained;
        use objc2::runtime::{AnyObject, Bool, Sel};
        use objc2::{class, msg_send};
        use objc2_foundation::NSString;
        let title = NSString::from_str(&title);
        // SAFETY: on the main thread (`with_webview`), with the window's own WKWebView,
        // which lives through the call; AppKit's and WebKit's calls with the types they
        // declare (`the_calls_are_there`), in the order wry makes them.
        unsafe {
            let view = webview.inner().cast::<AnyObject>();
            let window: Option<Retained<AnyObject>> = msg_send![view, window];
            let shared: Option<Retained<AnyObject>> = msg_send![class!(NSPrintInfo), sharedPrintInfo];
            let (Some(window), Some(shared)) = (window, shared) else { return };
            // (A copy: the paper chosen last stays, and nothing else gets these margins.)
            let info: Retained<AnyObject> = msg_send![&*shared, copy];
            let () = msg_send![&*info, setTopMargin: ENDS];
            let () = msg_send![&*info, setRightMargin: SIDES];
            let () = msg_send![&*info, setBottomMargin: ENDS];
            let () = msg_send![&*info, setLeftMargin: SIDES];
            let () = msg_send![&*info, setHorizontallyCentered: Bool::NO];
            let () = msg_send![&*info, setVerticallyCentered: Bool::NO];
            let job: Option<Retained<AnyObject>> = msg_send![view, printOperationWithPrintInfo: &*info];
            let Some(job) = job else { return };
            let () = msg_send![&*job, setJobTitle: &*title];
            let () = msg_send![&*job, setCanSpawnSeparateThread: Bool::YES];
            let () = msg_send![
                &*job,
                runOperationModalForWindow: &*window,
                delegate: std::ptr::null::<AnyObject>(),
                didRunSelector: None::<Sel>,
                contextInfo: std::ptr::null_mut::<std::ffi::c_void>(),
            ];
        }
    })?;
    Ok(true)
}

#[cfg(not(target_os = "macos"))]
pub fn page(_window: &tauri::WebviewWindow, _title: String) -> tauri::Result<bool> {
    Ok(false)
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use objc2::encode::{EncodeArguments, EncodeReturn};
    use objc2::runtime::{AnyClass, AnyObject, Bool, Sel};
    use objc2::{class, sel};

    /// `class` (a class method when `of_class`) takes a message with these types.
    fn takes<A: EncodeArguments, R: EncodeReturn>(class: &AnyClass, of_class: bool, name: Sel) {
        let class = if of_class { class.metaclass() } else { class };
        class.verify_sel::<A, R>(name).unwrap_or_else(|e| panic!("{name}: {e}"));
    }

    /// A message with other types, or one nobody takes, ends the app: the panel itself
    /// can't be opened in a test, so each call `page` makes is held against the classes.
    #[test]
    fn the_calls_are_there() {
        type Object = *const AnyObject;
        // (The webview's class comes with the framework the app is linked to.)
        let (view, info, job) = (class!(WKWebView), class!(NSPrintInfo), class!(NSPrintOperation));
        takes::<(), Object>(view, false, sel!(window));
        takes::<(), Object>(info, true, sel!(sharedPrintInfo));
        takes::<(), Object>(info, false, sel!(copy));
        for name in [sel!(setTopMargin:), sel!(setRightMargin:), sel!(setBottomMargin:), sel!(setLeftMargin:)] {
            takes::<(f64,), ()>(info, false, name);
        }
        takes::<(Bool,), ()>(info, false, sel!(setHorizontallyCentered:));
        takes::<(Bool,), ()>(info, false, sel!(setVerticallyCentered:));
        takes::<(Object,), Object>(view, false, sel!(printOperationWithPrintInfo:));
        takes::<(Object,), ()>(job, false, sel!(setJobTitle:));
        takes::<(Bool,), ()>(job, false, sel!(setCanSpawnSeparateThread:));
        takes::<(Object, Object, Option<Sel>, *mut std::ffi::c_void), ()>(job, false, sel!(runOperationModalForWindow:delegate:didRunSelector:contextInfo:));
    }
}
