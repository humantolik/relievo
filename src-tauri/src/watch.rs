//! Hears when the open page's file is touched (FSEvents) and tells the window,
//! which looks at it (look.rs). Only this one file is watched, only while a
//! page is open and the window can be seen: nothing runs until something
//! happens to it, and an event is only a hint (the app's own saves are events
//! too). What isn't heard (a sleeping Mac, a network disk) is seen when the
//! person comes back to the app.
//!
//! The branch `live` watches the whole notebook; its watch.rs takes this one's
//! place when it joins.

use std::path::Path;

/// The watching of one page; dropped, it ends.
pub struct Watch {
    _stream: stream::Stream,
}

impl Watch {
    /// Calls `tell` each time something happens to the file `page`, on a thread
    /// of the system's own. None when it can't be watched.
    pub fn start(page: &Path, tell: impl Fn() + Send + Sync + 'static) -> Option<Watch> {
        // (Events name a file by its real path. It is there still when the file is
        // put away and another one in its place.)
        let real = std::fs::canonicalize(page).ok()?;
        Some(Watch { _stream: stream::Stream::start(&real, Box::new(tell))? })
    }
}

#[cfg(target_os = "macos")]
mod stream {
    use dispatch2::{DispatchQueue, DispatchRetained};
    use objc2_core_foundation::{CFArray, CFString};
    use objc2_core_services as fse;
    use std::ffi::c_void;
    use std::path::Path;
    use std::ptr::NonNull;
    use std::sync::Arc;

    /// How long the system gathers events before it wakes the app.
    const LATENCY_S: f64 = 0.05;

    type Tell = Box<dyn Fn() + Send + Sync>;

    pub struct Stream {
        stream: fse::FSEventStreamRef,
        queue: DispatchRetained<DispatchQueue>,
    }

    // SAFETY: FSEvents' functions may be called from any thread, and the stream
    // is ended once, by whichever drops it.
    unsafe impl Send for Stream {}

    impl Stream {
        pub fn start(file: &Path, tell: Tell) -> Option<Stream> {
            let watched = CFArray::from_retained_objects(&[CFString::from_str(file.to_str()?)]);
            let listener = Arc::into_raw(Arc::new(tell));
            let mut context = fse::FSEventStreamContext {
                version: 0,
                info: listener.cast_mut().cast(),
                retain: Some(retain),
                release: Some(release),
                copyDescription: None,
            };
            // SAFETY: the array holds a string, the context's functions count the
            // listener's owners (the stream is one until it is freed), and the one
            // made here is given up after it.
            unsafe {
                let stream = fse::FSEventStreamCreate(None, Some(heard), &mut context, watched.as_opaque(), fse::kFSEventStreamEventIdSinceNow, LATENCY_S, fse::kFSEventStreamCreateFlagFileEvents);
                drop(Arc::from_raw(listener));
                if stream.is_null() {
                    return None;
                }
                let queue = DispatchQueue::new("io.github.humantolik.relievo.watch", None);
                fse::FSEventStreamSetDispatchQueue(stream, Some(&queue));
                let started = Stream { stream, queue };
                // (Not started, it is dropped, which is allowed.)
                fse::FSEventStreamStart(stream).then_some(started)
            }
        }
    }

    impl Drop for Stream {
        fn drop(&mut self) {
            struct Ref(fse::FSEventStreamRef);
            // SAFETY: made by `start`, and not used after this. On its own queue,
            // so no event is being taken in meanwhile.
            unsafe impl Send for Ref {}
            let stream = Ref(self.stream);
            self.queue.exec_sync(move || {
                let Ref(stream) = { stream };
                unsafe {
                    fse::FSEventStreamStop(stream);
                    fse::FSEventStreamInvalidate(stream);
                    fse::FSEventStreamRelease(stream);
                }
            });
        }
    }

    unsafe extern "C-unwind" fn retain(tell: *const c_void) -> *const c_void {
        // SAFETY: from Arc::into_raw, and still owned.
        unsafe { Arc::increment_strong_count(tell.cast::<Tell>()) };
        tell
    }

    unsafe extern "C-unwind" fn release(tell: *const c_void) {
        // SAFETY: undoes one `retain`.
        unsafe { Arc::decrement_strong_count(tell.cast::<Tell>()) };
    }

    unsafe extern "C-unwind" fn heard(
        _stream: fse::ConstFSEventStreamRef,
        tell: *mut c_void,
        _count: usize,
        _paths: NonNull<c_void>,
        _flags: NonNull<fse::FSEventStreamEventFlags>,
        _ids: NonNull<fse::FSEventStreamEventId>,
    ) {
        // SAFETY: the stream owns the listener. (Whatever it is about, lost events
        // too: the page looks.)
        unsafe { (*tell.cast::<Tell>())() };
    }
}

/// Elsewhere (after Phase 9) coming back to the app does it alone.
#[cfg(not(target_os = "macos"))]
mod stream {
    pub struct Stream;

    impl Stream {
        pub fn start(_file: &std::path::Path, _tell: Box<dyn Fn() + Send + Sync>) -> Option<Stream> {
            None
        }
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::mpsc::{Receiver, channel};
    use std::time::Duration;

    /// Whether something is heard within three seconds, and then a moment of silence.
    fn heard(events: &Receiver<()>) -> bool {
        let first = events.recv_timeout(Duration::from_secs(3)).is_ok();
        while events.recv_timeout(Duration::from_millis(400)).is_ok() {}
        first
    }

    #[test]
    fn every_way_of_writing_the_page_is_heard_and_nothing_else_is() {
        let ws = tempfile::tempdir().unwrap();
        let (page, other) = (ws.path().join("Нотатки.md"), ws.path().join("Other.md"));
        fs::write(&page, "one\n").unwrap();
        fs::write(&other, "o\n").unwrap();
        std::thread::sleep(Duration::from_millis(300));
        let (tell, events) = channel();
        let watch = Watch::start(&page, move || {
            let _ = tell.send(());
        })
        .unwrap();
        while events.recv_timeout(Duration::from_millis(500)).is_ok() {}

        fs::write(&page, "two\n").unwrap();
        assert!(heard(&events), "written in place");
        // As agents and editors save: a new file put over it, twice.
        for text in ["three\n", "four\n"] {
            fs::write(ws.path().join("next"), text).unwrap();
            fs::rename(ws.path().join("next"), &page).unwrap();
            assert!(heard(&events), "replaced");
        }
        fs::remove_file(&page).unwrap();
        assert!(heard(&events), "deleted");
        fs::write(&page, "five\n").unwrap();
        assert!(heard(&events), "there again");

        fs::write(&other, "x\n").unwrap();
        fs::write(ws.path().join("Нотатки.md.txt"), "x\n").unwrap();
        assert!(events.recv_timeout(Duration::from_millis(700)).is_err(), "the pages next to it");
        drop(watch);
        fs::write(&page, "six\n").unwrap();
        assert!(events.recv_timeout(Duration::from_millis(700)).is_err(), "no longer watched");
    }
}
