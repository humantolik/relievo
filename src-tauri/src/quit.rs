//! Quitting without losing edits (black-box BB-13).
//!
//! Two requests end the app:
//! - the app's own Quit menu item (Cmd+Q): the page saves, then calls
//!   `exit_app`; when it can't save (an outside change needs a decision, a
//!   write failed) the app stays open and the page shows what to do;
//! - the system's quit request (the Dock's Quit, logout, restart, shutdown,
//!   Activity Monitor's Quit): AppKit asks the app delegate
//!   `applicationShouldTerminate:`, which tao doesn't answer, so `native`
//!   adds it. It answers "later", the page saves every edit, or makes sure
//!   its recovery copy holds them, and calls `exit_app`, which tells AppKit
//!   to go on. Only when the edits can go nowhere does the page call
//!   `refuse_quit`, and the app stays open.
//!
//! Each request has a time limit (`QUIT_FALLBACK` in lib.rs): a page that
//! doesn't answer doesn't keep the app, or the Mac's logout, waiting. Every
//! unsaved edit is in its recovery copy already (pageSession.ts writes one
//! on each change, recovery.rs), so quitting at the limit keeps them too.
//!
//! `Quit` decides; a `Host` does (Tauri and AppKit in the app, a record in
//! the tests).

use std::sync::Mutex;

/// What `applicationShouldTerminate:` answers (NSApplicationTerminateReply).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(usize)]
pub enum Answer {
    Now = 1,
    Later = 2,
}

/// What quitting does outside this module.
pub trait Host {
    /// Asks the page to save every edit and answer (`exit_app`, or for the
    /// system's request `refuse_quit`). False when it can't be asked.
    fn ask_page(&self, system: bool) -> bool;
    /// Answers AppKit's waiting request (`replyToApplicationShouldTerminate:`).
    fn reply(&self, quit: bool);
    /// Ends the app at once (no request of the system's is waiting).
    fn exit(&self);
}

#[derive(Debug, Default)]
struct State {
    /// Bumped by every request and by whatever settles one, so a time limit
    /// only ends the app when nothing happened since it started.
    generation: u64,
    /// The system's request is waiting for `Host::reply`.
    waiting: bool,
    /// The app is ending: a new request of the system's goes through at once.
    exiting: bool,
}

#[derive(Debug, Default)]
pub struct Quit {
    state: Mutex<State>,
}

impl Quit {
    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// The app's own Quit menu item. Returns the generation its time limit
    /// waits on, or None when the app ended at once (the page couldn't be
    /// asked).
    pub fn menu(&self, host: &dyn Host) -> Option<u64> {
        let generation = {
            let mut s = self.state();
            s.generation += 1;
            s.generation
        };
        if host.ask_page(false) {
            return Some(generation);
        }
        self.finish(host);
        None
    }

    /// `applicationShouldTerminate:`. With `Later`, the generation the time
    /// limit waits on (None when a request is waiting already).
    pub fn should_terminate(&self, host: &dyn Host) -> (Answer, Option<u64>) {
        let generation = {
            let mut s = self.state();
            if s.exiting {
                return (Answer::Now, None);
            }
            if s.waiting {
                return (Answer::Later, None);
            }
            s.waiting = true;
            s.generation += 1;
            s.generation
        };
        if host.ask_page(true) {
            return (Answer::Later, Some(generation));
        }
        // Nobody to save: the recovery copies hold the unsaved edits.
        let mut s = self.state();
        s.waiting = false;
        s.exiting = true;
        (Answer::Now, None)
    }

    /// `cancel_quit`: the page is handling the app's own Quit, so a slow save
    /// isn't cut off. A request of the system's keeps its time limit.
    pub fn page_handling(&self) {
        let mut s = self.state();
        if !s.waiting {
            s.generation += 1;
        }
    }

    /// `exit_app`: the page has saved, or kept the edits in recovery copies.
    pub fn page_done(&self, host: &dyn Host) {
        self.finish(host);
    }

    /// `refuse_quit`: the page couldn't keep its edits anywhere, so the
    /// system's request is turned down and the app stays open.
    pub fn page_refused(&self, host: &dyn Host) {
        {
            let mut s = self.state();
            if !s.waiting {
                return;
            }
            s.waiting = false;
            s.generation += 1;
        }
        host.reply(false);
    }

    /// The time limit of `generation` ran out.
    pub fn timed_out(&self, host: &dyn Host, generation: u64) {
        {
            let s = self.state();
            if s.generation != generation || s.exiting {
                return;
            }
        }
        self.finish(host);
    }

    fn finish(&self, host: &dyn Host) {
        let reply = {
            let mut s = self.state();
            s.exiting = true;
            s.generation += 1;
            std::mem::take(&mut s.waiting)
        };
        if reply {
            host.reply(true);
        } else {
            host.exit();
        }
    }
}

/// `applicationShouldTerminate:` on the app delegate tao made, which has
/// none (tao 0.37).
#[cfg(target_os = "macos")]
pub mod native {
    use super::Answer;
    use objc2::runtime::{AnyClass, AnyObject, Bool, Imp, Sel};
    use objc2::{class, ffi, msg_send, sel};
    use std::sync::OnceLock;

    type Decide = Box<dyn Fn() -> Answer + Send + Sync>;

    /// What answers the request once `install` has run.
    static DECIDE: OnceLock<Decide> = OnceLock::new();

    extern "C-unwind" fn should_terminate(_this: *mut AnyObject, _cmd: Sel, _sender: *mut AnyObject) -> usize {
        // A panic must not cross into AppKit: then the app just quits.
        let answer = std::panic::catch_unwind(|| DECIDE.get().map(|decide| decide()));
        match answer {
            Ok(Some(answer)) => answer as usize,
            _ => Answer::Now as usize,
        }
    }

    /// Adds the method to `class`. False when the class has one of its own
    /// already (a later tao): it is left as it is.
    pub(crate) fn add_to(class: &AnyClass) -> bool {
        // SAFETY: the function has the C ABI of an Objective-C method that
        // takes the receiver, the selector and one object and returns an
        // NSUInteger, which is what "Q@:@" says.
        unsafe {
            let imp: Imp = std::mem::transmute::<extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> usize, Imp>(
                should_terminate,
            );
            ffi::class_addMethod(
                class as *const AnyClass as *mut AnyClass,
                sel!(applicationShouldTerminate:),
                imp,
                c"Q@:@".as_ptr(),
            )
            .as_bool()
        }
    }

    /// `decide` answers every quit request of the system's from now on.
    /// Main thread only, once the app delegate is set.
    pub fn install(decide: impl Fn() -> Answer + Send + Sync + 'static) -> Result<(), &'static str> {
        DECIDE.set(Box::new(decide)).map_err(|_| "installed already")?;
        // SAFETY: on the main thread, with NSApp and its delegate made by tao.
        unsafe {
            let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let delegate: *mut AnyObject = msg_send![app, delegate];
            let Some(object) = delegate.as_ref() else {
                return Err("the app has no delegate");
            };
            if !add_to(object.class()) {
                return Err("the app delegate answers applicationShouldTerminate: already");
            }
            // In case AppKit noted what the delegate answers when it was set.
            let _: () = msg_send![app, setDelegate: std::ptr::null_mut::<AnyObject>()];
            let _: () = msg_send![app, setDelegate: delegate];
        }
        Ok(())
    }

    /// Answers the request `should_terminate` put off. Main thread only.
    pub fn reply(quit: bool) {
        // SAFETY: on the main thread; AppKit ignores a reply nothing waits for.
        unsafe {
            let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let _: () = msg_send![app, replyToApplicationShouldTerminate: Bool::new(quit)];
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use objc2::rc::Retained;
        use objc2::runtime::ClassBuilder;

        #[test]
        fn the_delegate_answers_what_quit_decides_and_a_method_of_its_own_is_kept() {
            let class = ClassBuilder::new(c"RelievoTestDelegate", class!(NSObject)).unwrap().register();
            assert!(add_to(class), "added");
            assert!(!add_to(class), "a class that has it keeps its own");

            DECIDE.set(Box::new(|| Answer::Later)).ok().unwrap();
            // SAFETY: a plain NSObject subclass, made and sent the method it now has.
            let answer: usize = unsafe {
                let object: Retained<AnyObject> = msg_send![class, new];
                msg_send![&*object, applicationShouldTerminate: std::ptr::null_mut::<AnyObject>()]
            };
            assert_eq!(answer, Answer::Later as usize);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[derive(Debug, Clone, PartialEq, Eq)]
    enum Did {
        Asked { system: bool },
        Replied(bool),
        Exited,
    }

    #[derive(Default)]
    struct Record {
        did: RefCell<Vec<Did>>,
        unreachable: bool,
    }

    impl Host for Record {
        fn ask_page(&self, system: bool) -> bool {
            self.did.borrow_mut().push(Did::Asked { system });
            !self.unreachable
        }
        fn reply(&self, quit: bool) {
            self.did.borrow_mut().push(Did::Replied(quit));
        }
        fn exit(&self) {
            self.did.borrow_mut().push(Did::Exited);
        }
    }

    impl Record {
        fn take(&self) -> Vec<Did> {
            std::mem::take(&mut self.did.borrow_mut())
        }
    }

    #[test]
    fn the_systems_request_waits_for_the_page_then_goes_on() {
        let (quit, host) = (Quit::default(), Record::default());
        let (answer, limit) = quit.should_terminate(&host);
        assert_eq!(answer, Answer::Later);
        assert!(limit.is_some());
        assert_eq!(host.take(), [Did::Asked { system: true }]);

        quit.page_done(&host);
        assert_eq!(host.take(), [Did::Replied(true)], "AppKit goes on; nothing else ends the app");
        // Its time limit then changes nothing.
        quit.timed_out(&host, limit.unwrap());
        assert_eq!(host.take(), []);
    }

    #[test]
    fn the_systems_request_goes_on_at_its_time_limit_when_the_page_doesnt_answer() {
        let (quit, host) = (Quit::default(), Record::default());
        let (_, limit) = quit.should_terminate(&host);
        host.take();
        quit.timed_out(&host, limit.unwrap());
        assert_eq!(host.take(), [Did::Replied(true)]);
        // The page answering late changes nothing more than an exit.
        quit.page_done(&host);
        assert_eq!(host.take(), [Did::Exited]);
    }

    #[test]
    fn the_page_handling_its_own_quit_doesnt_lift_the_systems_time_limit() {
        // cancel_quit, as the page sends it for Cmd+Q.
        let (quit, host) = (Quit::default(), Record::default());
        let (_, limit) = quit.should_terminate(&host);
        quit.page_handling();
        host.take();
        quit.timed_out(&host, limit.unwrap());
        assert_eq!(host.take(), [Did::Replied(true)]);
    }

    #[test]
    fn edits_that_can_go_nowhere_turn_the_systems_request_down() {
        let (quit, host) = (Quit::default(), Record::default());
        let (_, limit) = quit.should_terminate(&host);
        host.take();
        quit.page_refused(&host);
        assert_eq!(host.take(), [Did::Replied(false)]);
        quit.timed_out(&host, limit.unwrap());
        assert_eq!(host.take(), [], "turned down, the app stays");

        // Asked again later, the page is asked again.
        let (answer, again) = quit.should_terminate(&host);
        assert_eq!((answer, again.is_some()), (Answer::Later, true));
        assert_eq!(host.take(), [Did::Asked { system: true }]);
    }

    #[test]
    fn a_second_request_while_one_waits_asks_nothing_more() {
        let (quit, host) = (Quit::default(), Record::default());
        let (_, first) = quit.should_terminate(&host);
        assert_eq!(quit.should_terminate(&host), (Answer::Later, None));
        assert_eq!(host.take(), [Did::Asked { system: true }]);
        // The first one's time limit still holds.
        quit.timed_out(&host, first.unwrap());
        assert_eq!(host.take(), [Did::Replied(true)]);
    }

    #[test]
    fn once_the_app_is_ending_a_request_goes_through_at_once() {
        let (quit, host) = (Quit::default(), Record::default());
        quit.menu(&host);
        quit.page_done(&host);
        host.take();
        assert_eq!(quit.should_terminate(&host), (Answer::Now, None));
        assert_eq!(host.take(), [], "nothing asked, nothing to reply to");
    }

    #[test]
    fn with_no_page_to_ask_the_systems_request_goes_through_at_once() {
        let quit = Quit::default();
        let host = Record { unreachable: true, ..Record::default() };
        assert_eq!(quit.should_terminate(&host), (Answer::Now, None));
        assert_eq!(host.take(), [Did::Asked { system: true }], "Now needs no reply");
    }

    #[test]
    fn the_apps_own_quit_exits_once_the_page_has_saved() {
        let (quit, host) = (Quit::default(), Record::default());
        let limit = quit.menu(&host).unwrap();
        assert_eq!(host.take(), [Did::Asked { system: false }]);
        quit.page_handling();
        // A slow save isn't cut off.
        quit.timed_out(&host, limit);
        assert_eq!(host.take(), []);
        quit.page_done(&host);
        assert_eq!(host.take(), [Did::Exited]);
    }

    #[test]
    fn the_apps_own_quit_exits_at_its_time_limit_when_the_page_never_answers() {
        let (quit, host) = (Quit::default(), Record::default());
        let limit = quit.menu(&host).unwrap();
        host.take();
        quit.timed_out(&host, limit);
        assert_eq!(host.take(), [Did::Exited]);
    }

    #[test]
    fn the_apps_own_quit_the_page_couldnt_save_leaves_the_app_open() {
        let (quit, host) = (Quit::default(), Record::default());
        let limit = quit.menu(&host).unwrap();
        quit.page_handling();
        host.take();
        // The page shows what to do and sends nothing more.
        quit.timed_out(&host, limit);
        quit.page_refused(&host);
        assert_eq!(host.take(), []);
        // The system's request afterwards is asked as usual.
        assert_eq!(quit.should_terminate(&host).0, Answer::Later);
    }

    #[test]
    fn the_apps_own_quit_while_the_system_waits_answers_the_system() {
        let (quit, host) = (Quit::default(), Record::default());
        quit.should_terminate(&host);
        let limit = quit.menu(&host).unwrap();
        assert_eq!(host.take(), [Did::Asked { system: true }, Did::Asked { system: false }]);
        // Cmd+Q's cancel_quit doesn't lift the limit while the system waits.
        quit.page_handling();
        quit.timed_out(&host, limit);
        assert_eq!(host.take(), [Did::Replied(true)], "a reply, not an exit under AppKit's feet");
    }

    #[test]
    fn with_no_page_to_ask_the_apps_own_quit_exits_at_once() {
        let quit = Quit::default();
        let host = Record { unreachable: true, ..Record::default() };
        assert_eq!(quit.menu(&host), None);
        assert_eq!(host.take(), [Did::Asked { system: false }, Did::Exited]);
    }
}
