#!/usr/bin/env python3
"""A one-minute film of the weather card: one card, one continuous take.

The card is the real thing, rendered headlessly by the Rive CLI from
rives/source/weather in a single run: a day passes in time-lapse and a year
with it (a summer morning, autumn rain, winter snow, a spring dusk; the sun
crosses, night falls, the moon runs through its phases) and the card's own animation carries every change. This script only
writes the day's data frame by frame, then stages the result: the card on a
very slow push-in in the middle, the same picture blurred to fill the frame
behind it, the name above and the copy below, and a generated score with the rain, the thunder and the
birds after it.

    python3 promo/make_promo.py [work-dir] [wide|tall]

"wide" (the default) is 1920x1080; "tall" is 1080x1920 for Instagram and
TikTok, staged from the same rendered card frames.

Needs: rive (CLI), node 24 (for the card's text-colour code), ffmpeg,
Pillow, numpy. Fonts in promo/fonts are under the SIL Open Font License.
"""
import hashlib, json, math, os, re, shutil, subprocess, sys, wave
from concurrent.futures import ProcessPoolExecutor
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
PROJECT = os.path.join(ROOT, "rives", "source", "weather")
FONTS = os.path.join(HERE, "fonts")
WORK = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else os.path.join(HERE, ".work")
TAKE = os.path.join(WORK, "take")
TAKE_OPEN = os.path.join(WORK, "open")
TALL = len(sys.argv) > 2 and sys.argv[2] == "tall"
FRAMES = os.path.join(WORK, "out-tall" if TALL else "out")
OUT = os.path.join(HERE, "weatherglass-60s-vertical.mp4" if TALL else "weatherglass-60s.mp4")

NAME = "Weatherglass"
# Everything is set in Geist (SIL OFL), semibold and tightly spaced. The
# words arrive one at a time: each pops up from just below the line and
# settles, the line widening from its middle to make room (the name does
# the same letter by letter). The opening of each line of copy is a little
# dimmer than its close.
GEIST = "Geist.ttf"
TRACKING = -0.035                       # letter spacing, as a share of the size
NAME_WEIGHT, COPY_WEIGHT, COPY_DIM = 650, 600, 0.7
FPS = 30
SECONDS = 60
TOTAL = FPS * SECONDS
W, H = (1080, 1920) if TALL else (1920, 1080)      # full HD, either way up
VIDEO_BITRATE = "15M"
# The score's instruments: "ambient" (synth pads, bell-like plucks with
# echoes; kept as promo/music/score-ambient.wav) or "acoustic" (the same
# chords and the same melody on a string section, a nylon-string guitar, an
# upright bass and a piano).
MUSIC = "ambient"
# The card is rendered at the largest size it reaches (2.66 px per point) and
# shown on a very slow push-in from 1000 to 1064 px wide, placed to a fraction
# of a pixel every frame, so the move glides instead of stepping.
RENDER = (1064, 697)
ZOOM = (940, 1000) if TALL else (1000, 1064)       # the card's width on screen, first frame to last
CARD_CENTRE = (W / 2, 800 if TALL else 512)        # the copy goes below it
# Where the middle of the frame looks, across the card (0 left .. 1 right),
# while the opening fills it: a tall frame only sees a slice of the sky, so
# it looks left of centre, where the sun comes up.
OPEN_LOOKS_AT = 0.2 if TALL else 0.5
RADIUS = 69                             # the card's corner radius (26 pt) at that size
# The film opens on the sunrise filling the frame, with nothing over it; the
# name appears on it and goes; then that view draws back to become the card.
# The day (every time below) starts once it has: INTRO seconds in.
INTRO = 5.0
NAME_SHOWS = (1.1, 3.4)                 # the name over the sunrise: in at, out from (film seconds)
DRAWS_BACK = (3.9, 5.1)                 # the full view shrinking into the card
# The opening is a second take of the same moments with the card's text,
# forecast and pills switched off, at 4.8 px per point: the card's 400 pt
# across the full frame's width (its top and bottom are cropped to 16:9).
OPEN = (1920, 1257)
OPEN_FRAMES = round((DRAWS_BACK[1] + 0.2) * FPS)
# The copy below the card: its middle (y) and the widest it may be. In the
# tall frame it is on two lines (the second COPY_LINE lower), kept above the
# bottom fifth, where the apps put their own captions and buttons.
COPY_AT = 1300 if TALL else 962
COPY_W = 940 if TALL else 1500
COPY_LINE = 96
# The card crossfades a weather change over 0.6 s. A day passes in half a
# minute here, so the film slows that crossfade to keep the changes gentle.
CROSSFADE = 5.0

# ---- the day ---------------------------------------------------------------------
# What the weather is from each moment (seconds) on.
# The day runs through the year: summer till noon, autumn for the rain,
# winter for the snow, spring from sunset on. Each season has its date, its
# range and its forecast row: (day, high, low, condition, graph height).
SUMMER = dict(date="Sat, Jul 11", high_low="27 °C / 15 °C",
              days=[("Sat", "27°", "15°", "sunny", 0.75), ("Sun", "28°", "16°", "sunny", 1), ("Mon", "26°", "16°", "partlyCloudy", 0.5),
                    ("Tue", "24°", "15°", "rainy", 0), ("Wed", "25°", "14°", "partlyCloudy", 0.25)])
AUTUMN = dict(date="Sat, Oct 17", high_low="13 °C / 8 °C",
              days=[("Sat", "13°", "8°", "rainy", 0.6), ("Sun", "11°", "7°", "lightningRainy", 0.2), ("Mon", "10°", "5°", "cloudy", 0),
                    ("Tue", "12°", "6°", "partlyCloudy", 0.4), ("Wed", "15°", "8°", "sunny", 1)])
WINTER = dict(date="Sat, Jan 16", high_low="-2 °C / -9 °C",
              days=[("Sat", "-2°", "-9°", "snowy", 0.33), ("Sun", "-4°", "-11°", "snowy", 0), ("Mon", "-1°", "-7°", "cloudy", 0.5),
                    ("Tue", "0°", "-6°", "partlyCloudy", 0.67), ("Wed", "2°", "-4°", "sunny", 1)])
SPRING = dict(date="Sat, Apr 17", high_low="16 °C / 6 °C",
              days=[("Sat", "16°", "6°", "partlyCloudy", 0.4), ("Sun", "18°", "8°", "sunny", 0.8), ("Mon", "19°", "9°", "sunny", 1),
                    ("Tue", "15°", "8°", "rainy", 0.2), ("Wed", "14°", "7°", "partlyCloudy", 0)])
RAIN_AT, STORM_AT, SNOW_AT, CLEARS_AT, NIGHT_AT = 13.0, 17.0, 21.5, 25.5, 29.5
SCENES = [
    (0.0, dict(SUMMER, condition="sunny", label="Sunny", temp="17 °C", wind=6, bearing=90, humidity=72, pressure="1,018 hPa", uv="1")),
    (4.5, dict(SUMMER, condition="sunny", label="Sunny", temp="24 °C", wind=8, bearing=120, humidity=52, pressure="1,018 hPa", uv="6")),
    (8.5, dict(SUMMER, condition="partlyCloudy", label="Partly cloudy", temp="26 °C", wind=14, bearing=200, humidity=55,
               pressure="1,015 hPa", uv="7")),
    (RAIN_AT, dict(AUTUMN, condition="rainy", label="Rainy", temp="12 °C", wind=22, bearing=255, humidity=90,
                   pressure="1,006 hPa", uv="1")),
    (STORM_AT, dict(AUTUMN, condition="lightningRainy", label="Thunderstorm", temp="10 °C", wind=34, bearing=290, humidity=96,
                    pressure="998 hPa", uv="0")),
    (SNOW_AT, dict(WINTER, condition="snowy", label="Snowy", temp="-4 °C", wind=20, bearing=40, humidity=88,
                   pressure="1,021 hPa", uv="0")),
    # Hardly any wind at golden hour: the clouds drift slowly.
    (CLEARS_AT, dict(SPRING, condition="partlyCloudy", label="Partly cloudy", temp="14 °C", wind=2, bearing=300, humidity=64,
                     pressure="1,014 hPa", uv="1")),
    (NIGHT_AT, dict(SPRING, condition="clearNight", label="Clear, night", temp="9 °C", wind=4, bearing=340, humidity=70,
                    pressure="1,016 hPa", uv="0")),
]
# The sun, the moon and the cloud through the day: (second, value), linear
# between. The cloud is given as real cover all day, so it thickens and
# clears gradually rather than stepping with the condition.
ELEVATION = [(0, 1.5), (4.5, 12), (8.5, 45), (13, 40), (17, 25), (21.5, 10), (25.5, 5), (28, 1.2), (29.5, -2), (31, -12),
             (33, -28), (42, -32)]
SUN_PATH = [(0, 0.02), (8.5, 0.4), (13, 0.55), (17, 0.66), (21.5, 0.78), (25.5, 0.9), (28, 0.965), (29.5, 1.02), (32, 1.3)]
COVER = [(0, 0.04), (6, 0.06), (8.5, 0.2), (10.5, 0.42), (12.5, 0.62), (13.6, 0.85), (15, 1.0), (24.6, 1.0), (26.8, 0.55),
         (29.5, 0.4), (31.5, 0.05)]
HIGH_CLOUD = [(0, 0), (24.8, 0), (27, 0.85), (29.5, 0.85), (31, 0)]
# The moon is already up, right of the title, when the dusk lets it show; it
# then drifts slowly on, waxing from a thin crescent to full.
MOON_PATH = [(0, 0.4), (28, 0.4), (36, 0.62), (42, 0.66)]
MOON_PHASE = [(0, 0.07), (29.5, 0.07), (35.5, 0.5), (42, 0.5)]
CLOCK = [(0, 5 * 60 + 20), (28, 19 * 60 + 40), (31, 21 * 60), (42, 23 * 60 + 30)]   # minutes after midnight
# The night sky starts at a random turn; this seed brings the Plough across the card.
SKY_SEED = 3

# ---- the copy --------------------------------------------------------------------
# (from, to, the line's opening, its close in italics)
COPY = [
    (0.5, 4.2, "Your dashboard", "just got a window."),
    (4.7, 8.2, "The real sun,", "where it really is."),
    (8.8, 12.6, "The real sky,", "as it happens."),
    (13.3, 16.7, "When it rains,", "it runs down the glass."),
    (17.3, 21.2, "When it storms,", "you'll see it strike."),
    (21.8, 25.2, "When it snows,", "it rides the wind."),
    (25.8, 29.2, "Golden hour,", "right on time."),
    (29.8, 34.6, "And the moon,", "in every phase."),
]
# The end: the card swells and fades away, and the name returns in the
# centre, with the tagline and the way to get it below.
END_AT = 35.0
END_KICKER = "THE LIVING WEATHER CARD"
END_LINE = "A window to the sky, for Home Assistant."
END_ACTION = "Get it in the marketplace"


# Every time above is on a 35-second day; the film gives the day 47, so
# each scene, and each change between them, has a third more room.
DAY_SCALE = 47 / 35
_t = lambda seconds: round(seconds * DAY_SCALE, 2)
RAIN_AT, STORM_AT, SNOW_AT, CLEARS_AT, NIGHT_AT, END_AT = (_t(x) for x in (RAIN_AT, STORM_AT, SNOW_AT, CLEARS_AT, NIGHT_AT, END_AT))
SCENES = [(_t(when), scene) for when, scene in SCENES]
ELEVATION, SUN_PATH, COVER, HIGH_CLOUD, MOON_PATH, MOON_PHASE, CLOCK = (
    [(_t(when), value) for when, value in keys] for keys in (ELEVATION, SUN_PATH, COVER, HIGH_CLOUD, MOON_PATH, MOON_PHASE, CLOCK))
COPY = [(_t(start), _t(end), first, second) for start, end, first, second in COPY]


def at(keys, t):
    if t <= keys[0][0]:
        return keys[0][1]
    for (t0, v0), (t1, v1) in zip(keys, keys[1:]):
        if t <= t1:
            return v0 + (v1 - v0) * (t - t0) / (t1 - t0)
    return keys[-1][1]


def scene_at(t):
    current = SCENES[0][1]
    for start, scene in SCENES:
        if t >= start:
            current = scene
    return current


def ease(t):
    t = min(1.0, max(0.0, t))
    return t * t * (3 - 2 * t)


# ---- rendering the card: one headless run -----------------------------------------

def card_data(t, light, ink):
    s = scene_at(t)
    elevation = at(ELEVATION, t)
    if elevation <= -6:
        time_of_day = "night"
    elif elevation < 12:
        time_of_day = "morning" if t < RAIN_AT else "evening"
    else:
        time_of_day = "day"
    minutes = int(at(CLOCK, t) // 5 * 5)
    hour, minute = divmod(minutes, 60)
    clock = "%d:%02d %s" % ((hour - 1) % 12 + 1, minute, "AM" if hour < 12 else "PM")
    d = {
        "condition": s["condition"], "isNight": "true" if time_of_day == "night" else "false",
        "conditionLabel": s["label"], "location": "Home", "dateTime": s["date"] + ", " + clock,
        "temperature": s["temp"], "highLow": s["high_low"], "windSpeed": s["wind"],
        "moonPhase": round(at(MOON_PHASE, t), 4),
        "showCurrent": "true", "showForecast": "true", "showDetails": "true",
        "timeOfDay": time_of_day, "sunElevation": round(light, 2), "sunPath": round(at(SUN_PATH, t), 4),
        "moonPath": round(at(MOON_PATH, t), 4), "fogAmount": 0, "cloudCover": round(at(COVER, t), 3),
        "highCloud": round(at(HIGH_CLOUD, t), 3), "clearing": 0,
        "windValue": "%d km/h" % s["wind"], "windBearing": s["bearing"], "humidityValue": "%d%%" % s["humidity"],
        "humidity": s["humidity"], "pressureValue": s["pressure"], "uvValue": s["uv"],
        "textColor": ink[0], "textMuted": ink[1], "textHalo": ink[2],
    }
    for i, (name, high, low, cond, graph) in enumerate(s["days"], 1):
        d.update({f"day{i}/name": name, f"day{i}/high": high, f"day{i}/low": low, f"day{i}/condition": cond,
                  f"day{i}/visible": "true", f"day{i}/night": "false", f"day{i}/graph": graph})
    return d


def film_project(name, density):
    """A copy of the Rive project set up for the film:
    - its sky and glass layers draw at `density` px per point (headless, they
      draw at 1 px per point and are stretched to fit, which is soft);
    - its weather crossfade runs over CROSSFADE seconds instead of 0.6."""
    copy = os.path.join(WORK, name)
    shutil.rmtree(copy, ignore_errors=True)
    os.makedirs(copy)
    for item in os.listdir(PROJECT):
        src = os.path.join(PROJECT, item)
        if item == "fonts":
            shutil.copytree(src, os.path.join(copy, item))
        elif item == "rive.yaml" or item.endswith((".rml", ".luau", ".wgsl")):
            shutil.copy(src, copy)
    most = max(3, math.ceil(density))
    # The feed is the preview's; the film sends its own data.
    open(os.path.join(copy, "preview_feed.luau"), "w").write("return {} :: { { string } }\n")
    for item, old, new in (("clouds.luau", "local MIN_SCALE = 1\n", "local MIN_SCALE = %s\n" % density),
                           ("clouds.luau", "local MAX_SCALE = 3\n", "local MAX_SCALE = %s\n" % most),
                           ("glass.luau", "return math.clamp(self.scale, 1, 3)", "return math.clamp(self.scale, %s, %s)" % (density, most)),
                           ("scene.rml", 'duration="0.6" name="Crossfade"', 'duration="%s" name="Crossfade"' % CROSSFADE)):
        path = os.path.join(copy, item)
        text = open(path).read()
        if text.count(old) != 1:
            raise SystemExit("film_project: %s no longer has %r" % (item, old))
        open(path, "w").write(text.replace(old, new))
    # In the film the sky is on screen before the card reveals its data (it
    # is what the opening shows), so the reveal must not fade the sky and
    # its light in, and the card must not reveal itself after 3 s unasked.
    path = os.path.join(copy, "scene.rml")
    text = open(path).read()
    text, sky = re.subn(r'\s*<KeyedObject objectId="0:69[01]">.*?</KeyedObject>', "", text, flags=re.S)
    text, wait = re.subn(r'duration="180" name="Card Waiting"', 'duration="100000" name="Card Waiting"', text)
    if sky != 6 or wait != 1:
        raise SystemExit("film_project: the reveal's keys have changed (%d, %d)" % (sky, wait))
    open(path, "w").write(text)
    return copy


PILL_KEYS = ("windValue", "windBearing", "humidityValue", "pressureValue", "uvValue")


def render_take():
    """Writes TAKE/0000.png … one frame every 1/30 s of a single run of the
    card, and TAKE_OPEN/… the opening's frames: the same moments with the
    card's text, forecast and pills off, at full-frame size."""
    times = [max(0.0, k / FPS - INTRO) for k in range(TOTAL)]   # the day's time at each frame
    # The light's elevation and the text colours, from the card's own code.
    query = [dict(condition=scene_at(t)["condition"], elevation=at(ELEVATION, t), fog=0, cover=at(COVER, t)) for t in times]
    query_file = os.path.join(WORK, "ink-query.json")
    json.dump(query, open(query_file, "w"))
    inks = json.loads(subprocess.run(["node", os.path.join(HERE, "ink.mjs"), "@" + query_file], cwd=ROOT,
                                     capture_output=True, text=True, check=True).stdout.strip().splitlines()[-1])
    # The card eases its text colour and its light; so does this, in step
    # with the slowed crossfade.
    rgba = lambda h: np.array([int(h[i:i + 2], 16) for i in range(0, 8, 2)], dtype=float)
    smooth = {c: rgba(inks[0][c]) for c in ("text", "muted", "halo")}
    light = inks[0]["light"]
    blend = 1 - math.exp(-1 / (0.9 * FPS))
    frames, last = [], {}                 # per frame: the data lines that change at it
    for k, t in enumerate(times):
        for c in smooth:
            smooth[c] += (rgba(inks[k][c]) - smooth[c]) * blend
        light += (inks[k]["light"] - light) * blend
        ink = ["".join("%02X" % round(v) for v in smooth[c]) for c in ("text", "muted", "halo")]
        data = card_data(t, light, ink)
        lines = [f"data {key}={value}" for key, value in data.items() if last.get(key) != value]
        # The pills play their entrance again whenever what they show changes.
        if last and [data[key] for key in PILL_KEYS] != [last[key] for key in PILL_KEYS]:
            lines.append("data pillsRefresh=1")
        last = data
        frames.append(lines)

    def take(folder, project, size, count, extra, reveal_at):
        os.makedirs(folder, exist_ok=True)
        cmds = []
        for k in range(count):
            cmds += frames[k]
            if k == 0:
                # Let the scene settle on its first values before the film
                # starts (the sun eases to its place from the file's default,
                # which showed as it drifting the wrong way); the glass
                # layer's first draw is a warm-up frame.
                cmds += extra + ["advance 8s", "screenshot " + os.path.join(folder, "warmup.png")]
            if k == reveal_at:
                cmds.append("data reveal=1")
            cmds += ["advance 2", "screenshot " + os.path.join(folder, "%04d.png" % k)]
        cmds.append("quit")
        script = "\n".join(cmds) + "\n"
        stamp = os.path.join(folder, "stamp")
        digest = hashlib.sha256((script + "%s %s %s %s v3" % (size, CROSSFADE, SKY_SEED, INTRO) + "".join(
            open(os.path.join(PROJECT, item)).read() for item in ("scene.rml", "glass.luau", "glass.wgsl", "clouds.luau", "clouds.wgsl")
        )).encode()).hexdigest()
        if os.path.exists(stamp) and open(stamp).read() == digest and os.path.exists(os.path.join(folder, "%04d.png" % (count - 1))):
            return folder, "unchanged, reusing"
        res = subprocess.run(["rive", ".", "--commands", "--seed=%d" % SKY_SEED, "--fit=contain", "--viewport=%dx%d" % size],
                             cwd=film_project(project, size[0] / 400), input=script, capture_output=True, text=True)
        errors = [l for l in (res.stdout + res.stderr).splitlines() if l.startswith("err")]
        if errors:
            raise SystemExit("rive: " + "; ".join(errors[:3]))
        open(stamp, "w").write(digest)
        return folder, "rendered %d frames" % count

    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(2) as pool:
        # The card shows its data only once it is in place: its own reveal
        # (rows fading and rising in, pills springing up) starts there. The
        # opening take is the bare sky, square-cornered, and never reveals.
        jobs = [pool.submit(take, TAKE, "project", RENDER, TOTAL, [], round((DRAWS_BACK[1] + 0.05) * FPS)),
                pool.submit(take, TAKE_OPEN, "project-open", OPEN, OPEN_FRAMES,
                            ["data showCurrent=false", "data showForecast=false", "data showDetails=false", "data cornerRadius=0"], -1)]
        for job in jobs:
            print("take %s: %s" % job.result(), flush=True)


def lightning_times():
    """Seconds at which a strike lights the card, for the thunder: the picture
    jumps brighter and falls back within a few frames. At most one per 1.2 s."""
    first, last = round((INTRO + STORM_AT - 0.2) * FPS), round((INTRO + SNOW_AT - 0.2) * FPS)
    level = [np.asarray(Image.open(os.path.join(TAKE, "%04d.png" % k)).convert("L").resize((50, 33))).mean()
             for k in range(first, last + 10)]
    strikes = []
    for k in range(2, last - first):
        flash = level[k] - level[k - 2] > 14 and level[k] - level[k + 8] > 10
        if flash and (not strikes or (first + k) / FPS - strikes[-1] > 1.2):
            strikes.append((first + k) / FPS)
    return strikes


# ---- the score -------------------------------------------------------------------
SR = 44100


def midi(note):
    return 440.0 * 2 ** ((note - 69) / 12)


def plucked_string(f, length, r, damping=0.997, soft=0.12):
    """A plucked string (Karplus-Strong): a burst of noise going round a delay
    one period long, losing its highs each time round. `soft` rounds the
    pluck off (a fingertip, not a pick)."""
    period = max(2, int(round(SR / f)))
    cur = r.uniform(-1, 1, period)
    k = max(1, int(period * soft))
    cur = np.convolve(np.tile(cur, 3), np.ones(k) / k, mode="same")[period:2 * period]
    cur -= cur.mean()
    out = np.empty(length)
    pos = 0
    while pos < length:
        n = min(period, length - pos)
        out[pos:pos + n] = cur[:n]
        cur = damping * 0.5 * (cur + np.roll(cur, 1))
        pos += period
    return out / max(np.abs(out).max(), 1e-9)


def piano_note(f, length):
    """A soft piano note: stretched partials, the higher the shorter-lived."""
    tt = np.arange(length) / SR
    tone = np.zeros(length)
    for k in range(1, 8):
        fk = k * f * math.sqrt(1 + 0.0004 * k * k)
        tone += np.sin(2 * np.pi * fk * tt) / k ** 1.4 * np.exp(-tt / (2.4 / k ** 0.75))
    return tone * (1 - np.exp(-tt / 0.003))


def score(strikes):
    """An ambient piece that follows the day: airy at dawn, open at noon, minor in
    the rain, low in the storm, warm at dusk, resolved at night. Over it, the
    rain on the window, thunder after each strike, and birds once it clears."""
    n = SR * SECONDS
    t = np.arange(n) / SR
    rng = np.random.default_rng(7)
    # (from, bass, chord, how often a pluck sounds)
    chords = [(0.0, 38, [50, 57, 64, 66, 69], 0.45),          # D add9
              (_t(4.5) + INTRO, 43, [55, 59, 62, 66, 69], 0.8),      # G maj7
              ((RAIN_AT + INTRO), 35, [59, 62, 66, 69, 73], 0.85),      # B min9
              ((STORM_AT + INTRO), 40, [52, 55, 59, 62, 66], 0.55),     # E min9
              ((SNOW_AT + INTRO), 43, [55, 62, 66, 69, 74], 0.5),       # G add9, high and still
              ((CLEARS_AT + INTRO), 45, [57, 59, 64, 66, 73], 0.8),     # A 6/9
              ((NIGHT_AT + INTRO), 38, [50, 57, 64, 66, 73], 0.5)]      # D maj9
    ends = [c[0] for c in chords[1:]] + [SECONDS + 2]
    left, right = np.zeros(n), np.zeros(n)

    def window(start, end, fade):
        up = np.clip((t - (start - fade / 2)) / fade, 0, 1)
        down = np.clip((t - (end - fade / 2)) / fade, 0, 1)
        return (up * up * (3 - 2 * up)) * (1 - down * down * (3 - 2 * down))

    def convolve(x, kernel):
        size = 1 << (len(x) + len(kernel)).bit_length()
        return np.fft.irfft(np.fft.rfft(x, size) * np.fft.rfft(kernel, size), size)[:len(x)]

    def shaped_noise(seed, low, high):
        spectrum = np.fft.rfft(np.random.default_rng(seed).standard_normal(n))
        freq = np.fft.rfftfreq(n, 1 / SR)
        spectrum *= 1 / (1 + (low / np.maximum(freq, 1)) ** 4) / (1 + (freq / high) ** 4)
        out = np.fft.irfft(spectrum, n)
        return out / np.abs(out).max()

    # Pads: each chord note as a few detuned, soft-edged voices, crossfading.
    for (start, bass, notes, _), end in zip(chords, ends):
        env = window(start, end, 2.2)
        for i, note in enumerate(notes):
            f = midi(note)
            for detune, pan in ((-7, 0.25), (6, 0.75), (0, 0.5)):
                fd = f * 2 ** (detune / 1200)
                offset = rng.uniform(0, 6.28)
                if MUSIC == "acoustic":
                    # A bowed string: every harmonic, falling off, with a
                    # player's vibrato; only while this chord sounds.
                    a, b = max(0, int((start - 1.2) * SR)), min(n, int((end + 1.2) * SR))
                    tc = t[a:b]
                    phase = (2 * np.pi * fd * tc + offset
                             + 0.0035 * fd / 5.4 * np.sin(2 * np.pi * 5.4 * tc + i) * np.clip((tc - start) / 1.5, 0, 1))
                    voice = sum(np.sin(h * phase) / h ** 1.25 for h in range(1, 7)) * env[a:b] * 0.017
                    left[a:b] += voice * (1 - pan)
                    right[a:b] += voice * pan
                    continue
                phase = 2 * np.pi * fd * t + offset
                voice = np.sin(phase) + 0.28 * np.sin(2 * phase) + 0.1 * np.sin(3 * phase)
                voice *= env * 0.035 * (1 + 0.15 * np.sin(2 * np.pi * (0.11 + 0.03 * i) * t + i))
                left += voice * (1 - pan)
                right += voice * pan
        if MUSIC == "acoustic":
            # An upright bass, plucked on the chord and every other beat; a
            # piano rolling the chord in as it arrives.
            strings = np.random.default_rng(int(start * 10) + 5)
            when = max(start, 0.25)
            while when < min(end, SECONDS - 3) - 0.3:
                i0 = int(when * SR)
                note = plucked_string(midi(bass), min(n - i0, int(1.9 * SR)), strings, 0.9985, 0.3)
                note *= np.exp(-np.arange(len(note)) / (0.9 * SR)) * 0.2
                left[i0:i0 + len(note)] += note
                right[i0:i0 + len(note)] += note
                when += 60 / 96 * 2
            for i, note in enumerate(notes):
                i0 = int((max(start, 0.25) + 0.045 * i) * SR)
                tone = piano_note(midi(note), min(n - i0, int(4.5 * SR))) * 0.035
                pan = 0.35 + 0.075 * i
                left[i0:i0 + len(tone)] += tone * (1 - pan)
                right[i0:i0 + len(tone)] += tone * pan
            continue
        sub = np.sin(2 * np.pi * midi(bass) * t) + 0.2 * np.sin(4 * np.pi * midi(bass) * t)
        left += sub * env * 0.11
        right += sub * env * 0.11

    # Plucks: a slow arpeggio through each chord, an octave up, with echoes.
    plucks_l, plucks_r = np.zeros(n), np.zeros(n)
    guitar = np.random.default_rng(99)      # the strings' own noise; the melody's choices stay on `rng`
    step = 60 / 96 / 2                                   # eighth notes at 96 bpm
    pattern = [0, 2, 1, 3, 2, 4, 3, 1]
    beat, when = 0, 0.9
    while when < SECONDS - 2.6:
        start, _, notes, density = [c for c in chords if c[0] <= when][-1]
        if rng.random() < density:
            note = notes[pattern[beat % 8]] + (24 if start == (NIGHT_AT + INTRO) and beat % 3 == 0 else 12)
            f = midi(note)
            i0 = int(when * SR)
            length = min(n - i0, int(2.4 * SR))
            tt = np.arange(length) / SR
            if MUSIC == "acoustic":
                # The same notes on a nylon-string guitar.
                tone = plucked_string(f, length, guitar) * np.exp(-tt / 1.1) * 0.15 * (0.7 + 0.3 * rng.random())
            else:
                tone = (np.sin(2 * np.pi * f * tt) + 0.35 * np.sin(4 * np.pi * f * tt) * np.exp(-tt / 0.25)
                        + 0.12 * np.sin(6 * np.pi * f * tt) * np.exp(-tt / 0.12))
                tone *= np.exp(-tt / 0.7) * (1 - np.exp(-tt / 0.004)) * 0.085 * (0.7 + 0.3 * rng.random())
            pan = 0.3 + 0.4 * rng.random()
            plucks_l[i0:i0 + length] += tone * (1 - pan)
            plucks_r[i0:i0 + length] += tone * pan
        beat += 1
        when += step
    for tap, gain in ((0.469, 0.38), (0.938, 0.17), (1.407, 0.07)):   # dotted-eighth echoes, ping-pong
        if MUSIC == "acoustic":
            break                                                     # a guitar in a room has no delay pedal
        shift = int(tap * SR)
        a, b = (plucks_l, plucks_r) if round(tap / 0.469) % 2 else (plucks_r, plucks_l)
        b[shift:] += a[:-shift] * gain
    left += plucks_l
    right += plucks_r

    # Birds, once the weather has cleared and the sun is out. What makes
    # birdsong sound like birdsong is repetition and shape: a bird repeats
    # one syllable in a steady rhythm, each syllable a fast glide in pitch
    # with a soft start, and it sings from a distance. Three singers, each
    # with its own syllables, heard a little way off (dulled, mostly reverb).
    birds_l, birds_r = np.zeros(n), np.zeros(n)

    def syllable(contour, dur, vibrato=0.0):
        """One whistle: `contour` is its pitch (Hz) at even steps through it."""
        length = int(dur * SR)
        x = np.linspace(0, 1, length)
        freq = np.interp(x, np.linspace(0, 1, len(contour)), contour)
        if vibrato:
            freq = freq * (1 + vibrato * np.sin(2 * np.pi * 38 * x * dur))
        phase = 2 * np.pi * np.cumsum(freq) / SR
        attack = np.clip(x / 0.18, 0, 1)
        release = np.clip((1 - x) / 0.35, 0, 1)
        shape = (attack * attack * (3 - 2 * attack)) * (release * release * (3 - 2 * release))
        return (np.sin(phase) + 0.12 * np.sin(2 * phase) + 0.04 * np.sin(3 * phase)) * shape

    def sing(when, notes, gap, repeats, pan, level):
        """A phrase: the same few syllables, repeated in time."""
        for r in range(repeats):
            for note in notes:
                i0 = int(when * SR)
                if i0 + len(note) >= n:
                    return when
                loud = level * (0.75 + 0.25 * rng.random()) * (0.7 if r == 0 else 1.0)
                birds_l[i0:i0 + len(note)] += note * loud * (1 - pan)
                birds_r[i0:i0 + len(note)] += note * loud * pan
                when += len(note) / SR + gap * (0.9 + 0.2 * rng.random())
        return when

    first_song, last_song = (CLEARS_AT + INTRO) + 0.8, (NIGHT_AT + INTRO) + 0.3
    # A two-note call, high then low, like a tit: "tee-cher, tee-cher".
    tit = [syllable([5600, 5900, 5700], 0.11), syllable([4300, 4100, 3900], 0.13)]
    when = first_song
    while when < last_song:
        when = sing(when, tit, 0.05, int(rng.integers(2, 5)), 0.28, 0.020) + rng.uniform(0.9, 1.6)
    # Quick chirps that rise and fall, like a sparrow, in loose little runs.
    chirp = [syllable([3300, 4700, 5200, 4300, 3200], 0.07)]
    when = first_song + 0.5
    while when < last_song:
        when = sing(when, chirp, 0.12, int(rng.integers(2, 6)), 0.72, 0.017) + rng.uniform(0.5, 1.3)
    # A longer warble of varied, sliding notes with a trill, like a robin; each phrase is new.
    when = first_song + 1.1
    while when < last_song:
        notes = [syllable(list(rng.uniform(2600, 6200, int(rng.integers(2, 5)))), rng.uniform(0.06, 0.16),
                          0.03 if rng.random() < 0.35 else 0.0) for _ in range(int(rng.integers(5, 9)))]
        when = sing(when, notes, 0.035, 1, 0.5, 0.014) + rng.uniform(1.0, 1.8)
    # Heard from across a garden: the edge taken off, and an early echo.
    for channel in (birds_l, birds_r):
        channel[:] = np.convolve(channel, np.hanning(9) / np.hanning(9).sum(), mode="same")
        channel[int(0.021 * SR):] += channel[:-int(0.021 * SR)] * 0.3
    left += birds_l * 0.6
    right += birds_r * 0.6

    # Reverb: a long, dark tail.
    # (A long, dark hall for the synths; a smaller, warmer room for the acoustic players.)
    tail = int((2.2 if MUSIC == "acoustic" else 3.2) * SR)
    def reverb(x, seed):
        ir = np.random.default_rng(seed).standard_normal(tail) * np.exp(-np.arange(tail) / ((0.55 if MUSIC == "acoustic" else 0.9) * SR))
        return convolve(x, np.convolve(ir, np.ones(24) / 24, mode="same"))
    wet_l, wet_r = reverb(left + birds_l * 1.6, 1), reverb(right + birds_r * 1.6, 2)   # the birds mostly as echo
    scale = max(np.abs(wet_l).max(), np.abs(wet_r).max()) / max(np.abs(left).max(), np.abs(right).max())
    wet = 0.32 if MUSIC == "acoustic" else 0.5
    left = left * 0.75 + wet_l / scale * wet
    right = right * 0.75 + wet_r / scale * wet

    # Rain on the window. Not a hiss: rain is thousands of separate impacts,
    # so it is built from them. A soft, gusting wash for the rain further
    # off; a dense patter of tiny bright ticks for the drops landing; and,
    # nearer and lower, the odd fuller tap of a drop on the glass itself.
    falling = window((RAIN_AT + INTRO) + 0.3, (SNOW_AT + INTRO) + 0.8, 3.0) * (1 + 0.35 * window((STORM_AT + INTRO), (SNOW_AT + INTRO), 2.0))
    def rain(seed):
        r = np.random.default_rng(seed)
        gusts = np.interp(t, np.arange(0, SECONDS + 1, 0.35), r.uniform(0.75, 1.25, int((SECONDS + 1) / 0.35) + 1))
        wash = shaped_noise(seed + 100, 1400, 5200) * gusts * 0.016
        ticks = np.zeros(n)
        where = r.integers(0, n, 1100 * SECONDS)
        np.add.at(ticks, where, r.lognormal(0, 0.9, len(where)) * r.choice((-1, 1), len(where)))
        k = np.arange(int(0.004 * SR))
        patter = convolve(ticks, r.standard_normal(len(k)) * np.exp(-k / (0.0009 * SR)))
        patter = patter - np.convolve(patter, np.ones(30) / 30, mode="same")     # keep it bright
        patter = patter / np.abs(patter).max() * 0.11
        taps = np.zeros(n)
        for _ in range(11 * SECONDS):
            i0 = int(r.integers(0, n - 2400))
            x = np.arange(int(r.uniform(0.012, 0.03) * SR)) / SR
            f0 = r.uniform(900, 2600)
            taps[i0:i0 + len(x)] += (np.sin(2 * np.pi * (f0 * x - f0 * 6 * x * x)) * np.exp(-x / r.uniform(0.004, 0.009))
                                     * r.lognormal(0, 0.6) * 0.012)
        return (wash + patter + taps) * falling
    left += rain(11)
    right += rain(12)

    # Thunder after each strike.
    rumble_l, rumble_r = shaped_noise(21, 25, 110), shaped_noise(22, 25, 110)
    for strike in strikes:
        since = np.maximum(t - (strike + 0.12), 0)
        env = (1 - np.exp(-since / 0.03)) * np.exp(-since / 0.9) * 0.5
        drop = np.sin(2 * np.pi * (38 * since + 14 * (1 - np.exp(-since / 0.4)))) * 0.5
        left += (rumble_l + drop) * env
        right += (rumble_r + drop) * env

    master = np.clip(t / 0.5, 0, 1) * np.clip((SECONDS - t) / 2.6, 0, 1) ** 1.5
    mix = np.stack([left, right], axis=1) * master[:, None]
    mix = np.tanh(mix / np.abs(mix).max() * 1.6) / np.tanh(1.6) * 0.89
    path = os.path.join(WORK, "score.wav")
    with wave.open(path, "wb") as out:
        out.setnchannels(2)
        out.setsampwidth(2)
        out.setframerate(SR)
        out.writeframes((mix * 32767).astype("<i2").tobytes())
    return path


# ---- staging ---------------------------------------------------------------------
_cache = {}


def cached(key, make):
    if key not in _cache:
        _cache[key] = make()
    return _cache[key]


def typeface(name, size, weight=None):
    def make():
        f = ImageFont.truetype(os.path.join(FONTS, name), size)
        if weight:
            f.set_variation_by_axes([weight])        # Geist: weight
        f.weight = weight
        return f
    return cached(("font", name, size, weight), make)


def text_block(text, font, tracking=0.0, outline=False):
    """White text with a soft shadow, on its own transparent image (20 px margin).
    `outline`: inside a thin rounded outline, like a button."""
    def make():
        probe = ImageDraw.Draw(Image.new("L", (8, 8)))
        widths = [probe.textlength(ch, font=font) + tracking for ch in text] if tracking else None
        width = sum(widths) if tracking else probe.textlength(text, font=font)
        ascent, descent = font.getmetrics()
        pad_x, pad_y = (26, 13) if outline else (0, 0)
        size = (int(width) + 40 + 2 * pad_x, ascent + descent + 40 + 2 * pad_y)
        ink = Image.new("L", size, 0)
        draw = ImageDraw.Draw(ink)
        if tracking:
            x = 20.0 + pad_x
            for ch, w in zip(text, widths):
                draw.text((x, 20 + pad_y), ch, font=font, fill=255)
                x += w
        else:
            draw.text((20 + pad_x, 20 + pad_y), text, font=font, fill=255)
        if outline:
            draw.rounded_rectangle((20, 20, size[0] - 21, size[1] - 21), (size[1] - 40) // 2, outline=200, width=2)
        block = Image.new("RGBA", size, (0, 0, 0, 0))
        block.paste((6, 8, 14, 255), (0, 3), ink.filter(ImageFilter.GaussianBlur(9)).point(lambda v: int(v * 0.5)))
        block.paste((247, 248, 251, 255), (0, 0), ink)
        return block
    return cached(("text", text, font.path, font.size, getattr(font, "weight", None), tracking, outline), make)


def pieces(text, font, by_letter=False, dim=1.0):
    """The words (or letters) of `text` as [(image, advance, opacity)]: each
    on its own image, with how far the next one starts after it."""
    tracking = TRACKING * font.size
    units = list(text) if by_letter else text.split(" ")
    out = []
    for i, unit in enumerate(units):
        advance = font.getlength(unit) + tracking * len(unit)
        if not by_letter and i < len(units) - 1:
            advance += font.getlength(" ")
        out.append((text_block(unit, font, tracking), advance, dim))
    return out


def copy_lines(first, second, size):
    """A line of copy as one row of words, or as two rows in the tall frame."""
    font = typeface(GEIST, size, COPY_WEIGHT)
    if TALL:
        return [pieces(first, font, dim=COPY_DIM), pieces(second, font)]
    opening = pieces(first, font, dim=COPY_DIM)
    opening[-1] = (opening[-1][0], opening[-1][1] + font.getlength(" "), COPY_DIM)
    return [opening + pieces(second, font)]


def copy_size():
    """The largest size at which every line of copy fits."""
    def make():
        size = 84 if TALL else 64
        widest = lambda a, b: max(sum(advance for _, advance, _ in row) for row in copy_lines(a, b, size))
        while size > 30 and any(widest(a, b) > COPY_W for _, _, a, b in COPY):
            size -= 2
        return size
    return cached("copy size", make)


def pop(x):
    """0..1 with a little overshoot before it settles (ease-out-back)."""
    x = min(1.0, max(0.0, x)) - 1
    return 1 + 2.70158 * x ** 3 + 1.70158 * x ** 2


def arrive_row(frame, row, cy, clock, start, leave, stagger, rise, first=0):
    """Draws a row of pieces centred on (W/2, cy), each arriving `stagger`
    seconds after the last from `rise` px below, the row widening as they
    come; from `leave` the whole row sinks a little and fades."""
    out = ease((clock - leave) / 0.4)
    progress = [(clock - start - stagger * (first + i)) / 0.5 for i in range(len(row))]
    widths = [advance * ease(p / 0.6) for (_, advance, _), p in zip(row, progress)]
    x = W / 2 - sum(widths) / 2
    for (block, advance, dim), p, width in zip(row, progress, widths):
        if p > 0:
            place_centred(frame, block, x + (block.size[0] - 40) / 2, cy + rise * (1 - pop(p)) + 14 * out,
                          min(1.0, p * 2.4) * (1 - out) * dim)
        x += width


def place_centred(frame, block, cx, cy, opacity, scale=1.0):
    """Composites block with its middle at (cx, cy), to a fraction of a pixel;
    `scale` resizes it first (smoothly: the size changes a pixel at a time)."""
    if opacity <= 0.003:
        return
    if scale != 1.0:
        size = (max(1, round(block.size[0] * scale)), max(1, round(block.size[1] * scale)))
        block = cached(("scaled", id(block), size), lambda: block.resize(size, Image.LANCZOS))
    x, y = cx - block.size[0] / 2, cy - block.size[1] / 2
    whole_x, whole_y = math.floor(x), math.floor(y)
    shifted = block.transform(block.size, Image.AFFINE, (1, 0, whole_x - x, 0, 1, whole_y - y), Image.BICUBIC)
    if opacity < 1:
        shifted.putalpha(shifted.getchannel("A").point(lambda v: int(v * opacity)))
    frame.alpha_composite(shifted, (whole_x, whole_y))


def backdrop(card):
    """The card's own picture, enlarged to fill the frame, blurred and dimmed
    (a little more along the top and bottom, behind the words)."""
    w, h = card.size
    # The middle of the card, as much of it as has the frame's shape.
    cw, ch = min(w, round(h * W / H)), min(h, round(w * H / W))
    fill = card.crop(((w - cw) // 2, (h - ch) // 2, (w - cw) // 2 + cw, (h - ch) // 2 + ch))
    small = (192, 108) if W > H else (108, 192)
    fill = fill.resize(small, Image.BILINEAR).filter(ImageFilter.GaussianBlur(7)).resize((W, H), Image.BICUBIC)
    def shade():
        y = np.arange(H)[:, None] / H
        edge = np.clip((0.2 - y) / 0.2, 0, 1) + np.clip((y - 0.78) / 0.22, 0, 1)
        return Image.fromarray(np.broadcast_to(142 - 30 * edge, (H, W)).astype("uint8"), "L")
    return Image.composite(fill, Image.new("RGB", (W, H), (6, 8, 14)), cached("shade", shade))


SHADOW_PAD = 130
NAME_FULL = 124 if TALL else 160        # the name's size, alone in the middle


def card_picture(card):
    """The card as RGBA, cut to its rounded outline."""
    def mask():
        layer = Image.new("L", RENDER, 0)
        ImageDraw.Draw(layer).rounded_rectangle((0, 0, RENDER[0] - 1, RENDER[1] - 1), RADIUS, fill=255)
        return layer
    picture = card.convert("RGBA")
    picture.putalpha(cached("mask", mask))
    return picture


def compose(k):
    film = k / FPS
    t = film - INTRO                                      # the day's time
    card = Image.open(os.path.join(TAKE, "%04d.png" % k)).convert("RGB")
    frame = backdrop(card).convert("RGBA")
    ending = ease((t - END_AT) / 1.3)
    if ending > 0:
        frame.alpha_composite(Image.new("RGBA", (W, H), (6, 8, 14, int(60 * ending))))

    # The card, on a soft shadow, pushing in very slowly: placed by an affine
    # map with sub-pixel precision, so its size and edges change continuously.
    # At the end it swells towards the viewer and fades away.
    def shadow():
        layer = Image.new("L", (RENDER[0] + 2 * SHADOW_PAD, RENDER[1] + 2 * SHADOW_PAD), 0)
        ImageDraw.Draw(layer).rounded_rectangle((SHADOW_PAD, SHADOW_PAD, SHADOW_PAD + RENDER[0], SHADOW_PAD + RENDER[1]),
                                                RADIUS, fill=150)
        return layer.filter(ImageFilter.GaussianBlur(40))
    # The opening: the same scene without its text fills the frame, then draws
    # back into the card's place, where the card (still showing only its sky)
    # takes over and then reveals its data.
    back = ease((film - DRAWS_BACK[0]) / (DRAWS_BACK[1] - DRAWS_BACK[0]))
    scale = (ZOOM[0] + (ZOOM[1] - ZOOM[0]) * k / (TOTAL - 1)) / RENDER[0] * (1 + 0.3 * ending * ending)
    full = max(W / RENDER[0], H / RENDER[1])              # the scale at which the card covers the frame
    scale *= (full / scale) ** (1 - back)
    shown = ease((back - 0.86) / 0.14) * (1 - ease((t - END_AT) / 1.0))
    middle = (W / 2 + (0.5 - OPEN_LOOKS_AT) * RENDER[0] * full, H / 2)   # the card's middle while it fills the frame
    left = CARD_CENTRE[0] + (middle[0] - CARD_CENTRE[0]) * (1 - back) - RENDER[0] * scale / 2
    top = CARD_CENTRE[1] + (middle[1] - CARD_CENTRE[1]) * (1 - back) - RENDER[1] * scale / 2
    if back > 0 and shown > 0 or back >= 1:
        soft = cached("shadow", shadow).transform(
            (W, H), Image.AFFINE, (1 / scale, 0, SHADOW_PAD - left / scale, 0, 1 / scale, SHADOW_PAD - (top + 28) / scale),
            Image.BILINEAR)
        lift = back * (1 - ease((t - END_AT) / 1.0))
        frame.paste((0, 0, 0, 255), (0, 0), soft.point(lambda v: int(v * lift)) if lift < 1 else soft)
    if back < 1:
        view = Image.open(os.path.join(TAKE_OPEN, "%04d.png" % min(k, OPEN_FRAMES - 1))).convert("RGBA")
        corners = Image.new("L", OPEN, 0)
        ImageDraw.Draw(corners).rounded_rectangle((0, 0, OPEN[0] - 1, OPEN[1] - 1), RADIUS * OPEN[0] / RENDER[0] * back, fill=255)
        view.putalpha(corners)
        s = scale * RENDER[0] / OPEN[0]
        frame.alpha_composite(view.transform((W, H), Image.AFFINE, (1 / s, 0, -left / s, 0, 1 / s, -top / s), Image.BICUBIC))
    if shown > 0:
        picture = card_picture(card).transform((W, H), Image.AFFINE, (1 / scale, 0, -left / scale, 0, 1 / scale, -top / scale), Image.BICUBIC)
        if shown < 1:
            picture.putalpha(picture.getchannel("A").point(lambda v: int(v * shown)))
        frame.alpha_composite(picture)

    # The name: over the sunrise to open, gone while the card plays, back for the end.
    name = cached("name", lambda: pieces(NAME, typeface(GEIST, NAME_FULL, NAME_WEIGHT), by_letter=True))
    mid = H * 0.46 if TALL else H / 2                    # the name's line: a little high in the tall frame
    arrive_row(frame, name, mid, film, NAME_SHOWS[0], NAME_SHOWS[1], 0.045, NAME_FULL * 0.45)
    arrive_row(frame, name, mid - 62, t, END_AT + 0.45, SECONDS, 0.045, NAME_FULL * 0.45)

    # The copy, below the card, word by word.
    size = copy_size()
    for start, end, first, second in COPY:
        if not (start - 0.1 <= t <= end + 0.6):
            continue
        count = 0
        for i, row in enumerate(copy_lines(first, second, size)):
            arrive_row(frame, row, COPY_AT + COPY_LINE * i, t, start, end, 0.085, size * 0.5, count)
            count += len(row)

    # The end: what it is and how to get it, under the name.
    if t >= END_AT:
        for block, y, opacity, delay in (
                (text_block(END_KICKER, typeface(GEIST, 23, 600), 5.5), mid - 178, 0.72, 0.9),
                (text_block(END_LINE, typeface(GEIST, 32, 400)), mid + 74, 0.88, 1.1),
                (text_block(END_ACTION, typeface(GEIST, 27, 600), outline=True), mid + 158, 0.96, 1.4)):
            arrive = ease((t - END_AT - delay) / 0.8)
            place_centred(frame, block, W / 2, y + 16 * (1 - arrive), arrive * opacity)

    # In from black, out to black.
    light = min(ease(film / 0.9), ease((SECONDS - film) / 0.5))
    result = frame.convert("RGB")
    if light < 1:
        result = Image.blend(Image.new("RGB", (W, H), (0, 0, 0)), result, light)
    result.save(os.path.join(FRAMES, "%04d.jpg" % k), quality=96, subsampling=0)
    return k


def main():
    os.makedirs(FRAMES, exist_ok=True)
    render_take()
    strikes = lightning_times()
    print("lightning at", ["%.2f" % s for s in strikes], flush=True)
    audio = score(strikes)
    with ProcessPoolExecutor() as pool:
        for k in pool.map(compose, range(TOTAL), chunksize=8):
            if k % 150 == 0:
                print("composed", k, "/", TOTAL, flush=True)
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-framerate", str(FPS), "-i", os.path.join(FRAMES, "%04d.jpg"),
                    "-i", audio, "-c:v", "libx264", "-preset", "slow", "-profile:v", "high",
                    # About what an enhanced-bitrate 1080p stream carries, roughly twice a standard one.
                    "-b:v", VIDEO_BITRATE, "-maxrate", "22M", "-bufsize", "30M", "-pix_fmt", "yuv420p",
                    "-c:a", "aac", "-b:a", "320k", "-shortest", "-movflags", "+faststart", OUT], check=True)
    print("wrote", OUT, flush=True)


if __name__ == "__main__":
    main()
