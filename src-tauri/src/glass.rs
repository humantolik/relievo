//! macOS's own glass behind the sidebar (docs/look.md, "Glass"): one public
//! `NSGlassEffectView` under the page, as wide as the sidebar and as tall as the
//! window, the part of the title bar over the sidebar included. The page stays
//! opaque, and so does the rest of the title bar. An option in Settings, off unless
//! a person turns it on: a window that lets the desktop through is drawn again by
//! macOS with every picture the screen gets (what it costs: docs/look.md).
//!
//! It shows what is behind the window only in a window that isn't opaque, and under
//! the title bar only when the window's content reaches up there. So, while it is
//! on: the content has the whole window (`NSWindowStyleMaskFullSizeContentView`),
//! the web view keeps its place under the bar, the bar's part over the page is a
//! box of the window's colour, and the window itself paints nothing. All of it is
//! taken back when it goes off, and nothing of it is there for a person who never
//! asked for it.
//!
//! Off by itself, and back when that ends: the sidebar hidden (nothing is glass
//! then and the window is opaque again), full screen, Low Power Mode, "Reduce
//! transparency", a macOS without the class (before 26).
//!
//! Still glass (wallpaper.rs) is the other way: the wallpaper's picture,
//! softened, behind the sidebar in the page (styles.css) and here behind the bar's part
//! over it, in a window that stays opaque, with a web view that does. Only "Reduce
//! transparency" turns it off; in full screen there is no bar for the part here.

/// What the page asks for: the person's choice, and how wide the sidebar stands at
/// the window's left edge now, in points (0: hidden, or over the page).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Asked {
    pub kind: Kind,
    pub sidebar: f64,
}

/// What stands behind the sidebar (src/lib/glass.ts has the same words).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    /// The window's own colour.
    #[default]
    Painted,
    /// The wallpaper's picture, softened once.
    Still,
    /// macOS's glass, which lets the desktop through.
    Glass,
}

/// What the Mac says against it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct System {
    pub supported: bool,
    pub less_transparency: bool,
    pub low_power: bool,
    pub full_screen: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Level {
    /// The window as it always was.
    Off,
    /// Arranged for glass, with none to see: the sidebar is hidden. Opaque.
    Ready,
    /// Glass behind the sidebar.
    Shown,
    /// The wallpaper's picture behind the bar's part over the sidebar. Opaque.
    Still,
}

pub fn level(asked: Asked, system: System) -> Level {
    let against = system.less_transparency || system.full_screen;
    match asked.kind {
        Kind::Still if !against && asked.sidebar >= 1.0 => Level::Still,
        Kind::Glass if !against && system.supported && !system.low_power => {
            if asked.sidebar >= 1.0 {
                Level::Shown
            } else {
                Level::Ready
            }
        }
        _ => Level::Off,
    }
}

/// What the page paints its sidebar over: as `level`, but the page has its still picture
/// in full screen too.
pub fn seen(asked: Asked, system: System) -> Kind {
    match level(asked, system) {
        Level::Shown => Kind::Glass,
        _ if asked.kind == Kind::Still && !system.less_transparency => Kind::Still,
        _ => Kind::Painted,
    }
}

/// Where a window is on its display, for the still picture.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Place {
    /// The display's size, in points.
    pub width: f64,
    pub height: f64,
    /// Where the page's top left corner is, from the display's.
    pub x: f64,
    pub y: f64,
}

/// From AppKit's rectangles, whose y grows upward: the display's, the window's, and how
/// high its title bar is.
pub fn place(display: Rect, window: Rect, bar: f64) -> Place {
    Place { width: display.width, height: display.height, x: window.x - display.x, y: display.y + display.height - window.y - window.height + bar }
}

/// Which part of the display's picture stands behind the bar's part over the sidebar, as
/// shares of it, from its bottom left.
pub fn part_behind(place: Place, bar: f64, sidebar: f64) -> Rect {
    Rect { x: place.x / place.width, y: 1.0 - place.y / place.height, width: sidebar / place.width, height: bar / place.height }
}

/// A rectangle in a view whose y grows upward, as AppKit has it.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
#[repr(C)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// How much of what is behind shows through the sidebar's own paint: styles.css,
/// `:root[data-glass]`, has the same number. The part of the glass that is under
/// the title bar, where the page doesn't reach, is veiled by as much here.
pub const THROUGH: f64 = 0.2;
/// The same for the still picture, which is as light as the window: styles.css,
/// `:root[data-still]`.
pub const STILL_THROUGH: f64 = 0.5;

/// Where the four stand in a window `width` by `height` whose title bar is `bar`
/// high: the glass, its veil under the title bar, the bar's opaque part, the web view.
pub fn frames(width: f64, height: f64, bar: f64, sidebar: f64) -> (Rect, Rect, Rect, Rect) {
    let sidebar = sidebar.clamp(0.0, width);
    (
        Rect { x: 0.0, y: 0.0, width: sidebar, height },
        Rect { x: 0.0, y: height - bar, width: sidebar, height: bar },
        Rect { x: sidebar, y: height - bar, width: width - sidebar, height: bar },
        Rect { x: 0.0, y: 0.0, width, height: height - bar },
    )
}

#[cfg(not(target_os = "macos"))]
pub fn there() -> bool {
    false
}

#[cfg(not(target_os = "macos"))]
pub fn ask(_window: &tauri::WebviewWindow, _asked: Asked) -> Kind {
    Kind::Painted
}

#[cfg(not(target_os = "macos"))]
pub fn desk(_window: &tauri::WebviewWindow) -> Option<(String, Place)> {
    None
}

#[cfg(not(target_os = "macos"))]
pub fn lay(_window: &tauri::WebviewWindow, _picture: std::sync::Arc<Vec<u8>>) {}

#[cfg(not(target_os = "macos"))]
pub fn colour(window: &tauri::WebviewWindow, rgb: [u8; 3]) {
    let _ = window.set_background_color(Some(tauri::window::Color(rgb[0], rgb[1], rgb[2], 255)));
}

#[cfg(target_os = "macos")]
pub use mac::{ask, colour, desk, lay, there};

#[cfg(target_os = "macos")]
mod mac {
    use super::{Asked, Kind, Level, Place, Rect, STILL_THROUGH, System, THROUGH, frames, level, part_behind, place, seen};
    use objc2::encode::{Encode, Encoding};
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, Bool, NSObject};
    use objc2::{ClassType, class, define_class, msg_send, sel};
    use objc2_foundation::NSString;
    use std::cell::RefCell;
    use std::sync::atomic::{AtomicBool, Ordering};
    use tauri::{Emitter, Manager};

    // SAFETY: two doubles and two doubles, as CGRect is.
    unsafe impl Encode for Rect {
        const ENCODING: Encoding =
            Encoding::Struct("CGRect", &[Encoding::Struct("CGPoint", &[f64::ENCODING, f64::ENCODING]), Encoding::Struct("CGSize", &[f64::ENCODING, f64::ENCODING])]);
    }

    /// `NSWindowStyleMaskFullSizeContentView`, `…FullScreen`.
    const FULL_SIZE_CONTENT: usize = 1 << 15;
    const FULL_SCREEN: usize = 1 << 14;
    /// `NSViewWidthSizable`, `NSViewMaxXMargin`, `NSViewMinYMargin`, `NSViewHeightSizable`.
    const WIDTH: usize = 2;
    const RIGHT_FREE: usize = 4;
    const BOTTOM_FREE: usize = 8;
    const HEIGHT: usize = 16;
    /// `NSWindowBelow`, `NSWindowAbove`.
    const BELOW: isize = -1;
    const ABOVE: isize = 1;
    /// What the page hears when what is behind its sidebar changes without its asking.
    const EVENT: &str = "relievo://glass";
    /// What it hears when the window has been moved, or its display or the desktop on it
    /// is another one: the still picture is to be looked at.
    const DESK_EVENT: &str = "relievo://desk";
    /// The window has stopped moving when it stood still this long, in seconds.
    const SETTLED: f64 = 0.15;

    /// The window is in full screen, or on its way there: told by AppKit's notices,
    /// since the style mask says so only once it has arrived.
    static FULL: AtomicBool = AtomicBool::new(false);

    struct Views {
        /// Made when it is first shown.
        glass: Option<Retained<AnyObject>>,
        /// The still picture's part behind the title bar, under the veil.
        still: Retained<AnyObject>,
        veil: Retained<AnyObject>,
        strip: Retained<AnyObject>,
        bar: f64,
    }

    struct State {
        window: *mut AnyObject,
        web: *mut AnyObject,
        asked: Asked,
        /// None until the page has said it: nothing is painted before, or the title
        /// bar would be black for a moment at the start.
        colour: Option<[u8; 3]>,
        views: Option<Views>,
        /// The still picture, from the page's last asking.
        picture: Option<Retained<AnyObject>>,
        tell: Box<dyn Fn(Kind)>,
        moved: Box<dyn Fn()>,
        _watcher: Retained<Watcher>,
    }

    thread_local! {
        /// The main thread's alone: every view is made, changed and let go there.
        static STATE: RefCell<Option<State>> = const { RefCell::new(None) };
    }

    define_class!(
        // SAFETY: NSObject has no rules for subclasses, and this one has no state.
        #[unsafe(super(NSObject))]
        #[name = "RelievoGlassWatcher"]
        struct Watcher;

        impl Watcher {
            /// Low Power Mode or "Reduce transparency" changed.
            #[unsafe(method(changed:))]
            fn changed(&self, _note: &AnyObject) {
                again();
            }

            /// The window moves, or is on another display, or the desktop is another one.
            #[unsafe(method(moves:))]
            fn moves(&self, _note: &AnyObject) {
                let none = std::ptr::null::<AnyObject>();
                // SAFETY: on the main thread, where AppKit sends its notices; this object
                // takes the message, and lives as long as the app.
                unsafe {
                    let () = msg_send![class!(NSObject), cancelPreviousPerformRequestsWithTarget: self, selector: sel!(settled:), object: none];
                    let () = msg_send![self, performSelector: sel!(settled:), withObject: none, afterDelay: SETTLED];
                }
            }

            #[unsafe(method(settled:))]
            fn settled(&self, _nothing: *mut AnyObject) {
                settled();
            }

            #[unsafe(method(entersFullScreen:))]
            fn enters_full_screen(&self, _note: &AnyObject) {
                FULL.store(true, Ordering::Relaxed);
                again();
            }

            #[unsafe(method(leftFullScreen:))]
            fn left_full_screen(&self, _note: &AnyObject) {
                FULL.store(false, Ordering::Relaxed);
                again();
            }
        }
    );

    /// Whether this macOS has the class at all (26 and later).
    pub fn there() -> bool {
        AnyClass::get(c"NSGlassEffectView").is_some()
    }

    fn system() -> System {
        // SAFETY: two properties that may be read from any thread, with the types
        // AppKit and Foundation declare (`the_calls_are_there`).
        let low_power: Bool = unsafe {
            let process: Retained<AnyObject> = msg_send![class!(NSProcessInfo), processInfo];
            msg_send![&*process, isLowPowerModeEnabled]
        };
        System {
            supported: there(),
            less_transparency: crate::appearance::reduces_transparency(),
            low_power: low_power.as_bool(),
            full_screen: FULL.load(Ordering::Relaxed),
        }
    }

    /// What the page asks for. Answers at once whether glass shows; the window follows
    /// on the main thread.
    pub fn ask(window: &tauri::WebviewWindow, asked: Asked) -> Kind {
        let shown = seen(asked, system());
        on_main(window, move |state| state.asked = asked);
        shown
    }

    /// The path of the picture on the desktop the window is on, and where on it the page
    /// is; None when macOS doesn't say.
    pub fn desk(window: &tauri::WebviewWindow) -> Option<(String, Place)> {
        let (send, answer) = std::sync::mpsc::channel();
        window
            .with_webview(move |webview| {
                // SAFETY: on the main thread, with the app's own window.
                let _ = send.send(unsafe { desk_of(webview.ns_window().cast::<AnyObject>()) });
            })
            .ok()?;
        answer.recv_timeout(std::time::Duration::from_secs(2)).ok()?
    }

    unsafe fn desk_of(window: *mut AnyObject) -> Option<(String, Place)> {
        unsafe {
            if window.is_null() {
                return None;
            }
            let screen: Option<Retained<AnyObject>> = msg_send![window, screen];
            let screen = screen?;
            let workspace: Retained<AnyObject> = msg_send![class!(NSWorkspace), sharedWorkspace];
            let url: Option<Retained<AnyObject>> = msg_send![&*workspace, desktopImageURLForScreen: &*screen];
            let path: Option<Retained<NSString>> = msg_send![&*url?, path];
            Some((path?.to_string(), place_of(window, &screen)))
        }
    }

    unsafe fn place_of(window: *mut AnyObject, screen: &AnyObject) -> Place {
        unsafe {
            let (display, at): (Rect, Rect) = (msg_send![screen, frame], msg_send![window, frame]);
            let layout: Rect = msg_send![window, contentLayoutRect];
            place(display, at, (at.height - layout.height).max(0.0))
        }
    }

    /// Lays `picture` (a file's bytes) behind the title bar's part over the sidebar, while
    /// that is what the page asks for.
    pub fn lay(window: &tauri::WebviewWindow, picture: std::sync::Arc<Vec<u8>>) {
        on_main(window, move |state| {
            // SAFETY: AppKit copies the bytes it is given.
            state.picture = unsafe {
                let data: Retained<AnyObject> = msg_send![class!(NSData), dataWithBytes: picture.as_ptr().cast::<std::ffi::c_void>(), length: picture.len()];
                msg_send![msg_send![class!(NSImage), alloc], initWithData: &*data]
            };
        });
    }

    /// The window stands still again, maybe elsewhere.
    fn settled() {
        STATE.with(|state| {
            let Ok(mut state) = state.try_borrow_mut() else { return };
            let Some(state) = state.as_mut() else { return };
            if state.asked.kind == Kind::Still {
                // SAFETY: on the main thread.
                unsafe { apply(state) };
                (state.moved)();
            }
        });
    }

    /// The window's own colour: the top of the desk, which the title bar lets through.
    pub fn colour(window: &tauri::WebviewWindow, rgb: [u8; 3]) {
        on_main(window, move |state| state.colour = Some(rgb));
    }

    /// Changes what is kept of the window on the main thread, and makes the window so.
    fn on_main(window: &tauri::WebviewWindow, change: impl FnOnce(&mut State) + Send + 'static) {
        let (app, other) = (window.app_handle().clone(), window.app_handle().clone());
        let _ = window.with_webview(move |webview| {
            let (web, ns_window) = (webview.inner().cast::<AnyObject>(), webview.ns_window().cast::<AnyObject>());
            if web.is_null() || ns_window.is_null() {
                return;
            }
            STATE.with(|state| {
                let mut state = state.borrow_mut();
                let state = state.get_or_insert_with(|| State {
                    window: ns_window,
                    web,
                    asked: Asked::default(),
                    colour: None,
                    views: None,
                    picture: None,
                    tell: Box::new(move |shown| {
                        let _ = app.emit(EVENT, shown);
                    }),
                    moved: Box::new(move || {
                        let _ = other.emit(DESK_EVENT, ());
                    }),
                    // SAFETY: on the main thread, for the app's one window, which lives
                    // as long as the app does.
                    _watcher: unsafe { watch(ns_window) },
                });
                change(state);
                // SAFETY: on the main thread (`with_webview`), with that window's views.
                unsafe { apply(state) };
            });
        });
    }

    /// The Mac changed its mind about transparency, power or full screen.
    fn again() {
        STATE.with(|state| {
            // (Never while it is being changed: AppKit could tell of a change made here.)
            let Ok(mut state) = state.try_borrow_mut() else { return };
            let Some(state) = state.as_mut() else { return };
            // SAFETY: AppKit sends these notices on the main thread.
            unsafe { apply(state) };
            (state.tell)(seen(state.asked, system()));
        });
    }

    /// Hears what can turn glass off and on again without the person.
    unsafe fn watch(window: *mut AnyObject) -> Retained<Watcher> {
        unsafe {
            let watcher: Retained<Watcher> = msg_send![Watcher::class(), new];
            let centre: Retained<AnyObject> = msg_send![class!(NSNotificationCenter), defaultCenter];
            let workspace: Retained<AnyObject> = msg_send![class!(NSWorkspace), sharedWorkspace];
            let workspace_centre: Retained<AnyObject> = msg_send![&*workspace, notificationCenter];
            let none = std::ptr::null::<AnyObject>();
            let name = NSString::from_str("NSProcessInfoPowerStateDidChangeNotification");
            let () = msg_send![&*centre, addObserver: &*watcher, selector: sel!(changed:), name: &*name, object: none];
            let name = NSString::from_str("NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification");
            let () = msg_send![&*workspace_centre, addObserver: &*watcher, selector: sel!(changed:), name: &*name, object: none];
            let name = NSString::from_str("NSWindowWillEnterFullScreenNotification");
            let () = msg_send![&*centre, addObserver: &*watcher, selector: sel!(entersFullScreen:), name: &*name, object: window.cast_const()];
            let name = NSString::from_str("NSWindowDidExitFullScreenNotification");
            let () = msg_send![&*centre, addObserver: &*watcher, selector: sel!(leftFullScreen:), name: &*name, object: window.cast_const()];
            for name in ["NSWindowDidMoveNotification", "NSWindowDidResizeNotification", "NSWindowDidChangeScreenNotification"] {
                let () = msg_send![&*centre, addObserver: &*watcher, selector: sel!(moves:), name: &*NSString::from_str(name), object: window.cast_const()];
            }
            let name = NSString::from_str("NSApplicationDidChangeScreenParametersNotification");
            let () = msg_send![&*centre, addObserver: &*watcher, selector: sel!(moves:), name: &*name, object: none];
            let name = NSString::from_str("NSWorkspaceActiveSpaceDidChangeNotification");
            let () = msg_send![&*workspace_centre, addObserver: &*watcher, selector: sel!(moves:), name: &*name, object: none];
            let mask: usize = msg_send![window, styleMask];
            FULL.store(mask & FULL_SCREEN != 0, Ordering::Relaxed);
            watcher
        }
    }

    unsafe fn ns_colour(rgb: [u8; 3], alpha: f64) -> Retained<AnyObject> {
        let part = |n: u8| f64::from(n) / 255.0;
        unsafe { msg_send![class!(NSColor), colorWithSRGBRed: part(rgb[0]), green: part(rgb[1]), blue: part(rgb[2]), alpha: alpha] }
    }

    /// A box that is only its colour (`NSBoxCustom`, `NSNoTitle`).
    unsafe fn plain_box(at: Rect, colour: &AnyObject, resizing: usize) -> Retained<AnyObject> {
        unsafe {
            let made: Retained<AnyObject> = msg_send![msg_send![class!(NSBox), alloc], initWithFrame: at];
            let () = msg_send![&*made, setBoxType: 4usize];
            let () = msg_send![&*made, setTitlePosition: 0usize];
            let () = msg_send![&*made, setBorderWidth: 0.0f64];
            let () = msg_send![&*made, setFillColor: colour];
            let () = msg_send![&*made, setAutoresizingMask: resizing];
            made
        }
    }

    /// Makes the window what `state` says.
    unsafe fn apply(state: &mut State) {
        // (Not before the window's colour is known: the bar's opaque part needs it.)
        let Some(colour) = state.colour else { return };
        let wanted = match level(state.asked, system()) {
            // (Until there is a picture the bar is painted, as the sidebar is.)
            Level::Still if state.picture.is_none() => Level::Off,
            wanted => wanted,
        };
        unsafe {
            if wanted == Level::Off {
                if let Some(views) = state.views.take() {
                    remove(state, views);
                }
                paint(state.window, colour);
                return;
            }
            // (Another arrangement of the two is made from the start.)
            if state.views.as_ref().is_some_and(|views| views.glass.is_some() == (wanted == Level::Still))
                && let Some(views) = state.views.take()
            {
                remove(state, views);
            }
            if state.views.is_none() {
                state.views = add(state, colour, wanted != Level::Still);
            }
            let Some(views) = &state.views else {
                // (No glass to be had after all: the window as it always was.)
                paint(state.window, colour);
                return;
            };
            let content: Option<Retained<AnyObject>> = msg_send![state.window, contentView];
            let Some(content) = content else { return };
            let all: Rect = msg_send![&*content, bounds];
            let (shown, still) = (wanted == Level::Shown, wanted == Level::Still);
            let (glass, veil, strip, _) = frames(all.width, all.height, views.bar, if shown || still { state.asked.sidebar } else { 0.0 });
            if let Some(view) = &views.glass {
                let () = msg_send![&**view, setFrame: glass];
                let () = msg_send![&**view, setHidden: Bool::new(!shown)];
            }
            let () = msg_send![&*views.still, setFrame: veil];
            let () = msg_send![&*views.still, setHidden: Bool::new(!still)];
            let screen: Option<Retained<AnyObject>> = msg_send![state.window, screen];
            if let (true, Some(screen), Some(picture)) = (still, screen, &state.picture) {
                let layer: Retained<AnyObject> = msg_send![&*views.still, layer];
                let part = part_behind(place_of(state.window, &screen), views.bar, state.asked.sidebar);
                // (No fading from the last place to this one.)
                let () = msg_send![class!(CATransaction), begin];
                let () = msg_send![class!(CATransaction), setDisableActions: Bool::YES];
                let () = msg_send![&*layer, setContents: &**picture];
                let () = msg_send![&*layer, setContentsRect: part];
                let () = msg_send![class!(CATransaction), commit];
            }
            draws_background(state.web, !shown);
            let () = msg_send![&*views.veil, setFrame: veil];
            let () = msg_send![&*views.veil, setHidden: Bool::new(!shown && !still)];
            let () = msg_send![&*views.veil, setFillColor: &*ns_colour(colour, 1.0 - if still { STILL_THROUGH } else { THROUGH })];
            let () = msg_send![&*views.strip, setFrame: strip];
            let () = msg_send![&*views.strip, setFillColor: &*ns_colour(colour, 1.0)];
            if shown {
                let clear: Retained<AnyObject> = msg_send![class!(NSColor), clearColor];
                let () = msg_send![state.window, setOpaque: Bool::NO];
                let () = msg_send![state.window, setBackgroundColor: &*clear];
            } else {
                paint(state.window, colour);
            }
            let () = msg_send![state.window, invalidateShadow];
        }
    }

    /// The window opaque, in its colour.
    unsafe fn paint(window: *mut AnyObject, rgb: [u8; 3]) {
        unsafe {
            let () = msg_send![window, setOpaque: Bool::YES];
            let () = msg_send![window, setBackgroundColor: &*ns_colour(rgb, 1.0)];
        }
    }

    /// Arranges the window for glass, macOS's own (`real`) or the still picture; None when
    /// it can't be.
    unsafe fn add(state: &State, colour: [u8; 3], real: bool) -> Option<Views> {
        unsafe {
            let class = if real { Some(AnyClass::get(c"NSGlassEffectView")?) } else { None };
            let mask: usize = msg_send![state.window, styleMask];
            let () = msg_send![state.window, setStyleMask: mask | FULL_SIZE_CONTENT];
            let content: Option<Retained<AnyObject>> = msg_send![state.window, contentView];
            let content = content?;
            let all: Rect = msg_send![&*content, bounds];
            let layout: Rect = msg_send![state.window, contentLayoutRect];
            let bar = (all.height - layout.height).max(0.0);
            let (glass_at, veil_at, strip_at, web_at) = frames(all.width, all.height, bar, state.asked.sidebar);

            let glass = class.map(|class| {
                let glass: Retained<AnyObject> = msg_send![msg_send![class, alloc], initWithFrame: glass_at];
                // (`NSGlassEffectViewStyleRegular`: the one for what is read on it.)
                let () = msg_send![&*glass, setStyle: 0isize];
                let () = msg_send![&*glass, setCornerRadius: 0.0f64];
                let () = msg_send![&*glass, setAutoresizingMask: HEIGHT | RIGHT_FREE];
                glass
            });
            let still: Retained<AnyObject> = msg_send![msg_send![class!(NSView), alloc], initWithFrame: veil_at];
            let () = msg_send![&*still, setWantsLayer: Bool::YES];
            let () = msg_send![&*still, setAutoresizingMask: RIGHT_FREE | BOTTOM_FREE];

            let strip = plain_box(strip_at, &ns_colour(colour, 1.0), WIDTH | BOTTOM_FREE);
            let veil = plain_box(veil_at, &ns_colour(colour, 1.0 - THROUGH), RIGHT_FREE | BOTTOM_FREE);

            let none = std::ptr::null::<AnyObject>();
            let () = msg_send![&*content, addSubview: &*strip, positioned: BELOW, relativeTo: none];
            let () = msg_send![&*content, addSubview: &*still, positioned: BELOW, relativeTo: none];
            if let Some(glass) = &glass {
                let () = msg_send![&*content, addSubview: &**glass, positioned: BELOW, relativeTo: none];
            }
            let () = msg_send![&*content, addSubview: &*veil, positioned: ABOVE, relativeTo: &*still];
            let () = msg_send![state.web, setFrame: web_at];
            Some(Views { glass, still, veil, strip, bar })
        }
    }

    /// Takes the arrangement back.
    unsafe fn remove(state: &State, views: Views) {
        unsafe {
            if let Some(glass) = &views.glass {
                let () = msg_send![&**glass, removeFromSuperview];
            }
            let () = msg_send![&*views.still, removeFromSuperview];
            let () = msg_send![&*views.veil, removeFromSuperview];
            let () = msg_send![&*views.strip, removeFromSuperview];
            draws_background(state.web, true);
            let mask: usize = msg_send![state.window, styleMask];
            let () = msg_send![state.window, setStyleMask: mask & !FULL_SIZE_CONTENT];
            let content: Option<Retained<AnyObject>> = msg_send![state.window, contentView];
            if let Some(content) = content {
                let all: Rect = msg_send![&*content, bounds];
                let () = msg_send![state.web, setFrame: all];
            }
            let () = msg_send![state.window, invalidateShadow];
        }
    }

    /// Whether the web view paints something under the page. The key is WebKit's
    /// own, not a public one: the same one Tauri's web view sets for a window that
    /// is made see-through from the start.
    unsafe fn draws_background(web: *mut AnyObject, draws: bool) {
        unsafe {
            let value: Retained<AnyObject> = msg_send![class!(NSNumber), numberWithBool: Bool::new(draws)];
            let key = NSString::from_str("drawsBackground");
            let () = msg_send![web, setValue: &*value, forKey: &*key];
        }
    }

    #[cfg(test)]
    mod tests {
        use super::Rect;
        use objc2::encode::{EncodeArguments, EncodeReturn};
        use objc2::runtime::{AnyClass, AnyObject, Bool, Sel};
        use objc2::{class, sel};

        fn takes<A: EncodeArguments, R: EncodeReturn>(class: &AnyClass, of_class: bool, name: Sel) {
            let class = if of_class { class.metaclass() } else { class };
            class.verify_sel::<A, R>(name).unwrap_or_else(|e| panic!("{name}: {e}"));
        }

        /// A message with other types, or one nobody takes, ends the app, and no test
        /// can open a window: each call made here is held against its class.
        #[test]
        fn the_calls_are_there() {
            type Object = *const AnyObject;
            let (window, view, colour) = (class!(NSWindow), class!(NSView), class!(NSColor));
            takes::<(), usize>(window, false, sel!(styleMask));
            takes::<(usize,), ()>(window, false, sel!(setStyleMask:));
            takes::<(), Object>(window, false, sel!(contentView));
            takes::<(), Rect>(window, false, sel!(contentLayoutRect));
            takes::<(Bool,), ()>(window, false, sel!(setOpaque:));
            takes::<(Object,), ()>(window, false, sel!(setBackgroundColor:));
            takes::<(), ()>(window, false, sel!(invalidateShadow));
            takes::<(), Rect>(view, false, sel!(bounds));
            takes::<(Rect,), ()>(view, false, sel!(setFrame:));
            takes::<(Rect,), Object>(view, false, sel!(initWithFrame:));
            takes::<(Bool,), ()>(view, false, sel!(setHidden:));
            takes::<(usize,), ()>(view, false, sel!(setAutoresizingMask:));
            takes::<(Object, isize, Object), ()>(view, false, sel!(addSubview:positioned:relativeTo:));
            takes::<(), ()>(view, false, sel!(removeFromSuperview));
            takes::<(), Object>(colour, true, sel!(clearColor));
            takes::<(f64, f64, f64, f64), Object>(colour, true, sel!(colorWithSRGBRed:green:blue:alpha:));
            takes::<(Bool,), ()>(view, false, sel!(setWantsLayer:));
            takes::<(), Object>(view, false, sel!(layer));
            takes::<(Object,), ()>(class!(CALayer), false, sel!(setContents:));
            takes::<(Rect,), ()>(class!(CALayer), false, sel!(setContentsRect:));
            takes::<(), ()>(class!(CATransaction), true, sel!(begin));
            takes::<(Bool,), ()>(class!(CATransaction), true, sel!(setDisableActions:));
            takes::<(), ()>(class!(CATransaction), true, sel!(commit));
            takes::<(), Object>(window, false, sel!(screen));
            takes::<(), Rect>(window, false, sel!(frame));
            takes::<(), Rect>(class!(NSScreen), false, sel!(frame));
            takes::<(Object,), Object>(class!(NSWorkspace), false, sel!(desktopImageURLForScreen:));
            takes::<(), Object>(class!(NSURL), false, sel!(path));
            takes::<(*const std::ffi::c_void, usize), Object>(class!(NSData), true, sel!(dataWithBytes:length:));
            takes::<(Object,), Object>(class!(NSImage), false, sel!(initWithData:));
            takes::<(Object, Sel, Object), ()>(class!(NSObject), true, sel!(cancelPreviousPerformRequestsWithTarget:selector:object:));
            takes::<(Sel, Object, f64), ()>(class!(NSObject), false, sel!(performSelector:withObject:afterDelay:));
            let strip = class!(NSBox);
            takes::<(usize,), ()>(strip, false, sel!(setBoxType:));
            takes::<(usize,), ()>(strip, false, sel!(setTitlePosition:));
            takes::<(f64,), ()>(strip, false, sel!(setBorderWidth:));
            takes::<(Object,), ()>(strip, false, sel!(setFillColor:));
            takes::<(), Object>(class!(NSProcessInfo), true, sel!(processInfo));
            takes::<(), Bool>(class!(NSProcessInfo), false, sel!(isLowPowerModeEnabled));
            takes::<(Bool,), Object>(class!(NSNumber), true, sel!(numberWithBool:));
            takes::<(Object, Sel, Object, Object), ()>(class!(NSNotificationCenter), false, sel!(addObserver:selector:name:object:));
            takes::<(), Object>(class!(NSNotificationCenter), true, sel!(defaultCenter));
            takes::<(), Object>(class!(NSWorkspace), true, sel!(sharedWorkspace));
            takes::<(), Object>(class!(NSWorkspace), false, sel!(notificationCenter));
            // (From macOS 26; an older one has no glass, and nothing here is called.)
            if let Some(glass) = AnyClass::get(c"NSGlassEffectView") {
                takes::<(isize,), ()>(glass, false, sel!(setStyle:));
                takes::<(f64,), ()>(glass, false, sel!(setCornerRadius:));
            }
            // (The web view answers to `setValue:forKey:` as every object does.)
            takes::<(Object, Object), ()>(class!(WKWebView), false, sel!(setValue:forKey:));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MAC: System = System { supported: true, less_transparency: false, low_power: false, full_screen: false };

    #[test]
    fn glass_is_for_who_asked_and_goes_by_itself() {
        let asked = Asked { kind: Kind::Glass, sidebar: 260.0 };
        assert_eq!(level(asked, MAC), Level::Shown);
        assert_eq!(level(Asked { kind: Kind::Painted, ..asked }, MAC), Level::Off);
        // The sidebar hidden, or over the page: arranged, and nothing see-through.
        assert_eq!(level(Asked { sidebar: 0.0, ..asked }, MAC), Level::Ready);
        for against in [
            System { supported: false, ..MAC },
            System { less_transparency: true, ..MAC },
            System { low_power: true, ..MAC },
            System { full_screen: true, ..MAC },
        ] {
            assert_eq!(level(asked, against), Level::Off, "{against:?}");
        }
        // Back when that ends, with nothing asked again.
        assert_eq!(level(asked, MAC), Level::Shown);
    }

    #[test]
    fn the_still_picture_costs_nothing_and_goes_only_where_a_person_wants_none_or_there_is_no_bar() {
        let asked = Asked { kind: Kind::Still, sidebar: 260.0 };
        let both = |asked, system| (level(asked, system), seen(asked, system));
        assert_eq!(both(asked, MAC), (Level::Still, Kind::Still));
        assert_eq!(both(asked, System { supported: false, low_power: true, ..MAC }), (Level::Still, Kind::Still), "an older macOS, a low battery");
        assert_eq!(both(asked, System { full_screen: true, ..MAC }), (Level::Off, Kind::Still));
        assert_eq!(both(asked, System { less_transparency: true, ..MAC }), (Level::Off, Kind::Painted));
        assert_eq!(level(Asked { sidebar: 0.0, ..asked }, MAC), Level::Off);
        assert_eq!(seen(Asked { kind: Kind::Glass, ..asked }, System { low_power: true, ..MAC }), Kind::Painted);
    }

    #[test]
    fn the_picture_stands_where_the_desktop_has_it() {
        // A second display, right of the first and higher; a window 100 from its left and
        // 50 from its top, 832 high with a bar of 32.
        let display = Rect { x: 1440.0, y: 200.0, width: 1920.0, height: 1080.0 };
        let window = Rect { x: 1540.0, y: 200.0 + 1080.0 - 50.0 - 832.0, width: 1200.0, height: 832.0 };
        let at = place(display, window, 32.0);
        assert_eq!(at, Place { width: 1920.0, height: 1080.0, x: 100.0, y: 82.0 });
        let part = part_behind(at, 32.0, 260.0);
        // From the bottom: the bar ends 82 points under the display's top, and starts 50 under it.
        assert_eq!((part.x * 1920.0).round(), 100.0);
        assert_eq!(((part.y + part.height) * 1080.0).round(), 1080.0 - 50.0);
        assert_eq!((part.width * 1920.0).round(), 260.0);
    }

    #[test]
    fn the_glass_is_as_wide_as_the_sidebar_and_the_page_keeps_its_place() {
        let (glass, veil, strip, web) = frames(1200.0, 832.0, 32.0, 260.0);
        // The whole height, the title bar's part included; no wider than the sidebar.
        assert_eq!(glass, Rect { x: 0.0, y: 0.0, width: 260.0, height: 832.0 });
        // Under the title bar, where the page's own paint doesn't reach, a veil of it.
        assert_eq!(veil, Rect { x: 0.0, y: 800.0, width: 260.0, height: 32.0 });
        // The rest of the bar is opaque, up to the glass and no further.
        assert_eq!(strip, Rect { x: 260.0, y: 800.0, width: 940.0, height: 32.0 });
        // The web view stands under the bar, where it stood without glass.
        assert_eq!(web, Rect { x: 0.0, y: 0.0, width: 1200.0, height: 800.0 });
        // Hidden: no glass at all, and the bar opaque from edge to edge.
        let (glass, veil, strip, _) = frames(1200.0, 832.0, 32.0, 0.0);
        assert_eq!((glass.width, veil.width, strip.x, strip.width), (0.0, 0.0, 0.0, 1200.0));
        // Never wider than the window.
        assert_eq!(frames(300.0, 400.0, 32.0, 480.0).0.width, 300.0);
    }
}
