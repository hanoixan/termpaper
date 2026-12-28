//! What a frame of sound tells the background pages (system_sound.rs captures, this analyzes;
//! docs/superpowers/specs/2026-12-16-audio-features-design.md).
//!
//! The samples are read in hops of `HOP` (about 10.7 ms at 48 kHz) with a `FFT_SIZE` window, and each hop
//! gives:
//! - each range's loudness (`RANGES`: bass, mid, midHigh, high) and what follows from it: against its own
//!   norm (`rel`), held (`presence`);
//! - each range's onset strength (`flux`: SuperFlux, Böck & Widmer 2013: the rise of the log spectrum over
//!   the max-filtered spectrum two hops before, summed over the range), and its onsets, picked against an
//!   adaptive threshold (the recent median), each with its hop's time;
//! - the beat: the tempo from the autocorrelation of the onsets' strength over the last seconds, and the
//!   phase from the comb of beats at that tempo that best fits them, followed by an oscillator that keeps
//!   counting through a break;
//! - the display spectrum, made so it shows the music but cannot rebuild it (`Display`).
//!
//! A frame (`frame`) is what the hops since the last one came to, stamped by the capture's clock.

use serde::Serialize;
use std::collections::VecDeque;

/// The samples each spectrum is made from (at 48 kHz, 43 ms).
pub const FFT_SIZE: usize = 2048;
/// The samples between two spectra (at 48 kHz, 10.7 ms).
pub const HOP: usize = 512;
/// The display spectrum's bands.
pub const BANDS: usize = 32;
/// The bands' range, Hz: low and high edge.
const LOW_HZ: f32 = 30.0;
const HIGH_HZ: f32 = 16_000.0;
/// The fewest FFT bins a display band is read from.
pub const MIN_BINS: usize = 4;
/// The ranges, by name, and their edges in Hz.
pub const RANGES: [(&str, f32, f32); 4] = [
    ("bass", 30.0, 150.0),
    ("mid", 150.0, 1500.0),
    ("midHigh", 1500.0, 5000.0),
    ("high", 5000.0, 16_000.0),
];
/// The onset function's bands (log-spaced, finer than the display's), each read from at least
/// `FLUX_MIN_BINS` bins (one bin's power swings by several dB from hop to hop in steady noise), and the max
/// filter's reach either way.
const FLUX_BANDS: usize = 64;
const FLUX_MIN_BINS: usize = 3;
const MAX_FILTER: usize = 1;
/// The spectrum a rise is measured from: this many hops before, the window's length (a hit enters the
/// window over its whole length, so a shorter lag sees only part of its rise each hop).
const FLUX_LAG: usize = FFT_SIZE / HOP;
/// The quietest a band counts for, dB (a near-silent band's rise from nothing is no onset).
const FLUX_FLOOR_DB: f32 = -80.0;
/// A range's onset strength (its bands' mean rise, dB) is measured against its recent peak: up at once,
/// halving every this many s, never under the floor.
const FLUX_PEAK_HALF: f32 = 4.0;
const FLUX_PEAK_FLOOR: f32 = 6.0;
/// A band's rise counts in full when the band is as loud as the loudest of its range in the last
/// `LOUDEST_S`, and not at all `QUIET_DB` under it: a quiet bed's chance swings between hits are no onsets.
const LOUDEST_S: f32 = 3.0;
const QUIET_DB: f32 = 30.0;
/// An onset: the range's rise (dB) a local peak over `PICK_MS` before it, over the mean of the last
/// `HISTORY_MS` by `SPREAD_K` standard deviations (a steady sound's chance swings stay under it, however
/// much its bands swing), and at least its range's `RISE_DB`; one per range in `REFRACTORY_MS`. The bass's
/// few bins swing most in a steady sound (loud noise: rises to about 15 dB over FLUX_LAG), and a kick rises
/// far more (18 to 30 dB in mastered music), so its least rise is higher.
const PICK_MS: f32 = 30.0;
const HISTORY_MS: f32 = 1000.0;
const SPREAD_K: f32 = 3.0;
const RISE_DB: [f32; 4] = [16.0, 4.0, 4.0, 4.0];
const REFRACTORY_MS: f32 = 60.0;
/// How the ranges' onset strengths weigh in the beat's onset function.
const BEAT_WEIGHTS: [f32; 4] = [1.0, 0.8, 0.8, 0.5];
/// The beat's history (s), how often the tempo and phase are found again (hops), its tempo range (BPM),
/// and the tempo it leans toward (a log-Gaussian over the lag, an octave wide).
const BEAT_HISTORY_S: f32 = 6.0;
const BEAT_EVERY: usize = 16;
const BPM_LOW: f32 = 60.0;
const BPM_HIGH: f32 = 200.0;
const BPM_PRIOR: f32 = 120.0;
/// How far the oscillator's phase moves toward a new estimate each time, and how many estimates in a row
/// a new tempo (more than `TEMPO_JUMP` off) must hold before it is taken (about 2 s: a break or a drop's
/// first bars may hint at another tempo for a moment).
const PHASE_PULL: f32 = 0.25;
const TEMPO_JUMP: f32 = 0.08;
const TEMPO_HOLD: u32 = 12;
/// Time constants (s): a range's level (rise, fall), its norm, its presence (rise, fall), and the
/// intensity (rise, fall).
const LEVEL_TAU: (f32, f32) = (0.01, 0.15);
const NORM_TAU: f32 = 8.0;
const PRESENCE_TAU: (f32, f32) = (0.5, 1.5);
const INTENSITY_TAU: (f32, f32) = (4.0, 10.0);
/// The onsets a second that count as a dense passage, for the intensity.
const DENSE: f32 = 8.0;
/// The display spectrum: how fast a band may fall (its whole height in this many s), the steps it is
/// rounded to, and the tilt up toward the highs (dB an octave, about 1 kHz).
const DISPLAY_FALL_S: f32 = 0.35;
/// How long the display holds a band's loudest before it may fall (s): a dip shorter than this (the gaps
/// between syllables, 4 to 8 a second) is never shown.
const DISPLAY_HOLD_S: f32 = 0.25;
/// How late an onset is found: a hit's rise over FLUX_LAG peaks once it is well into the window, about this
/// many windows before the hop's end (measured: kicks found 39 ms after they sound). Onsets and beats are
/// stamped that much earlier.
const LATENCY: f32 = 0.92;
const DISPLAY_STEPS: f32 = 24.0;
const DISPLAY_TILT_DB: f32 = 3.0;
/// The level a sound at the gain's target is given, and the dB that move it from 0 to 1.
const LEVEL_AT: f32 = 0.4;
const LEVEL_DB: f32 = 40.0;
/// The loudness the automatic gain brings what is heard toward (RMS, dB of full scale).
pub const TARGET_DB: f32 = -24.0;

/// One range of a frame.
#[derive(Debug, Clone, Copy, Default, Serialize, PartialEq)]
pub struct Range {
    /// The range's loudness, 0 to 1, smoothed.
    pub level: f32,
    /// Its level against its own norm of the last seconds: 1 normal, over 1.3 loud; 0 to 4.
    pub rel: f32,
    /// How much it has sounded over the last second or so, 0 to 1.
    pub presence: f32,
    /// How strongly it is hitting now, 0 to 1.
    pub flux: f32,
}

/// The four ranges of a frame.
#[derive(Debug, Clone, Copy, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Ranges {
    pub bass: Range,
    pub mid: Range,
    pub mid_high: Range,
    pub high: Range,
}

/// An onset: when, in which range, how strong (0 to 1).
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Onset {
    pub t: u64,
    pub range: &'static str,
    pub strength: f32,
}

/// The beat as a frame gives it.
#[derive(Debug, Clone, Copy, Default, Serialize, PartialEq)]
pub struct Beat {
    /// Beats a minute, 60 to 200.
    pub bpm: f32,
    /// How steady the tempo is, 0 to 1.
    pub confidence: f32,
    /// How far through the beat the frame's time is, 0 to 1 (0, on the beat).
    pub phase: f32,
    /// The beats since the capture started.
    pub count: u64,
    /// When the last beat was (ms since the epoch).
    pub last: u64,
}

/// One frame of sound, as a window is given it.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Frame {
    /// When it was heard: milliseconds since the epoch (UTC). Every window is sent the same frames with the
    /// same times.
    pub at: u64,
    /// How loud it is, 0 to 1.
    pub level: f32,
    /// The display spectrum, BANDS bands, 0 to 1 in 1/DISPLAY_STEPS steps.
    pub spectrum: Vec<f32>,
    pub ranges: Ranges,
    /// The onsets since the frame before.
    pub onsets: Vec<Onset>,
    pub beat: Beat,
    /// The spectrum's center, 0 (the lowest band) to 1 (the highest).
    pub brightness: f32,
    /// How intense the music has been over the last seconds, 0 to 1.
    pub intensity: f32,
}

impl Frame {
    /// A silent frame at `at`.
    #[cfg(test)]
    pub fn silent(at: u64) -> Frame {
        Frame {
            at,
            level: 0.0,
            spectrum: vec![0.0; BANDS],
            ranges: Ranges::default(),
            onsets: Vec::new(),
            beat: Beat::default(),
            brightness: 0.0,
            intensity: 0.0,
        }
    }
}

/// An exponential follower's step over `dt` s, from `was` toward `now`: time constant `rise` going up,
/// `fall` going down.
fn follow(was: f32, now: f32, dt: f32, rise: f32, fall: f32) -> f32 {
    let tau = if now > was { rise } else { fall };
    now + (was - now) * (-dt / tau.max(1e-6)).exp()
}

fn db_to_unit(db: f32) -> f32 {
    // -70 dB is nothing, -10 dB all (a band's mean power per bin, against a full-scale sine's).
    ((db + 70.0) / 60.0).clamp(0.0, 1.0)
}

/// Log-spaced bands over `count` from LOW_HZ to the top: each band's first and last FFT bin, at least
/// `min_bins` wide.
fn log_edges(rate: u32, count: usize, min_bins: usize) -> Vec<(usize, usize)> {
    let bin_hz = rate as f32 / FFT_SIZE as f32;
    let high = HIGH_HZ.min(rate as f32 / 2.0 - bin_hz);
    (0..count)
        .map(|b| {
            let f0 = LOW_HZ * (high / LOW_HZ).powf(b as f32 / count as f32);
            let f1 = LOW_HZ * (high / LOW_HZ).powf((b + 1) as f32 / count as f32);
            let lo = ((f0 / bin_hz).floor() as usize).max(1);
            let hi = ((f1 / bin_hz).ceil() as usize)
                .max(lo + 1)
                .min(FFT_SIZE / 2);
            if hi - lo < min_bins {
                let lo = ((lo + hi) / 2).saturating_sub(min_bins / 2).max(1);
                (lo, (lo + min_bins).min(FFT_SIZE / 2))
            } else {
                (lo, hi)
            }
        })
        .collect()
}

/// The display spectrum: shows the music, cannot rebuild it. Each band rises at once, holds its loudest of
/// the last DISPLAY_HOLD_S, and only then falls, no faster than its whole height in DISPLAY_FALL_S (the
/// dips between syllables, which carry speech, are filled);
/// the bands are smeared over their neighbors (a formant's peak, which tells vowels apart, is blurred);
/// and rounded to 1/DISPLAY_STEPS. The highs are tilted up so they move as visibly as the bass.
struct Display {
    held: [f32; BANDS],
    /// The smeared bands of the last DISPLAY_HOLD_S: (age in s, bands), newest last.
    recent: VecDeque<(f32, [f32; BANDS])>,
}

impl Display {
    /// The display from the loudest of each band since the last frame (0 to 1), `dt` s after the last.
    fn step(&mut self, loudest: &[f32; BANDS], dt: f32) -> Vec<f32> {
        const KERNEL: [f32; 5] = [1.0, 2.0, 3.0, 2.0, 1.0];
        let mut smeared = [0.0f32; BANDS];
        for (b, out) in smeared.iter_mut().enumerate() {
            let (mut sum, mut weight) = (0.0, 0.0);
            for (k, w) in KERNEL.iter().enumerate() {
                let i = b as isize + k as isize - 2;
                if (0..BANDS as isize).contains(&i) {
                    sum += loudest[i as usize] * w;
                    weight += w;
                }
            }
            *out = sum / weight;
        }
        for r in self.recent.iter_mut() {
            r.0 += dt;
        }
        self.recent.retain(|r| r.0 < DISPLAY_HOLD_S);
        self.recent.push_back((0.0, smeared));
        let mut out = Vec::with_capacity(BANDS);
        for b in 0..BANDS {
            let hold = self.recent.iter().map(|r| r.1[b]).fold(0.0f32, f32::max);
            let fell = self.held[b] - dt / DISPLAY_FALL_S;
            self.held[b] = hold.max(fell).clamp(0.0, 1.0);
            out.push((self.held[b] * DISPLAY_STEPS).round() / DISPLAY_STEPS);
        }
        out
    }
}

/// The beat: tempo and phase found again every BEAT_EVERY hops, an oscillator between.
struct BeatTracker {
    /// The onset function, one value a hop, the last BEAT_HISTORY_S.
    odf: VecDeque<f32>,
    /// The beat's period in hops, None until one is found.
    period: Option<f32>,
    /// A tempo that differs from the period by more than TEMPO_JUMP, and how many times in a row it came.
    candidate: Option<(f32, u32)>,
    confidence: f32,
    /// The hop (counted since the start) of the next beat, fractional.
    next: f64,
    /// The last beat's hop, and the beats so far.
    last: f64,
    count: u64,
    since: usize,
}

impl BeatTracker {
    fn new() -> Self {
        BeatTracker {
            odf: VecDeque::new(),
            period: None,
            candidate: None,
            confidence: 0.0,
            next: 0.0,
            last: 0.0,
            count: 0,
            since: 0,
        }
    }

    /// One hop's onset strength, at hop `n` (counted since the start); `hop_s` is a hop's length in s.
    fn push(&mut self, v: f32, n: u64, hop_s: f32) {
        let keep = (BEAT_HISTORY_S / hop_s) as usize;
        self.odf.push_back(v);
        while self.odf.len() > keep {
            self.odf.pop_front();
        }
        // The oscillator: each beat passed counts, the next a period on.
        if let Some(p) = self.period {
            while (n as f64) >= self.next {
                self.last = self.next;
                self.count += 1;
                self.next += p as f64;
            }
        }
        self.since += 1;
        if self.since >= BEAT_EVERY && self.odf.len() * 2 >= keep {
            self.since = 0;
            self.estimate(n, hop_s);
        }
    }

    /// Tempo by autocorrelation (with its multiples, leaning toward BPM_PRIOR), then phase by the comb of
    /// beats at that tempo that best fits the onsets, weighting the latest most.
    fn estimate(&mut self, n: u64, hop_s: f32) {
        let x: Vec<f32> = {
            let mean = self.odf.iter().sum::<f32>() / self.odf.len() as f32;
            self.odf.iter().map(|v| v - mean).collect()
        };
        let len = x.len();
        let ac = |lag: usize| -> f32 {
            if lag >= len {
                return 0.0;
            }
            (lag..len).map(|i| x[i] * x[i - lag]).sum::<f32>() / (len - lag) as f32
        };
        let zero = ac(0);
        if zero <= 1e-9 {
            self.confidence = follow(self.confidence, 0.0, hop_s * BEAT_EVERY as f32, 0.5, 2.0);
            return;
        }
        let lag_of = |bpm: f32| 60.0 / bpm / hop_s;
        let (lo, hi) = (
            lag_of(BPM_HIGH).floor() as usize,
            lag_of(BPM_LOW).ceil() as usize,
        );
        let mut best = (0usize, f32::MIN);
        let mut scores = vec![0.0f32; hi + 2];
        #[allow(clippy::needless_range_loop)]
        for lag in lo.max(2)..=hi {
            let comb = ac(lag) + 0.5 * ac(2 * lag) + 0.33 * ac(3 * lag);
            let octaves = (lag as f32 / lag_of(BPM_PRIOR)).log2();
            let s = comb * (-0.5 * octaves * octaves).exp();
            scores[lag] = s;
            if s > best.1 {
                best = (lag, s);
            }
        }
        let (lag, peak) = best;
        if lag == 0 || peak <= 0.0 {
            self.confidence = follow(self.confidence, 0.0, hop_s * BEAT_EVERY as f32, 0.5, 2.0);
            return;
        }
        // The peak between bins (a parabola through its neighbors).
        let (a, b, c) = (scores[lag - 1], scores[lag], scores[lag + 1]);
        let den = a - 2.0 * b + c;
        let found = lag as f32
            + if den.abs() > 1e-12 {
                0.5 * (a - c) / den
            } else {
                0.0
            };
        let conf = (ac(lag) / zero).clamp(0.0, 1.0);
        self.confidence = follow(self.confidence, conf, hop_s * BEAT_EVERY as f32, 0.5, 2.0);
        let period = match self.period {
            None => found,
            Some(p) if (found / p - 1.0).abs() <= TEMPO_JUMP => {
                self.candidate = None;
                p + (found - p) * 0.2
            }
            Some(p) => match self.candidate {
                Some((c, k)) if (found / c - 1.0).abs() <= TEMPO_JUMP => {
                    // A tempo related to the one held (half, double, 2/3, 3/2: a fill, a break, a
                    // half-time bar) must hold three times as long.
                    let related = [0.5f32, 2.0, 2.0 / 3.0, 1.5]
                        .iter()
                        .any(|q| (found / p / q - 1.0).abs() <= 0.04);
                    let hold = if related { 3 * TEMPO_HOLD } else { TEMPO_HOLD };
                    if k + 1 >= hold {
                        self.candidate = None;
                        found
                    } else {
                        self.candidate = Some((c, k + 1));
                        p
                    }
                }
                _ => {
                    self.candidate = Some((found, 1));
                    p
                }
            },
        };
        // Phase: the offset back from now of the comb of beats that best fits the onsets.
        let reach = (len as f32 / period).floor() as usize;
        let mut best_off = (0.0f32, f32::MIN);
        let mut off = 0.0f32;
        while off < period {
            let mut s = 0.0;
            for k in 0..reach {
                let at = len as f32 - 1.0 - off - k as f32 * period;
                if at < 0.0 {
                    break;
                }
                let i = at.round() as usize;
                let w = 0.85f32.powi(k as i32);
                // Its neighbors too: a beat a hop early or late still counts.
                let near = (i.saturating_sub(1)..=(i + 1).min(len - 1))
                    .map(|j| self.odf[j])
                    .fold(0.0f32, f32::max);
                s += w * near;
            }
            if s > best_off.1 {
                best_off = (off, s);
            }
            off += 1.0;
        }
        let beat_hop = n as f64 - best_off.0 as f64;
        let target_next = beat_hop
            + period as f64 * ((n as f64 - beat_hop) / period as f64).floor()
            + period as f64;
        match self.period {
            None => {
                self.next = target_next;
                self.last = target_next - period as f64;
            }
            Some(_) => {
                // The oscillator pulled part of the way toward the found phase (the error wrapped to half a
                // period either way).
                let mut err = (target_next - self.next) % period as f64;
                if err > period as f64 / 2.0 {
                    err -= period as f64;
                } else if err < -(period as f64) / 2.0 {
                    err += period as f64;
                }
                self.next += err * PHASE_PULL as f64;
                if self.next <= n as f64 {
                    self.next += period as f64;
                }
            }
        }
        self.period = Some(period);
    }
}

/// One range's state.
#[derive(Default)]
struct RangeState {
    level: f32,
    norm: f32,
    presence: f32,
    /// The onset strength's recent peak.
    peak: f32,
    /// The loudest of its flux bands of the last seconds (dB, LOUDEST_S).
    loudest: f32,
    /// The rise (dB) of the last hops: newest last.
    history: VecDeque<f32>,
    /// The hop of the last onset.
    last_onset: Option<u64>,
    /// The strongest onset strength since the frame before.
    flux_frame: f32,
}

/// Samples made into frames.
pub struct Features {
    rate: u32,
    hop_s: f32,
    window: Vec<f32>,
    /// The last FFT_SIZE samples, and the samples since the last hop.
    ring: Vec<f32>,
    at: usize,
    pending: usize,
    /// Hops and samples since the start.
    hops: u64,
    samples: u64,
    display_edges: Vec<(usize, usize)>,
    flux_edges: Vec<(usize, usize)>,
    range_bins: Vec<(usize, usize)>,
    /// Which range each flux band is in.
    flux_range: Vec<usize>,
    /// The log spectra of the last FLUX_LAG hops, max-filtered, oldest first.
    past: VecDeque<Vec<f32>>,

    ranges: [RangeState; 4],
    beat: BeatTracker,
    display: Display,
    /// The loudest of each display band since the frame before.
    loudest: [f32; BANDS],
    level: f32,
    brightness: f32,
    intensity: f32,
    /// The onsets since the frame before: (hop, range, strength).
    onsets: Vec<(u64, usize, f32)>,
    /// The times of the onsets of the last second, for the intensity.
    recent_onsets: VecDeque<u64>,
    /// The hop of the frame before (for the display's fall).
    frame_hop: u64,
    re: Vec<f32>,
    im: Vec<f32>,
}

impl Features {
    pub fn new(rate: u32) -> Self {
        let rate = rate.max(8000);
        let window = (0..FFT_SIZE)
            .map(|i| 0.5 - 0.5 * (std::f32::consts::TAU * i as f32 / (FFT_SIZE - 1) as f32).cos())
            .collect();
        let bin_hz = rate as f32 / FFT_SIZE as f32;
        let bin = |hz: f32| ((hz / bin_hz).round() as usize).clamp(1, FFT_SIZE / 2);
        let range_bins: Vec<(usize, usize)> = RANGES
            .iter()
            .map(|&(_, lo, hi)| {
                let (a, b) = (bin(lo), bin(hi.min(rate as f32 / 2.0 - bin_hz)));
                (a, b.max(a + 1))
            })
            .collect();
        let flux_edges = log_edges(rate, FLUX_BANDS, FLUX_MIN_BINS);
        let flux_range = flux_edges
            .iter()
            .map(|&(lo, hi)| {
                let mid_hz = (lo + hi) as f32 / 2.0 * bin_hz;
                RANGES
                    .iter()
                    .position(|&(_, a, b)| mid_hz >= a && mid_hz < b)
                    .unwrap_or(if mid_hz < 150.0 { 0 } else { 3 })
            })
            .collect();
        Features {
            rate,
            hop_s: HOP as f32 / rate as f32,
            window,
            ring: vec![0.0; FFT_SIZE],
            at: 0,
            pending: 0,
            hops: 0,
            samples: 0,
            display_edges: log_edges(rate, BANDS, MIN_BINS),
            flux_edges,
            range_bins,
            flux_range,
            past: VecDeque::new(),

            ranges: Default::default(),
            beat: BeatTracker::new(),
            display: Display {
                held: [0.0; BANDS],
                recent: VecDeque::new(),
            },
            loudest: [0.0; BANDS],
            level: 0.0,
            brightness: 0.0,
            intensity: 0.0,
            onsets: Vec::new(),
            recent_onsets: VecDeque::new(),
            frame_hop: 0,
            re: vec![0.0; FFT_SIZE],
            im: vec![0.0; FFT_SIZE],
        }
    }

    /// The display bands' FFT bins (for the tests).
    #[cfg(test)]
    pub fn display_edges(&self) -> &[(usize, usize)] {
        &self.display_edges
    }

    /// Samples heard, analyzed a hop at a time.
    pub fn push(&mut self, samples: &[f32]) {
        for &s in samples {
            self.ring[self.at] = if s.is_finite() { s } else { 0.0 };
            self.at = (self.at + 1) % FFT_SIZE;
            self.samples += 1;
            self.pending += 1;
            if self.pending >= HOP {
                self.pending = 0;
                self.hop();
            }
        }
    }

    fn hop(&mut self) {
        self.hops += 1;
        let n = self.hops;
        let mut sum = 0.0f32;
        for i in 0..FFT_SIZE {
            let s = self.ring[(self.at + i) % FFT_SIZE];
            if i >= FFT_SIZE - HOP {
                sum += s * s;
            }
            self.re[i] = s * self.window[i];
            self.im[i] = 0.0;
        }
        fft(&mut self.re, &mut self.im);
        // A full-scale sine's bin is FFT_SIZE/4 with the Hann window: magnitudes relative to that.
        let full = FFT_SIZE as f32 / 4.0;
        let power =
            |k: usize, re: &[f32], im: &[f32]| (re[k] * re[k] + im[k] * im[k]) / (full * full);
        let band_db = |lo: usize, hi: usize, re: &[f32], im: &[f32]| {
            let p: f32 = (lo..hi).map(|k| power(k, re, im)).sum();
            10.0 * (p / (hi - lo) as f32).max(1e-12).log10()
        };
        let dt = self.hop_s;

        // The whole loudness, from the latest hop's samples.
        let rms = (sum / HOP as f32).sqrt();
        let db = 20.0 * rms.max(1e-9).log10();
        let v = if rms < 1e-7 {
            0.0
        } else {
            (LEVEL_AT + (db - TARGET_DB) / LEVEL_DB).clamp(0.0, 1.0)
        };
        self.level = follow(self.level, v, dt, LEVEL_TAU.0, LEVEL_TAU.1);

        // The display bands: the loudest since the frame before, tilted up toward the highs.
        let bin_hz = self.rate as f32 / FFT_SIZE as f32;
        for (b, &(lo, hi)) in self.display_edges.iter().enumerate() {
            let center = (lo + hi) as f32 / 2.0 * bin_hz;
            let tilt = DISPLAY_TILT_DB * (center / 1000.0).log2();
            let v = db_to_unit(band_db(lo, hi, &self.re, &self.im) + tilt);
            self.loudest[b] = self.loudest[b].max(v);
        }

        // Brightness: the power-weighted mean of the log frequency, 30 Hz to 16 kHz.
        let (mut wsum, mut psum) = (0.0f32, 0.0f32);
        for k in 1..FFT_SIZE / 2 {
            let hz = k as f32 * bin_hz;
            if !(LOW_HZ..=HIGH_HZ).contains(&hz) {
                continue;
            }
            let p = power(k, &self.re, &self.im);
            wsum += p * (hz / LOW_HZ).ln() / (HIGH_HZ / LOW_HZ).ln();
            psum += p;
        }
        if psum > 1e-10 {
            self.brightness = follow(self.brightness, wsum / psum, dt, 0.1, 0.3);
        }

        // The ranges' levels, norms and presence.
        for (r, &(lo, hi)) in self.range_bins.iter().enumerate() {
            let v = db_to_unit(band_db(lo, hi, &self.re, &self.im));
            let s = &mut self.ranges[r];
            s.level = follow(s.level, v, dt, LEVEL_TAU.0, LEVEL_TAU.1);
            // The norm is the mean of what was heard so far until NORM_TAU has passed, then a moving one.
            let tau = NORM_TAU.min(n as f32 * dt);
            s.norm = follow(s.norm, s.level, dt, tau, tau);
            s.presence = follow(s.presence, s.level, dt, PRESENCE_TAU.0, PRESENCE_TAU.1);
        }

        // The onset function: each flux band's power in dB, its rise over the max-filtered spectrum
        // FLUX_LAG hops before, the mean of a range's bands.
        let logs: Vec<f32> = self
            .flux_edges
            .iter()
            .map(|&(lo, hi)| {
                let p: f32 =
                    (lo..hi).map(|k| power(k, &self.re, &self.im)).sum::<f32>() / (hi - lo) as f32;
                (10.0 * p.max(1e-12).log10()).max(FLUX_FLOOR_DB)
            })
            .collect();
        let filtered: Vec<f32> = (0..FLUX_BANDS)
            .map(|b| {
                let lo = b.saturating_sub(MAX_FILTER);
                let hi = (b + MAX_FILTER).min(FLUX_BANDS - 1);
                logs[lo..=hi].iter().cloned().fold(f32::MIN, f32::max)
            })
            .collect();
        // Each range's loudest band of the last LOUDEST_S: up at once, down QUIET_DB over LOUDEST_S.
        for b in 0..FLUX_BANDS {
            let r = self.flux_range[b];
            let s = &mut self.ranges[r];
            s.loudest = logs[b].max(s.loudest - QUIET_DB * dt / LOUDEST_S);
        }
        let mut flux = [0.0f32; 4];
        let mut counts = [0usize; 4];
        if self.past.len() > FLUX_LAG - 1 {
            let before = &self.past[self.past.len() - FLUX_LAG];
            for b in 0..FLUX_BANDS {
                let r = self.flux_range[b];
                let weight =
                    ((logs[b] - (self.ranges[r].loudest - QUIET_DB)) / QUIET_DB).clamp(0.0, 1.0);
                flux[r] += (logs[b] - before[b]).max(0.0) * weight;
                counts[r] += 1;
            }
        }
        self.past.push_back(filtered);
        while self.past.len() > FLUX_LAG {
            self.past.pop_front();
        }

        let pick = ((PICK_MS / 1000.0) / dt).ceil() as usize;
        let history_len = ((HISTORY_MS / 1000.0) / dt) as usize;
        let refractory = ((REFRACTORY_MS / 1000.0) / dt).ceil() as u64;
        let mut odf = 0.0;
        for r in 0..4 {
            let raw = if counts[r] > 0 {
                flux[r] / counts[r] as f32
            } else {
                0.0
            };
            let s = &mut self.ranges[r];
            s.peak = (s.peak * 0.5f32.powf(dt / FLUX_PEAK_HALF))
                .max(raw)
                .max(FLUX_PEAK_FLOOR);
            let v = (raw / s.peak).min(1.0);
            s.flux_frame = s.flux_frame.max(v);
            s.history.push_back(raw);
            while s.history.len() > history_len.max(pick + 2) {
                s.history.pop_front();
            }
            odf += v * BEAT_WEIGHTS[r];
            // Is the hop before a peak? Higher than its neighbors and every hop of the PICK_MS before it,
            // over the mean by SPREAD_K deviations, and at least RISE_DB.
            let h = &s.history;
            let len = h.len();
            if len < pick + 2 {
                continue;
            }
            let cand = h[len - 2];
            if !(cand > h[len - 3] && cand >= h[len - 1]) {
                continue;
            }
            if h.iter().rev().skip(2).take(pick).any(|&x| x > cand) {
                continue;
            }
            // The hops before the candidate (not it, nor the one after).
            let before = len - 2;
            let mean = h.iter().take(before).sum::<f32>() / before as f32;
            let var = h
                .iter()
                .take(before)
                .map(|x| (x - mean) * (x - mean))
                .sum::<f32>()
                / before as f32;
            if cand < mean + SPREAD_K * var.sqrt() || cand < RISE_DB[r] {
                continue;
            }
            let hop = n - 1;
            if s.last_onset.is_some_and(|l| hop < l + refractory) {
                continue;
            }
            s.last_onset = Some(hop);
            self.onsets.push((hop, r, (cand / s.peak).min(1.0)));
            self.recent_onsets.push_back(hop);
        }
        let second = (1.0 / dt) as u64;
        while self.recent_onsets.front().is_some_and(|&h| h + second < n) {
            self.recent_onsets.pop_front();
        }
        let density = (self.recent_onsets.len() as f32 / DENSE).min(1.0);
        self.intensity = follow(
            self.intensity,
            0.6 * self.level + 0.4 * density,
            dt,
            INTENSITY_TAU.0,
            INTENSITY_TAU.1,
        );
        let total: f32 = BEAT_WEIGHTS.iter().sum();
        self.beat.push(odf / total, n, dt);
    }

    /// What the hops since the frame before came to, the frame stamped `at` (the capture's clock, for the
    /// latest sample).
    pub fn frame(&mut self, at: u64) -> Frame {
        // A hop's time: `at` less the samples heard since its end.
        let time_of = |hop: f64, samples: u64, rate: u32| -> u64 {
            let end = hop * HOP as f64 - (LATENCY * FFT_SIZE as f32) as f64;
            let ago = (samples as f64 - end) * 1000.0 / rate as f64;
            (at as f64 - ago).max(0.0).round() as u64
        };
        let dt = ((self.hops - self.frame_hop) as f32 * self.hop_s).max(0.0);
        self.frame_hop = self.hops;
        let spectrum = self.display.step(&self.loudest, dt);
        self.loudest = [0.0; BANDS];
        let range = |s: &mut RangeState| {
            let f = s.flux_frame;
            s.flux_frame = 0.0;
            Range {
                level: round3(s.level),
                rel: round3(if s.norm > 0.01 {
                    (s.level / s.norm).min(4.0)
                } else {
                    0.0
                }),
                presence: round3(s.presence),
                flux: round3(f),
            }
        };
        let [a, b, c, d] = &mut self.ranges;
        let ranges = Ranges {
            bass: range(a),
            mid: range(b),
            mid_high: range(c),
            high: range(d),
        };
        let onsets = self
            .onsets
            .drain(..)
            .map(|(hop, r, s)| Onset {
                t: time_of(hop as f64, self.samples, self.rate),
                range: RANGES[r].0,
                strength: round3(s),
            })
            .collect();
        let beat = match self.beat.period {
            Some(p) => {
                // The beats were found in the hops, LATENCY late: now, as the hops count, is that much later.
                let now = (self.samples as f64 + (LATENCY * FFT_SIZE as f32) as f64) / HOP as f64;
                // The beats passed since the oscillator's last (it counts them only once their hop is
                // analyzed, LATENCY later): counted here, so the phase, the count and the last beat agree.
                let since = ((now - self.beat.last) / p as f64).max(0.0);
                let passed = since.floor();
                Beat {
                    bpm: round1(60.0 / (p * self.hop_s)),
                    confidence: round3(self.beat.confidence),
                    phase: round3((since - passed) as f32),
                    count: self.beat.count + passed as u64,
                    last: time_of(self.beat.last + passed * p as f64, self.samples, self.rate),
                }
            }
            None => Beat::default(),
        };
        Frame {
            at,
            level: round3(self.level),
            spectrum,
            ranges,
            onsets,
            beat,
            brightness: round3(self.brightness),
            intensity: round3(self.intensity),
        }
    }
}

fn round3(v: f32) -> f32 {
    (v * 1000.0).round() / 1000.0
}

fn round1(v: f32) -> f32 {
    (v * 10.0).round() / 10.0
}

/// An in-place radix-2 FFT of `re` + i`im` (their length a power of two).
pub fn fft(re: &mut [f32], im: &mut [f32]) {
    let n = re.len();
    let mut j = 0;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j |= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let mut len = 2;
    while len <= n {
        let angle = -std::f32::consts::TAU / len as f32;
        let (wr, wi) = (angle.cos(), angle.sin());
        for start in (0..n).step_by(len) {
            let (mut cr, mut ci) = (1.0f32, 0.0f32);
            for k in 0..len / 2 {
                let a = start + k;
                let b = a + len / 2;
                let tr = re[b] * cr - im[b] * ci;
                let ti = re[b] * ci + im[b] * cr;
                re[b] = re[a] - tr;
                im[b] = im[a] - ti;
                re[a] += tr;
                im[a] += ti;
                let next = cr * wr - ci * wi;
                ci = cr * wi + ci * wr;
                cr = next;
            }
        }
        len <<= 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: u32 = 48_000;

    fn lcg(n: &mut u32) -> f32 {
        *n = n.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (*n >> 9) as f32 / (1u32 << 23) as f32 - 0.5
    }

    /// A kick drum at `t` s into it (0 before), 50 ms long.
    fn kick(t: f32) -> f32 {
        if !(0.0..0.25).contains(&t) {
            return 0.0;
        }
        (std::f32::consts::TAU * (50.0 + 90.0 * (-t * 30.0).exp()) * t).sin() * (-t * 12.0).exp()
    }

    /// `seconds` of a signal made sample by sample, run through the analyzer, a frame every 1600 samples
    /// (33 ms), stamped as if it started at 1 000 000 ms: the frames.
    fn run(seconds: f32, mut sample: impl FnMut(f32) -> f32) -> Vec<Frame> {
        let mut f = Features::new(RATE);
        let mut frames = Vec::new();
        let n = (seconds * RATE as f32) as usize;
        let mut buf = Vec::with_capacity(1600);
        for i in 0..n {
            buf.push(sample(i as f32 / RATE as f32));
            if buf.len() == 1600 {
                f.push(&buf);
                buf.clear();
                let at = 1_000_000 + ((i + 1) as f64 * 1000.0 / RATE as f64).round() as u64;
                frames.push(f.frame(at));
            }
        }
        frames
    }

    fn onsets_in<'a>(frames: &'a [Frame], range: &str) -> Vec<&'a Onset> {
        frames
            .iter()
            .flat_map(|f| f.onsets.iter())
            .filter(|o| o.range == range)
            .collect()
    }

    /// Kicks at `bpm` over quiet noise: the kick times (ms, as the frames stamp them).
    fn kicks(bpm: f32, seconds: f32) -> (Vec<Frame>, Vec<f64>) {
        let period = 60.0 / bpm;
        let mut n = 3u32;
        let frames = run(seconds, |t| 0.7 * kick(t % period) + 0.01 * lcg(&mut n));
        let times = (0..((seconds / period) as usize))
            .map(|k| 1_000_000.0 + k as f64 * period as f64 * 1000.0)
            .collect();
        (frames, times)
    }

    #[test]
    fn a_kick_at_120_bpm_is_an_onset_at_each_kick_within_a_frame_and_reads_120_bpm() {
        let (frames, times) = kicks(120.0, 10.0);
        let bass = onsets_in(&frames, "bass");
        // Every kick after the first half second is found within 35 ms (a frame), most within 15 ms.
        let mut found = 0;
        let mut close = 0;
        for &k in times.iter().filter(|&&k| k > 1_000_500.0) {
            let off = bass
                .iter()
                .map(|o| (o.t as f64 - k).abs())
                .fold(f64::MAX, f64::min);
            assert!(
                off <= 35.0,
                "kick at {k}: onsets {:?}",
                bass.iter().map(|o| o.t).collect::<Vec<_>>()
            );
            found += 1;
            if off <= 15.0 {
                close += 1;
            }
        }
        assert!(found >= 18);
        assert!(close * 20 >= found * 17, "{close} of {found} within 15 ms");
        // And no onsets between them.
        assert!(
            bass.len() <= times.len() + 1,
            "{} onsets for {} kicks",
            bass.len(),
            times.len()
        );
        let last = frames.last().unwrap();
        assert!((last.beat.bpm - 120.0).abs() <= 1.0, "{:?}", last.beat);
        assert!(last.beat.confidence > 0.3, "{:?}", last.beat);
    }

    #[test]
    fn the_tempo_is_found_within_4_s() {
        let (frames, _) = kicks(120.0, 4.5);
        let at4 = frames.iter().find(|f| f.at >= 1_004_000).unwrap();
        assert!((at4.beat.bpm - 120.0).abs() <= 1.0, "{:?}", at4.beat);
    }

    #[test]
    fn the_beat_phase_is_near_0_on_each_kick_and_counts_on() {
        let (frames, _) = kicks(120.0, 12.0);
        // Frames within 20 ms after a kick, after 6 s: phase near 0 (or near 1, just before).
        for f in frames
            .iter()
            .filter(|f| f.at > 1_006_000 && (f.at - 1_000_000) % 500 < 20)
        {
            let p = f.beat.phase;
            assert!(p < 0.1 || p > 0.95, "phase {p} at {}", f.at);
        }
        let counts: Vec<u64> = frames.iter().map(|f| f.beat.count).collect();
        assert!(counts.windows(2).all(|w| w[1] >= w[0]));
        let late = frames
            .iter()
            .filter(|f| f.at > 1_006_000)
            .collect::<Vec<_>>();
        let span = late.last().unwrap().beat.count - late[0].beat.count;
        assert!((10..=13).contains(&span), "{span} beats in 6 s at 120 bpm");
        let last = frames.last().unwrap();
        assert!(
            last.at >= last.beat.last && last.at - last.beat.last <= 510,
            "{:?}",
            last.beat
        );
    }

    #[test]
    fn the_beat_runs_on_through_a_break() {
        // Kicks at 120 for 8 s, then 3 s of quiet noise, then kicks again: the count goes on through the
        // break at the tempo, and the phase still fits the kicks after it.
        let mut n = 5u32;
        let frames = run(14.0, |t| {
            let k = if (8.0..11.0).contains(&t) {
                0.0
            } else {
                0.7 * kick(t % 0.5)
            };
            k + 0.01 * lcg(&mut n)
        });
        let at = |ms: u64| frames.iter().find(|f| f.at >= 1_000_000 + ms).unwrap();
        let during = at(10_500).beat.count - at(8_500).beat.count;
        assert!((3..=5).contains(&during), "{during} beats in a 2 s break");
        for f in frames
            .iter()
            .filter(|f| f.at > 1_012_000 && (f.at - 1_000_000) % 500 < 20)
        {
            let p = f.beat.phase;
            assert!(p < 0.12 || p > 0.93, "phase {p} at {}", f.at);
        }
    }

    #[test]
    fn a_tempo_change_is_followed_within_6_s() {
        // 120 for 8 s, then 134 (each beat from the change on).
        let frames = run(16.0, |t| {
            let k = if t < 8.0 {
                t % 0.5
            } else {
                (t - 8.0) % (60.0 / 134.0)
            };
            0.7 * kick(k)
        });
        let f = frames.iter().find(|f| f.at >= 1_014_000).unwrap();
        assert!((f.beat.bpm - 134.0).abs() <= 1.5, "{:?}", f.beat);
    }

    #[test]
    fn a_hit_across_the_whole_mix_is_an_onset_in_every_range() {
        // Twice a second a kick, a snare's noise and a crash's at once, over a steady chord.
        let mut n = 9u32;
        let frames = run(4.0, |t| {
            let b = t % 0.5;
            let noise = lcg(&mut n);
            let chord: f32 = [220.0f32, 277.2, 329.6, 1320.0, 6000.0]
                .iter()
                .map(|f| (std::f32::consts::TAU * f * t).sin())
                .sum::<f32>()
                * 0.03;
            0.5 * kick(b) + 0.4 * noise * (-b * 25.0).exp() + chord
        });
        for range in ["bass", "mid", "midHigh", "high"] {
            let found = onsets_in(&frames, range).len();
            assert!(
                found >= 6,
                "{range}: {found} onsets for 7 hits after the first"
            );
        }
    }

    #[test]
    fn a_held_chord_has_no_onsets_once_it_sounds_and_is_present() {
        let frames = run(4.0, |t| {
            [220.0f32, 277.2, 329.6, 2000.0]
                .iter()
                .map(|f| (std::f32::consts::TAU * f * t).sin())
                .sum::<f32>()
                * 0.1
        });
        let later: usize = frames
            .iter()
            .filter(|f| f.at > 1_000_500)
            .map(|f| f.onsets.len())
            .sum();
        assert_eq!(later, 0);
        let last = frames.last().unwrap();
        assert!(last.ranges.mid.presence > 0.4, "{:?}", last.ranges);
        assert!((last.ranges.mid.rel - 1.0).abs() < 0.1, "{:?}", last.ranges);
    }

    #[test]
    fn silence_is_silent() {
        let frames = run(2.0, |_| 0.0);
        for f in &frames {
            assert!(f.onsets.is_empty() && f.level == 0.0, "{f:?}");
            assert!(f.spectrum.iter().all(|&b| b == 0.0));
            assert_eq!(f.beat, Beat::default());
        }
    }

    #[test]
    fn a_tone_lights_its_own_display_band() {
        let frames = run(1.0, |t| 0.5 * (std::f32::consts::TAU * 1000.0 * t).sin());
        let f = frames.last().unwrap();
        let loudest = f
            .spectrum
            .iter()
            .enumerate()
            .max_by(|x, y| x.1.total_cmp(y.1))
            .unwrap()
            .0;
        let want = (32.0 * (1000.0f32 / 30.0).ln() / (16_000.0f32 / 30.0).ln()) as usize;
        assert!(
            loudest.abs_diff(want) <= 1,
            "band {loudest}, not {want}: {f:?}"
        );
        assert!(f.spectrum[2] < 0.2);
        assert!(
            f.brightness > 0.45 && f.brightness < 0.65,
            "{}",
            f.brightness
        );
    }

    #[test]
    fn the_display_spectrum_is_rounded_holds_and_falls_no_faster_than_its_fall_time() {
        let frames = run(1.5, |t| {
            if t < 1.0 {
                0.5 * (std::f32::consts::TAU * 1000.0 * t).sin()
            } else {
                0.0
            }
        });
        for f in &frames {
            for &v in &f.spectrum {
                assert!(((v * DISPLAY_STEPS).round() - v * DISPLAY_STEPS).abs() < 1e-4);
            }
        }
        for w in frames.windows(2) {
            let dt = (w[1].at - w[0].at) as f32 / 1000.0;
            for b in 0..BANDS {
                let drop = w[0].spectrum[b] - w[1].spectrum[b];
                assert!(
                    drop <= dt / DISPLAY_FALL_S + 1.0 / DISPLAY_STEPS + 1e-4,
                    "band {b} fell {drop} in {dt}"
                );
            }
        }
    }

    #[test]
    fn the_display_spectrum_keeps_little_of_a_syllable_rate_modulation() {
        // Noise in one band, its loudness modulated at 4 Hz (a syllable rate): the raw band's envelope swings
        // all the way, the display's keeps under a tenth of that swing.
        let mut n = 13u32;
        let frames = run(4.0, |t| {
            let env = 0.5 + 0.5 * (std::f32::consts::TAU * 4.0 * t).sin();
            let carrier = (std::f32::consts::TAU * 1000.0 * t).sin() * (1.0 + 0.2 * lcg(&mut n));
            0.5 * env * env * carrier
        });
        let want = (32.0 * (1000.0f32 / 30.0).ln() / (16_000.0f32 / 30.0).ln()) as usize;
        let band: Vec<f32> = frames[30..].iter().map(|f| f.spectrum[want]).collect();
        let (lo, hi) = band
            .iter()
            .fold((1.0f32, 0.0f32), |(l, h), &v| (l.min(v), h.max(v)));
        let level: Vec<f32> = frames[30..].iter().map(|f| f.ranges.mid.level).collect();
        let (llo, lhi) = level
            .iter()
            .fold((1.0f32, 0.0f32), |(l, h), &v| (l.min(v), h.max(v)));
        assert!(lhi - llo > 0.3, "the raw envelope swings: {llo}..{lhi}");
        assert!(
            hi - lo <= 0.1 * (lhi - llo) + 1.0 / DISPLAY_STEPS,
            "display {lo}..{hi} against {llo}..{lhi}"
        );
    }

    #[test]
    fn every_display_band_is_read_from_at_least_a_few_bins() {
        for rate in [22_050, 44_100, 48_000, 96_000] {
            let f = Features::new(rate);
            assert_eq!(f.display_edges().len(), BANDS);
            assert!(f
                .display_edges()
                .iter()
                .all(|&(lo, hi)| hi - lo >= MIN_BINS && lo >= 1 && hi <= FFT_SIZE / 2));
        }
    }

    #[test]
    fn intensity_rises_into_loud_dense_music_and_falls_in_quiet() {
        let mut n = 17u32;
        let frames = run(40.0, |t| {
            if t < 20.0 {
                let b = t % 0.25;
                0.6 * kick(b) + 0.3 * lcg(&mut n) * (-b * 30.0).exp()
            } else {
                0.02 * lcg(&mut n)
            }
        });
        let at = |ms: u64| {
            frames
                .iter()
                .find(|f| f.at >= 1_000_000 + ms)
                .unwrap()
                .intensity
        };
        assert!(at(18_000) > 0.4, "{}", at(18_000));
        assert!(
            at(39_000) < at(18_000) * 0.6,
            "{} {}",
            at(39_000),
            at(18_000)
        );
        assert!(at(2_000) < at(18_000));
    }
}

/// By hand (`--ignored`): the features of a WAV file (TP_WAV, its path), for a look at real music; and the
/// spectrum it gives (TP_SPECTRUM, a CSV to write), for scripts/backgrounds/check-spectrum-privacy.py.
#[cfg(test)]
mod real_music {
    use super::*;
    use std::io::Write;

    /// A plain PCM WAV (16 or 24 bit), its channels mixed: (rate, samples).
    fn read_wav(path: &str) -> (u32, Vec<f32>) {
        let bytes = std::fs::read(path).unwrap();
        let find = |tag: &[u8]| bytes.windows(4).position(|w| w == tag).unwrap();
        let fmt = find(b"fmt ");
        let ch = u16::from_le_bytes([bytes[fmt + 10], bytes[fmt + 11]]) as usize;
        let rate = u32::from_le_bytes(bytes[fmt + 12..fmt + 16].try_into().unwrap());
        let bits = u16::from_le_bytes([bytes[fmt + 22], bytes[fmt + 23]]) as usize;
        let data = find(b"data") + 8;
        let step = bits / 8 * ch;
        let n = (bytes.len() - data) / step;
        let samples = (0..n)
            .map(|i| {
                let mut sum = 0.0;
                for c in 0..ch {
                    let o = data + i * step + c * bits / 8;
                    sum += match bits {
                        16 => i16::from_le_bytes([bytes[o], bytes[o + 1]]) as f32 / 32768.0,
                        24 => {
                            (i32::from_le_bytes([0, bytes[o], bytes[o + 1], bytes[o + 2]]) >> 8)
                                as f32
                                / 8_388_608.0
                        }
                        _ => panic!("{bits} bits"),
                    };
                }
                sum / ch as f32
            })
            .collect();
        (rate, samples)
    }

    /// Each 30 Hz frame of the file, with the loudest of each band before the display made it.
    fn frames_of(rate: u32, samples: &[f32], mut each: impl FnMut(u64, &[f32; BANDS], &Frame)) {
        let mut f = Features::new(rate);
        let per = rate as usize / 30;
        for (k, chunk) in samples.chunks(per).enumerate() {
            f.push(chunk);
            let raw = f.loudest;
            let at = ((k + 1) * per) as u64 * 1000 / rate as u64;
            let frame = f.frame(at);
            each(at, &raw, &frame);
        }
    }

    #[test]
    #[ignore]
    fn features_of_a_wav() {
        let (rate, samples) = read_wav(&std::env::var("TP_WAV").expect("TP_WAV"));
        let mut counts = std::collections::BTreeMap::new();
        frames_of(rate, &samples, |at, _, fr| {
            for o in &fr.onsets {
                *counts.entry((at / 10_000, o.range)).or_insert(0) += 1;
            }
            if at % 5000 < 34 {
                eprintln!(
                    "t {:>5.1}s beat {:?} intensity {:.2} level {:.2}",
                    at as f32 / 1000.0,
                    fr.beat,
                    fr.intensity,
                    fr.level
                );
            }
        });
        for ((ten, r), c) in counts {
            eprintln!(
                "{:>3}-{:<3}s {:<8} {:>4.1}/s",
                ten * 10,
                ten * 10 + 10,
                r,
                c as f32 / 10.0
            );
        }
    }

    /// Writes TP_SPECTRUM: a line of each band's low and high edge (Hz), then per frame its time (ms), the 32 bands as
    /// heard (the loudest of each since the frame before) and the 32 the display shows.
    #[test]
    #[ignore]
    fn spectrum_of_a_wav() {
        let (rate, samples) = read_wav(&std::env::var("TP_WAV").expect("TP_WAV"));
        let mut out = std::io::BufWriter::new(
            std::fs::File::create(std::env::var("TP_SPECTRUM").expect("TP_SPECTRUM")).unwrap(),
        );
        let bin_hz = rate as f32 / FFT_SIZE as f32;
        let edges: Vec<f32> = Features::new(rate)
            .display_edges
            .iter()
            .flat_map(|&(lo, hi)| [lo as f32 * bin_hz, hi as f32 * bin_hz])
            .collect();
        writeln!(
            out,
            "edges,{}",
            edges
                .iter()
                .map(|e| format!("{e:.1}"))
                .collect::<Vec<_>>()
                .join(",")
        )
        .unwrap();
        frames_of(rate, &samples, |at, raw, fr| {
            let list = |v: &[f32]| {
                v.iter()
                    .map(|x| format!("{x:.4}"))
                    .collect::<Vec<_>>()
                    .join(",")
            };
            writeln!(out, "{at},{},{}", list(raw), list(&fr.spectrum)).unwrap();
        });
    }
}
