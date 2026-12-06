//! A made-up beat for `harness.playSound` (sound.rs): a WAV file, 16-bit PCM at 48 kHz, mono, of a clear
//! pattern at 120 bpm: a kick (a sine thump falling from about 115 Hz to 55 Hz, dying away) on every
//! beat, and a hi-hat (a burst of noise high-passed at 2.5 kHz, dying away over 35 ms) on each
//! off-beat. The kick's sound is all in the low bands and the hi-hat's all in the high ones, about as
//! strong there as the kick in the low ones (a softer hi-hat, noise differenced twice at a third of the
//! kick, stayed under the pages' floor for the high group: no high onsets on Windows), so a page that
//! hears it through the system's capture finds onsets in both groups, apart. The same bytes every time (the noise is a fixed sequence).

/// Samples a second.
pub const RATE: u32 = 48_000;
/// A beat's length, s (120 bpm).
pub const BEAT: f64 = 0.5;
/// The longest a beat file may be, s.
pub const LONGEST: f64 = 60.0;

/// The kick `t` s after its beat's start: a sine falling from 115 Hz to 55 Hz in its first tens of ms,
/// dying away, rising over 3 ms (no click: a click is heard in every band) and faded out by the next beat.
fn kick(t: f64) -> f64 {
    let tau = std::f64::consts::TAU;
    // The phase of a frequency of 55 + 60 e^(-35 t) Hz, integrated from 0.
    let phase = tau * (55.0 * t + 60.0 / 35.0 * (1.0 - (-35.0 * t).exp()));
    let rise = (t / 0.003).min(1.0);
    let fade = ((BEAT - t) / 0.02).clamp(0.0, 1.0);
    phase.sin() * (-9.0 * t).exp() * rise * fade
}

/// The hi-hat's loudness `t` s after its off-beat: rising over 0.5 ms, dying away over 35 ms, gone
/// (faded) by 120 ms.
fn hat(t: f64) -> f64 {
    if t >= HAT_LONG {
        return 0.0;
    }
    (t / 0.0005).min(1.0) * (-t / 0.035).exp() * ((HAT_LONG - t) / 0.02).min(1.0)
}

/// How long a hi-hat lasts, s.
const HAT_LONG: f64 = 0.12;
/// The hi-hat's noise is high-passed at this, Hz (twice: 12 dB an octave below it).
const HAT_HZ: f64 = 2500.0;
/// The hi-hat's loudness against the kick's.
const HAT_GAIN: f64 = 5.0;

/// The beat's samples, -1 to 1, its loudest at `volume` (0 to 1): `seconds` long (at most LONGEST).
pub fn samples(seconds: f64, volume: f64) -> Vec<f64> {
    let n = (seconds.clamp(0.0, LONGEST) * RATE as f64).round() as usize;
    let mut noise: u32 = 0x1234_5678;
    // White noise through two one-pole high-passes at HAT_HZ: flat above it, 12 dB an octave down below,
    // so the hi-hat is in the high bands (above 1.5 kHz) and hardly in the middle ones.
    let a = 1.0 / (1.0 + std::f64::consts::TAU * HAT_HZ / RATE as f64);
    let (mut x1, mut y1, mut z1) = (0.0f64, 0.0f64, 0.0f64);
    let mut out: Vec<f64> = (0..n)
        .map(|i| {
            let t = i as f64 / RATE as f64;
            noise = noise.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let x = (noise >> 8) as f64 / (1u32 << 24) as f64 - 0.5;
            let y = a * (y1 + x - x1);
            let z = a * (z1 + y - y1);
            (x1, y1, z1) = (x, y, z);
            let off = t - BEAT / 2.0;
            let hat = if off >= 0.0 { hat(off % BEAT) } else { 0.0 };
            kick(t % BEAT) + HAT_GAIN * z * hat
        })
        .collect();
    let peak = out.iter().fold(0.0f64, |m, s| m.max(s.abs()));
    let scale = if peak > 0.0 {
        volume.clamp(0.0, 1.0) / peak
    } else {
        0.0
    };
    for s in &mut out {
        *s *= scale;
    }
    out
}

/// `samples` as a WAV file's bytes: 16-bit PCM, mono, at RATE.
pub fn wav(samples: &[f64]) -> Vec<u8> {
    let data = (samples.len() * 2) as u32;
    let mut out = Vec::with_capacity(44 + data as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&1u16.to_le_bytes()); // mono
    out.extend_from_slice(&RATE.to_le_bytes());
    out.extend_from_slice(&(RATE * 2).to_le_bytes()); // bytes a second
    out.extend_from_slice(&2u16.to_le_bytes()); // bytes a frame
    out.extend_from_slice(&16u16.to_le_bytes()); // bits a sample
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data.to_le_bytes());
    for s in samples {
        // Truncated toward zero: never louder than the volume.
        let v = (s.clamp(-1.0, 1.0) * i16::MAX as f64) as i16;
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

/// The beat's WAV file: `seconds` long, its loudest at `volume`.
pub fn beat_wav(seconds: f64, volume: f64) -> Vec<u8> {
    wav(&samples(seconds, volume))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn u32_at(b: &[u8], at: usize) -> u32 {
        u32::from_le_bytes(b[at..at + 4].try_into().unwrap())
    }

    fn u16_at(b: &[u8], at: usize) -> u16 {
        u16::from_le_bytes(b[at..at + 2].try_into().unwrap())
    }

    fn pcm(b: &[u8]) -> Vec<f64> {
        b[44..]
            .chunks(2)
            .map(|c| i16::from_le_bytes([c[0], c[1]]) as f64 / i16::MAX as f64)
            .collect()
    }

    /// The low part: a one-pole low-pass at 200 Hz.
    fn low(x: &[f64]) -> Vec<f64> {
        let a = 1.0 - (-std::f64::consts::TAU * 200.0 / RATE as f64).exp();
        let mut y = 0.0;
        x.iter()
            .map(|s| {
                y += a * (s - y);
                y
            })
            .collect()
    }

    /// The high part: the samples differenced twice.
    fn high(x: &[f64]) -> Vec<f64> {
        (0..x.len())
            .map(|i| {
                if i < 2 {
                    0.0
                } else {
                    x[i] - 2.0 * x[i - 1] + x[i - 2]
                }
            })
            .collect()
    }

    /// The mean loudness of `x` from `from` s to `to` s.
    fn mean(x: &[f64], from: f64, to: f64) -> f64 {
        let a = ((from.max(0.0)) * RATE as f64) as usize;
        let b = ((to * RATE as f64) as usize).min(x.len());
        if b <= a {
            return 0.0;
        }
        x[a..b].iter().map(|s| s.abs()).sum::<f64>() / (b - a) as f64
    }

    #[test]
    fn the_file_is_16_bit_pcm_at_48_khz_and_as_long_as_asked() {
        let b = beat_wav(6.0, 0.5);
        assert_eq!(&b[0..4], b"RIFF");
        assert_eq!(&b[8..16], b"WAVEfmt ");
        assert_eq!(u16_at(&b, 20), 1, "PCM");
        assert_eq!(u16_at(&b, 22), 1, "mono");
        assert_eq!(u32_at(&b, 24), 48_000);
        assert_eq!(u32_at(&b, 28), 96_000);
        assert_eq!(u16_at(&b, 34), 16);
        assert_eq!(&b[36..40], b"data");
        assert_eq!(u32_at(&b, 40) as usize, 6 * 48_000 * 2);
        assert_eq!(b.len(), 44 + 6 * 48_000 * 2);
        assert_eq!(u32_at(&b, 4) as usize, b.len() - 8);
        assert_eq!(beat_wav(2.5, 0.5).len(), 44 + 120_000 * 2);
        assert_eq!(beat_wav(1000.0, 0.5).len(), 44 + 60 * 48_000 * 2);
    }

    #[test]
    fn its_peak_is_the_volume_and_never_over() {
        for volume in [0.1, 0.5, 1.0] {
            let x = pcm(&beat_wav(3.0, volume));
            let peak = x.iter().fold(0.0f64, |m, s| m.max(s.abs()));
            assert!(peak <= volume + 1e-9, "{volume}: peak {peak}");
            assert!(peak > volume * 0.99, "{volume}: peak {peak}");
        }
        assert!(pcm(&beat_wav(1.0, 0.0)).iter().all(|s| *s == 0.0));
    }

    #[test]
    fn the_same_bytes_every_time() {
        assert_eq!(beat_wav(2.0, 0.5), beat_wav(2.0, 0.5));
    }

    /// A kick at every beat, in the low part and not the high one; a hi-hat at every off-beat, in the
    /// high part and not the low one; each a sudden rise against the moment before it.
    #[test]
    fn kicks_on_the_beats_and_hi_hats_on_the_off_beats() {
        let x = pcm(&beat_wav(6.0, 0.5));
        let (lo, hi) = (low(&x), high(&x));
        let kick_low = mean(&lo, 0.005, 0.035);
        let hat_high = mean(&hi, 0.255, 0.265);
        assert!(kick_low > 0.05, "kick's low {kick_low}");
        for k in 0..12 {
            let t = k as f64 * BEAT;
            let before = mean(&lo, t - 0.02, t - 0.002);
            let at = mean(&lo, t + 0.005, t + 0.035);
            assert!(at > 0.8 * kick_low, "beat {k}: low {at}");
            assert!(
                at > 10.0 * before,
                "beat {k}: low {at} against {before} before"
            );
            let high_at_kick = mean(&hi, t, t + 0.035);
            assert!(
                high_at_kick < 0.02 * hat_high,
                "beat {k}: high {high_at_kick} at the kick"
            );

            let h = t + BEAT / 2.0;
            let before = mean(&hi, h - 0.02, h - 0.002);
            let at = mean(&hi, h + 0.001, h + 0.011);
            assert!(at > 0.8 * hat_high, "off-beat {k}: high {at}");
            assert!(
                at > 10.0 * before,
                "off-beat {k}: high {at} against {before} before"
            );
            // The low part at the hi-hat is the kick's tail, well under the kick's own.
            let low_at_hat = mean(&lo, h + 0.001, h + 0.011);
            assert!(
                low_at_hat < 0.15 * kick_low,
                "off-beat {k}: low {low_at_hat}"
            );
        }
    }
}
