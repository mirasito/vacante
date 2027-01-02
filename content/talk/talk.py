"""Говорящие ролики с героем vacante: сценарий → голос SpeechKit → таймлайн (субтитры, рот по громкости) → видео.

python content/talk/talk.py voice [ID ...]            озвучить новые реплики всех (или названных) сценариев
python content/talk/talk.py list [ID ...]             «id lang вариант» для каждого ролика (3 хука × 2 языка)
python content/talk/talk.py build ID LANG N OUT_DIR   OUT_DIR/timeline.json и OUT_DIR/voice.wav для render.mjs
    --stand-in DIR   черновой предпросмотр без SpeechKit: вместо неозвученных реплик берёт WAV из DIR по кругу

Сценарий scripts/<id>.json: для ru и kk три хука {say, text} (первая фраза и надпись сверху — проверяем, какой
зацепит), реплики {say, show, arms} и подпись к посту. Голос кэшируется по тексту и настройкам: voice/<lang>/<hash>.wav,
поэтому правка одной реплики озвучивает только её. Ударение — U+0301 после гласной.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "kit"))
import tts

FPS = 30
LEAD, GAP, AFTER_HOOK, TAIL = 0.25, 0.28, 0.4, 1.4  # секунды тишины: в начале, между репликами, после хука, в конце
LANGS = ("ru", "kk")
WORD = re.compile(r"\d{1,3}(?: \d{3})+\S*|\S+")  # «425 000,» — одно слово: субтитр не рвёт число


def note(level: str, text: str) -> None:
    print(f"::{level} title=Говорящий ролик::" + text.replace("\n", "%0A"))


def load(sid: str) -> dict:
    return json.loads((HERE / "scripts" / f"{sid}.json").read_text("utf-8"))


def script_ids(ids: list[str]) -> list[str]:
    return ids or sorted(p.stem for p in (HERE / "scripts").glob("*.json"))


def settings(lang: str) -> dict:
    return json.loads((HERE / "voice.json").read_text("utf-8"))[lang]


def key(text: str, cfg: dict) -> str:
    return hashlib.sha1(json.dumps([text, cfg], ensure_ascii=False, sort_keys=True).encode()).hexdigest()[:12]


def phrases(script: dict, lang: str) -> list[str]:
    return [h["say"] for h in script[lang]["hooks"]] + [ln["say"] for ln in script[lang]["lines"]]


def plain(say: str) -> str:
    """Текст субтитра: без знаков ударения."""
    return say.replace("́", "")


def voice(ids: list[str]) -> int:
    todo: dict[tuple[str, str], str] = {}
    for sid in script_ids(ids):
        script = load(sid)
        for lang in LANGS:
            cfg = settings(lang)
            for say in phrases(script, lang):
                if not (HERE / "voice" / lang / f"{key(say, cfg)}.wav").exists():
                    todo[(lang, key(say, cfg))] = say
    if not todo:
        print("новых реплик нет")
        return 0
    if not os.environ.get("YANDEX_TTS_API_KEY"):
        note("notice", f"{len(todo)} реплик ждут озвучки, но секрета YANDEX_TTS_API_KEY нет — пропускаю")
        return 0
    for (lang, h), say in todo.items():
        cfg = settings(lang)
        x = np.frombuffer(tts.synth(say, cfg["voice"], cfg.get("role"), cfg.get("speed")), dtype="<i2").astype(np.float32) / 32768
        x = tts.trim(x, tts.SR)
        tts.write_wav(HERE / "voice" / lang / f"{h}.wav", x)
        idx = HERE / "voice" / lang / "index.json"
        index = json.loads(idx.read_text("utf-8")) if idx.exists() else {}
        index[h] = {"text": say, "dur": round(len(x) / tts.SR, 3)}
        idx.write_text(json.dumps(index, ensure_ascii=False, indent=1, sort_keys=True) + "\n", "utf-8")
        print(f"{lang} {h}: {len(x) / tts.SR:.2f} с — {say}")
    return 0


def chunks(text: str, t0: float, t1: float, max_chars: int = 22) -> list[dict]:
    """Субтитры кусками по 2–4 слова; время куска пропорционально числу букв."""
    words, out, cur = [], [], ""
    for w in WORD.findall(text):  # «Смены и подработка» не рвём, если название короткое
        if words and words[-1].startswith("«") and "»" not in words[-1] and len(words[-1]) + len(w) < max_chars:
            words[-1] += " " + w
        else:
            words.append(w)
    for w in words:
        if cur and len(cur) + 1 + len(w) > max_chars:
            head, _, last = cur.rpartition(" ")
            if head and (len(last) <= 2 or last == "—"):  # предлог или тире не оставляем в конце куска
                out.append(head)
                cur = f"{last} {w}"
            else:
                out.append(cur)
                cur = w
        else:
            cur = f"{cur} {w}".strip()
    if cur:
        out.append(cur)
    # висячее короткое слово — к предыдущему куску
    if len(out) > 1 and len(out[-1]) <= 4:
        out[-2:] = [out[-2] + " " + out[-1]]
    total = sum(len(c) + 2 for c in out) or 1
    res, t = [], t0
    for c in out:
        d = (t1 - t0) * (len(c) + 2) / total
        res.append({"text": c, "t0": round(t, 3), "t1": round(t + d, 3)})
        t += d
    return res


def build(sid: str, lang: str, variant: int, out: Path, stand_in: Path | None = None) -> dict:
    script, cfg = load(sid), settings(lang)
    hook = script[lang]["hooks"][variant]
    items = [{"say": hook["say"], "hook": hook["text"], "arms": "phone"}] + script[lang]["lines"]
    spare = sorted(stand_in.glob("*.wav")) if stand_in else []
    audio, segs, t, k = [np.zeros(int(LEAD * tts.SR), np.float32)], [], LEAD, 0
    for i, it in enumerate(items):
        path = HERE / "voice" / lang / f"{key(it['say'], cfg)}.wav"
        if not path.exists():
            if not spare:
                raise SystemExit(f"нет озвучки «{it['say']}» ({lang}) — сначала talk.py voice")
            path, k = spare[k % len(spare)], k + 1
        x, sr = tts.read_wav(path)
        if sr != tts.SR:
            x = np.interp(np.arange(0, len(x), sr / tts.SR), np.arange(len(x)), x).astype(np.float32)
        d = len(x) / tts.SR
        seg = {k2: v for k2, v in it.items() if k2 != "say"}
        seg.update(t0=round(t, 3), t1=round(t + d, 3), chunks=chunks(plain(it["say"]), t, t + d))
        segs.append(seg)
        pause = AFTER_HOOK if i == 0 else GAP
        audio += [x, np.zeros(int(pause * tts.SR), np.float32)]
        t += d + pause
    audio.append(np.zeros(int(TAIL * tts.SR), np.float32))
    wav = np.concatenate(audio)
    dur = len(wav) / tts.SR
    out.mkdir(parents=True, exist_ok=True)
    tts.write_wav(out / "voice.wav", wav)
    timeline = {"id": sid, "lang": lang, "variant": variant, "fps": FPS, "dur": round(dur, 3), "segs": segs,
                "mouth": tts.mouth(wav, tts.SR, FPS), "stand_in": bool(k)}
    (out / "timeline.json").write_text(json.dumps(timeline, ensure_ascii=False), "utf-8")
    (out / "caption.txt").write_text(script[lang]["caption"] + "\n", "utf-8")
    return timeline


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    v = sub.add_parser("voice")
    v.add_argument("ids", nargs="*")
    ls = sub.add_parser("list")
    ls.add_argument("ids", nargs="*")
    b = sub.add_parser("build")
    b.add_argument("id")
    b.add_argument("lang", choices=LANGS)
    b.add_argument("variant", type=int)
    b.add_argument("out", type=Path)
    b.add_argument("--stand-in", type=Path)
    args = ap.parse_args(argv)
    if args.cmd == "voice":
        return voice(args.ids)
    if args.cmd == "list":
        for sid in script_ids(args.ids):
            for lang in LANGS:
                for n in range(len(load(sid)[lang]["hooks"])):
                    print(sid, lang, n)
        return 0
    tl = build(args.id, args.lang, args.variant, args.out, args.stand_in)
    print(f"{args.id}-{args.lang}-{args.variant}: {tl['dur']:.1f} с, реплик {len(tl['segs'])}"
          + (" (черновой голос)" if tl["stand_in"] else ""))
    return 0


if __name__ == "__main__":
    sys.exit(main())
