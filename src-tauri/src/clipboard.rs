//! Text for the clipboard from the native side. A page may write there only while a
//! key or a button in it is pressed, and a menu's item is neither.

/// Puts `text` on the clipboard in the place of what is there. False where this
/// isn't done here (off the Mac): the page then tries itself.
#[cfg(target_os = "macos")]
pub fn copy(text: &str) -> bool {
    use objc2::{class, msg_send, rc::Retained, runtime::AnyObject};
    use objc2_foundation::NSString;
    let (text, kind) = (NSString::from_str(text), NSString::from_str("public.utf8-plain-text"));
    // SAFETY: AppKit's own calls with the types it declares; NSPasteboard is an
    // object of the class for as long as the app runs. On the main thread: the command
    // that calls this isn't async.
    unsafe {
        let board: Option<Retained<AnyObject>> = msg_send![class!(NSPasteboard), generalPasteboard];
        let Some(board) = board else { return false };
        let _: isize = msg_send![&*board, clearContents];
        msg_send![&*board, setString: &*text, forType: &*kind]
    }
}

#[cfg(not(target_os = "macos"))]
pub fn copy(_text: &str) -> bool {
    false
}
