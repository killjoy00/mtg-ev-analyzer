"""Renderer for preview and validated motion scripts. No publishing credentials or transports."""

import functools, io, json, subprocess, sys, time, urllib.request
from tempfile import TemporaryDirectory
from urllib.parse import urlparse
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
from fontTools.ttLib import TTFont
from audio_track import synthesize, FPS, HOST_VOICE, PICK_SCRIPTS

ROOT = Path(__file__).resolve().parents[2]


def load_font(name):
    font = TTFont(ROOT / "assets/fonts" / (name + ".woff2"))
    font.flavor = None
    output = io.BytesIO()
    font.save(output)
    return output.getvalue()


fonts = [
    load_font(f) for f in ("barlow-condensed-700", "source-sans-3-700", "barlow-condensed-600")
]


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def load_image(url):
    u = urlparse(url)
    if u.scheme != "https" or u.netloc != "cards.scryfall.io":
        raise ValueError("Expected Scryfall card art")
    req = urllib.request.Request(
        url, headers={"User-Agent": "PackOne/1.0 (packone.pro)", "Accept": "image/*"}
    )
    with urllib.request.build_opener(NoRedirect).open(req, timeout=25) as response:
        pic = Image.open(io.BytesIO(response.read(8000000)))
        if pic.width < 400 or pic.width > 2000 or not 0.69 < pic.width / pic.height < 0.75:
            raise ValueError("Invalid card image dimensions")
        return pic.convert("RGB")


blue = "#1e4d7a"
ink = "#101820"
muted = "#5f6770"
fine = "#d5dbe1"
soft = "#e5edf4"
dark = "#15395b"
white = "#ffffff"
bg = "#f7f8fa"
X = 490
W = 868
L = 56
R = 924


@functools.lru_cache(None)
def font(k, size):
    return ImageFont.truetype(io.BytesIO(fonts[k]), size)


def txt(y, s, size, col=ink, k=0, x=X, w=W, align="center"):
    while size >= 30 and font(k, size).getlength(s) > w:
        size -= 1
    if size < 30:
        raise ValueError("Text too long for phone preview")
    f = font(k, size)
    a, b, r, l = f.getbbox(s)
    xx = x - (a + r) / 2 if align == "center" else x - a if align == "left" else x - r
    d.text((round(xx), round(y - (b + l) / 2)), s, font=f, fill=col)


def rect(x, y, w, h, c=white, stroke=None, r=14):
    d.rounded_rectangle((x - w / 2, y - h / 2, x + w / 2, y + h / 2), r, c, stroke, width=2)


def pill(x, y, w, s, sz=40, fill=blue):
    rect(x, y, w, 76, fill)
    txt(y, s, sz, white if fill == blue else blue, 1, x, w - 18)


mark = Image.open(ROOT / "mobile/assets/images/header-mark.png").convert("RGB")


@functools.lru_cache(None)
def carddata(n, w):
    pic = images[n]
    pic = pic.resize((w, round(w * 680 / 488)), Image.Resampling.LANCZOS)
    m = Image.new("L", pic.size)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, pic.width - 1, pic.height - 1), w * 0.05, 255)
    return pic, m


def card(n, x, y, w):
    pic, m = carddata(n, w)
    im.paste(pic, (round(x - w / 2), round(y - pic.height / 2)), m)


def logo(x, y, w):
    h = round(w * 400 / 360)
    im.paste(mark.resize((w, h), Image.Resampling.LANCZOS), (x - w // 2, y - h // 2))


def caption(s):
    y = 1410 if plan.get("credit") else 1430
    rect(X, y, W, 184, dark)
    words = s.split()
    opts = [(" ".join(words[:i]), " ".join(words[i:])) for i in range(1, len(words))]
    if font(1, 52).getlength(s) < 803:
        txt(y, s, 52, white, 1, w=807)
    else:
        a, b = min(opts, key=lambda ab: max(font(1, 52).getlength(x) for x in ab))
        sz = 54
        while sz >= 30 and max(font(1, sz).getlength(a), font(1, sz).getlength(b)) > 810:
            sz -= 1
        txt(y - 36, a, sz, white, 1)
        txt(y + 34, b, sz, white, 1)


def title(a, b):
    txt(314, a, 38, blue, 1)
    txt(430, b, 99)


def options():
    for m, c in enumerate(cards.values()):
        x = round(X + (m - (len(cards) - 1) / 2) * (448 if len(cards) == 2 else 299))
        w = 420 if len(cards) == 2 else 272
        card(c["letter"], x, 842, w)
        pill(x, 842 + round(w * 0.697) + 67, w, c["letter"] + "   ·   " + c["cost"], 40)
    if len(cards) == 3:
        txt(570, "A, B or C?", 49, blue, 1)


def slide(cue):
    global d, im
    im = Image.new("RGB", (1080, 1920), bg)
    d = ImageDraw.Draw(im)
    s = cue["kind"]
    d.rectangle((0, 0, 1080, 13), blue)
    d.rectangle((0, 106, 15, 1565), blue)
    logo(91, 171, 70)
    txt(171, "Pack One", 63, blue, 2, 145, 242, "left")
    txt(170, plan["set"] + "   ·   P1P" + str(plan["pick"]), 36, muted, 1, R, 508, "right")
    d.rectangle((L, 237, R, 244), fine)
    if s == "hook":
        title(plan["series"].upper(), plan["title"])
        options()
    elif s == "prior":
        prior = plan["prior"]
        title(
            "PACK 1   /   PICK " + str(plan["pick"]),
            "The first pick" if len(prior) == 1 else "The deck so far",
        )
        for m, c in enumerate(prior):
            y = 875 + (m - (len(prior) - 1) / 2) * 118
            rect(X, y, W, 106, white, fine)
            txt(y, str(m + 1).zfill(2), 48, blue, 0, 110, 76)
            txt(y, c["name"], 44, ink, 1, 171, 554, "left")
            txt(y, c["mana_cost"].replace("}{", " ").strip("{}"), 36, blue, 1, 900, 159, "right")
    elif s == "option":
        c = cards[cue["letter"]]
        txt(309, c["letter"] + "    /    " + c["cost"].upper(), 39, blue, 1)
        txt(406, c["name"], 89)
        card(c["letter"], X, 899, 574)
    elif s == "ask":
        title("A OR B?" if len(cards) == 2 else "CHOOSE ONE", "What's the pick?")
        options()
    elif s == "choose":
        title("LOCK IN YOUR PICK", "A or B?" if len(cards) == 2 else "Choose one")
        options()
    elif s == "votes":
        a, b = votes[:2]
        title(
            str(plan["players"]) + " PLAYERS ON PACKONE.PRO",
            "A tie!" if a["votes"] == b["votes"] else a["short"] + " wins",
        )
        for m, c in enumerate(votes):
            y = vote_y(m)
            if c["letter"] and cue["highlight"] == c["letter"]:
                rect(X, y, W + 22, 155, soft)
            if c["letter"]:
                pill(
                    101,
                    y - 26,
                    80,
                    c["letter"],
                    42,
                    blue if c["votes"] == votes[0]["votes"] else soft,
                )
            txt(y - 26, c["name"], 44, ink, 1, 166 if c["letter"] else L, 630, "left")
            txt(y - 26, str(c["votes"]), 70, blue, 0, R, 108, "right")
            rect(X, y + 52, W, 27, fine)
    elif s == "trophy" and cue["start"] < reveal:
        # Keep the card off screen until the narrator names it.
        title("THE TROPHY DRAFTER TOOK", "Which one?")
        options()
    elif s == "trophy":
        c = cards[plan["trophy"]]
        title("THE TROPHY DRAFTER TOOK", c["name"])
        card(c["letter"], X, 879, 508)
        txt(1281, f"{c['votes']} of {plan['players']} players agreed", 42, blue, 1)
    elif s == "end":
        logo(X, 528, 224)
        txt(815, "Eight picks. Your call.", 117)
        txt(960, "Free daily Magic draft challenge", 50, blue, 1)
        rect(X, 1147, 680, 138, blue)
        txt(1147, "PackOne.pro", 90, white)
        if not plan.get("credit"):
            txt(1561, "Unofficial Magic fan content  ·  Card images via Scryfall", 30, muted, 1)
    else:
        raise ValueError("Unexpected scene")
    if plan.get("credit"):
        txt(1538, plan["credit"], 37, blue, 1)
    caption(cue["caption"])
    return im


def vote_y(m):
    return 862 + (m - (len(votes) - 1) / 2) * 184


def render(out, timeline, audio):
    total = timeline[-1]["end"]
    start = next(c["start"] for c in timeline if c["kind"] == "votes")
    target = out / ("short.mp4" if release else "preview.mp4")
    cmd = [
        "ffmpeg",
        "-v",
        "error",
        "-nostdin",
        "-n",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-s",
        "1080x1920",
        "-r",
        str(FPS),
        "-i",
        "-",
        "-i",
        str(audio),
        "-c:v",
        "libx264",
        "-threads",
        "4",
        "-preset",
        "veryfast",
        "-crf",
        "16",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-movflags",
        "+faststart",
        str(target),
    ]
    with subprocess.Popen(cmd, stdin=subprocess.PIPE) as proc:
        for cue in timeline:
            base = slide(cue)
            for i in range(cue["start"], cue["end"]):
                pic = base.copy()
                draw = ImageDraw.Draw(pic)
                draw.rectangle((L, 237, L + W * i / total, 244), blue)
                if cue["kind"] == "votes":
                    for m, c in enumerate(votes):
                        y = vote_y(m) + 52
                        frac = 1 - (1 - min(1, max(0, ((i - start) / FPS - 0.08 * m) / 0.72))) ** 3
                        if frac:
                            draw.rounded_rectangle(
                                (L, y - 13, L + W * frac * c["votes"] / votes[0]["votes"], y + 13),
                                12,
                                blue if c["votes"] == votes[0]["votes"] else muted,
                            )
                if cue["kind"] == "choose":
                    draw.rectangle((L, 1296, R, 1307), fine)
                    draw.rectangle(
                        (L, 1296, L + W * (cue["end"] - i) / (cue["end"] - cue["start"]), 1307),
                        blue,
                    )
                proc.stdin.write(pic.tobytes())
        proc.stdin.close()
        if proc.wait():
            raise ValueError("Video encoding failed")


def render_pick(plan, out, target, audio, timeline):
    """Pass only local, size-checked printings to the offline frame compositor."""
    with TemporaryDirectory(dir=out) as private:
        stage = Path(private)
        (stage / "plan.json").write_text(json.dumps(plan))
        (stage / "timeline.json").write_text(json.dumps(timeline))
        cached = {}
        for key, items in (("card", plan["cards"]), ("prior", plan["prior"])):
            for i, card_data in enumerate(items):
                url = card_data["image"]
                if url not in cached:
                    if cached:
                        time.sleep(0.15)
                    cached[url] = load_image(url)
                cached[url].save(stage / f"{key}{i}.png", compress_level=1)

        command = ["node", str(Path(__file__).with_name("pick-frames.mjs")), str(stage)]
        encoder = [
            "ffmpeg", "-nostdin", "-v", "error", "-n", "-f", "rawvideo", "-pix_fmt", "rgba",
            "-s", "1080x1920", "-framerate", str(FPS), "-i", "-", "-i", str(audio),
            "-filter_threads", "1", "-vf", "scale=in_range=pc:out_range=tv:out_color_matrix=bt709,format=yuv420p",
            "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
            "-c:v", "libx264", "-threads", "3", "-preset", "veryfast", "-crf", "16",
            "-c:a", "aac", "-b:a", "224k", "-ar", "48000", "-movflags", "+faststart",
            "-metadata", "comment=Unofficial Magic fan content. Card images via Scryfall.", str(target),
        ]
        with subprocess.Popen(command, stdout=subprocess.PIPE) as frames:
            try:
                subprocess.run(encoder, stdin=frames.stdout, check=True)
            finally:
                frames.stdout.close()
            if frames.wait():
                raise ValueError("Pick frame rendering failed")


if __name__ == "__main__":
    out = Path(sys.argv[1])
    plan = json.loads((out / "plan.json").read_text())
    release = sys.argv[2:] == ["--release"]
    if plan["version"] != "shorts-v2" or plan["preview"] is not (not release):
        raise ValueError("Mismatched rendering mode")
    if "script" in plan:
        if plan["script"] not in PICK_SCRIPTS or plan["voice"] != HOST_VOICE:
            raise ValueError("Unexpected Michael script")
        audio = out / "mix.wav"
        timeline = synthesize(plan, audio)
        (out / "timeline.json").write_text(json.dumps(timeline, indent=2) + "\n")
        render_pick(plan, out, out / ("short.mp4" if release else "preview.mp4"), audio, timeline)
        sys.exit(0)
    cards = {c["letter"]: c for c in plan["cards"]}
    votes = [cards[k] for k in plan["votes"]]
    if plan["other"]:
        votes.append(dict(letter="", name="Other cards", votes=plan["other"]))
    images = {}
    for key, c in cards.items():
        images[key] = load_image(c["image"])
        time.sleep(0.15)
    audio = out / "mix.wav"
    timeline = synthesize(plan, audio)
    (out / "timeline.json").write_text(json.dumps(timeline, indent=2) + "\n")
    reveal = [c for c in timeline if c["kind"] == "trophy"][-1]["start"]
    render(out, timeline, audio)
