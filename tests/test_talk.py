"""Говорящие ролики с героем (content/talk): сценарии, субтитры, рот по громкости голоса, таймлайн."""

import importlib.util
import itertools
import json
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "content" / "kit"))
spec = importlib.util.spec_from_file_location("talk", ROOT / "content" / "talk" / "talk.py")
talk = importlib.util.module_from_spec(spec)
sys.modules["talk"] = talk
spec.loader.exec_module(talk)

import tts

SHOW_KINDS = {"big", "bars", "pill", "phone", "end"}


@pytest.mark.parametrize("sid", talk.script_ids([]))
def test_scripts_are_complete(sid):
    script = talk.load(sid)
    for lang in talk.LANGS:
        part = script[lang]
        assert len(part["hooks"]) == 3, "три хука: проверяем, какое начало зацепит"
        assert all(h["say"] and h["text"] for h in part["hooks"])
        for line in part["lines"]:
            assert line["say"]
            if "show" in line:
                assert SHOW_KINDS & set(line["show"]), line
        assert "show" in part["lines"][-1] and "end" in part["lines"][-1]["show"], "последняя реплика — призыв и логотип"
        tags = [w for w in part["caption"].split() if w.startswith("#")]
        assert 1 <= len(tags) <= 5
    assert len(script["ru"]["lines"]) == len(script["kk"]["lines"])


def test_subtitle_chunks_keep_prepositions_and_names():
    ch = talk.chunks("Сейчас на вакантэ больше 800 вакансий с оплатой за смену.", 1.0, 5.0)
    texts = [c["text"] for c in ch]
    assert texts == ["Сейчас на вакантэ", "больше 800 вакансий", "с оплатой за смену."]
    assert ch[0]["t0"] == 1.0 and abs(ch[-1]["t1"] - 5.0) < 1e-6
    assert all(a["t1"] == b["t0"] for a, b in itertools.pairwise(ch))
    assert "«Смены и подработка»," in [c["text"] for c in talk.chunks("раздел «Смены и подработка», и город", 0, 2)]


def test_subtitle_chunks_keep_numbers_whole():
    texts = [c["text"] for c in talk.chunks("А у официанта наоборот: в Алматы 425 000, в Астане 400 000.", 0, 4)]
    assert " ".join(texts) == "А у официанта наоборот: в Алматы 425 000, в Астане 400 000."
    assert not any(t.endswith("425") or t.startswith("000") for t in texts)


def test_mouth_follows_loudness():
    sr = 48000
    t = np.arange(sr) / sr
    x = np.where(t < 0.5, 0.5 * np.sin(2 * np.pi * 220 * t), 0.0).astype(np.float32)  # полсекунды звука, потом тишина
    m = tts.mouth(x, sr, 30)
    assert len(m) == 30
    assert min(m[2:14]) > 0.8 and max(m[22:]) < 0.05  # говорит — рот открыт, замолчал — закрылся за пару кадров


def test_build_makes_timeline_with_hook_and_audio(tmp_path, monkeypatch):
    # отдельная папка без озвучки: тест не зависит от того, какие реплики уже озвучены в репозитории
    home = tmp_path / "talk"
    (home / "scripts").mkdir(parents=True)
    (home / "scripts" / "smeny.json").write_text((talk.HERE / "scripts" / "smeny.json").read_text("utf-8"), "utf-8")
    (home / "voice.json").write_text((talk.HERE / "voice.json").read_text("utf-8"), "utf-8")
    monkeypatch.setattr(talk, "HERE", home)
    sr = 48000
    stand = tmp_path / "wav"
    for i, dur in enumerate((1.0, 1.5)):
        tts.write_wav(stand / f"{i}.wav", (0.3 * np.sin(2 * np.pi * 180 * np.arange(int(sr * dur)) / sr)).astype(np.float32))
    out = tmp_path / "out"
    tl = talk.build("smeny", "ru", 1, out, stand_in=stand)
    assert tl["stand_in"] and tl["segs"][0]["hook"] == talk.load("smeny")["ru"]["hooks"][1]["text"]
    assert len(tl["segs"]) == 1 + len(talk.load("smeny")["ru"]["lines"])
    assert all(a["t1"] < b["t0"] for a, b in zip(tl["segs"], tl["segs"][1:]))
    x, rate = tts.read_wav(out / "voice.wav")
    assert rate == sr and abs(len(x) / sr - tl["dur"]) < 0.01
    assert len(tl["mouth"]) == pytest.approx(tl["dur"] * talk.FPS, abs=1)
    assert json.loads((out / "timeline.json").read_text("utf-8"))["id"] == "smeny"
    assert (out / "caption.txt").read_text("utf-8").startswith("Сколько платят")


def test_voice_cache_key_depends_on_text_and_voice():
    a = talk.key("Привет", {"voice": "ermil", "speed": 1.1})
    assert a == talk.key("Привет", {"speed": 1.1, "voice": "ermil"})
    assert a != talk.key("Привет!", {"voice": "ermil", "speed": 1.1})
    assert a != talk.key("Привет", {"voice": "madi", "speed": 1.1})
    assert talk.plain("вака́нтэ") == "вакантэ"
