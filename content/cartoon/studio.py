"""Мультик дня 2.0: сборка ролика в HyperFrames (heygen-com/hyperframes, Apache-2.0) — кадры и звук одним проектом.

python content/cartoon/studio.py fetch           записанные звуки и музыку Mixkit — в sounds/cache (CI, кэш actions/cache)
python content/cartoon/studio.py project DIR     DIR/timeline.json + DIR/sfx.json → проект DIR/hf (index.html, assets/)
python content/cartoon/studio.py finish DIR      DIR/hf/render.mp4 → DIR/cartoon.mp4: громкость −14 LUFS (2 прохода), faststart

Кадры рисует тот же cartoon.js (событие hf-seek), поверх — зерно и виньетка. Звук — дорожки <audio> с атрибутами
HyperFrames: реплики с обработкой голоса (срез гула, разборчивость, компрессор, «комната»), музыка с приглушением под
голос, записанные звуки на действиях. Синтезированных звуков нет (HyperFrames sound.md: «No synthesised tones»).
Звуки: sounds/*.mp3 — CC0 (Freesound через ghost-editor, лежат в репозитории); Mixkit — по лицензии Mixkit их можно
в ролики, но нельзя выкладывать файлами, поэтому скачиваются при сборке (fetch) и в репозиторий не попадают.
"""
from __future__ import annotations

import html
import json
import shutil
import subprocess
import sys
import urllib.request
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
SOUNDS = HERE / "sounds"
CACHE = SOUNDS / "cache"
FONTS = Path("/usr/share/fonts/opentype/inter")
FONT_FILES = {("VD", 800): "InterDisplay-ExtraBold.otf", ("VD", 900): "InterDisplay-Black.otf", ("VU", 500): "Inter-Medium.otf",
              ("VU", 600): "Inter-SemiBold.otf", ("VU", 700): "Inter-Bold.otf", ("VU", 800): "Inter-ExtraBold.otf"}

# голос: как в HyperFrames mixing.md — гул, «бубнение», разборчивость, ровная громкость, общая небольшая комната, потолок
VOICE_FX = {"version": 1, "nodes": [
    {"type": "highpass", "id": "hp", "label": "Remove Rumble", "params": {"frequency": 90, "q": 0.707, "poles": "2"}},
    {"type": "peaking", "id": "mud", "label": "Less Boom", "params": {"frequency": 250, "gain": -2, "q": 1}},
    {"type": "peaking", "id": "clar", "label": "Add Clarity", "params": {"frequency": 3000, "gain": 2.5, "q": 0.9}},
    {"type": "compressor", "id": "comp", "label": "Even Out Loudness", "params": {"threshold": -20, "ratio": 3, "attack": 12, "release": 180, "makeup": 3}},
    {"type": "reverb", "id": "room", "label": "Tight Room", "params": {"size": 0.25, "damping": 0.6, "wet": 0.1, "dry": 0.95}},
    {"type": "limiter", "id": "lim", "label": "Peak Ceiling", "params": {"limit": -1.5}},
]}
BED, DUCK = 0.3, 0.12  # музыка без голоса / под голосом (HyperFrames sound.md: ~0,14 под голосом)
SFX_GAIN = 0.8


def manifest() -> dict:
    return json.loads((SOUNDS / "manifest.json").read_text("utf-8"))


def sound_file(name: str, kind: str = "sfx") -> Path | None:
    """Файл звука/музыки: CC0 из репозитория или скачанный Mixkit; нет — None (звук пропускается)."""
    item = manifest()[kind].get(name)
    if not item:
        return None
    p = SOUNDS / item["file"] if "file" in item else CACHE / kind / f"{name}.mp3"
    return p if p.exists() else None


def fetch() -> int:
    """Скачать Mixkit (один раз; дальше кэш). Не скачалось — ролик соберётся без этого звука, будет предупреждение."""
    bad = 0
    for kind, items in manifest().items():
        for name, item in items.items():
            if "url" not in item:
                continue
            dst = CACHE / kind / f"{name}.mp3"
            if dst.exists() and dst.stat().st_size > 10_000:
                continue
            dst.parent.mkdir(parents=True, exist_ok=True)
            try:
                req = urllib.request.Request(item["url"], headers={"User-Agent": "Mozilla/5.0 (vacante cartoon build)"})
                with urllib.request.urlopen(req, timeout=60) as r:
                    data = r.read()
                if len(data) < 10_000 or not (data[:3] == b"ID3" or data[:2] in (b"\xff\xfb", b"\xff\xf3", b"\xff\xf2")):
                    raise ValueError(f"не mp3 ({len(data)} байт)")
                dst.write_bytes(data)
                print(f"ok   {kind} {name}")
            except Exception as e:  # noqa: BLE001 — любой сбой сети: без звука, но с предупреждением
                bad += 1
                print(f"::warning title=Мультик дня::не скачался {kind} {name}: {e}")
    return 0 if bad < 5 else 1


def _decode(path: Path, sr: int = 22050) -> np.ndarray:
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-ac", "1", "-ar", str(sr), "-f", "s16le", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, "<i2").astype(np.float32) / 32768


def music_entry(path: Path) -> float:
    """С какой секунды взять трек: тихое вступление пропускаем — вход там, где громкость дошла до 60 % обычной."""
    x, sr = _decode(path), 22050
    sec = np.array([np.sqrt(np.mean(x[i:i + sr] ** 2)) for i in range(0, len(x) - sr, sr // 4)])
    if len(sec) < 8:
        return 0.0
    ref = float(np.median(sec[: min(len(sec), 240)]))
    k = next((i for i, v in enumerate(sec) if v >= 0.6 * ref), 0)
    return round(min(k * 0.25, 8.0), 2)


def _attr(obj) -> str:
    return html.escape(json.dumps(obj, ensure_ascii=False, separators=(",", ":")), quote=True)


def duck_lane(lines: list[dict], dur: float, start: float = 0.0) -> dict:
    """Громкость музыки: BED без голоса, DUCK под голосом, подъём через 0,35 с после реплики. t — от начала дорожки."""
    spans: list[list[float]] = []
    for a, b in sorted((ln["t0"], ln["t1"]) for ln in lines):
        if spans and a - 0.5 <= spans[-1][1]:
            spans[-1][1] = max(spans[-1][1], b)
        else:
            spans.append([a, b])
    pts = [{"t": 0, "v": BED}]
    for a, b in spans:
        a, b = a - start, b - start
        if b < 0 or a > dur:
            continue
        for t, v in ((a - 0.15, BED), (a, DUCK), (b, DUCK), (b + 0.35, BED)):
            if 0 <= t <= dur and t > pts[-1]["t"]:
                pts.append({"t": round(t, 3), "v": v})
    return {"version": 1, "lanes": [{"target": "volume", "points": pts[:500]}]}


def project(d: Path) -> Path:
    """Проект HyperFrames из таймлайна cartoon.py и звуков сцен (sfx.json пишет render.mjs)."""
    tl = json.loads((d / "timeline.json").read_text("utf-8"))
    events = json.loads((d / "sfx.json").read_text("utf-8")) if (d / "sfx.json").exists() else []
    hf = d / "hf"
    if hf.exists():
        shutil.rmtree(hf)
    a = hf / "assets"
    for sub in ("fonts", "voice", "sfx", "music"):
        (a / sub).mkdir(parents=True)
    for f in ("base.js", "hero.js"):
        shutil.copy(HERE.parent / "kit" / f, a / f)
    js = (HERE / "cartoon.js").read_text("utf-8").replace("'../../app/assets/", "'assets/")
    (a / "cartoon.js").write_text(js, "utf-8")
    for f in ("logo-light.png", "logo-dark.png"):
        shutil.copy(ROOT / "app" / "assets" / f, a / f)
    for f in FONT_FILES.values():
        shutil.copy(FONTS / f, a / "fonts" / f)
    gsap = HERE / "node_modules" / "gsap" / "dist" / "gsap.min.js"
    shutil.copy(gsap, a / "gsap.min.js")
    dur = tl["dur"]
    audio: list[str] = []
    lines = [ln for sh in tl["shots"] for ln in sh["lines"]]
    for n, ln in enumerate(lines):  # реплики — каждая своей дорожкой-клипом с обработкой голоса
        src = Path(ln.pop("clip"))
        name = f"v{n:02d}.wav"
        shutil.copy(src, a / "voice" / name)
        audio.append(f'<audio id="v{n:02d}" class="clip" src="assets/voice/{name}" data-start="{ln["t0"]}" '
                     f'data-duration="{round(ln["t1"] - ln["t0"] + 0.25, 3)}" data-track-index="2" '
                     f'data-volume="1" data-fx-chain="{_attr(VOICE_FX)}"></audio>')
    # музыка: до поворота истории — music, после — music_turn (перекрёстно 0,8 с); вход с громкой части трека
    tracks = [(tl.get("music"), 0.0, tl["turn"] if tl.get("music_turn") and tl["turn"] > 1 else dur)]
    if tracks[0][2] < dur:
        tracks.append((tl["music_turn"], tl["turn"], dur))
    n_music = 0
    for k, (name, t0, t1) in enumerate(tracks):
        src = sound_file(name, "music") if name else None
        if not src:
            if name:
                print(f"::warning title=Мультик дня::нет музыки {name} (studio.py fetch) — ролик без неё")
            continue
        shutil.copy(src, a / "music" / f"{name}.mp3")
        n_music += 1
        last = k == len(tracks) - 1
        length = (t1 - t0) + (0 if last else 0.8)
        audio.append(f'<audio id="music{k}" class="clip" src="assets/music/{name}.mp3" data-start="{round(t0, 3)}" '
                     f'data-duration="{round(length, 3)}" data-media-start="{music_entry(src)}" data-track-index="{3 + k}" '
                     f'data-volume="1" data-fade-in="{0.15 if k == 0 else 0.8}" data-fade-out="{1.4 if last else 0.8}" '
                     f'data-automation="{_attr(duck_lane(lines, length, t0))}"></audio>')
    lanes: list[float] = []  # звуки могут накладываться: каждому — свободная дорожка
    used: set[str] = set()
    for n, e in enumerate(sorted(events, key=lambda e: e["t"])):
        src = sound_file(e["name"])
        if not src or e["t"] >= dur:
            continue
        if e["name"] not in used:
            shutil.copy(src, a / "sfx" / src.name)
            used.add(e["name"])
        length = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(src)],
                                      capture_output=True, text=True).stdout or 1)
        lane = next((i for i, free in enumerate(lanes) if free <= e["t"]), len(lanes))
        if lane == len(lanes):
            lanes.append(0)
        lanes[lane] = e["t"] + length
        audio.append(f'<audio id="s{n:02d}" class="clip" src="assets/sfx/{src.name}" data-start="{e["t"]}" data-duration="{round(min(length, dur - e["t"]), 3)}" '
                     f'data-track-index="{10 + lane}" data-volume="{round(float(e.get("gain", 1)) * SFX_GAIN, 3)}"></audio>')
    (a / "timeline.js").write_text("window.TL_DATA=" + json.dumps(tl, ensure_ascii=False) + ";", "utf-8")
    fonts = "\n".join(f"@font-face{{font-family:{fam};src:url(assets/fonts/{f});font-weight:{w}}}" for (fam, w), f in FONT_FILES.items())
    page = f"""<!doctype html>
<html lang="{'kk' if tl['lang'] == 'kk' else 'ru'}" data-resolution="portrait">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=1080, height=1920" />
<script src="assets/gsap.min.js"></script>
<style>
{fonts}
html,body{{margin:0;padding:0;width:1080px;height:1920px;overflow:hidden;background:#000}}
#stage svg{{display:block}}
#grain{{position:absolute;left:0;top:0;width:1080px;height:1920px;opacity:.06;mix-blend-mode:overlay;pointer-events:none}}
#vignette{{position:absolute;left:0;top:0;width:1080px;height:1920px;pointer-events:none;
  background:radial-gradient(ellipse 75% 60% at 50% 46%,rgba(0,0,0,0) 62%,rgba(0,0,0,.22) 100%)}}
</style>
</head>
<body>
<div id="root" data-composition-id="main" data-start="0" data-duration="{dur}" data-width="1080" data-height="1920">
  <div id="stage" class="clip" data-start="0" data-duration="{dur}" data-track-index="0"></div>
  <canvas id="grain" width="540" height="960"></canvas>
  <div id="vignette"></div>
  {chr(10).join('  ' + x for x in audio).strip()}
</div>
<script src="assets/base.js"></script>
<script src="assets/hero.js"></script>
<script src="assets/cartoon.js"></script>
<script src="assets/timeline.js"></script>
<script>
  window.ready.then(() => {{
    const tl = gsap.timeline({{ paused: true }});
    window.load(window.TL_DATA);
    window.addEventListener('hf-seek', e => window.seek(e.detail.time));
    window.seek(0);
    window.__timelines['main'] = tl;
  }});
</script>
</body>
</html>
"""
    (hf / "index.html").write_text(page, "utf-8")
    (hf / "hyperframes.json").write_text(json.dumps({"paths": {"assets": "assets"}, "media": {"autoProxy": False}}), "utf-8")
    print(f"{d.name}: проект HyperFrames — реплик {len(lines)}, музыки {n_music}, звуков {sum(1 for x in audio if 'id=\"s' in x)}")
    return hf


def finish(d: Path) -> Path:
    """Громкость как у роликов в соцсетях: −14 LUFS, пики −1,5 dBTP (loudnorm в два прохода), видео без перекодирования."""
    src, out = d / "hf" / "render.mp4", d / "cartoon.mp4"
    spec = "loudnorm=I=-14:TP=-1.5:LRA=11"
    err = subprocess.run(["ffmpeg", "-nostdin", "-hide_banner", "-i", str(src), "-af", spec + ":print_format=json", "-f", "null", "-"],
                         capture_output=True, text=True).stderr
    m = json.loads(err[err.rindex("{"):err.rindex("}") + 1])
    spec += (f":measured_I={m['input_i']}:measured_TP={m['input_tp']}:measured_LRA={m['input_lra']}"
             f":measured_thresh={m['input_thresh']}:offset={m['target_offset']}:linear=true")
    subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-y", "-i", str(src), "-map", "0:v", "-map", "0:a", "-c:v", "copy",
                    "-af", spec, "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-movflags", "+faststart", str(out)], check=True)
    print(f"{d.name}: громкость была {m['input_i']} LUFS → −14")
    return out


def main(argv: list[str]) -> int:
    if argv[:1] == ["fetch"]:
        return fetch()
    if len(argv) == 2 and argv[0] in ("project", "finish"):
        (project if argv[0] == "project" else finish)(Path(argv[1]))
        return 0
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
