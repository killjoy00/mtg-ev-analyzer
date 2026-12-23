"""Original stereo score, voice processing and loudness for the narrated Shorts.

Everything is synthesized here, so there are no samples or licensed tracks to clear.
The same plan always produces the same mix.
"""

import math

import numpy as np
from scipy.io import wavfile
from scipy.ndimage import maximum_filter1d, minimum_filter1d, uniform_filter1d
from scipy.signal import butter, fftconvolve, lfilter, resample_poly, sosfilt

RATE = 48000
FPS = 30
TARGET_LUFS = -14.0
CEILING_DB = -1.5
VOICE_LUFS = -16.0
# Phones play almost nothing below 350 Hz, so the music level is set on what is left above it.
PHONE_HZ = 350
BED_PHONE_LUFS = -22.5  # Between phrases. The duck takes it lower while the narrator speaks.
DUCK_DB = 5.5
LEAD_IN = 0.04  # A hit on the first sample makes the AAC encoder overshoot full scale.
STEP = 48  # One millisecond control rate for gain envelopes.

# Tempo, then one chord per bar as MIDI notes with the bass root first.
SCORES = [
    (104, [[45, 60, 64, 67, 71], [41, 60, 64, 67, 69], [48, 59, 62, 64, 67], [43, 59, 62, 65, 69]]),
    (100, [[50, 60, 64, 65, 69], [43, 59, 62, 64, 69], [48, 59, 62, 64, 67], [45, 60, 64, 67, 71]]),
    (108, [[40, 59, 62, 66, 67], [48, 59, 62, 64, 67], [43, 59, 62, 66, 69], [50, 57, 61, 64, 66]]),
]


def db(x):
    return 10 ** (x / 20)


def hz(note):
    return 440 * 2 ** ((note - 69) / 12)


# --- Filters and loudness -------------------------------------------------------------


def biquad(kind, freq, gain=0.0, q=0.707):
    """RBJ peaking and shelving filters."""
    a = 10 ** (gain / 40)
    w = 2 * math.pi * freq / RATE
    c, s = math.cos(w), math.sin(w) / (2 * q)
    if kind == "peak":
        b0, b1, b2 = 1 + s * a, -2 * c, 1 - s * a
        a0, a1, a2 = 1 + s / a, -2 * c, 1 - s / a
    elif kind == "highshelf":
        k = 2 * math.sqrt(a) * s
        b0, b1, b2 = a * (a + 1 + (a - 1) * c + k), -2 * a * (a - 1 + (a + 1) * c), a * (a + 1 + (a - 1) * c - k)
        a0, a1, a2 = a + 1 - (a - 1) * c + k, 2 * (a - 1 - (a + 1) * c), a + 1 - (a - 1) * c - k
    else:
        raise ValueError("Unknown filter")
    return np.array([[b0 / a0, b1 / a0, b2 / a0, 1, a1 / a0, a2 / a0]])


def eq(x, *stages):
    return sosfilt(np.concatenate(stages), x, axis=0)


def pass_band(x, low=None, high=None, order=2):
    if low and high:
        sos = butter(order, [low, high], "bandpass", fs=RATE, output="sos")
    else:
        sos = butter(order, low or high, "highpass" if low else "lowpass", fs=RATE, output="sos")
    return sosfilt(sos, x, axis=0)


def k_weight(x):
    """ITU-R BS.1770 weighting. These coefficients are defined for 48 kHz."""
    y = lfilter([1.53512485958697, -2.69169618940638, 1.19839281085285],
                [1, -1.69065929318241, 0.73248077421585], x, axis=0)
    return lfilter([1, -2, 1], [1, -1.99004745483398, 0.99007225036621], y, axis=0)


def block_power(x):
    """Mean square of overlapping 400 ms blocks, summed over channels."""
    x = x[:, None] if x.ndim == 1 else x
    n, hop = int(0.4 * RATE), int(0.1 * RATE)
    if len(x) < n:
        x = np.pad(x, ((0, n - len(x)), (0, 0)))
    total = np.concatenate([[0], np.cumsum((k_weight(x) ** 2).sum(axis=1))])
    starts = np.arange(0, len(x) - n + 1, hop)
    return (total[starts + n] - total[starts]) / n


def loudness(x):
    """Integrated loudness in LUFS with both BS.1770 gates."""
    power = block_power(x)
    level = -0.691 + 10 * np.log10(np.maximum(power, 1e-12))
    keep = level > -70
    if not keep.any():
        return -math.inf
    gate = -0.691 + 10 * math.log10(power[keep].mean()) - 10
    return -0.691 + 10 * math.log10(power[keep & (level > gate)].mean())


def true_peak(x):
    return float(np.max(np.abs(resample_poly(x, 4, 1, axis=0))))


def smooth(gain_db, attack, release):
    """Follow a control-rate gain curve, falling at the attack rate and rising at release."""
    a, r = math.exp(-1 / (attack * 1000)), math.exp(-1 / (release * 1000))
    out = np.empty_like(gain_db)
    g = float(gain_db[0])
    for i, target in enumerate(gain_db):
        k = a if target < g else r
        g = k * g + (1 - k) * target
        out[i] = g
    return out


def level_db(x, window=0.01):
    """RMS level at the control rate."""
    power = uniform_filter1d(x * x, max(1, int(window * RATE)))
    return 10 * np.log10(np.maximum(power[::STEP], 1e-10))


def at_audio_rate(gain_db, n):
    return db(np.interp(np.arange(n), np.arange(len(gain_db)) * STEP, gain_db))


# --- Voice ----------------------------------------------------------------------------


def voice_chain(y):
    """Clean, even out and match one phrase. Phrases are generated separately, so each
    one gets the same loudness, including names that last under half a second."""
    y = pass_band(np.asarray(y, dtype=float), low=80)
    y = eq(y, biquad("peak", 260, -2, 0.9), biquad("peak", 3200, 2, 0.8), biquad("highshelf", 8500, 1.5))
    y = y / max(1e-6, np.sqrt(np.mean(y * y)))
    level = level_db(y)
    over = np.maximum(0, level + 2)
    y = y * at_audio_rate(smooth(-over * (1 - 1 / 2.5), 0.004, 0.09), len(y))
    sibilance = pass_band(y, low=5200)
    excess = np.maximum(0, level_db(sibilance, 0.004) - level_db(y, 0.02) + 5)
    y = y - sibilance * (1 - at_audio_rate(smooth(-np.minimum(excess, 6), 0.001, 0.04), len(y)))
    y = y * db(VOICE_LUFS - (-0.691 + 10 * math.log10(max(1e-12, np.max(block_power(y))))) + 1.5)
    peak = np.max(np.abs(y))
    return y * min(1, db(-3) / peak)


# --- Instruments ----------------------------------------------------------------------


class Score:
    """A stereo canvas with a dry bus and a shared reverb send."""

    def __init__(self, seconds, seed):
        self.n = int(round(seconds * RATE))
        self.dry = np.zeros((self.n + RATE * 2, 2))
        self.wet = np.zeros_like(self.dry)
        self.rng = np.random.default_rng(seed)

    def play(self, start, mono, gain=1.0, pan=0.0, send=0.0):
        k = max(0, int(round(start * RATE)))
        mono = mono[: max(0, len(self.dry) - k)]
        angle = (pan + 1) * math.pi / 4
        both = np.outer(mono, [math.cos(angle), math.sin(angle)]) * gain * math.sqrt(2)
        self.dry[k : k + len(mono)] += both
        if send:
            self.wet[k : k + len(mono)] += both * send

    def t(self, seconds):
        return np.arange(int(seconds * RATE)) / RATE

    def noise(self, seconds):
        return self.rng.standard_normal(int(seconds * RATE))

    def finish(self):
        t = self.t(1.1)
        room = self.rng.standard_normal((len(t), 2)) * np.exp(-t * 5.2)[:, None]
        room = pass_band(room, low=220, high=5200)
        room /= np.sqrt((room**2).sum(axis=0))
        wet = np.stack([fftconvolve(self.wet[:, c], room[:, c])[: len(self.wet)] for c in (0, 1)], axis=1)
        return (self.dry + 0.5 * wet)[: self.n]


def ramp(x, attack=0.003, release=0.03):
    a, r = min(len(x), int(attack * RATE)), min(len(x), int(release * RATE))
    x[:a] *= np.linspace(0, 1, a)
    x[len(x) - r :] *= np.linspace(1, 0, r)
    return x


def keys(s, note, seconds, bright=1.0):
    """FM electric piano: a warm body with a short bell-like tine on top."""
    t, f = s.t(seconds), hz(note)
    body = np.sin(2 * np.pi * f * t + 0.9 * bright * np.exp(-t * 3.2) * np.sin(2 * np.pi * f * t))
    tine = np.sin(2 * np.pi * f * t + 0.35 * bright * np.exp(-t * 16) * np.sin(2 * np.pi * f * 14 * t))
    return ramp((0.75 * body + 0.35 * tine) * np.exp(-t * 1.9), 0.004, 0.06)


def pad(s, note, seconds):
    t, f = s.t(seconds), hz(note)
    x = sum(np.sin(2 * np.pi * f * h * d * t + p) / h**1.6
            for h in (1, 2, 3, 4) for d, p in ((0.9965, 0.4), (1.0035, 2.1)))
    return ramp(x / 3, min(0.35, seconds / 3), min(0.4, seconds / 3))


def bass(s, note, seconds):
    t, f = s.t(seconds), hz(note)
    x = np.sin(2 * np.pi * f * t) + 0.28 * np.sin(4 * np.pi * f * t) + 0.1 * np.sin(6 * np.pi * f * t)
    return ramp(np.tanh(1.3 * x) * np.exp(-t * 2.2), 0.006, 0.05)


def bell(s, note, seconds):
    t, f = s.t(seconds), hz(note)
    x = sum(a * np.sin(2 * np.pi * f * h * t) * np.exp(-t * d)
            for h, a, d in ((1, 1, 3.2), (2.76, 0.35, 6), (5.4, 0.14, 11)))
    return ramp(x, 0.002, 0.05)


def kick(s):
    t = s.t(0.26)
    phase = 2 * np.pi * (47 * t + (118 - 47) / 32 * (1 - np.exp(-32 * t)))
    return ramp(np.sin(phase) * np.exp(-t * 13) + 0.12 * s.noise(0.26) * np.exp(-t * 420), 0.001, 0.02)


def snare(s):
    t = s.t(0.2)
    crack = pass_band(s.noise(0.2), low=1300, high=7200) * np.exp(-t * 26)
    return ramp(0.55 * crack + 0.32 * np.sin(2 * np.pi * 188 * t) * np.exp(-t * 32), 0.001, 0.02)


def hat(s, seconds=0.05):
    t = s.t(seconds)
    return ramp(pass_band(s.noise(seconds), low=7600) * np.exp(-t * 3.4 / seconds), 0.001, 0.008)


def flick(s):
    """A card snapped onto the table."""
    t = s.t(0.16)
    slide = pass_band(s.noise(0.16), low=1800, high=6500) * np.minimum(1, t / 0.07) ** 2 * np.exp(-np.maximum(0, t - 0.07) * 70)
    snap = np.zeros_like(t)
    k = int(0.072 * RATE)
    u = t[: len(t) - k]
    snap[k:] = (0.8 * np.sin(2 * np.pi * 310 * u) + pass_band(s.noise(0.16), low=900)[: len(u)] * 0.6) * np.exp(-u * 95)
    return ramp(0.5 * slide + snap, 0.002, 0.02)


def tick(s, freq):
    t = s.t(0.07)
    return ramp((np.sin(2 * np.pi * freq * t) + 0.4 * np.sin(2 * np.pi * freq * 2.42 * t)) * np.exp(-t * 75), 0.001, 0.01)


def riser(s, seconds):
    t = s.t(seconds)
    u = t / seconds
    x = s.noise(seconds)
    low, high = pass_band(x, low=500, high=1800), pass_band(x, low=2200, high=7000)
    tone = np.sin(2 * np.pi * np.cumsum(220 * 2 ** (u * 1.0)) / RATE)
    return ramp((low * (1 - u) + high * u * 0.8 + 0.25 * tone) * u**2.4, 0.01, 0.02)


def impact(s):
    t = s.t(0.9)
    boom = np.sin(2 * np.pi * (43 * t + 2.2 * (1 - np.exp(-22 * t)))) * np.exp(-t * 5)
    return ramp(boom + 0.35 * pass_band(s.noise(0.9), low=600, high=5000) * np.exp(-t * 15), 0.001, 0.1)


# --- Arrangement ----------------------------------------------------------------------


def groove(s, start, end, tempo, chords, full=True, first=0):
    """Loop the progression from a fresh downbeat and stop cleanly at the next scene."""
    beat = 60 / tempo
    swing = 0.055 * beat

    def room(at, want):
        return min(want, end - at)

    bars = math.ceil((end - start) / (4 * beat))
    for bar in range(bars):
        root, *voicing = chords[(first + bar) % len(chords)]
        base = start + bar * 4 * beat
        for at, length, gain in ((0, 1.9, 1.0), (1.5, 0.7, 0.62), (2.5, 1.4, 0.8)):
            when = base + at * beat
            if room(when, 1) < 0.12:
                continue
            for i, note in enumerate(voicing):
                s.play(when + 0.007 * i, keys(s, note, room(when, length * beat)), 0.085 * gain,
                       pan=-0.45 + 0.3 * i, send=0.55)
        for at, length, step, gain in ((0, 1.3, 0, 1), (1.75, 0.4, 0, 0.7), (2.5, 0.9, 0, 0.9), (3.5, 0.45, 7, 0.65)):
            when = base + at * beat
            if room(when, 1) > 0.1:
                s.play(when, bass(s, root - 12 + step, room(when, length * beat)), 0.30 * gain)
        for at in (0, 1.75, 2.5):
            when = base + at * beat
            if when < end - 0.08:
                s.play(when, kick(s), 0.52 if at != 1.75 else 0.34)
        for at in (1, 3):
            when = base + at * beat
            if when < end - 0.08:
                s.play(when, snare(s), 0.30, send=0.35)
        for half in range(8 if full else 4):
            at = half * (0.5 if full else 1)
            when = base + at * beat + (swing if half % 2 and full else 0)
            if when < end - 0.04:
                s.play(when, hat(s, 0.11 if half == 7 else 0.05), 0.075 if half % 2 else 0.05, pan=0.3)


def arrange(timeline, seed):
    seconds = timeline[-1]["end"] / FPS
    s = Score(seconds, seed)
    tempo, chords = SCORES[seed % len(SCORES)]

    def first(kind):
        return next(c["start"] for c in timeline if c["kind"] == kind) / FPS

    choose, votes, trophy, end = (first(k) for k in ("choose", "votes", "trophy", "end"))
    # Hold the drums back for the hook, then drop them when the pack is introduced.
    drop = next(c["start"] for i, c in enumerate(timeline) if c["kind"] != "hook" or i == 2) / FPS
    reveal = [c for c in timeline if c["kind"] == "trophy"][-1]["start"] / FPS
    hits = [(LEAD_IN, 1.0), (drop, 1.0)]
    if timeline[1]["start"] / FPS < drop:
        hits.append((timeline[1]["start"] / FPS, 0.8))
    for at, gain in hits:
        s.play(at, impact(s), gain, send=0.5)
        s.play(at, snare(s), 0.7 * gain, send=0.8)
    root = chords[0][0]
    for i, note in enumerate((root - 12, root, root + 7, root + 12)):
        s.play(0, pad(s, note, drop), 0.10, pan=-0.5 + 0.33 * i, send=0.5)
    s.play(max(0, drop - 1.1), riser(s, min(1.1, drop)), 0.35, send=0.3)
    groove(s, drop, choose, tempo, chords)

    # Each card and the list of earlier picks lands with a snap just before its first word.
    seen = None
    for cue in timeline:
        key = (cue["kind"], cue["letter"])
        if key != seen and cue["kind"] in ("prior", "option"):
            s.play(max(0, cue["start"] / FPS - 0.07), flick(s), 0.34, pan=0.12, send=0.15)
        seen = key

    # Drums drop out for the decision. The clock speeds up into the result.
    for i, note in enumerate(chords[-1][1:]):
        s.play(choose, pad(s, note, votes - choose), 0.07, pan=-0.5 + 0.33 * i, send=0.6)
    s.play(choose, bass(s, chords[-1][0] - 12, min(2.2, votes - choose)), 0.26)
    window = votes - choose
    beats = [i * 0.5 for i in range(int((window - 1) / 0.5) + 1)]
    beats += [beats[-1] + 0.25 * i for i in range(1, 5) if beats[-1] + 0.25 * i < window - 0.1]
    for i, at in enumerate(beats):
        s.play(choose + at, tick(s, 1150 if i % 2 else 860), 0.13 + 0.09 * at / window, pan=0.25 if i % 2 else -0.25, send=0.25)
    s.play(votes - min(1.4, window), riser(s, min(1.4, window)), 0.17, send=0.3)

    s.play(votes, impact(s), 0.55, send=0.3)
    groove(s, votes, trophy, tempo, chords)
    for i, note in enumerate((0, 1, 2, 3)):
        s.play(votes + 0.08 * i, bell(s, chords[0][1 + note] + 12, 0.5), 0.06, pan=-0.3 + 0.2 * i, send=0.6)

    # Hold one chord under the question, then resolve on the name.
    hold = max(0.2, reveal - trophy)
    for i, note in enumerate(chords[-1][1:]):
        s.play(trophy, pad(s, note, hold), 0.09, pan=-0.5 + 0.33 * i, send=0.6)
    s.play(reveal - min(0.8, hold), riser(s, min(0.8, hold)), 0.13, send=0.3)
    s.play(reveal, impact(s), 0.5, send=0.3)
    home = chords[2 if seed % len(SCORES) != 2 else 0]
    for i, note in enumerate((*home[1:], home[1] + 12)):
        s.play(reveal + 0.06 * i, bell(s, note + 12, 1.6), 0.085, pan=-0.4 + 0.2 * i, send=0.8)
    groove(s, reveal, end, tempo, chords, first=chords.index(home))

    # Finish on a chord that rings instead of cutting the loop off.
    out = max(end, seconds - 1.5)
    if out - end > 0.5:
        groove(s, end, out, tempo, chords, full=False, first=chords.index(home))
    s.play(out, kick(s), 0.5)
    s.play(out, bass(s, home[0] - 12, seconds - out), 0.32)
    for i, note in enumerate(home[1:]):
        s.play(out + 0.012 * i, keys(s, note, seconds - out), 0.12, pan=-0.45 + 0.3 * i, send=0.7)
    return s.finish()


def limit(x, ceiling):
    """Look-ahead limiter driven by the oversampled peak."""
    peaks = np.max(np.abs(resample_poly(x, 4, 1, axis=0)), axis=1)[: 4 * len(x)].reshape(-1, 4).max(axis=1)
    window = int(0.004 * RATE) | 1
    gain = np.minimum(1, ceiling / np.maximum(maximum_filter1d(peaks, window), 1e-9))
    gain = uniform_filter1d(minimum_filter1d(gain, window), window)
    return x * gain[:, None]


def master(x):
    """Reach the loudness target without letting the encoder clip."""
    x = pass_band(x, low=28)
    for _ in range(3):
        x = limit(x * db(TARGET_LUFS - loudness(x)), db(CEILING_DB))
    return x


def phone_first(bed):
    """Fold the bass and drums up into the range a small speaker can play."""
    bed = bed * db(-17 - loudness(bed))
    bed = bed + 0.5 * pass_band(np.tanh(5 * pass_band(bed, high=260)), low=330)
    bed = eq(bed, biquad("peak", 900, 3, 0.7), biquad("peak", 3000, -2, 0.9), biquad("highshelf", 7000, 3))
    return bed * db(BED_PHONE_LUFS - loudness(pass_band(bed, low=PHONE_HZ, order=4)))


def mixdown(timeline, samples, output, seed=0):
    n = timeline[-1]["end"] * (RATE // FPS)
    voice = np.zeros(n)
    for start, y in samples:
        k = int(start * RATE)
        y = voice_chain(y)[: n - k]
        voice[k : k + len(y)] += y

    bed = phone_first(arrange(timeline, seed))
    # Hold the duck through the gaps inside a sentence so the music does not pump.
    talking = maximum_filter1d((level_db(voice, 0.03) > -42).astype(float), 200)
    bed *= at_audio_rate(smooth(-DUCK_DB * talking, 0.05, 0.18), n)[:, None]

    out = master(bed + voice[:, None])
    fade = int(0.3 * RATE)
    out[-fade:] *= np.linspace(1, 0, fade)[:, None] ** 1.5
    if not np.isfinite(out).all() or true_peak(out) > 1:
        raise ValueError("Invalid audio mix")
    wavfile.write(output, RATE, np.round(out * 32767).astype("int16"))
    return dict(lufs=round(loudness(out), 1), true_peak_db=round(20 * math.log10(true_peak(out)), 1))
