"""Synthesize each caption separately so the timeline follows actual speech."""

import hashlib, os, tempfile, urllib.request, math
from pathlib import Path
import numpy as np
from scipy.signal import resample_poly
from scipy.io import wavfile
from nano_voice import VOICE as NANO_VOICE

RATE = 48000
FPS = 30
FILES = {
    "kokoro-v1.0.int8.onnx": "6e742170d309016e5891a994e1ce1559c702a2ccd0075e67ef7157974f6406cb",
    "voices-v1.0.bin": "bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d",
}


def model_file(name):
    root = Path(os.getenv("PACK_ONE_VOICE_CACHE", Path.home() / ".cache" / "pack-one-voice"))
    root.mkdir(exist_ok=True, parents=True)
    path = root / name
    if not path.exists():
        url = (
            "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/" + name
        )
        with urllib.request.urlopen(url, timeout=120) as r:
            data = r.read(110_000_000)
        if hashlib.sha256(data).hexdigest() != FILES[name]:
            raise ValueError("Unexpected voice download")
        with tempfile.NamedTemporaryFile(dir=root, delete=False) as t:
            t.write(data)
        Path(t.name).replace(path)
    if hashlib.sha256(path.read_bytes()).hexdigest() != FILES[name]:
        raise ValueError("Unexpected cached voice")
    return str(path)


def pad_nano_visual_holds(timeline, samples):
    """Use otherwise-short runtimes to hold readable cards and reveals, not to rush speech."""
    deficit = 25 * FPS - timeline[-1]["end"]
    if deficit <= 0:
        return
    weights = {"hook": 2, "prior": 2, "option": 3, "votes": 3, "trophy": 2, "end": 1}
    eligible = []
    for i, cue in enumerate(timeline):
        next_cue = timeline[i + 1] if i + 1 < len(timeline) else {}
        end_of_beat = (cue["kind"], cue["letter"]) != (next_cue.get("kind"), next_cue.get("letter"))
        if end_of_beat and cue["kind"] in weights:
            eligible.append((i, weights[cue["kind"]]))
    total = sum(weight for _, weight in eligible)
    assigned = 0
    holds = {}
    for i, weight in eligible:
        end = assigned + weight
        holds[i] = (deficit * end // total) - (deficit * assigned // total)
        assigned = end
    offset = 0
    for i, cue in enumerate(timeline):
        time, y = samples[i]
        samples[i] = (time + offset / FPS, y)
        cue["start"] += offset
        offset += holds.get(i, 0)
        cue["end"] += offset


def synthesize(plan, output):
    nano = plan["voice"] == NANO_VOICE
    if nano:
        from nano_voice import synthesizer
        synth = synthesizer()
    elif plan["voice"] == "af_heart":
        from kokoro_onnx import Kokoro
        engine = Kokoro(*(model_file(name) for name in FILES))
        synth = lambda text, _: engine.create(text, voice="af_heart", speed=1.12,
                                               lang="en-us", sentence_pause=0.12)
    else:
        raise ValueError("Unexpected voice")
    samples = []
    timeline = []
    frame = 0
    for scene in plan["scenes"]:
        start = frame
        for clip in scene["clips"]:
            y, rate = synth(clip["speech"], len(timeline))
            y = resample_poly(y, RATE, rate)
            if not len(y) or not np.isfinite(y).all() or np.max(abs(y)) < 0.01:
                raise ValueError("Missing narration")
            y = 0.86 * np.tanh(y * 0.165 / np.sqrt(np.mean(y * y)))
            samples.append((frame / FPS + 0.045, y))
            gap = (.40 if scene["kind"] in ("choose", "trophy") else .27) if nano else .135
            frames = math.ceil((len(y) / RATE + gap) * FPS)
            timeline.append(
                dict(
                    start=frame,
                    end=frame + frames,
                    kind=scene["kind"],
                    caption=clip["caption"],
                    letter=scene.get("letter"),
                    highlight=clip.get("highlight"),
                )
            )
            frame += frames
        if scene["kind"] == "choose":
            frame = max(frame, start + 3 * FPS)
        if scene["kind"] == "end":
            frame += 8
        timeline[-1]["end"] = frame
    if frame > 35 * FPS:
        raise ValueError(f"Preview exceeds 35 seconds ({frame/FPS:.1f}s). Tighten the script.")
    if nano:
        pad_nano_visual_holds(timeline, samples)
    music(timeline, samples, output)
    return timeline


def music(timeline, samples, output):
    F = RATE
    rng = np.random.default_rng(122)
    out = np.zeros(timeline[-1]["end"] * (F // FPS))

    def play(st, z):
        k = int(st * F)
        a = out[k : k + len(z)]
        a += z[: len(a)]

    def note(st, d, h, vol, bend=0, decay=4):
        t = np.arange(int(d * F)) / F
        env = np.minimum(1, t * 150) * np.minimum(1, (d - t) * 65) * np.exp(-decay * t / d)
        ph = 2 * np.pi * (h * t + 0.5 * bend * t * t)
        play(st, vol * env * (np.sin(ph) + 0.15 * np.sin(2 * ph)))

    def noise(st, d, v):
        t = np.arange(int(d * F)) / F
        play(st, v * np.exp(-7 * t / d) * np.diff(rng.standard_normal(len(t) + 1)))

    def at(kind):
        return next(c["start"] / FPS for c in timeline if c["kind"] == kind)

    beat = 60 / 118
    q = at("choose")
    v = at("votes")
    tr = at("trophy")
    for n in range(math.ceil(len(out) / F / beat)):
        s = n * beat
        if q <= s < v:
            continue
        root = [82.41, 65.41, 98, 73.42][n // 4 % 4]
        note(s, 0.19, 110, 0.107, -430, 4)
        note(s, beat * 0.88, root, 0.074)
        for m in (2, 3, 4):
            note(s + 0.5 * beat, 0.25, root * m, 0.036)
        if n % 2:
            noise(s, 0.12, 0.022)
            note(s, 0.1, 210, 0.052, -700)
        noise(s + 0.75 * beat, 0.04, 0.012)
    for i in range(3):
        note(q + i, 0.22, 660, 0.087)
    for i in range(5):
        note(v + i * 0.105, 0.14, 380 + i * 72, 0.054)
    for j, h in enumerate([440, 554, 659, 880]):
        note(tr + 0.085 * j, 0.95, h, 0.066)
    for st, a in samples:
        play(st, a)
    out[-int(0.26 * F) :] *= np.linspace(1, 0, int(0.26 * F))
    wavfile.write(output, F, (np.tanh(out) * 32000).astype("int16"))
