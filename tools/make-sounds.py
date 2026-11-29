#!/usr/bin/env python3
"""Synthesize Blip's sound effects and encode them as Opus.

Everything is generated from code, so the sounds carry no third-party license.
The timings that the visuals follow are listed in TIMINGS and must match
SOUND_TIMINGS in extension.js:
  - foam: the blip lands (thud) at FOAM_LAND seconds.
  - shutter: one camera flash at each PAPARAZZI_FLASHES offset.
  - shatter: the impact is at 0 s; cracks spread over the first 0.25 s.

Usage: tools/make-sounds.py [output-dir]   (default: sounds/)
Needs python3 and ffmpeg with libopus.
"""
import math
import os
import random
import struct
import subprocess
import sys
import tempfile
import wave

RATE = 48000
FOAM_LAND = 0.18
PAPARAZZI_FLASHES = [0.0, 0.12, 0.2, 0.37, 0.45, 0.66, 0.74, 0.83, 1.08, 1.2]


def silence(seconds):
    n = int(seconds * RATE)
    return [0.0] * n, [0.0] * n


def add(track, start, mono, pan=0.0, gain=1.0):
    """Mix a mono signal into a stereo track at start seconds with equal-power pan (-1..1)."""
    left, right = track
    angle = (pan + 1) * math.pi / 4
    gl, gr = math.cos(angle) * gain, math.sin(angle) * gain
    offset = int(start * RATE)
    for i, value in enumerate(mono):
        j = offset + i
        if j >= len(left):
            break
        left[j] += value * gl
        right[j] += value * gr


def noise(seconds, rng):
    return [rng.uniform(-1, 1) for _ in range(int(seconds * RATE))]


def lowpass(signal, cutoff):
    """One-pole lowpass; cutoff may be a function of the sample index."""
    out, y = [], 0.0
    for i, x in enumerate(signal):
        fc = cutoff(i) if callable(cutoff) else cutoff
        a = 1 - math.exp(-2 * math.pi * fc / RATE)
        y += a * (x - y)
        out.append(y)
    return out


def highpass(signal, cutoff):
    low = lowpass(signal, cutoff)
    return [x - l for x, l in zip(signal, low)]


def bandpass(signal, center, q):
    """RBJ biquad bandpass (constant peak gain)."""
    w = 2 * math.pi * center / RATE
    alpha = math.sin(w) / (2 * q)
    b0, b2 = alpha, -alpha
    a0, a1, a2 = 1 + alpha, -2 * math.cos(w), 1 - alpha
    out, x1, x2, y1, y2 = [], 0.0, 0.0, 0.0, 0.0
    for x in signal:
        y = (b0 * x + b2 * x2 - a1 * y1 - a2 * y2) / a0
        out.append(y)
        x2, x1, y2, y1 = x1, x, y1, y
    return out


def envelope(signal, attack, decay):
    """Linear attack, exponential decay (decay = time constant in seconds)."""
    out = []
    na = max(1, int(attack * RATE))
    for i, x in enumerate(signal):
        t = i / RATE
        gain = i / na if i < na else math.exp(-(t - attack) / decay)
        out.append(x * gain)
    return out


def tone(seconds, freq, phase=0.0):
    f = freq if callable(freq) else (lambda _t: freq)
    out, p = [], phase
    for i in range(int(seconds * RATE)):
        p += 2 * math.pi * f(i / RATE) / RATE
        out.append(math.sin(p))
    return out


def ping(freq, decay, rng):
    """A glass shard: a few inharmonic partials with fast decay."""
    seconds = min(0.6, decay * 6)
    out = [0.0] * int(seconds * RATE)
    for ratio, level in ((1.0, 1.0), (2.32, 0.5), (4.25, 0.25), (6.1, 0.12)):
        partial = envelope(tone(seconds, freq * ratio, rng.uniform(0, 6.28)), 0.0008, decay / ratio ** 0.5)
        for i, v in enumerate(partial):
            out[i] += v * level
    return out


def shatter():
    rng = random.Random(7)
    track = silence(1.6)
    # Impact: a sharp broadband crack and a short low thump.
    add(track, 0, envelope(highpass(noise(0.12, rng), 1500), 0.0005, 0.018), gain=0.9)
    add(track, 0, envelope(tone(0.15, lambda t: 120 - 300 * t), 0.001, 0.035), gain=0.55)
    # The pane giving way: bright noise that thins out.
    add(track, 0.004, envelope(bandpass(noise(0.5, rng), 5200, 0.7), 0.002, 0.09), gain=0.8)
    # Shards: dense at first, then pieces falling and landing.
    for _ in range(70):
        start = min(1.25, rng.expovariate(1 / 0.22))
        freq = rng.uniform(2600, 8500)
        level = 0.5 * math.exp(-start * 1.2) + 0.08
        add(track, start, ping(freq, rng.uniform(0.03, 0.14), rng), pan=rng.uniform(-0.8, 0.8), gain=level * 0.35)
    # A few late, softer bounces of larger pieces.
    for start in (0.62, 0.8, 1.02):
        add(track, start, ping(rng.uniform(1800, 3200), 0.09, rng), pan=rng.uniform(-0.6, 0.6), gain=0.1)
    return track


def foam():
    rng = random.Random(3)
    track = silence(0.75)
    # The fall: soft air, darkening as it nears the surface.
    fall = noise(FOAM_LAND + 0.02, rng)
    n = len(fall)
    fall = lowpass(fall, lambda i: 1400 - 1000 * i / n)
    fall = [x * (i / n) ** 1.5 for i, x in enumerate(fall)]
    add(track, 0, fall, gain=0.5)
    # Landing: a muffled, cushioned thud.
    add(track, FOAM_LAND, envelope(tone(0.2, lambda t: 140 - 160 * t), 0.006, 0.045), gain=0.6)
    add(track, FOAM_LAND, envelope(lowpass(noise(0.25, rng), 600), 0.004, 0.05), gain=0.7)
    # Settling: tiny soft bubbles popping.
    for _ in range(14):
        start = FOAM_LAND + 0.03 + rng.uniform(0, 0.45)
        f0 = rng.uniform(700, 1600)
        pop = envelope(tone(0.03, lambda t, f0=f0: f0 * (1 + 8 * t)), 0.002, 0.006)
        add(track, start, pop, pan=rng.uniform(-0.5, 0.5), gain=rng.uniform(0.03, 0.08))
    return track


def beep():
    track = silence(0.22)
    add(track, 0, envelope(tone(0.22, 1046.5), 0.008, 0.05), gain=0.32)
    add(track, 0, envelope(tone(0.22, 2093), 0.008, 0.025), gain=0.05)
    return track


def shutter_click(rng):
    """A mirror-up/mirror-down camera click, about 60 ms."""
    out = [0.0] * int(0.09 * RATE)
    first = envelope(bandpass(noise(0.02, rng), 3500, 1.2), 0.0003, 0.003)
    body = envelope(bandpass(noise(0.03, rng), 900, 1.5), 0.001, 0.008)
    second = envelope(bandpass(noise(0.02, rng), 2800, 1.2), 0.0003, 0.004)
    for signal, start, level in ((first, 0, 1.0), (body, 0.002, 0.5), (second, 0.045, 0.6)):
        offset = int(start * RATE)
        for i, v in enumerate(signal):
            if offset + i < len(out):
                out[offset + i] += v * level
    return out


def shutter():
    rng = random.Random(11)
    track = silence(1.45)
    for k, start in enumerate(PAPARAZZI_FLASHES):
        pan = rng.uniform(-0.75, 0.75)
        add(track, start, shutter_click(rng), pan=pan, gain=rng.uniform(0.9, 1.4))
        # Flash discharge: a tiny bright tick right as the shutter opens.
        add(track, start + 0.001, envelope(highpass(noise(0.01, rng), 6000), 0.0002, 0.0015), pan=pan, gain=0.25)
        # Recharge whine after some flashes, very quiet.
        if k % 3 == 2:
            whine = envelope(tone(0.18, lambda t: 5200 + 4000 * t), 0.02, 0.06)
            add(track, start + 0.05, whine, pan=pan, gain=0.012)
    return track


def poof():
    rng = random.Random(5)
    track = silence(0.3)
    sweep = noise(0.3, rng)
    n = len(sweep)
    sweep = lowpass(sweep, lambda i: 2400 * (1 - i / n) + 200)
    add(track, 0, envelope(sweep, 0.015, 0.06), gain=0.45)
    return track


def normalize(track, peak):
    left, right = track
    top = max(max(abs(v) for v in left), max(abs(v) for v in right)) or 1
    scale = peak / top
    return [v * scale for v in left], [v * scale for v in right]


def encode(track, path, peak):
    left, right = normalize(track, peak)
    # Short fade at the end so nothing clicks off.
    fade = int(0.01 * RATE)
    for i in range(fade):
        g = i / fade
        left[-1 - i] *= g
        right[-1 - i] *= g
    with tempfile.NamedTemporaryFile(suffix='.wav', delete=False) as tmp:
        wav_path = tmp.name
    try:
        with wave.open(wav_path, 'wb') as wav:
            wav.setnchannels(2)
            wav.setsampwidth(2)
            wav.setframerate(RATE)
            frames = bytearray()
            for l, r in zip(left, right):
                frames += struct.pack('<hh', int(max(-1, min(1, l)) * 32767), int(max(-1, min(1, r)) * 32767))
            wav.writeframes(bytes(frames))
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', wav_path, '-c:a', 'libopus', '-b:a', '96k',
                        '-application', 'audio', '-map_metadata', '-1', path], check=True)
    finally:
        os.unlink(wav_path)


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), '..', 'sounds')
    os.makedirs(out, exist_ok=True)
    # Peaks are set by ear: the shatter is the loudest, the beep and poof stay soft.
    for name, make, peak in (('shatter', shatter, 0.85), ('foam', foam, 0.6), ('beep', beep, 0.45),
                             ('shutter', shutter, 0.75), ('poof', poof, 0.4)):
        encode(make(), os.path.join(out, f'{name}.opus'), peak)
        print(f'{name}.opus')


if __name__ == '__main__':
    main()
