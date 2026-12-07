"""Озвучка мультика голосом Piper (ru_RU-dmitri-medium: модель MIT, датасет CC0 — можно в рекламе).

python voice.py ru → voice/ru/<id>.wav и voice/ru/index.json {id: {text, hash, dur}}.
Пересинтезирует только реплики, у которых поменялся текст или настройки голоса. Модель качается с Hugging Face,
поэтому скрипт запускается в GitHub Actions (workflow «Мультик»), а готовые WAV коммитятся в ветку.
Ударения: знак ударения U+0301 после гласной («уже́»), проверка — piper.phonemize_espeak.
"""
import hashlib
import json
import subprocess
import sys
import wave
from pathlib import Path

HERE = Path(__file__).parent


def trim(path: Path, lead: float = 0.03, tail: float = 0.1) -> float:
    """Срезает тишину в начале и конце реплики (Piper оставляет ~0,25 с с краёв); возвращает длительность."""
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


def main() -> None:
    lang = sys.argv[1] if len(sys.argv) > 1 else "ru"
    cfg = json.loads((HERE / "voice.json").read_text("utf-8"))[lang]
    out = HERE / "voice" / lang
    out.mkdir(parents=True, exist_ok=True)
    idx_path = out / "index.json"
    index = json.loads(idx_path.read_text("utf-8")) if idx_path.exists() else {}
    settings = {k: cfg[k] for k in ("voice", "length_scale", "noise_scale", "noise_w")}
    todo = {}
    for lid, text in cfg["lines"].items():
        h = hashlib.sha1(json.dumps([text, settings], ensure_ascii=False).encode()).hexdigest()[:12]
        if index.get(lid, {}).get("hash") != h or not (out / f"{lid}.wav").exists():
            todo[lid] = (text, h)
    for lid in list(index):
        if lid not in cfg["lines"]:
            index.pop(lid)
            (out / f"{lid}.wav").unlink(missing_ok=True)
    if todo:
        models = HERE / ".voices"
        models.mkdir(exist_ok=True)
        subprocess.run([sys.executable, "-m", "piper.download_voices", cfg["voice"], "--data-dir", str(models)], check=True)
        from piper import PiperVoice, SynthesisConfig

        voice = PiperVoice.load(str(models / f"{cfg['voice']}.onnx"))
        syn = SynthesisConfig(length_scale=cfg["length_scale"], noise_scale=cfg["noise_scale"],
                              noise_w_scale=cfg["noise_w"], normalize_audio=True, sentence_silence=0.12)
        for lid, (text, h) in todo.items():
            path = out / f"{lid}.wav"
            with wave.open(str(path), "wb") as w:
                voice.synthesize_wav(text, w, syn_config=syn)
            dur = trim(path)
            index[lid] = {"text": text, "hash": h, "dur": round(dur, 3)}
            print(f"{lid}: {dur:.2f} с — {text}")
    idx_path.write_text(json.dumps(index, ensure_ascii=False, indent=1) + "\n", "utf-8")
    print("реплик пересинтезировано:", len(todo))


if __name__ == "__main__":
    main()
