//! Maximizing a window as Termpaper does on macOS: by its frame alone. tao's `is_maximized`,
//! `maximize` and `unmaximize` all run its `is_zoomed`, which changes the borderless window's style
//! mask for a moment; that rebuilds the view's tracking areas, which ends WebKit's hover and any
//! slider drag (and, before `keeping_keyboard`, took the keyboard). The window state is saved every
//! two seconds, so hover died every two seconds. Here a window is maximized when its frame fills its
//! screen's visible frame (to a pixel or two); maximizing remembers the frame it had, to give back.
//!
//! The frame logic is plain and tested everywhere; `lib.rs` applies it with AppKit on macOS.

/// A rectangle in AppKit's screen coordinates (points; the origin is the bottom left).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// How far a maximized window's edges may be from the visible frame's (rounding, a scaled display).
const SLACK: f64 = 2.0;

/// Whether `frame` fills `visible` (its screen's visible frame): maximized.
pub fn fills(frame: Rect, visible: Rect) -> bool {
    (frame.x - visible.x).abs() <= SLACK
        && (frame.y - visible.y).abs() <= SLACK
        && (frame.x + frame.width - (visible.x + visible.width)).abs() <= SLACK
        && (frame.y + frame.height - (visible.y + visible.height)).abs() <= SLACK
}

/// The frame a window maximized with no frame remembered gets back: two thirds of the visible frame,
/// centered in it.
fn default_restore(visible: Rect) -> Rect {
    let (width, height) = (visible.width * 2.0 / 3.0, visible.height * 2.0 / 3.0);
    Rect {
        x: visible.x + (visible.width - width) / 2.0,
        y: visible.y + (visible.height - height) / 2.0,
        width,
        height,
    }
}

/// One window's maximized state: the frame it had before it was maximized.
#[derive(Debug, Default)]
pub struct Zoom {
    restore: Option<Rect>,
}

impl Zoom {
    /// The frame to give the window, now at `frame` on a screen whose visible frame is `visible`, to
    /// maximize it (`maximize`) or give it its size back; None when it is so already. Maximizing
    /// remembers `frame`, to give back.
    pub fn target(&mut self, maximize: bool, frame: Rect, visible: Rect) -> Option<Rect> {
        let maximized = fills(frame, visible);
        if maximize {
            if maximized {
                return None;
            }
            self.restore = Some(frame);
            return Some(visible);
        }
        if !maximized {
            return None;
        }
        // A remembered frame as big as the screen (the window was resized to fill it) gives nothing back.
        let back = self
            .restore
            .take()
            .filter(|r| !fills(*r, visible))
            .unwrap_or_else(|| default_restore(visible));
        Some(back)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: Rect = Rect {
        x: 0.0,
        y: 25.0,
        width: 1440.0,
        height: 850.0,
    };
    const SMALL: Rect = Rect {
        x: 100.0,
        y: 200.0,
        width: 900.0,
        height: 600.0,
    };

    #[test]
    fn a_window_filling_the_visible_frame_is_maximized_to_a_pixel_or_two() {
        assert!(fills(SCREEN, SCREEN));
        assert!(fills(
            Rect {
                x: 1.0,
                y: 24.0,
                width: 1439.5,
                height: 851.0
            },
            SCREEN
        ));
        assert!(!fills(SMALL, SCREEN));
        assert!(!fills(
            Rect {
                height: 800.0,
                ..SCREEN
            },
            SCREEN
        ));
    }

    #[test]
    fn maximizing_fills_the_screen_and_gives_the_frame_back() {
        let mut zoom = Zoom::default();
        assert_eq!(zoom.target(true, SMALL, SCREEN), Some(SCREEN));
        // Already maximized: nothing to do (the frame remembered stays the one before).
        assert_eq!(zoom.target(true, SCREEN, SCREEN), None);
        assert_eq!(zoom.target(false, SCREEN, SCREEN), Some(SMALL));
        // Not maximized: nothing to give back.
        assert_eq!(zoom.target(false, SMALL, SCREEN), None);
    }

    #[test]
    fn a_window_maximized_before_it_was_known_gets_a_frame_of_its_own_back() {
        // Restored maximized from a saved session, or resized by hand to fill the screen.
        let mut zoom = Zoom::default();
        let back = zoom.target(false, SCREEN, SCREEN).unwrap();
        assert!(!fills(back, SCREEN));
        assert_eq!((back.width, back.height), (960.0, 850.0 * 2.0 / 3.0));
        assert_eq!(back.x + back.width / 2.0, SCREEN.x + SCREEN.width / 2.0);
        let mut zoom = Zoom::default();
        zoom.target(true, SCREEN, SCREEN);
        assert!(!fills(zoom.target(false, SCREEN, SCREEN).unwrap(), SCREEN));
    }
}
