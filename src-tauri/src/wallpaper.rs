//! Still glass (docs/look.md, "Glass"): the desktop's own picture, read once, made
//! small, blurred and brought near to the window's lightness, and laid as an ordinary
//! picture behind the sidebar. The window and the page stay opaque, so macOS has nothing
//! to draw again when something moves behind it. It is made anew only when the
//! wallpaper, light or dark, or the display is another one.
//!
//! No permission is asked for: macOS gives the path of a desktop's picture to every app.
//! A wallpaper that has no still picture (one that moves, one of the system's that
//! changes with the hours) or that can't be read: none, and the sidebar is painted.

/// What a picture is made of.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Source {
    pub path: String,
    /// The display's size in points.
    pub width: u32,
    pub height: u32,
    pub dark: bool,
}

/// So many points of the display are one of the picture.
const POINTS: u32 = 8;
/// How far the blur goes, in points of the display.
const BLUR: f32 = 44.0;

/// Pixels, red, green and blue, from the top left.
#[derive(Debug, Clone, PartialEq)]
pub struct Pixels {
    pub width: usize,
    pub height: usize,
    pub rgb: Vec<[f32; 3]>,
}

/// Blurs along the rows, and gives them back as columns: twice is both ways.
fn blurred_turned(from: &Pixels, radius: usize) -> Pixels {
    let (width, height) = (from.width, from.height);
    let mut rgb = vec![[0f32; 3]; width * height];
    let span = (2 * radius + 1) as f32;
    for y in 0..height {
        let row = &from.rgb[y * width..(y + 1) * width];
        // (What is past an edge is the edge again.)
        let at = |x: isize| row[x.clamp(0, width as isize - 1) as usize];
        let mut sum = [0f32; 3];
        for x in -(radius as isize)..=radius as isize {
            (0..3).for_each(|c| sum[c] += at(x)[c]);
        }
        for x in 0..width {
            rgb[x * height + y] = sum.map(|c| c / span);
            let (out, next) = (at(x as isize - radius as isize), at(x as isize + radius as isize + 1));
            (0..3).for_each(|c| sum[c] += next[c] - out[c]);
        }
    }
    Pixels { width: height, height: width, rgb }
}

/// Softens a picture as a sheet of glass does, and brings its light near to the
/// window's: what is read on it reads the same over a black wallpaper and a white one.
/// Its colours stay, a little stronger.
pub fn softened(picture: Pixels, dark: bool) -> Pixels {
    // Three boxes are nearly a bell.
    let radius = (BLUR / POINTS as f32 / 2.0).round().max(1.0) as usize;
    let mut soft = picture;
    for _ in 0..6 {
        soft = blurred_turned(&soft, radius);
    }
    let (middle, spread) = if dark { (0.15, 0.16) } else { (0.92, 0.14) };
    for pixel in &mut soft.rgb {
        let light = 0.2126 * pixel[0] + 0.7152 * pixel[1] + 0.0722 * pixel[2];
        let ground = middle + (light - 0.5) * spread;
        // (All three by as much: then a colour doesn't change how light it is.)
        let most = pixel.iter().fold(0.001f32, |most, c| most.max((c - light).abs()));
        let strength = (0.2 / most).min(1.3);
        *pixel = pixel.map(|c| (ground + (c - light) * strength).clamp(0.0, 1.0));
    }
    soft
}

/// As a BMP file, which every web view and AppKit read, and which needs no encoder. The
/// steps between two tones are broken up, or they would show as bands over a sidebar.
pub fn bmp(picture: &Pixels) -> Vec<u8> {
    let (width, height) = (picture.width, picture.height);
    let row = (width * 3).div_ceil(4) * 4;
    let size = 54 + row * height;
    let mut out = Vec::with_capacity(size);
    out.extend(b"BM");
    for n in [size as u32, 0, 54, 40, width as u32, height as u32] {
        out.extend(n.to_le_bytes());
    }
    out.extend([1, 0, 24, 0]);
    out.extend([0; 24]);
    let mut seed = 0x9e37_79b9_u32;
    for y in (0..height).rev() {
        for pixel in &picture.rgb[y * width..(y + 1) * width] {
            // (xorshift: the same picture each time.)
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            let grain = (seed >> 24) as f32 / 255.0;
            out.extend([2, 1, 0].map(|c| (pixel[c] * 255.0 + grain).clamp(0.0, 255.0) as u8));
        }
        out.extend(std::iter::repeat_n(0u8, row - width * 3));
    }
    out
}

/// The picture of `source`, ready to be laid behind the sidebar; None when it has none.
pub fn still(source: &Source) -> Option<Vec<u8>> {
    // (What macOS names for a wallpaper that is no file of its own.)
    if source.path.starts_with("/System/Library/CoreServices/") {
        return None;
    }
    let picture = read(&source.path, (source.width / POINTS).max(1) as usize, (source.height / POINTS).max(1) as usize)?;
    Some(bmp(&softened(picture, source.dark)))
}

#[cfg(target_os = "macos")]
use mac::read;

#[cfg(not(target_os = "macos"))]
fn read(_path: &str, _width: usize, _height: usize) -> Option<Pixels> {
    None
}

#[cfg(target_os = "macos")]
mod mac {
    use super::Pixels;
    use crate::glass::Rect;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{class, msg_send};
    use objc2_foundation::NSString;
    use std::ffi::c_void;
    use std::ptr;

    type Ref = *const c_void;

    #[link(name = "ImageIO", kind = "framework")]
    unsafe extern "C" {
        static kCGImageSourceCreateThumbnailFromImageAlways: *const AnyObject;
        static kCGImageSourceCreateThumbnailWithTransform: *const AnyObject;
        static kCGImageSourceThumbnailMaxPixelSize: *const AnyObject;
        fn CGImageSourceCreateWithURL(url: Ref, options: Ref) -> Ref;
        fn CGImageSourceGetCount(source: Ref) -> usize;
        fn CGImageSourceCreateThumbnailAtIndex(source: Ref, index: usize, options: Ref) -> Ref;
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        static kCGColorSpaceSRGB: Ref;
        fn CGColorSpaceCreateWithName(name: Ref) -> Ref;
        fn CGBitmapContextCreate(data: *mut c_void, width: usize, height: usize, bits: usize, row: usize, space: Ref, info: u32) -> Ref;
        fn CGContextDrawImage(context: Ref, at: Rect, image: Ref);
        fn CGImageGetWidth(image: Ref) -> usize;
        fn CGImageGetHeight(image: Ref) -> usize;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFRelease(what: Ref);
    }

    /// Something a function of these gave to keep, let go at the end.
    struct Kept(Ref);
    impl Kept {
        fn of(what: Ref) -> Option<Kept> {
            (!what.is_null()).then(|| Kept(what))
        }
    }
    impl Drop for Kept {
        fn drop(&mut self) {
            // SAFETY: made by a function that says "Create", released once.
            unsafe { CFRelease(self.0) }
        }
    }

    /// The picture at `path` as macOS lays it over a desktop of that shape: all of the
    /// desktop covered, the picture's middle in its middle.
    pub fn read(path: &str, width: usize, height: usize) -> Option<Pixels> {
        // SAFETY: each call has the types its header declares; an NSURL and an
        // NSDictionary are what the C side calls CFURL and CFDictionary; the context
        // draws into `bytes`, which outlives it and has the size it is told.
        unsafe {
            let url: Retained<AnyObject> = msg_send![class!(NSURL), fileURLWithPath: &*NSString::from_str(path)];
            let source = Kept::of(CGImageSourceCreateWithURL(ptr::from_ref(&*url).cast(), ptr::null()))?;
            // (Several pictures in one file: which is on the desktop now goes by the hour.)
            if CGImageSourceGetCount(source.0) != 1 {
                return None;
            }
            let yes: Retained<AnyObject> = msg_send![class!(NSNumber), numberWithBool: Bool::YES];
            let most: Retained<AnyObject> = msg_send![class!(NSNumber), numberWithUnsignedInteger: 2 * width.max(height)];
            let options: Retained<AnyObject> = msg_send![class!(NSMutableDictionary), dictionary];
            for (key, value) in [(kCGImageSourceCreateThumbnailFromImageAlways, &yes), (kCGImageSourceCreateThumbnailWithTransform, &yes), (kCGImageSourceThumbnailMaxPixelSize, &most)] {
                let () = msg_send![&*options, setObject: &**value, forKey: key];
            }
            let image = Kept::of(CGImageSourceCreateThumbnailAtIndex(source.0, 0, ptr::from_ref(&*options).cast()))?;
            let (from_width, from_height) = (CGImageGetWidth(image.0) as f64, CGImageGetHeight(image.0) as f64);
            let scale = (width as f64 / from_width).max(height as f64 / from_height);
            let (drawn_width, drawn_height) = (from_width * scale, from_height * scale);
            let at = Rect { x: (width as f64 - drawn_width) / 2.0, y: (height as f64 - drawn_height) / 2.0, width: drawn_width, height: drawn_height };

            let space = Kept::of(CGColorSpaceCreateWithName(kCGColorSpaceSRGB))?;
            let mut bytes = vec![0u8; width * height * 4];
            // (`kCGImageAlphaNoneSkipLast`.)
            let context = Kept::of(CGBitmapContextCreate(bytes.as_mut_ptr().cast(), width, height, 8, width * 4, space.0, 5))?;
            CGContextDrawImage(context.0, at, image.0);
            drop(context);
            Some(Pixels { width, height, rgb: bytes.chunks_exact(4).map(|p| [p[0], p[1], p[2]].map(|c| f32::from(c) / 255.0)).collect() })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn flat(rgb: [f32; 3]) -> Pixels {
        Pixels { width: 40, height: 30, rgb: vec![rgb; 1200] }
    }
    const fn light(p: [f32; 3]) -> f32 {
        0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]
    }

    #[test]
    fn whatever_the_wallpaper_the_window_keeps_its_lightness_and_the_wallpaper_its_colour() {
        for (dark, low, high) in [(false, 0.8, 1.0), (true, 0.05, 0.25)] {
            for rgb in [[0.0; 3], [1.0; 3], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0], [1.0, 1.0, 0.0]] {
                let soft = softened(flat(rgb), dark);
                assert!(soft.rgb.iter().all(|p| (low..=high).contains(&light(*p))), "{rgb:?} {dark} {:?}", soft.rgb[0]);
            }
            let [r, g, b] = softened(flat([0.1, 0.3, 0.8]), dark).rgb[600];
            assert!(b > g && g > r, "blue stays blue");
        }
    }

    #[test]
    fn an_edge_is_softened_both_ways_and_nothing_moves() {
        let mut picture = Pixels { width: 64, height: 48, rgb: vec![[0.0; 3]; 64 * 48] };
        for y in 0..48 {
            for x in 32..64 {
                picture.rgb[y * 64 + x] = [1.0; 3];
            }
        }
        let soft = softened(picture, false);
        assert_eq!((soft.width, soft.height), (64, 48));
        let at = |x: usize| soft.rgb[20 * 64 + x][0];
        assert!(at(2) < at(30) && at(30) < at(34) && at(34) < at(61));
        assert!((at(31) + at(32) - at(0) - at(63)).abs() < 0.01, "the edge is where it was");
        assert!(at(34) - at(30) < 0.6 * (at(63) - at(0)), "and is no edge any more");
    }

    #[test]
    #[ignore = "to look at one: WALLPAPER=<picture> SIZE=2056x1329 OUT=<folder> cargo test a_look -- --ignored"]
    fn a_look() {
        let var = |name: &str| std::env::var(name).unwrap();
        let (size, folder) = (var("SIZE"), var("OUT"));
        let (width, height) = size.split_once('x').unwrap();
        for dark in [false, true] {
            let source = Source { path: var("WALLPAPER"), width: width.parse().unwrap(), height: height.parse().unwrap(), dark };
            let from = std::time::Instant::now();
            let made = still(&source).expect("a picture");
            println!("{:?}, {} KB", from.elapsed(), made.len() / 1024);
            std::fs::write(format!("{folder}/still-{}.bmp", if dark { "dark" } else { "light" }), made).unwrap();
        }
    }

    #[test]
    fn a_bmp_has_its_rows_from_the_bottom_and_blue_first() {
        let file = bmp(&Pixels { width: 1, height: 2, rgb: vec![[1.0, 0.0, 0.0], [0.0, 0.0, 1.0]] });
        assert_eq!(&file[..2], b"BM");
        assert_eq!(file.len(), 54 + 2 * 4);
        assert_eq!((file[54], file[56], file[58], file[60]), (255, 0, 0, 255));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_picture_covers_the_desktop_from_its_middle_and_what_is_no_picture_gives_none() {
        let dir = tempfile::tempdir().unwrap();
        let path = |name: &str| dir.path().join(name).to_str().unwrap().to_owned();
        // Twice as wide as the desktop it is laid on: red, green, green, blue.
        let quarter = |x: usize| [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]][x / 20];
        let wide = Pixels { width: 80, height: 40, rgb: (0..40 * 80).map(|i| quarter(i % 80)).collect() };
        std::fs::write(path("Шпалери.bmp"), bmp(&wide)).unwrap();
        let read = read(&path("Шпалери.bmp"), 40, 40).unwrap();
        assert_eq!((read.width, read.height), (40, 40));
        for x in [2, 20, 37] {
            assert!(read.rgb[20 * 40 + x][1] > 0.8, "only its middle half is seen: {:?}", read.rgb[20 * 40 + x]);
        }
        std::fs::write(path("no.png"), "text").unwrap();
        let source = |path: String| Source { path, width: 400, height: 300, dark: true };
        assert!(still(&source(path("Шпалери.bmp"))).is_some());
        for name in ["no.png", "gone.png"] {
            assert!(still(&source(path(name))).is_none(), "{name}");
        }
        assert!(still(&source("/System/Library/CoreServices/DefaultDesktop.heic".into())).is_none());
    }
}
