"""Synthesize each caption separately so the timeline follows actual speech."""

import hashlib, os, tempfile, urllib.request, math
from pathlib import Path
import numpy as np
from scipy.signal import resample_poly
from mixdown import FPS, RATE, mixdown
from nano_voice import VOICE as NANO_VOICE

CASTER_VOICE = "am_liam"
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


def lay_out(plan, synth, pace=1.0):
    """Speak every phrase and place it on the frame timeline."""
    nano, caster = plan["voice"] == NANO_VOICE, plan["voice"] == CASTER_VOICE
    samples, timeline = [], []
    frame = 0
    for scene in plan["scenes"]:
        kind, start = scene["kind"], frame
        for n, clip in enumerate(scene["clips"]):
            speed = pace * (1.12 if kind == "hook" or not caster else 1.18)
            y, rate = synth(clip["speech"], len(timeline), speed)
            y = resample_poly(y, RATE, rate)
            if not len(y) or not np.isfinite(y).all() or np.max(abs(y)) < 0.01:
                raise ValueError("Missing narration")
            # The caster waits for the opening hit, then leaves room around the dare and the reveal.
            lead = 8 if caster and not timeline else 0
            samples.append(((frame + lead) / FPS + 0.045, y))
            if caster:
                gap = 0.38 if kind == "hook" else 0.5 if kind == "trophy" and n == 0 else 0.12
            elif nano:
                gap = 0.40 if kind in ("choose", "trophy") else 0.27
            else:
                gap = 0.135
            end = frame + lead + math.ceil((len(y) / RATE + gap) * FPS)
            timeline.append(
                dict(
                    start=frame,
                    end=end,
                    kind=kind,
                    caption=clip["caption"],
                    letter=scene.get("letter"),
                    highlight=clip.get("highlight"),
                )
            )
            frame = end
        if kind == "choose":
            frame = max(frame, start + (96 if caster else 3 * FPS))
        if kind == "end":
            frame += 24 if caster else 8
        timeline[-1]["end"] = frame
    return timeline, samples


def synthesize(plan, output):
    if plan["voice"] == NANO_VOICE:
        from nano_voice import synthesizer
        speak = synthesizer()
        synth = lambda text, index, _: speak(text, index)
    elif plan["voice"] in ("af_heart", CASTER_VOICE):
        from kokoro_onnx import Kokoro
        engine = Kokoro(*(model_file(name) for name in FILES))
        synth = lambda text, _, speed: engine.create(text, voice=plan["voice"], speed=speed,
                                                     lang="en-us", sentence_pause=0.12)
    else:
        raise ValueError("Unexpected voice")
    # Long card text can overrun, so the caster picks up the pace before giving up.
    for pace in (1.0, 1.06, 1.12) if plan["voice"] == CASTER_VOICE else (1.0,):
        timeline, samples = lay_out(plan, synth, pace)
        seconds = timeline[-1]["end"] / FPS
        if seconds <= 35:
            break
    else:
        raise ValueError(f"Preview exceeds 35 seconds ({seconds:.1f}s). Tighten the script.")
    if plan["voice"] == NANO_VOICE:
        pad_nano_visual_holds(timeline, samples)
    seed = int(hashlib.sha256(str(plan["puzzle"]).encode()).hexdigest()[:8], 16)
    print("Audio mix", mixdown(timeline, samples, output, seed))
    return timeline
