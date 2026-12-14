"""Голос героя vacante: Yandex SpeechKit API v3 (регион Казахстан), тот же, что у мультиков (cartoons/*/voice.py).

Ключ — секрет YANDEX_TTS_API_KEY (сервисный аккаунт vacante-tts, область yc.ai.speechkitTts.execute).
Ударение: знак U+0301 после гласной («вака́нтэ») → «+» перед гласной для SpeechKit.
"""
from __future__ import annotations

import base64
import json
import os
import re
import urllib.error
import urllib.request
import wave
from pathlib import Path

import numpy as np

URL = "https://tts.api.ml.yandexcloud.kz/tts/v3/utteranceSynthesis"
SR = 48000


def speechkit_text(text: str) -> str:
    return re.sub(r"([аеёиоуыэюяАЕЁИОУЫЭЮЯ])́", r"+\1", text)


def synth(text: str, voice: str, role: str | None = None, speed: float | None = None,
          model: str | None = None) -> bytes:
    """Один запрос (до 250 знаков = 1 единица тарификации, ~1 ₸). Возвращает PCM 16 бит 48 кГц моно.
    model="livetts" — «живые» голоса (denis, sofia, irina…; скорость не меняется)."""
    hints: list[dict] = [{"voice": voice}]
    if role:
        hints.append({"role": role})
    if speed and model != "livetts":
        hints.append({"speed": speed})
    body = {"text": speechkit_text(text), "hints": hints, "loudnessNormalizationType": "LUFS",
            "outputAudioSpec": {"rawAudio": {"audioEncoding": "LINEAR16_PCM", "sampleRateHertz": SR}}}
    if model:
        body["model"] = model
    req = urllib.request.Request(URL, data=json.dumps(body, ensure_ascii=False).encode(), headers={
        "Authorization": f"Api-Key {os.environ['YANDEX_TTS_API_KEY']}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=90) as r:
            raw = r.read().decode()
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"SpeechKit {e.code}: {e.read().decode(errors='replace')[:500]}") from None
    audio = b""
    for line in raw.splitlines():
        if line.strip():
            obj = json.loads(line)
            if "error" in obj:
                raise RuntimeError(f"SpeechKit: {json.dumps(obj['error'], ensure_ascii=False)[:500]}")
            if data := obj.get("result", obj).get("audioChunk", {}).get("data"):
                audio += base64.b64decode(data)
    if not audio:
        raise RuntimeError("SpeechKit вернул пустой ответ: " + raw[:300])
    return audio


def read_wav(path: Path) -> tuple[np.ndarray, int]:
    """Моно float32 −1…1 и частота."""
    with wave.open(str(path), "rb") as w:
        sr, ch = w.getframerate(), w.getnchannels()
        x = np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").astype(np.float32) / 32768
    return (x.reshape(-1, ch).mean(axis=1) if ch > 1 else x), sr


def write_wav(path: Path, x: np.ndarray, sr: int = SR) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes((np.clip(x, -1, 1) * 32767).astype("<i2").tobytes())


def trim(x: np.ndarray, sr: int, lead: float = 0.03, tail: float = 0.1) -> np.ndarray:
    """Срезает тишину по краям реплики, с короткими фейдами, чтобы не щёлкало."""
    env = np.convolve(np.abs(x), np.ones(220) / 220, "same")
    on = np.where(env > 0.02)[0]
    if not len(on):
        return x
    x = x[max(0, on[0] - int(lead * sr)):min(len(x), on[-1] + int(tail * sr))].copy()
    f = min(len(x) // 4, int(0.01 * sr))
    if f:
        x[:f] *= np.linspace(0, 1, f)
        x[-f:] *= np.linspace(1, 0, f)
    return x


def mouth(x: np.ndarray, sr: int, fps: int = 30) -> list[float]:
    """Насколько открыт рот в каждом кадре (0…1): громкость голоса, быстрое открытие и мягкое закрытие."""
    hop = sr / fps
    n = int(np.ceil(len(x) / hop))
    rms = np.array([np.sqrt(np.mean(x[int(i * hop):int((i + 1) * hop)] ** 2)) if int(i * hop) < len(x) else 0.0
                    for i in range(n)])
    ref = np.percentile(rms[rms > 1e-4], 95) if np.any(rms > 1e-4) else 1.0
    raw = np.clip((rms / max(ref, 1e-4) - 0.12) / 0.88, 0, 1) ** 0.7
    out, v = [], 0.0
    for r in raw:
        v = r if r > v else v + (r - v) * 0.55  # открывается сразу, закрывается за 2–3 кадра
        out.append(round(float(v), 3))
    return out
