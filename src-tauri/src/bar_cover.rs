//! The dev harness's look at what covers the bar in macOS's full screen title bar window
//! (full_screen_bar.rs): `window.barCover` and `window.nativeFullScreen`.
//!
//! In macOS's full screen the page draws its bar in the window's web view, under the accessory of the title
//! bar, and the title bar is in a window of AppKit's own (the full screen toolbar window) above the window.
//! Whatever that window, or any other of the app's above the window, draws over the bar's place covers the
//! bar. `window.barCover` reports, with the bars down:
//!
//! - the bar's place on the screen (the catcher's, in points), and each window of the app above the window
//!   over it (class, frame, alpha, opaque, background alpha, level), with every view of theirs over it that
//!   draws (class, frame, alpha, its layer's background and contents, a visual effect view's material, state
//!   and blending), walked through;
//! - the proof: the screen captured there (CGWindowListCreateImage, which needs no screen recording permission
//!   for the app's own windows): the app's windows composited, the window alone and each window above it
//!   alone, each against the marker the page paints in its bar (`ui.barMarker`, MARKER): `pixelsMatch` when
//!   the composite is the marker, and a window above it whose own capture draws there covers the bar.
//!
//! `covered` and `coverers` sum it up. With `reveal`, the bars are taken for down first (an automatic run
//! cannot move the mouse to the screen's top): full screen's title bar and the accessory shown as macOS shows
//! them when the pointer is there (their `revealProgress` and `revealAmount`, AppKit's own and private, set
//! for the dev harness only; macOS's own menu bar does not come down). `window.nativeFullScreen` takes the
//! window into macOS's full screen or out of it: it takes the focus while it is in (macOS activates a window
//! going full screen) and gives it back to the app that had it once out.
//!
//! macOS only (elsewhere `{ "notHere": true }`), in the dev harness's build; the pixel sums are plain
//! functions, tested everywhere.
#![cfg_attr(
    not(all(target_os = "macos", feature = "dev-harness")),
    allow(dead_code)
)]

use crate::menu_bar::Rect;
use serde_json::{json, Value};

/// The marker color the page paints in its bar (sRGB): magenta, nothing else on the screen is.
pub const MARKER: [u8; 3] = [255, 0, 255];

/// The share of the bar's pixels that must be the marker for the composite to match.
pub const MATCH_SHARE: f64 = 0.95;

/// The share of a window's own pixels over the bar that may draw (alpha over a half) before it covers it.
pub const COVER_SHARE: f64 = 0.02;

/// Whether an sRGB pixel is the marker's, with room for color management (magenta comes back as
/// 255, 40-80, 250 through a display profile).
pub fn is_marker(px: [u8; 3]) -> bool {
    px[0] >= 190 && px[1] <= 120 && px[2] >= 190
}

/// What a capture shows over the bar: how many pixels are the marker, how many draw (alpha over a half), out
/// of how many, and their mean color (RGBA).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Seen {
    pub marker: usize,
    pub drawn: usize,
    pub total: usize,
    pub mean: [f64; 4],
}

impl Seen {
    pub fn marker_share(&self) -> f64 {
        if self.total == 0 {
            0.0
        } else {
            self.marker as f64 / self.total as f64
        }
    }

    pub fn drawn_share(&self) -> f64 {
        if self.total == 0 {
            0.0
        } else {
            self.drawn as f64 / self.total as f64
        }
    }

    pub fn to_json(self) -> Value {
        let round = |v: f64| (v * 1000.0).round() / 1000.0;
        json!({
            "markerShare": round(self.marker_share()),
            "drawnShare": round(self.drawn_share()),
            "pixels": self.total,
            "mean": self.mean.map(|c| c.round()),
        })
    }
}

/// `rgba` (`width` by `height`, 4 bytes a pixel, alpha premultiplied) read inside a margin of `inset` pixels
/// (the bar's edges are antialiased).
pub fn seen(rgba: &[u8], width: usize, height: usize, inset: usize) -> Seen {
    let mut s = Seen::default();
    if rgba.len() < width * height * 4 {
        return s;
    }
    let (x0, x1) = (inset.min(width), width.saturating_sub(inset));
    let (y0, y1) = (inset.min(height), height.saturating_sub(inset));
    let mut sum = [0.0f64; 4];
    for y in y0..y1 {
        for x in x0..x1 {
            let i = (y * width + x) * 4;
            let px = [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]];
            s.total += 1;
            if px[3] > 127 {
                s.drawn += 1;
            }
            if px[3] > 200 && is_marker([px[0], px[1], px[2]]) {
                s.marker += 1;
            }
            for (acc, c) in sum.iter_mut().zip(px) {
                *acc += f64::from(c);
            }
        }
    }
    if s.total > 0 {
        s.mean = sum.map(|v| v / s.total as f64);
    }
    s
}

/// Whether two rects overlap (any area).
pub fn overlaps(a: &Rect, b: &Rect) -> bool {
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

/// A rect in AppKit's screen coordinates (y up from the main display's bottom, which is `main_height` high)
/// in the window server's (y down from its top).
pub fn to_global(r: &Rect, main_height: f64) -> Rect {
    Rect {
        x: r.x,
        y: main_height - (r.y + r.height),
        width: r.width,
        height: r.height,
    }
}

/// `window.barCover` for `window` (macOS; elsewhere not here).
#[cfg(feature = "dev-harness")]
pub fn bar_cover(window: &tauri::WebviewWindow, params: &Value) -> Value {
    #[cfg(target_os = "macos")]
    return mac::bar_cover(window, params);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, params);
        json!({ "notHere": true })
    }
}

/// `window.nativeFullScreen` for `window` (macOS; elsewhere not here).
#[cfg(feature = "dev-harness")]
pub fn native_full_screen(window: &tauri::WebviewWindow, params: &Value) -> Value {
    #[cfg(target_os = "macos")]
    return mac::native_full_screen(window, params);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, params);
        json!({ "notHere": true })
    }
}

#[cfg(all(target_os = "macos", feature = "dev-harness"))]
mod mac {
    use super::{overlaps, seen, to_global, Rect, Seen, COVER_SHARE, MARKER, MATCH_SHARE};
    use crate::full_screen_bar::mac::CGColor;
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send, sel};
    use objc2_foundation::{NSRect, NSString};
    use serde_json::{json, Value};
    use std::ffi::{c_char, c_void};
    use std::sync::atomic::{AtomicI32, AtomicIsize, Ordering};
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    type CFTypeRef = *const c_void;
    const ON_SCREEN_ONLY: u32 = 1 << 0;
    const ON_SCREEN_BELOW_WINDOW: u32 = 1 << 2;
    const INCLUDING_WINDOW: u32 = 1 << 3;
    /// kCGWindowImageBoundsIgnoreFraming | kCGWindowImageNominalResolution: a pixel a point, no shadow.
    const IMAGE_OPTIONS: u32 = (1 << 0) | (1 << 4);
    /// kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big: RGBA bytes.
    const RGBA: u32 = 1 | (4 << 12);
    /// RTLD_DEFAULT.
    const DEFAULT_HANDLE: isize = -2;
    /// NSWindowStyleMaskFullScreen.
    const FULL_SCREEN: usize = 1 << 14;

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGWindowListCopyWindowInfo(option: u32, relative_to: u32) -> CFTypeRef;
        fn CGPreflightScreenCaptureAccess() -> bool;
        fn CGImageGetWidth(image: CFTypeRef) -> usize;
        fn CGImageGetHeight(image: CFTypeRef) -> usize;
        fn CGImageRelease(image: CFTypeRef);
        fn CGColorSpaceCreateWithName(name: CFTypeRef) -> CFTypeRef;
        fn CGColorSpaceRelease(space: CFTypeRef);
        fn CGBitmapContextCreate(
            data: *mut c_void,
            width: usize,
            height: usize,
            bits_per_component: usize,
            bytes_per_row: usize,
            space: CFTypeRef,
            info: u32,
        ) -> *mut c_void;
        fn CGContextDrawImage(context: *mut c_void, rect: NSRect, image: CFTypeRef);
        fn CGContextRelease(context: *mut c_void);
        fn CGColorGetAlpha(color: *const CGColor) -> f64;
        static kCGColorSpaceSRGB: CFTypeRef;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(cf: CFTypeRef);
    }
    extern "C" {
        fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
    }

    /// CGWindowListCreateImage: deprecated, its declaration gone from the macOS 15 SDK's headers, so looked
    /// up at run time (it is still there; it needs no screen recording permission for the app's own windows).
    type CreateImage = unsafe extern "C" fn(NSRect, u32, u32, u32) -> CFTypeRef;

    fn create_image() -> Option<CreateImage> {
        // SAFETY: dlsym with RTLD_DEFAULT and a NUL-terminated name; a non-null result is
        // CGWindowListCreateImage, whose C signature `CreateImage` matches.
        let symbol = unsafe {
            dlsym(
                DEFAULT_HANDLE as *mut c_void,
                c"CGWindowListCreateImage".as_ptr(),
            )
        };
        (!symbol.is_null())
            .then(|| unsafe { std::mem::transmute::<*mut c_void, CreateImage>(symbol) })
    }

    /// `f` on the main thread, its answer within `wait`.
    fn on_main<T: Send + 'static>(
        window: &tauri::WebviewWindow,
        wait: Duration,
        f: impl FnOnce() -> T + Send + 'static,
    ) -> Option<T> {
        let (tx, rx) = mpsc::channel();
        window
            .run_on_main_thread(move || {
                let _ = tx.send(f());
            })
            .ok()?;
        rx.recv_timeout(wait).ok()
    }

    fn rect(r: NSRect) -> Rect {
        Rect {
            x: r.origin.x,
            y: r.origin.y,
            width: r.size.width,
            height: r.size.height,
        }
    }

    // SAFETY (the unsafe fns and blocks below): Objective-C messages to live AppKit objects, sent
    // on the main thread (on_main), with selectors and argument and return types as AppKit
    // declares them; CoreGraphics objects created here are released here.
    unsafe fn class_name(object: &AnyObject) -> String {
        object.class().name().to_string_lossy().into_owned()
    }

    /// `view`'s bounds on the screen (AppKit's coordinates).
    unsafe fn screen_frame(view: &AnyObject, window: &AnyObject) -> Rect {
        let bounds: NSRect = msg_send![view, bounds];
        let none: Option<&AnyObject> = None;
        let in_window: NSRect = msg_send![view, convertRect: bounds, toView: none];
        rect(msg_send![window, convertRectToScreen: in_window])
    }

    /// The visible part of `view` on the screen (AppKit's coordinates).
    unsafe fn visible_frame(view: &AnyObject, window: &AnyObject) -> Rect {
        let visible: NSRect = msg_send![view, visibleRect];
        let none: Option<&AnyObject> = None;
        let in_window: NSRect = msg_send![view, convertRect: visible, toView: none];
        rect(msg_send![window, convertRectToScreen: in_window])
    }

    /// The root of `window`'s views (its content view's superview: the frame view, title bar and all).
    unsafe fn root(window: &AnyObject) -> Option<Retained<AnyObject>> {
        let content: Option<Retained<AnyObject>> = msg_send![window, contentView];
        let content = content?;
        let superview: Option<Retained<AnyObject>> = msg_send![&*content, superview];
        Some(superview.unwrap_or(content))
    }

    /// The first view under `view` whose class is `name`.
    unsafe fn find(view: &AnyObject, name: &str) -> Option<Retained<AnyObject>> {
        if class_name(view) == name {
            return Retained::retain(view as *const AnyObject as *mut AnyObject);
        }
        let subviews: Retained<AnyObject> = msg_send![view, subviews];
        let count: usize = msg_send![&*subviews, count];
        (0..count).find_map(|i| {
            let sub: *mut AnyObject = msg_send![&*subviews, objectAtIndex: i];
            sub.as_ref().and_then(|s| find(s, name))
        })
    }

    /// Class name fragments of views that draw a material, a blur or a backdrop of their own.
    const DRAWING_NAMES: [&str; 9] = [
        "Backdrop",
        "Portal",
        "Effect",
        "Glass",
        "Material",
        "Background",
        "Pocket",
        "Blur",
        "Decoration",
    ];

    /// Every visible view under `view` (in `window`) over `bar` that draws, as JSON, into `out`; the catcher's
    /// own views left out.
    unsafe fn walk(
        view: &AnyObject,
        window: &AnyObject,
        catcher: &AnyObject,
        bar: &Rect,
        depth: usize,
        out: &mut Vec<Value>,
    ) {
        if depth > 40 || std::ptr::eq(view, catcher) {
            return;
        }
        let hidden: bool = msg_send![view, isHidden];
        let alpha: f64 = msg_send![view, alphaValue];
        if hidden || alpha <= 0.0 {
            return;
        }
        let frame = screen_frame(view, window);
        if overlaps(&frame, bar) {
            let name = class_name(view);
            let opaque: bool = msg_send![view, isOpaque];
            let wants_layer: bool = msg_send![view, wantsLayer];
            let layer: Option<Retained<AnyObject>> = msg_send![view, layer];
            let (background, contents, layer_opacity) = match &layer {
                Some(layer) => {
                    let color: *const CGColor = msg_send![&**layer, backgroundColor];
                    let contents: *mut AnyObject = msg_send![&**layer, contents];
                    let opacity: f32 = msg_send![&**layer, opacity];
                    let alpha = (!color.is_null()).then(|| CGColorGetAlpha(color));
                    (alpha, !contents.is_null(), opacity)
                }
                None => (None, false, 1.0),
            };
            let effect: bool = msg_send![view, isKindOfClass: class!(NSVisualEffectView)];
            let named = DRAWING_NAMES.iter().any(|n| name.contains(n));
            let draws = layer_opacity > 0.0
                && (opaque || background.is_some_and(|a| a > 0.0) || contents || effect || named);
            if draws {
                let mut entry = json!({
                    "class": name,
                    "frame": frame,
                    "alpha": alpha,
                    "opaque": opaque,
                    "wantsLayer": wants_layer,
                    "layerBackgroundAlpha": background,
                    "layerContents": contents,
                    "layerOpacity": layer_opacity,
                });
                if effect {
                    let material: isize = msg_send![view, material];
                    let state: isize = msg_send![view, state];
                    let blending: isize = msg_send![view, blendingMode];
                    entry["effect"] =
                        json!({ "material": material, "state": state, "blendingMode": blending });
                }
                out.push(entry);
            }
        }
        let subviews: Retained<AnyObject> = msg_send![view, subviews];
        let count: usize = msg_send![&*subviews, count];
        for i in 0..count {
            let sub: *mut AnyObject = msg_send![&*subviews, objectAtIndex: i];
            if let Some(sub) = sub.as_ref() {
                walk(sub, window, catcher, bar, depth + 1, out);
            }
        }
    }

    /// One of the window server's windows: its number, owner, layer, alpha and bounds (global points).
    struct Listed {
        number: u32,
        pid: i64,
        layer: i64,
        alpha: f64,
        bounds: Rect,
    }

    unsafe fn value(dict: *mut AnyObject, key: &str) -> *mut AnyObject {
        if dict.is_null() {
            return std::ptr::null_mut();
        }
        let key = NSString::from_str(key);
        msg_send![dict, objectForKey: &*key]
    }

    unsafe fn number(n: *mut AnyObject) -> f64 {
        if n.is_null() {
            return 0.0;
        }
        msg_send![n, doubleValue]
    }

    /// The windows on the screen, front to back.
    fn on_screen() -> Vec<Listed> {
        objc2::rc::autoreleasepool(|_| unsafe {
            let array = CGWindowListCopyWindowInfo(ON_SCREEN_ONLY, 0);
            if array.is_null() {
                return Vec::new();
            }
            let a = array as *mut AnyObject;
            let count: usize = msg_send![a, count];
            let out = (0..count)
                .map(|i| {
                    let d: *mut AnyObject = msg_send![a, objectAtIndex: i];
                    let bounds = value(d, "kCGWindowBounds");
                    let alpha = value(d, "kCGWindowAlpha");
                    Listed {
                        number: number(value(d, "kCGWindowNumber")) as u32,
                        pid: number(value(d, "kCGWindowOwnerPID")) as i64,
                        layer: number(value(d, "kCGWindowLayer")) as i64,
                        alpha: if alpha.is_null() { 1.0 } else { number(alpha) },
                        bounds: Rect {
                            x: number(value(bounds, "X")),
                            y: number(value(bounds, "Y")),
                            width: number(value(bounds, "Width")),
                            height: number(value(bounds, "Height")),
                        },
                    }
                })
                .collect();
            CFRelease(array);
            out
        })
    }

    /// A capture of the screen's `global` rect (points): `option` and `number` as CGWindowListCreateImage
    /// takes them; its pixels as sRGB RGBA, with its size.
    unsafe fn capture(
        create: CreateImage,
        global: &Rect,
        option: u32,
        number: u32,
    ) -> Option<(usize, usize, Vec<u8>)> {
        let r = NSRect::new(
            objc2_foundation::NSPoint::new(global.x, global.y),
            objc2_foundation::NSSize::new(global.width, global.height),
        );
        let image = create(r, option, number, IMAGE_OPTIONS);
        if image.is_null() {
            return None;
        }
        let (width, height) = (CGImageGetWidth(image), CGImageGetHeight(image));
        if width == 0 || height == 0 {
            CGImageRelease(image);
            return None;
        }
        let mut pixels = vec![0u8; width * height * 4];
        let space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        let context = CGBitmapContextCreate(
            pixels.as_mut_ptr().cast(),
            width,
            height,
            8,
            width * 4,
            space,
            RGBA,
        );
        if !context.is_null() {
            let all = NSRect::new(
                objc2_foundation::NSPoint::new(0.0, 0.0),
                objc2_foundation::NSSize::new(width as f64, height as f64),
            );
            CGContextDrawImage(context, all, image);
            CGContextRelease(context);
        }
        if !space.is_null() {
            CGColorSpaceRelease(space);
        }
        CGImageRelease(image);
        (!context.is_null()).then_some((width, height, pixels))
    }

    /// `rgba` (straight from a bitmap context, premultiplied) as a PNG.
    fn png(width: usize, height: usize, rgba: &[u8]) -> Option<Vec<u8>> {
        let mut out = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut out, width as u32, height as u32);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder.write_header().ok()?;
            writer.write_image_data(rgba).ok()?;
        }
        Some(out)
    }

    /// Takes full screen's title bar and the accessory for shown (`on`) or not, as macOS does with the pointer
    /// at the screen's top (main thread): what was found to set.
    unsafe fn reveal(catcher: &AnyObject, controller: &AnyObject, on: bool) -> Value {
        let amount = if on { 1.0f64 } else { 0.0 };
        let tw: Option<Retained<AnyObject>> = msg_send![catcher, window];
        let Some(tw) = tw else {
            return json!({ "revealed": false, "why": "the catcher is in no window" });
        };
        let content = root(&tw).and_then(|r| find(&r, "NSToolbarFullScreenContentView"));
        let progress = content.as_ref().is_some_and(|cv| {
            let can: bool = msg_send![&**cv, respondsToSelector: sel!(setRevealProgress:)];
            if can {
                let _: () = msg_send![&**cv, setRevealProgress: amount];
            }
            can
        });
        let can: bool = msg_send![controller, respondsToSelector: sel!(setRevealAmount:)];
        if can {
            let _: () = msg_send![controller, setRevealAmount: amount];
        }
        if let Some(cv) = &content {
            let _: () = msg_send![&**cv, setNeedsLayout: true];
            let _: () = msg_send![&**cv, layoutSubtreeIfNeeded];
        }
        let _: () = msg_send![&*tw, layoutIfNeeded];
        json!({
            "revealed": on && progress && can,
            "toolbarWindow": class_name(&tw),
            "revealProgress": progress,
            "revealAmount": can,
        })
    }

    /// What covers the bar now (main thread).
    unsafe fn measure(
        catcher: &AnyObject,
        ns_window: &AnyObject,
        marker_inset: usize,
    ) -> (Value, Option<Vec<u8>>) {
        let tw: Option<Retained<AnyObject>> = msg_send![catcher, window];
        let Some(tw) = tw else {
            return (
                json!({ "down": false, "why": "the catcher is in no window" }),
                None,
            );
        };
        let whole = screen_frame(catcher, &tw);
        let bar = visible_frame(catcher, &tw);
        let down = bar.width > 0.5 && bar.height > 0.5;
        let screens: Retained<AnyObject> = msg_send![class!(NSScreen), screens];
        let first: Option<Retained<AnyObject>> = msg_send![&*screens, firstObject];
        let main_height = first.map_or(0.0, |s| {
            let f: NSRect = msg_send![&*s, frame];
            f.size.height
        });
        let global = to_global(&bar, main_height);
        let mask: usize = msg_send![ns_window, styleMask];
        let mut answer = json!({
            "attached": true,
            "down": down,
            "fullScreen": mask & FULL_SCREEN != 0,
            "fullSizeContentView": mask & crate::full_screen_bar::mac::FULL_SIZE_CONTENT_VIEW != 0,
            "bar": bar,
            "barGlobal": global,
            "marker": MARKER,
            "catcher": whole,
        });
        if !down {
            answer["covered"] = Value::Null;
            answer["pixelsMatch"] = Value::Null;
            answer["why"] = json!("the bars are up: the accessory does not show");
            return (answer, None);
        }
        let own_number: isize = msg_send![ns_window, windowNumber];
        let pid = i64::from(std::process::id());
        let listed: Vec<Listed> = on_screen().into_iter().filter(|w| w.pid == pid).collect();
        let at = listed
            .iter()
            .position(|w| i64::from(w.number) == own_number as i64);
        let mut coverers: Vec<String> = Vec::new();
        let mut windows = Vec::new();
        let mut views = Vec::new();
        let mut above_numbers = Vec::new();
        for w in listed.iter().take(at.unwrap_or(listed.len())) {
            if !overlaps(&w.bounds, &global) {
                continue;
            }
            above_numbers.push(w.number);
            let app: Retained<AnyObject> = msg_send![class!(NSApplication), sharedApplication];
            let ns: Option<Retained<AnyObject>> =
                msg_send![&*app, windowWithWindowNumber: w.number as isize];
            let mut entry = json!({
                "number": w.number,
                "windowServerLayer": w.layer,
                "windowServerAlpha": w.alpha,
                "bounds": w.bounds,
            });
            if let Some(ns) = &ns {
                let frame: NSRect = msg_send![&**ns, frame];
                let alpha: f64 = msg_send![&**ns, alphaValue];
                let opaque: bool = msg_send![&**ns, isOpaque];
                let level: isize = msg_send![&**ns, level];
                let background: Option<Retained<AnyObject>> = msg_send![&**ns, backgroundColor];
                let background_alpha = background.map(|c| {
                    let a: f64 = msg_send![&*c, alphaComponent];
                    a
                });
                entry["class"] = json!(class_name(ns));
                entry["frame"] = json!(rect(frame));
                entry["alpha"] = json!(alpha);
                entry["opaque"] = json!(opaque);
                entry["level"] = json!(level);
                entry["backgroundAlpha"] = json!(background_alpha);
                if opaque && alpha > 0.0 {
                    coverers.push(format!("window {} #{} is opaque", class_name(ns), w.number));
                }
                if let Some(r) = root(ns) {
                    let mut found = Vec::new();
                    walk(&r, ns, catcher, &bar, 0, &mut found);
                    for v in &found {
                        coverers.push(format!(
                            "view {} in {} draws over the bar",
                            v["class"].as_str().unwrap_or("?"),
                            class_name(ns)
                        ));
                        let mut v = v.clone();
                        v["window"] = json!(w.number);
                        views.push(v);
                    }
                }
            } else {
                entry["class"] = Value::Null;
            }
            windows.push(entry);
        }
        answer["windowsAbove"] = Value::Array(windows);
        answer["views"] = Value::Array(views);
        // The proof: the pixels.
        let permission = CGPreflightScreenCaptureAccess();
        let mut capture_json = json!({
            "method": "CGWindowListCreateImage",
            "screenRecordingPermission": permission,
        });
        let mut png_bytes = None;
        match create_image() {
            None => {
                capture_json["error"] = json!("CGWindowListCreateImage is not in this macOS");
                answer["pixelsMatch"] = Value::Null;
            }
            Some(create) => {
                let front = above_numbers.first().copied().unwrap_or(own_number as u32);
                match capture(
                    create,
                    &global,
                    ON_SCREEN_BELOW_WINDOW | INCLUDING_WINDOW,
                    front,
                ) {
                    None => {
                        capture_json["error"] = json!(format!(
                            "CGWindowListCreateImage gave nothing (screen recording permission: {permission})"
                        ));
                        answer["pixelsMatch"] = Value::Null;
                    }
                    Some((width, height, rgba)) => {
                        let s = seen(&rgba, width, height, marker_inset);
                        capture_json["composite"] = s.to_json();
                        capture_json["size"] = json!([width, height]);
                        answer["markerShare"] = json!(s.marker_share());
                        answer["pixelsMatch"] = json!(s.marker_share() >= MATCH_SHARE);
                        png_bytes = png(width, height, &rgba);
                        if let Some((w, h, own)) =
                            capture(create, &global, INCLUDING_WINDOW, own_number as u32)
                        {
                            let own = seen(&own, w, h, marker_inset);
                            capture_json["window"] = own.to_json();
                            if own.marker_share() < MATCH_SHARE {
                                capture_json["pageDrewMarker"] = json!(false);
                            }
                        }
                        let mut each = Vec::new();
                        for n in &above_numbers {
                            if let Some((w, h, px)) = capture(create, &global, INCLUDING_WINDOW, *n)
                            {
                                let alone: Seen = seen(&px, w, h, marker_inset);
                                let mut e = alone.to_json();
                                e["number"] = json!(n);
                                each.push(e);
                                if alone.drawn_share() > COVER_SHARE {
                                    let class = answer["windowsAbove"]
                                        .as_array()
                                        .and_then(|ws| ws.iter().find(|w| w["number"] == json!(n)))
                                        .and_then(|w| w["class"].as_str())
                                        .unwrap_or("?")
                                        .to_string();
                                    coverers.push(format!(
                                        "window {class} #{n} draws over {:.0}% of the bar in its own capture (mean RGBA {:?})",
                                        alone.drawn_share() * 100.0,
                                        alone.mean.map(|c| c.round())
                                    ));
                                }
                            }
                        }
                        capture_json["windowsAbove"] = Value::Array(each);
                    }
                }
            }
        }
        answer["capture"] = capture_json;
        answer["covered"] = json!(!coverers.is_empty());
        answer["coverers"] = json!(coverers);
        (answer, png_bytes)
    }

    pub fn bar_cover(window: &tauri::WebviewWindow, params: &Value) -> Value {
        use base64::Engine;
        let label = window.label().to_string();
        let reveal_asked = params["reveal"].as_bool();
        let measure_asked = params["measure"].as_bool() != Some(false);
        let inset = params["inset"].as_u64().unwrap_or(2) as usize;
        let attached = crate::full_screen_bar::attached(&label);
        let answer = on_main(window, Duration::from_secs(5), move || {
            let Some((catcher, ns_window, _web_view, controller)) =
                crate::full_screen_bar::mac::parts(&label)
            else {
                return (
                    json!({ "attached": false, "covered": null, "pixelsMatch": null, "why": "the bar is not in full screen's title bar" }),
                    None,
                );
            };
            let mut out = json!({});
            if let Some(on) = reveal_asked {
                out["reveal"] = unsafe { reveal(&catcher, &controller, on) };
            }
            if !measure_asked {
                return (out, None);
            }
            let (measured, png) = unsafe { measure(&catcher, &ns_window, inset) };
            if let (Some(o), Value::Object(m)) = (out.as_object_mut(), measured) {
                o.extend(m);
            }
            (out, png)
        });
        let Some((mut answer, png)) = answer else {
            return json!({ "attached": attached, "error": "the main thread did not answer" });
        };
        if let Some(png) = png {
            answer["png"] = json!(base64::engine::general_purpose::STANDARD.encode(png));
        }
        answer
    }

    /// The app that had the focus before `native_full_screen` took the window into full screen (its pid).
    static FOCUSED_BEFORE: AtomicI32 = AtomicI32::new(0);
    /// The app's activation policy before `native_full_screen` made it a regular app (-1: not changed).
    static POLICY_BEFORE: AtomicIsize = AtomicIsize::new(-1);
    /// NSApplicationActivationPolicyRegular.
    const REGULAR: isize = 0;

    /// The app's activation policy set to `policy` (main thread).
    unsafe fn set_policy(policy: isize) {
        let app: Retained<AnyObject> = msg_send![class!(NSApplication), sharedApplication];
        let _: bool = msg_send![&*app, setActivationPolicy: policy];
    }

    pub fn native_full_screen(window: &tauri::WebviewWindow, params: &Value) -> Value {
        let on = params["on"].as_bool() != Some(false);
        let wait = Duration::from_millis(params["timeoutMs"].as_u64().unwrap_or(10_000));
        let w = window.clone();
        let started = on_main(window, Duration::from_secs(5), move || unsafe {
            let Ok(ns) = w.ns_window() else {
                return Err("no NSWindow".to_string());
            };
            let ns = ns as *mut AnyObject;
            let mask: usize = msg_send![ns, styleMask];
            let now = mask & FULL_SCREEN != 0;
            if now == on {
                return Ok(false);
            }
            if on {
                let workspace: Retained<AnyObject> =
                    msg_send![class!(NSWorkspace), sharedWorkspace];
                let front: Option<Retained<AnyObject>> =
                    msg_send![&*workspace, frontmostApplication];
                let pid = front.map_or(0, |a| {
                    let pid: i32 = msg_send![&*a, processIdentifier];
                    pid
                });
                if pid != std::process::id() as i32 {
                    FOCUSED_BEFORE.store(pid, Ordering::SeqCst);
                }
                // A dev harness run that takes no focus is an accessory app (lib.rs), and an accessory app's
                // window does not go full screen: a regular app meanwhile (its icon in the Dock).
                let app: Retained<AnyObject> = msg_send![class!(NSApplication), sharedApplication];
                let policy: isize = msg_send![&*app, activationPolicy];
                if policy != REGULAR {
                    POLICY_BEFORE.store(policy, Ordering::SeqCst);
                    set_policy(REGULAR);
                }
            }
            let none: Option<&AnyObject> = None;
            let _: () = msg_send![ns, toggleFullScreen: none];
            Ok(true)
        });
        let toggled = match started {
            Some(Ok(t)) => t,
            Some(Err(e)) => return json!({ "error": e }),
            None => return json!({ "error": "the main thread did not answer" }),
        };
        let until = Instant::now() + wait;
        let full = || {
            let w = window.clone();
            on_main(window, Duration::from_secs(2), move || unsafe {
                w.ns_window().ok().is_some_and(|ns| {
                    let mask: usize = msg_send![ns as *mut AnyObject, styleMask];
                    mask & FULL_SCREEN != 0
                })
            })
            .unwrap_or(false)
        };
        while full() != on && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(100));
        }
        // The animation's end (the style changes as it starts).
        if toggled {
            std::thread::sleep(Duration::from_millis(1500));
        }
        let now = full();
        let mut gave_back = Value::Null;
        // Out of full screen (or never in): the app's activation policy as it was.
        if !now {
            let policy = POLICY_BEFORE.swap(-1, Ordering::SeqCst);
            if policy >= 0 {
                on_main(window, Duration::from_secs(2), move || unsafe {
                    set_policy(policy)
                });
            }
        }
        if !on && toggled {
            let pid = FOCUSED_BEFORE.swap(0, Ordering::SeqCst);
            if pid > 0 {
                gave_back = on_main(window, Duration::from_secs(2), move || unsafe {
                    let app: Option<Retained<AnyObject>> = msg_send![
                        class!(NSRunningApplication),
                        runningApplicationWithProcessIdentifier: pid
                    ];
                    app.is_some_and(|a| {
                        let ok: bool = msg_send![&*a, activateWithOptions: 0usize];
                        ok
                    })
                })
                .map_or(Value::Null, Value::Bool);
            }
        }
        let attached = crate::full_screen_bar::attached(window.label());
        // Whether the window's content view is full size (the accessory makes it so; put back at the detach).
        let w = window.clone();
        let full_size = on_main(window, Duration::from_secs(2), move || unsafe {
            w.ns_window().ok().map(|ns| {
                let mask: usize = msg_send![ns as *mut AnyObject, styleMask];
                mask & crate::full_screen_bar::mac::FULL_SIZE_CONTENT_VIEW != 0
            })
        })
        .flatten();
        json!({ "on": now, "toggled": toggled, "attached": attached, "focusGivenBack": gave_back, "fullSizeContentView": full_size })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn image(width: usize, height: usize, px: [u8; 4]) -> Vec<u8> {
        std::iter::repeat_n(px, width * height).flatten().collect()
    }

    #[test]
    fn marker_is_magenta_through_a_display_profile() {
        assert!(is_marker(MARKER));
        assert!(is_marker([255, 72, 252]));
        assert!(!is_marker([28, 28, 28]));
        assert!(!is_marker([255, 255, 255]));
        assert!(!is_marker([0, 252, 46]));
    }

    #[test]
    fn a_marker_bar_matches_and_a_gray_band_does_not() {
        let bar = image(40, 10, [255, 30, 250, 255]);
        let s = seen(&bar, 40, 10, 2);
        assert_eq!(s.total, 36 * 6);
        assert_eq!(s.marker_share(), 1.0);
        assert_eq!(s.drawn_share(), 1.0);
        let gray = image(40, 10, [28, 28, 28, 255]);
        let g = seen(&gray, 40, 10, 2);
        assert_eq!(g.marker_share(), 0.0);
        assert_eq!(g.drawn_share(), 1.0);
        assert_eq!(g.mean, [28.0, 28.0, 28.0, 255.0]);
        // A clear window's own capture draws nothing.
        let clear = image(40, 10, [0, 0, 0, 0]);
        assert_eq!(seen(&clear, 40, 10, 0).drawn_share(), 0.0);
    }

    #[test]
    fn half_covered() {
        let mut px = image(10, 4, [255, 0, 255, 255]);
        for p in px.chunks_mut(4).take(20) {
            p.copy_from_slice(&[30, 30, 30, 255]);
        }
        let s = seen(&px, 10, 4, 0);
        assert_eq!(s.marker_share(), 0.5);
        assert!(s.marker_share() < MATCH_SHARE);
    }

    #[test]
    fn short_buffers_are_not_read() {
        assert_eq!(seen(&[0; 8], 4, 4, 0).total, 0);
        assert_eq!(Seen::default().marker_share(), 0.0);
    }

    #[test]
    fn rects_overlap_and_convert() {
        let a = Rect {
            x: 0.0,
            y: 0.0,
            width: 10.0,
            height: 10.0,
        };
        let b = Rect {
            x: 9.0,
            y: 9.0,
            width: 5.0,
            height: 5.0,
        };
        let c = Rect {
            x: 10.0,
            y: 0.0,
            width: 5.0,
            height: 5.0,
        };
        assert!(overlaps(&a, &b));
        assert!(!overlaps(&a, &c));
        // The accessory 36 pt high under a 32 pt title bar, at the top of a 2160 pt display.
        let acc = Rect {
            x: 0.0,
            y: 2092.0,
            width: 3840.0,
            height: 36.0,
        };
        assert_eq!(
            to_global(&acc, 2160.0),
            Rect {
                x: 0.0,
                y: 32.0,
                width: 3840.0,
                height: 36.0
            }
        );
    }
}
