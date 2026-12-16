"""Pinned Chatterbox Nano, executed locally with verified stock-voice weights."""
import hashlib
import os
from pathlib import Path
import tempfile
import urllib.request

import numpy as np

VOICE = "chatterbox-nano-v1"
REV = "71ccd1d0081b430592cea481f4307e764e07bc64"
FILES = {
    "added_tokens.json": "72e4ab6acb0d9309ac3df4b526ae5fd80a2da5bc5ab7bb02d85096a374f69193",
    "conds.pt": "b1852099306fd6a7814eb9d0bd10186caba7249596cc23868f78a0eefbfa5033",
    "merges.txt": "1ce1664773c50f3e0cc8842619a93edc4624525b728b188a9e0be33b7726adc5",
    "s3gen_meanflow.safetensors": "d65cb687a2ed581ee6cc297e919ffefa63386944f42364ae13b78a594945514f",
    "special_tokens_map.json": "92ba8063bf40aa163eadebbfe0de07c2aebe44cf0d4a9e8726580b0781fd2640",
    "t3_nano_v1.safetensors": "72b110185087d945dbdf54dee4e333848e1811bdd5fd6cb16ceb8da50006f0c9",
    "tokenizer_config.json": "bca16a2ac1ddbd78b8d6228f0031884cc74b6ea54b967d6f6d2ebae9ccde23e6",
    "ve.safetensors": "f0921cab452fa278bc25cd23ffd59d36f816d7dc5181dd1bef9751a7fb61f63c",
    "vocab.json": "f6bd25a65e4e63ca31360e9fb11c7e4f9a391a78385d640acd814092dd6eee4f",
}


def sha(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def checkpoint():
    root = Path(os.getenv("PACK_ONE_NANO_CACHE", Path.home() / ".cache" / "pack-one-nano-v1"))
    root.mkdir(exist_ok=True, parents=True)
    for name, expected in FILES.items():
        path = root / name
        if not path.exists():
            url = f"https://huggingface.co/ResembleAI/chatterbox-nano/resolve/{REV}/{name}"
            with tempfile.NamedTemporaryFile(dir=root, delete=False) as tmp:
                candidate = Path(tmp.name)
                try:
                    with urllib.request.urlopen(url, timeout=120) as response:
                        for n, chunk in enumerate(iter(lambda: response.read(8 * 1024 * 1024), b"")):
                            if n >= 140:
                                raise ValueError("Unexpectedly large voice asset")
                            tmp.write(chunk)
                    tmp.flush()
                    if sha(candidate) != expected:
                        raise ValueError("Unexpected voice download: " + name)
                    candidate.replace(path)
                finally:
                    candidate.unlink(missing_ok=True)
        elif sha(path) != expected:
            raise ValueError("Unexpected cached voice: " + name)
    return root.resolve()


def synthesizer():
    import torch
    import librosa
    from chatterbox.tts_turbo import ChatterboxTurboTTS

    torch.set_num_threads(min(5, os.cpu_count() or 1))
    torch.set_num_interop_threads(2)
    os.environ.setdefault("HF_HUB_OFFLINE", "1")
    os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
    root = checkpoint()
    model = ChatterboxTurboTTS.from_local(root, "cpu", nano=True)

    def speech(text, index):
        torch.manual_seed(508 + index)
        y = model.generate(text, temperature=.57).squeeze().numpy()
        if y.ndim != 1 or not len(y) or not np.isfinite(y).all():
            raise ValueError("Missing Nano narration")
        rate = model.sr
        _, (left, right) = librosa.effects.trim(y, top_db=35, frame_length=512, hop_length=128)
        y = y[max(0, left - round(.045*rate)):min(len(y), right + round(.075*rate))].copy()
        if not .25 < len(y) / rate < 12:
            raise ValueError("Unexpected Nano phrase length")
        n = min(len(y) // 2, round(.008 * rate))
        y[:n] *= np.linspace(0, 1, n)
        y[-n:] *= np.linspace(1, 0, n)
        return y, rate

    return speech


if __name__ == "__main__":
    checkpoint()
