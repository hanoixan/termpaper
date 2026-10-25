//! Where a `-w`/`-W` window opens: the size of the window it was asked from (the caller's
//! Termpaper window, else the frontmost window where the OS tells: Windows' foreground window,
//! macOS's frontmost on-screen window, X11's active one), a cascade step down and right of it, kept
//! on the screen it is on.

/// A rectangle: physical pixels, or logical ones (`Source::Logical`, the result of `place`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Rect {
    fn scaled(self, by: f64) -> Rect {
        Rect {
            x: self.x * by,
            y: self.y * by,
            width: self.width * by,
            height: self.height * by,
        }
    }

    fn center(&self) -> (f64, f64) {
        (self.x + self.width / 2.0, self.y + self.height / 2.0)
    }

    fn contains(&self, (x, y): (f64, f64)) -> bool {
        x >= self.x && x < self.x + self.width && y >= self.y && y < self.y + self.height
    }

    fn distance_to(&self, (x, y): (f64, f64)) -> f64 {
        let dx = (self.x - x).max(x - (self.x + self.width)).max(0.0);
        let dy = (self.y - y).max(y - (self.y + self.height)).max(0.0);
        dx.hypot(dy)
    }
}

/// A screen: its work area in physical pixels, and its scale factor.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Screen {
    pub area: Rect,
    pub scale: f64,
}

/// The window the new one copies.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Source {
    /// In physical pixels (Windows, a Termpaper window).
    Physical(Rect),
    /// In logical pixels (macOS points, GDK's).
    Logical(Rect),
}

/// How far down and right of the window it copies a new one opens (logical pixels), as a new
/// window from Termpaper's own menu does.
pub const CASCADE: f64 = 32.0;

/// The smallest window `place` makes (logical pixels).
pub const MIN_SIZE: (f64, f64) = (320.0, 200.0);

/// The new window's place, logical: `source`'s size, a cascade step on, kept inside the work area
/// of the screen it is (mostly) on. Without screens to go by, `source` itself, a step on.
pub fn place(source: Source, screens: &[Screen]) -> Rect {
    // Each screen in the source's units.
    let in_units = |s: &Screen| match source {
        Source::Physical(_) => s.area,
        Source::Logical(_) => s.area.scaled(1.0 / s.scale),
    };
    let rect = match source {
        Source::Physical(r) | Source::Logical(r) => r,
    };
    let center = rect.center();
    let screen = screens
        .iter()
        .find(|s| in_units(s).contains(center))
        .or_else(|| {
            screens.iter().min_by(|a, b| {
                in_units(a)
                    .distance_to(center)
                    .total_cmp(&in_units(b).distance_to(center))
            })
        });
    let Some(screen) = screen else {
        return Rect {
            x: rect.x + CASCADE,
            y: rect.y + CASCADE,
            width: rect.width.max(MIN_SIZE.0),
            height: rect.height.max(MIN_SIZE.1),
        };
    };
    let area = screen.area.scaled(1.0 / screen.scale);
    let rect = match source {
        Source::Physical(r) => r.scaled(1.0 / screen.scale),
        Source::Logical(r) => r,
    };
    let width = rect.width.max(MIN_SIZE.0).min(area.width);
    let height = rect.height.max(MIN_SIZE.1).min(area.height);
    let x = (rect.x + CASCADE)
        .min(area.x + area.width - width)
        .max(area.x);
    let y = (rect.y + CASCADE)
        .min(area.y + area.height - height)
        .max(area.y);
    Rect {
        x,
        y,
        width,
        height,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(x: f64, y: f64, width: f64, height: f64) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    const FHD: Screen = Screen {
        area: Rect {
            x: 0.0,
            y: 0.0,
            width: 1920.0,
            height: 1040.0,
        },
        scale: 1.0,
    };

    #[test]
    fn it_takes_the_size_a_step_down_and_right() {
        assert_eq!(
            place(Source::Physical(r(100.0, 80.0, 800.0, 500.0)), &[FHD]),
            r(132.0, 112.0, 800.0, 500.0)
        );
    }

    #[test]
    fn it_stays_on_the_screen() {
        // Near the lower right corner: moved back in.
        assert_eq!(
            place(Source::Physical(r(1500.0, 800.0, 800.0, 500.0)), &[FHD]),
            r(1120.0, 540.0, 800.0, 500.0)
        );
        // Bigger than the screen (a maximized window, its frame past the edges): the work area.
        assert_eq!(
            place(Source::Physical(r(-8.0, -8.0, 1936.0, 1056.0)), &[FHD]),
            r(0.0, 0.0, 1920.0, 1040.0)
        );
    }

    #[test]
    fn physical_pixels_become_logical_by_the_screens_scale() {
        let hi = Screen {
            area: r(0.0, 0.0, 3840.0, 2080.0),
            scale: 2.0,
        };
        assert_eq!(
            place(Source::Physical(r(200.0, 200.0, 1600.0, 1000.0)), &[hi]),
            r(132.0, 132.0, 800.0, 500.0)
        );
    }

    #[test]
    fn logical_sources_stay_logical() {
        let retina = Screen {
            area: r(0.0, 50.0, 2880.0, 1700.0),
            scale: 2.0,
        };
        assert_eq!(
            place(Source::Logical(r(10.0, 30.0, 700.0, 450.0)), &[retina]),
            r(42.0, 62.0, 700.0, 450.0)
        );
    }

    #[test]
    fn it_goes_by_the_screen_it_is_on() {
        let left = Screen {
            area: r(-1920.0, 0.0, 1920.0, 1040.0),
            scale: 1.0,
        };
        let placed = place(
            Source::Physical(r(-600.0, 900.0, 800.0, 500.0)),
            &[FHD, left],
        );
        assert_eq!(placed, r(-800.0, 540.0, 800.0, 500.0));
        // Off every screen: the nearest.
        let placed = place(
            Source::Physical(r(5000.0, 100.0, 400.0, 300.0)),
            &[FHD, left],
        );
        assert_eq!(placed, r(1520.0, 132.0, 400.0, 300.0));
    }

    #[test]
    fn a_tiny_window_gives_a_usable_one() {
        assert_eq!(
            place(Source::Physical(r(10.0, 10.0, 50.0, 20.0)), &[FHD]),
            r(42.0, 42.0, 320.0, 200.0)
        );
    }

    #[test]
    fn with_no_screens_it_is_the_source_a_step_on() {
        assert_eq!(
            place(Source::Logical(r(10.0, 10.0, 500.0, 400.0)), &[]),
            r(42.0, 42.0, 500.0, 400.0)
        );
    }
}
