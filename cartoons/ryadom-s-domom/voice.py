"""Озвучка мультика: Yandex SpeechKit (API v3, регион Казахстан) или Piper.

python voice.py ru       → voice/ru/<id>.wav и voice/ru/index.json {id: {text, hash, dur}}
python voice.py samples  → voice/samples/<n>-<голос>.ogg: одна и та же фраза разными голосами SpeechKit,
                           список новых образцов — в out/samples-new.json (их отправляет send_tg.py voices).

Пересинтезирует только реплики, у которых поменялся текст или настройки голоса.
Движок задаёт voice.json: "engine": "yandex" (нужен секрет YANDEX_TTS_API_KEY — API-ключ сервисного аккаунта
vacante-tts с областью yc.ai.speechkitTts.execute) или "piper" (модель качается с Hugging Face, поэтому только
в GitHub Actions). Без ключа SpeechKit скрипт ничего не трогает и выходит с пометкой в логе.
Ударения: знак U+0301 после гласной («уже́»); для SpeechKit он сам превращается в «+» перед гласной («уж+е»).
"""
import base64
import hashlib
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request
import wave
from pathlib import Path

HERE = Path(__file__).parent
YANDEX_URL = "https://tts.api.ml.yandexcloud.kz/tts/v3/utteranceSynthesis"
YANDEX_SR = 48000
ROLES = {"good": "добрый", "friendly": "дружелюбный", "neutral": "обычный", "strict": "строгий", "evil": "злой",
         "whisper": "шёпот"}


def note(level: str, text: str) -> None:
    """Аннотация GitHub Actions: её видно в сводке запуска и через REST API."""
    print(f"::{level} title=Озвучка::" + text.replace("%", "%25").replace("\n", "%0A"))


def yandex_text(text: str) -> str:
    return re.sub(r"([аеёиоуыэюяАЕЁИОУЫЭЮЯ])́", r"+\1", text)


def yandex_tts(text: str, voice: str, role: str | None = None, speed: float | None = None, ogg: bool = False) -> bytes:
    """Один запрос к SpeechKit (до 250 знаков = 1 единица тарификации). Возвращает PCM 16 бит 48 кГц или OGG Opus."""
    hints: list[dict] = [{"voice": voice}]
    if role:
        hints.append({"role": role})
    if speed:
        hints.append({"speed": speed})
    spec = ({"containerAudio": {"containerAudioType": "OGG_OPUS"}} if ogg
            else {"rawAudio": {"audioEncoding": "LINEAR16_PCM", "sampleRateHertz": YANDEX_SR}})
    body = {"text": yandex_text(text), "hints": hints, "outputAudioSpec": spec, "loudnessNormalizationType": "LUFS"}
    req = urllib.request.Request(YANDEX_URL, data=json.dumps(body, ensure_ascii=False).encode(), headers={
        "Authorization": f"Api-Key {os.environ['YANDEX_TTS_API_KEY']}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=90) as r:
            raw = r.read().decode()
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"SpeechKit {e.code}: {e.read().decode(errors='replace')[:500]}") from None
    audio = b""
    for line in raw.splitlines():
        if not line.strip():
            continue
        obj = json.loads(line)
        if "error" in obj:
            raise RuntimeError(f"SpeechKit: {json.dumps(obj['error'], ensure_ascii=False)[:500]}")
        data = obj.get("result", obj).get("audioChunk", {}).get("data")
        if data:
            audio += base64.b64decode(data)
    if not audio:
        raise RuntimeError("SpeechKit вернул пустой ответ: " + raw[:300])
    return audio


def trim(path: Path, lead: float = 0.03, tail: float = 0.1) -> float:
    """Срезает тишину в начале и конце реплики; возвращает длительность."""
    import numpy as np

    with wave.open(str(path), "rb") as w:
        params, sr = w.getparams(), w.getframerate()
        x = np.frombuffer(w.readframes(w.getnframes()), dtype="<i2")
    env = np.convolve(np.abs(x.astype(float)) / 32768, np.ones(220) / 220, "same")
    on = np.where(env > 0.02)[0]
    if len(on):
        a, b = max(0, on[0] - int(lead * sr)), min(len(x), on[-1] + int(tail * sr))
        x = x[a:b].copy()
        f = min(len(x) // 4, int(0.01 * sr))  # короткие фейды, чтобы не щёлкало
        if f:
            x[:f] = (x[:f] * np.linspace(0, 1, f)).astype("<i2")
            x[-f:] = (x[-f:] * np.linspace(1, 0, f)).astype("<i2")
    with wave.open(str(path), "wb") as w:
        w.setparams(params)
        w.writeframes(x.tobytes())
    return len(x) / sr


def settings_of(cfg: dict) -> dict:
    if cfg.get("engine", "piper") == "yandex":
        return {"engine": "yandex", **{k: cfg.get(k) for k in ("voice", "role", "speed")}}
    p = cfg.get("piper", cfg)
    return {k: p[k] for k in ("voice", "length_scale", "noise_scale", "noise_w")}


def lines(lang: str) -> None:
    cfg = json.loads((HERE / "voice.json").read_text("utf-8"))[lang]
    out = HERE / "voice" / lang
    out.mkdir(parents=True, exist_ok=True)
    idx_path = out / "index.json"
    index = json.loads(idx_path.read_text("utf-8")) if idx_path.exists() else {}
    settings = settings_of(cfg)
    todo = {}
    for lid, text in cfg["lines"].items():
        h = hashlib.sha1(json.dumps([text, settings], ensure_ascii=False).encode()).hexdigest()[:12]
        if index.get(lid, {}).get("hash") != h or not (out / f"{lid}.wav").exists():
            todo[lid] = (text, h)
    if not todo:
        print("реплик пересинтезировано: 0")
        return
    yandex = settings.get("engine") == "yandex"
    if yandex and not os.environ.get("YANDEX_TTS_API_KEY"):
        note("notice", f"{len(todo)} реплик ждут озвучки SpeechKit, но секрета YANDEX_TTS_API_KEY нет — пропускаю")
        return
    for lid in list(index):
        if lid not in cfg["lines"]:
            index.pop(lid)
            (out / f"{lid}.wav").unlink(missing_ok=True)
    if yandex:
        for lid, (text, h) in todo.items():
            pcm = yandex_tts(text, cfg["voice"], cfg.get("role"), cfg.get("speed"))
            path = out / f"{lid}.wav"
            with wave.open(str(path), "wb") as w:
                w.setnchannels(1)
                w.setsampwidth(2)
                w.setframerate(YANDEX_SR)
                w.writeframes(pcm)
            dur = trim(path)
            index[lid] = {"text": text, "hash": h, "dur": round(dur, 3)}
            print(f"{lid}: {dur:.2f} с — {text}")
    else:
        p = cfg.get("piper", cfg)
        models = HERE / ".voices"
        models.mkdir(exist_ok=True)
        subprocess.run([sys.executable, "-m", "piper.download_voices", p["voice"], "--data-dir", str(models)], check=True)
        from piper import PiperVoice, SynthesisConfig

        voice = PiperVoice.load(str(models / f"{p['voice']}.onnx"))
        syn = SynthesisConfig(length_scale=p["length_scale"], noise_scale=p["noise_scale"],
                              noise_w_scale=p["noise_w"], normalize_audio=True, sentence_silence=0.12)
        for lid, (text, h) in todo.items():
            path = out / f"{lid}.wav"
            with wave.open(str(path), "wb") as w:
                voice.synthesize_wav(text, w, syn_config=syn)
            dur = trim(path)
            index[lid] = {"text": text, "hash": h, "dur": round(dur, 3)}
            print(f"{lid}: {dur:.2f} с — {text}")
    idx_path.write_text(json.dumps(index, ensure_ascii=False, indent=1) + "\n", "utf-8")
    note("notice", f"{lang}: пересинтезировано реплик {len(todo)}, всего {sum(v['dur'] for v in index.values()):.1f} с")


def samples() -> None:
    """Образцы голосов: по каждому языку из voice.json → samples одна и та же фраза разными голосами SpeechKit."""
    sets = json.loads((HERE / "voice.json").read_text("utf-8")).get("samples") or {}
    out = HERE / "voice" / "samples"
    out.mkdir(parents=True, exist_ok=True)
    idx_path = out / "index.json"
    index = json.loads(idx_path.read_text("utf-8")) if idx_path.exists() else {}
    todo, wanted = [], set()
    for lang, cfg in sets.items():
        for n, (voice, role) in enumerate(cfg["voices"], 1):
            name = f"{lang}-{n:02d}-{voice}" + (f"-{role}" if role else "")
            wanted.add(name)
            h = hashlib.sha1(json.dumps([cfg["text"], voice, role, cfg.get("speed")], ensure_ascii=False).encode()).hexdigest()[:12]
            if index.get(name) != h or not (out / f"{name}.ogg").exists():
                caption = f"{lang.upper()} · голос {n}: {voice}" + (f", {ROLES.get(role, role)}" if role else "")
                todo.append((name, cfg, voice, role, h, caption))
    for name in list(index):
        if name not in wanted:
            index.pop(name)
            (out / f"{name}.ogg").unlink(missing_ok=True)
    for f in out.glob("*.ogg"):
        if f.stem not in wanted:
            f.unlink()
    if todo and not os.environ.get("YANDEX_TTS_API_KEY"):
        note("notice", f"{len(todo)} образцов голосов ждут ключа SpeechKit (секрет YANDEX_TTS_API_KEY) — пропускаю")
        return
    new, errors = [], []
    for name, cfg, voice, role, h, caption in todo:
        try:
            ogg = yandex_tts(cfg["text"], voice, role, cfg.get("speed"), ogg=True)
        except RuntimeError as e:
            errors.append(f"{name}: {e}")
            if len(errors) >= 3 and not new:  # ключ или оплата не в порядке — дальше то же самое
                break
            continue
        (out / f"{name}.ogg").write_bytes(ogg)
        index[name] = h
        new.append([str(out / f"{name}.ogg"), caption])
    idx_path.write_text(json.dumps(index, ensure_ascii=False, indent=1) + "\n", "utf-8")
    (HERE / "out").mkdir(exist_ok=True)
    (HERE / "out" / "samples-new.json").write_text(json.dumps(new, ensure_ascii=False), "utf-8")
    if errors:
        note("warning", "\n".join(errors))
    note("notice", f"образцов голосов: новых {len(new)}, ошибок {len(errors)}")


if __name__ == "__main__":
    arg = sys.argv[1] if len(sys.argv) > 1 else "ru"
    samples() if arg == "samples" else lines(arg)
