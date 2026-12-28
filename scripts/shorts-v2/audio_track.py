"""Synthesize each caption separately so the timeline follows actual speech."""

import hashlib, os, re, tempfile, urllib.request, math
from pathlib import Path
import numpy as np
from scipy.signal import resample_poly
from mixdown import FPS, RATE, mixdown
from nano_voice import VOICE as NANO_VOICE

CASTER_VOICE = "am_liam"
HOST_VOICE = "am_michael"
PICK_V2 = "pick-v2"
PICK_SCRIPTS = ("pick-v1", PICK_V2)
# Seconds of silence after each mark. The Kokoro model reports no word timings, so its own
# sentence_pause setting does nothing for a line this short and it can run straight through.
PAUSES = {",": 0.20, ".": 0.42, "!": 0.42, "?": 0.55}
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


def quiet_runs(y, least=0.08):
    """Silences inside a take, as (start, end) in seconds."""
    n = RATE // 100
    level = np.sqrt((y[: len(y) // n * n].reshape(-1, n) ** 2).mean(axis=1))
    quiet = np.concatenate([[False], level < 0.05 * level.max(), [False]]).astype(int)
    edges = np.flatnonzero(np.diff(quiet)).reshape(-1, 2)
    return [(a / 100, b / 100) for a, b in edges if b - a >= least * 100 and a > 5 and b < len(level) - 5]


def tighten(y):
    """Trim the silence around a take, so the pause after it is the only one."""
    n = RATE // 100
    if len(y) < n or not np.isfinite(y).all() or np.max(abs(y)) < 0.01:
        raise ValueError("Missing narration")
    level = np.sqrt((y[: len(y) // n * n].reshape(-1, n) ** 2).mean(axis=1))
    loud = np.flatnonzero(level > 0.03 * level.max())
    y = y[max(0, loud[0] - 2) * n : (loud[-1] + 4) * n].copy()
    edge = int(0.008 * RATE)
    y[:edge] *= np.linspace(0, 1, edge)
    y[-edge:] *= np.linspace(1, 0, edge)
    return y


def silence(seconds):
    return np.zeros(max(0, int(seconds * RATE)))


def speak_sentence(text, say, comma):
    """One sentence with a pause at every comma, using the narrator's own where there is one."""
    whole = say(text)
    parts = re.split(r"(?<=,)\s+", text)
    if len(parts) == 1:
        return whole
    takes = [say(part) for part in parts]
    runs = quiet_runs(whole)
    # Where each comma should fall, so a stray gap inside a name is never mistaken for one.
    share = np.cumsum([len(t) for t in takes])[:-1] / sum(len(t) for t in takes)
    due = share * len(whole) / RATE
    joined, cut = [], 0
    if len(runs) == len(due) and all(abs((a + b) / 2 - at) < 0.4 for (a, b), at in zip(runs, due)):
        for a, b in runs:
            middle = int((a + b) / 2 * RATE)
            joined += [whole[cut:middle], silence(comma - (b - a))]
            cut = middle
        return np.concatenate([*joined, whole[cut:]])
    for take in takes:
        joined += [take, silence(comma - 0.06)]
    return np.concatenate(joined[:-1])


def punctuate(text, say, pause):
    """Speak a caption sentence by sentence. Initials such as U.S.S. do not end a sentence."""
    sentences = re.split(r"(?<=[.!?])(?<!\.[A-Z]\.)(?<!\s[A-Z]\.)\s+", text)
    takes = [speak_sentence(s, say, pause(",")) for s in sentences]
    level = [np.sqrt((t[abs(t) > 0.01] ** 2).mean()) for t in takes]
    joined = []
    for sentence, take, rms in zip(sentences, takes, level):
        joined += [take * np.median(level) / rms, silence(pause(sentence[-1]))]
    return np.concatenate(joined[:-1])


def lay_out(plan, synth, pace=1.0):
    """Speak every phrase and place it on the frame timeline."""
    nano, caster = plan["voice"] == NANO_VOICE, plan["voice"] == CASTER_VOICE
    host = plan["voice"] == HOST_VOICE

    def pause(mark):
        return PAUSES.get(mark, 0.12) / pace

    def say(text):
        y, rate = synth(text, 0, 1.06 * pace)
        return tighten(resample_poly(y, RATE, rate))

    samples, timeline = [], []
    frame = 0
    for scene in plan["scenes"]:
        kind, start = scene["kind"], frame
        for n, clip in enumerate(scene["clips"]):
            if host:
                y = punctuate(clip["speech"], say, pause)
            else:
                speed = pace * (1.12 if kind == "hook" or not caster else 1.18)
                y, rate = synth(clip["speech"], len(timeline), speed)
                y = resample_poly(y, RATE, rate)
            if not len(y) or not np.isfinite(y).all() or np.max(abs(y)) < 0.01:
                raise ValueError("Missing narration")
            # Wait for the opening hit, then leave room around the dare and the reveal.
            lead = 8 if (caster or host) and not timeline else 0
            samples.append(((frame + lead) / FPS + 0.045, y))
            if host:
                gap = 0.65 if kind == "trophy" and n == 0 else pause(clip["speech"][-1])
            elif caster:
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
            frame = max(frame, start + (96 if caster or host else 3 * FPS))
        if kind == "end":
            frame += 24 if caster or host else 8
        timeline[-1]["end"] = frame
    return timeline, samples


def pick_v2_phonemes(tokenizer, text):
    """Keep sentence intonation. Give CAS-cade a full first vowel and stress PRO, not dot."""
    phones = tokenizer.phonemize(text, lang="en-us")
    # Uppercase PRO in ordinary text makes the voice spell out the letters.
    if re.search(r"\bcascade\b", text, re.IGNORECASE):
        phones = re.sub(r"\bkɐskˈeɪd\b", "kˈæskˌeɪd", phones)
    if "Pack One dot pro" in text:
        phones = phones.replace("dˈɑːt pɹˈoʊ", "dɑtpɹˈoʊː")
    return phones


def pick_timeline(plan, synth, pace):
    """Time each beat from the host's take. The question precedes both names."""
    # Speed, lead-in, breath after speech, minimum frames.
    beats = {
        "hook": (1.055, 0.1, 0.16, 81),
        "prior": (1.055, 0.11, 0.2, 66),
        "ask": (1.055, 0.025, 0.175, 33),
        "option": (1.05, 0, 0.44, 81),
        "votes": (1.08, 0.09, 0.2, 120),
        "trophy": (1.055, 0.025, 0.23, 56),
        "end": (1.06, 0.065, 0.36, 88),
    }
    if plan.get("script") == PICK_V2:
        # Give the question its own beat before the card names. Keep the
        # first-picks screen and the three-second clock unchanged.
        beats.update({
            "ask": (1.055, 0.025, 0.32, 38),
            "option": (1.01, 0, 0.44, 81),
            "votes": (1.05, 0.09, 0.24, 120),
            "end": (1.03, 0.065, 0.36, 88),
        })
    timeline, samples = [], []
    frame = 0
    for scene in plan["scenes"]:
        kind = scene["kind"]
        clip, = scene["clips"]
        if kind == "choose":
            if clip["speech"] is not None:
                raise ValueError("Spoken countdown")
            frames = 3 * FPS
        else:
            speed, lead, gap, minimum = beats[kind]
            raw, rate = synth(clip["speech"], len(timeline), speed * pace)
            take = tighten(resample_poly(raw, RATE, rate))
            frames = max(minimum, math.ceil((len(take) / RATE + lead + gap) * FPS - 1e-6))
            samples.append((frame / FPS + lead, take))
        timeline.append(dict(start=frame, end=frame + frames, kind=kind,
                             caption=clip["caption"], letter=None, highlight=None))
        frame += frames
    return timeline, samples


def synthesize(plan, output):
    if plan["voice"] == NANO_VOICE:
        from nano_voice import synthesizer
        speak = synthesizer()
        synth = lambda text, index, _: speak(text, index)
    elif plan["voice"] in ("af_heart", CASTER_VOICE, HOST_VOICE):
        import onnxruntime as ort
        ort.disable_telemetry_events()
        from kokoro_onnx import Kokoro
        engine = Kokoro(*(model_file(name) for name in FILES))

        def synth(text, _, speed):
            guided = plan.get("script") == PICK_V2
            if guided:
                text = pick_v2_phonemes(engine.tokenizer, text)
            return engine.create(text, voice=plan["voice"], speed=speed, is_phonemes=guided,
                                 lang="en-us", sentence_pause=0.12)
    else:
        raise ValueError("Unexpected voice")
    # Long card text can overrun, so these voices pick up the pace before giving up.
    # Three-card picks need it most often with the host, so aim straight for a pace that fits.
    paces = [1.12, 1.06, 1.0] if plan["voice"] == CASTER_VOICE else [1.0]
    fastest, tries = 1.2, 4 if plan["voice"] == HOST_VOICE else 1
    while paces:
        pace = paces.pop()
        layout = pick_timeline if plan.get("script") in PICK_SCRIPTS else lay_out
        timeline, samples = layout(plan, synth, pace)
        seconds = timeline[-1]["end"] / FPS
        if seconds <= 35:
            break
        tries -= 1
        if tries > 0 and pace < fastest:
            paces.append(min(fastest, pace * seconds / 34))
    else:
        raise ValueError(f"Preview exceeds 35 seconds ({seconds:.1f}s). Tighten the script.")
    if plan["voice"] == NANO_VOICE:
        pad_nano_visual_holds(timeline, samples)
    seed = int(hashlib.sha256(str(plan["puzzle"]).encode()).hexdigest()[:8], 16)
    print("Audio mix", mixdown(timeline, samples, output, seed))
    return timeline
