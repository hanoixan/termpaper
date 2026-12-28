"""Checks that the display spectrum Termpaper sends background pages cannot be made back into speech.

Speech (a WAV given, or spoken by the system's own voice) goes through Termpaper's analyzer (the Rust
test sound_features::real_music::spectrum_of_a_wav, run in WSL or natively), which writes, per 30 Hz frame,
the 32 bands as heard and as the display shows them. Each set of bands is made back into sound by the
best simple attack, a noise vocoder (each band's envelope on noise filtered to that band), and the result
scored against the speech with STOI (short-time objective intelligibility, 0 to 1; about 0.45 and below
is mostly not understood, 0.7 and above mostly understood).

The floor is the speech's average spectrum alone, which carries none of its timing. The bands as heard
must rebuild well above it (at least 0.08 more: the attack works), and the display no more than it (at
most 0.02 above: the display keeps nothing of the speech's timing).

    pip install numpy scipy pystoi
    python scripts/backgrounds/check-spectrum-privacy.py [speech.wav]

Without a WAV, Windows speaks one (System.Speech, no window shown). Prints both scores; exits 1 if a bar
is missed.
"""

import csv
import os
import subprocess
import sys
import tempfile

import numpy as np
from scipy.io import wavfile
from scipy.signal import butter, sosfiltfilt, resample_poly
from pystoi import stoi

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
RAW_ABOVE_FLOOR = 0.08
DISPLAY_ABOVE_FLOOR = 0.02
TEXT = (
    "The quick brown fox jumps over the lazy dog. Please call Stella and ask her to bring these things "
    "with her from the store: six spoons of fresh snow peas, five thick slabs of blue cheese, and maybe a "
    "snack for her brother Bob. We also need a small plastic snake and a big toy frog for the kids."
)
NO_WINDOW = 0x08000000


def speak(path):
    """Speech from the system's voice, 48 kHz mono 16 bit."""
    script = (
        "Add-Type -AssemblyName System.Speech;"
        "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer;"
        "$f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(48000, 'Sixteen', 'Mono');"
        f"$s.SetOutputToWaveFile('{path}', $f); $s.Speak('{TEXT}'); $s.Dispose()"
    )
    subprocess.run(
        ["powershell", "-NoProfile", "-NonInteractive", "-Command", script],
        check=True,
        creationflags=NO_WINDOW if os.name == "nt" else 0,
    )


def to_wsl(path):
    drive, rest = os.path.splitdrive(os.path.abspath(path))
    return f"/mnt/{drive[0].lower()}{rest.replace(os.sep, '/')}"


def spectra(wav, out):
    """Termpaper's bands for the WAV, through its own analyzer."""
    test = "sound_features::real_music::spectrum_of_a_wav"
    if os.name == "nt":
        cmd = (
            f"cd {to_wsl(os.path.join(REPO, 'src-tauri'))} && TP_WAV={to_wsl(wav)} TP_SPECTRUM={to_wsl(out)} "
            f"CARGO_TARGET_DIR=$HOME/termpaper-target cargo test --release --lib {test} -- --ignored --exact"
        )
        run = ["wsl.exe", "-e", "bash", "-lc", cmd]
        flags = NO_WINDOW
    else:
        run = ["cargo", "test", "--release", "--lib", test, "--", "--ignored", "--exact"]
        flags = 0
    env = dict(os.environ, TP_WAV=wav, TP_SPECTRUM=out)
    cwd = os.path.join(REPO, "src-tauri")
    subprocess.run(run, check=True, env=env, cwd=cwd, creationflags=flags, stdout=subprocess.DEVNULL)
    with open(out, newline="") as f:
        rows = list(csv.reader(f))
    edges = np.array(rows[0][1:], float).reshape(-1, 2)
    data = np.array(rows[1:], float)
    n = edges.shape[0]
    return edges, data[:, 0] / 1000.0, data[:, 1 : 1 + n], data[:, 1 + n : 1 + 2 * n]


def amplitudes(edges, bands):
    """The bands back to amplitudes, as an attacker who knows the scale would: 0 to 1 is -70 to -10 dB,
    tilted up 3 dB an octave from 1 kHz (src-tauri/src/sound_features.rs, db_to_unit and DISPLAY_TILT_DB)."""
    centers = edges.mean(axis=1)
    tilt = 3.0 * np.log2(centers / 1000.0)
    db = bands * 60.0 - 70.0 - tilt
    return np.where(bands > 0, 10 ** (db / 20.0), 0.0)


def vocode(edges, times, bands, rate, length):
    """Each band's envelope on noise filtered to that band."""
    rng = np.random.default_rng(1)
    t = np.arange(length) / rate
    out = np.zeros(length)
    for b, (lo, hi) in enumerate(edges):
        hi = min(hi, rate / 2 * 0.98)
        if hi <= lo:
            continue
        sos = butter(4, [lo, hi], btype="band", fs=rate, output="sos")
        carrier = sosfiltfilt(sos, rng.standard_normal(length))
        carrier /= np.sqrt(np.mean(carrier**2)) + 1e-12
        out += carrier * np.interp(t, times, bands[:, b])
    return out


def main():
    work = tempfile.mkdtemp(prefix="tp-privacy-")
    wav = sys.argv[1] if len(sys.argv) > 1 else os.path.join(work, "speech.wav")
    if len(sys.argv) < 2:
        speak(wav)
    rate, speech = wavfile.read(wav)
    speech = speech.astype(float)
    if speech.ndim > 1:
        speech = speech.mean(axis=1)
    speech /= np.abs(speech).max() + 1e-12
    if rate != 48000:
        speech = resample_poly(speech, 48000, rate)
        rate = 48000
        wavfile.write(os.path.join(work, "speech48.wav"), rate, (speech * 32767).astype(np.int16))
        wav = os.path.join(work, "speech48.wav")
    edges, times, raw, display = spectra(wav, os.path.join(work, "spectrum.csv"))
    scores = {}
    # The floor: the speech's average spectrum alone, held through, which carries nothing of its timing.
    steady = np.repeat(amplitudes(edges, raw).mean(axis=0, keepdims=True), len(times), axis=0)
    for name, amps in (
        ("as heard", amplitudes(edges, raw)),
        ("display", amplitudes(edges, display)),
        ("of no timing (floor)", steady),
    ):
        rebuilt = vocode(edges, times, amps, rate, len(speech))
        scores[name] = stoi(speech, rebuilt, rate, extended=False)
        print(f"STOI of the bands {name}: {scores[name]:.3f}")
    floor = scores["of no timing (floor)"]
    ok = scores["as heard"] >= floor + RAW_ABOVE_FLOOR and scores["display"] <= floor + DISPLAY_ABOVE_FLOOR
    print(
        "ok"
        if ok
        else f"missed: as heard must be {RAW_ABOVE_FLOOR} above the floor, the display at most {DISPLAY_ABOVE_FLOOR}"
    )
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
