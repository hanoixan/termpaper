//! Where the harness and Termpaper open: side by side in the lower right of the primary screen's work
//! area, the harness in the corner and Termpaper's main window to its left, both resting on the bottom
//! edge (the self-test's layout). Logical pixels. On Wayland the compositor places windows itself.

use termpaper_harness_protocol::Bounds;

/// Gap between the windows and the work area's edges.
pub const MARGIN: f64 = 20.0;
/// Gap between the two windows.
pub const GAP: f64 = 16.0;
pub const HARNESS_WIDTH: f64 = 460.0;
pub const HARNESS_HEIGHT: f64 = 820.0;
pub const TERMPAPER_WIDTH: f64 = 900.0;
pub const TERMPAPER_HEIGHT: f64 = 600.0;

/// The harness's bounds and Termpaper's, for a work area (logical left, top, width, height). A small
/// screen shrinks them, never below half their size, and keeps their top left on it.
pub fn side_by_side(area: (f64, f64, f64, f64)) -> (Bounds, Bounds) {
    let (left, top, width, height) = area;
    let right = left + width - MARGIN;
    let bottom = top + height - MARGIN;
    let room = (height - 2.0 * MARGIN).max(0.0);
    let harness_height = HARNESS_HEIGHT.min(room).max(HARNESS_HEIGHT / 2.0);
    let harness_width = HARNESS_WIDTH;
    let harness = Bounds {
        x: (right - harness_width).max(left),
        y: (bottom - harness_height).max(top),
        width: harness_width,
        height: harness_height,
    };
    let beside = (harness.x - GAP - (left + MARGIN)).max(0.0);
    let termpaper_width = TERMPAPER_WIDTH.min(beside).max(TERMPAPER_WIDTH / 2.0);
    let termpaper_height = TERMPAPER_HEIGHT.min(room).max(TERMPAPER_HEIGHT / 2.0);
    let termpaper = Bounds {
        x: (harness.x - GAP - termpaper_width).max(left),
        y: (bottom - termpaper_height).max(top),
        width: termpaper_width,
        height: termpaper_height,
    };
    (harness, termpaper)
}

/// A soak run's windows (soak/engine.rs): the harness in the corner as in `side_by_side`, and Termpaper's
/// three windows in the room to its left, the main one on the left half, the second window above the
/// third on the right half.
pub fn soak_tiles(area: (f64, f64, f64, f64)) -> (Bounds, [Bounds; 3]) {
    let (harness, _) = side_by_side(area);
    let (left, top, _, height) = area;
    let x0 = left + MARGIN;
    let y0 = top + MARGIN;
    let width = (harness.x - GAP - x0).max(TERMPAPER_WIDTH / 2.0);
    let height = (height - 2.0 * MARGIN).max(TERMPAPER_HEIGHT / 2.0);
    let half = ((width - GAP) / 2.0).floor();
    let row = ((height - GAP) / 2.0).floor();
    let main = Bounds {
        x: x0,
        y: y0,
        width: half,
        height,
    };
    let second = Bounds {
        x: x0 + half + GAP,
        y: y0,
        width: half,
        height: row,
    };
    let third = Bounds {
        x: x0 + half + GAP,
        y: y0 + row + GAP,
        width: half,
        height: row,
    };
    (harness, [main, second, third])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_soaks_windows_tile_the_room_beside_the_harness() {
        let (harness, [main, second, third]) = soak_tiles((0.0, 0.0, 1920.0, 1040.0));
        assert_eq!((harness.x, harness.width), (1440.0, 460.0));
        assert_eq!((main.x, main.y, main.height), (20.0, 20.0, 1000.0));
        assert!(second.x + second.width <= harness.x - GAP + 0.5);
        assert_eq!(second.x, third.x);
        assert!(third.y >= second.y + second.height + GAP - 0.5);
        assert!(third.y + third.height <= 1020.0 + 0.5);
    }

    #[test]
    fn the_harness_is_in_the_corner_and_termpaper_to_its_left() {
        // A 1920 × 1040 work area (a taskbar below it).
        let (harness, termpaper) = side_by_side((0.0, 0.0, 1920.0, 1040.0));
        assert_eq!(
            (harness.x, harness.y, harness.width, harness.height),
            (1440.0, 200.0, 460.0, 820.0)
        );
        assert_eq!(
            (termpaper.x, termpaper.y, termpaper.width, termpaper.height),
            (524.0, 420.0, 900.0, 600.0)
        );
        assert!(termpaper.x + termpaper.width + GAP <= harness.x);
    }

    #[test]
    fn a_second_screen_to_the_left_counts_from_its_own_edge() {
        let (harness, termpaper) = side_by_side((-1600.0, 0.0, 1600.0, 900.0));
        assert_eq!(harness.x, -480.0);
        assert_eq!(termpaper.x, -480.0 - GAP - 900.0);
        assert_eq!(harness.height, 820.0);
        assert_eq!(harness.y + harness.height, 880.0);
    }

    #[test]
    fn a_small_screen_shrinks_both_and_keeps_them_on_it() {
        let (harness, termpaper) = side_by_side((0.0, 0.0, 1280.0, 720.0));
        assert_eq!(harness.height, 680.0);
        assert_eq!(harness.y, 20.0);
        assert!(termpaper.x >= 0.0);
        assert!(termpaper.width < TERMPAPER_WIDTH);
        assert!(termpaper.x + termpaper.width + GAP <= harness.x);
    }
}
