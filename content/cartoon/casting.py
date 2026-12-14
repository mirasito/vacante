"""Кастинг голосов: одни и те же реплики из мультика разными голосами SpeechKit — ролик с номерами, Мирас выбирает.

python content/cartoon/casting.py OUT_DIR  → OUT_DIR/casting.mp4 и OUT_DIR/casting.json (номер → голос, роль, модель)
Нужен YANDEX_TTS_API_KEY. Голос, которого нет в регионе Казахстан (или «живая» модель livetts), пропускается с
предупреждением. Выбранный голос записать в voice.json (у livetts скорость не меняется — speed не нужен).
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE.parent / "kit"))
import tts  # noqa: E402

FONT = "/usr/share/fonts/opentype/inter/Inter-Bold.otf"
ROLES = {"good": "добрый", "friendly": "дружелюбный", "neutral": "обычный", "strict": "строгий", "evil": "злой",
         "casual": "разговорный", "formal": "деловой", None: "без роли"}
# (кто, язык, реплики, [(голос, роль, скорость, модель, пометка)])
GROUPS = [
    ("Герой · RU", "ru", ["Не перезвонят. Третий раз уже.", "Я прочитал вакансию: у вас ночные смены. Какой график?"], [
        ("ermil", "good", 1.1, None, "как сейчас"), ("ermil", "neutral", 1.0, None, ""), ("anton", "good", 1.0, None, ""),
        ("alexander", "good", 1.0, None, ""), ("kirill", "good", 1.0, None, ""), ("zahar", "good", 1.0, None, ""),
        ("denis", "casual", None, "livetts", "живой голос"), ("denis", "neutral", None, "livetts", "живой голос")]),
    ("Начальница · RU", "ru", ["Собеседование было в десять.", "Вопросы есть?", "Мы вам перезвоним."], [
        ("jane", "good", 1.05, None, "как сейчас"), ("jane", "evil", 1.0, None, ""), ("julia", "strict", 1.0, None, ""),
        ("omazh", "evil", 1.0, None, ""), ("irina", "formal", None, "livetts", "живой голос"),
        ("sofia", "casual", None, "livetts", "живой голос")]),
    ("Подруга · RU", "ru", ["Смотри, всё просто. Приди за десять минут и прочитай вакансию."], [
        ("masha", "friendly", 1.1, None, "как сейчас"), ("dasha", "friendly", 1.0, None, ""),
        ("lera", "friendly", 1.0, None, ""), ("vera", "casual", None, "livetts", "живой голос")]),
    ("Начальница · KZ", "kk", ["Сұхбат сағат онда еді.", "Сұрақтарыңыз бар ма?", "Біз сізге хабарласамыз."], [
        ("amira", None, 1.05, None, "как сейчас"), ("saule", "strict", 1.0, None, ""), ("saule", "neutral", 1.0, None, ""),
        ("zhanar", "neutral", 1.0, None, "")]),
]


def card(path: Path, n: int, who: str, voice: str, role: str | None, note: str, wav: Path, dur: float) -> None:
    """Карточка 720×1280: крупный номер, кто, голос и роль; звук — реплики этим голосом."""
    def txt(s: str, size: int, y: int, color: str = "white") -> str:
        s = s.replace("\\", "").replace("'", "’").replace(":", "\\:")
        return f"drawtext=fontfile={FONT}:text='{s}':fontsize={size}:fontcolor={color}:x=(w-text_w)/2:y={y}"
    vf = ",".join([txt(str(n), 170, 280, "#FFD43B"), txt(who, 36, 510), txt(f"{voice} · {ROLES.get(role, role)}", 44, 575),
                   *([txt(note, 32, 645, "#8CE99A")] if note else [])])
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c=0x1B2023:s=720x1280:r=30:d={dur:.2f}",
                    "-i", str(wav), "-vf", vf, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k",
                    "-ar", "48000", "-shortest", str(path)], check=True)


def main() -> int:
    out = Path(sys.argv[1])
    tmp = out / "casting"
    tmp.mkdir(parents=True, exist_ok=True)
    n, parts, index = 0, [], {}
    for who, lang, lines, voices in GROUPS:
        for voice, role, speed, model, note in voices:
            try:
                xs = [tts.trim(np.frombuffer(tts.synth(s, voice, role, speed, model), dtype="<i2").astype(np.float32)
                               / 32768, tts.SR) for s in lines]
            except Exception as e:  # noqa: BLE001 — нет голоса в регионе / модели: пропустить, сказать в логе
                print(f"::warning title=Кастинг голосов::{who} {voice} {role} {model or ''}: {str(e)[:300]}")
                continue
            gap = np.zeros(int(0.45 * tts.SR), np.float32)
            x = np.concatenate([np.zeros(int(0.5 * tts.SR), np.float32)] + [p for s in xs for p in (s, gap)]
                               + [np.zeros(int(0.4 * tts.SR), np.float32)])
            n += 1
            wav = tmp / f"{n:02d}.wav"
            tts.write_wav(wav, x)
            mp4 = tmp / f"{n:02d}.mp4"
            card(mp4, n, who, voice, role, note, wav, len(x) / tts.SR)
            parts.append(mp4)
            index[n] = {"who": who, "lang": lang, "voice": voice, "role": role, "speed": speed, "model": model}
            print(f"{n:2d} {who}: {voice} {role or ''} {model or ''}")
    if not parts:
        print("::error title=Кастинг голосов::ни один голос не озвучился")
        return 1
    (tmp / "list.txt").write_text("".join(f"file '{p.name}'\n" for p in parts))
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", str(tmp / "list.txt"), "-c", "copy",
                    "-movflags", "+faststart", str(out / "casting.mp4")], check=True)
    (out / "casting.json").write_text(json.dumps(index, ensure_ascii=False, indent=1), "utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
