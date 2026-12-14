"""Мультик дня (content/cartoon): серии, цифры из вакансий, субтитры, таймлайн с несколькими голосами."""

import importlib.util
import itertools
import json
import re
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "content" / "kit"))
spec = importlib.util.spec_from_file_location("cartoon", ROOT / "content" / "cartoon" / "cartoon.py")
cartoon = importlib.util.module_from_spec(spec)
sys.modules["cartoon"] = cartoon
spec.loader.exec_module(cartoon)

import tts

SCENES_JS = (ROOT / "content" / "cartoon" / "cartoon.js").read_text("utf-8")
NBSP = " "


def vac(title, period=None, lo=None, hi=None, perks=()):
    return {"title": title, "salary_period": period, "salary_min": lo, "salary_max": hi, "perks": list(perks)}


@pytest.fixture
def data(tmp_path):
    vacs = [vac("Повар", "day", 15000, 16000) for _ in range(8)] + [vac("Курьер, доставка", "month", 400000, 500000) for _ in range(9)]
    vacs += [vac("Кассир", perks=["Без опыта"]) for _ in range(123)] + [vac("Повар-универсал", "day", 9000) for _ in range(3)]
    for i, v in enumerate(vacs[:30]):
        v["schedule"] = "2/2, 12 часов" if i < 25 else "5/2"
    vacs[0]["text"] = "Ночные смены"
    vacs += [vac(t, "month", 200000, 300000) for t in ("Продавец-консультант", "Администратор", "Бариста", "Кассир") for _ in range(8)]
    (tmp_path / "vacancies.json").write_text(json.dumps(vacs, ensure_ascii=False), "utf-8")
    return tmp_path


@pytest.mark.parametrize("ep", cartoon.all_episodes())
def test_episodes_are_valid(ep):
    assert cartoon.check(ep) == []
    e = cartoon.load(ep)
    for lang in cartoon.LANGS:
        tags = [w for w in e["caption"][lang].split() if w.startswith("#")]
        assert 1 <= len(tags) <= 5, "Instagram с декабря 2025 — не больше 5 хештегов"
        for name in cartoon.PLACEHOLDER.findall(json.dumps(e, ensure_ascii=False)):
            assert name.split(":")[0] in {"shift", "month", "perk", "count", "sched"}, name
    assert len(e["shots"]) <= 9, "до 9 сцен — ролик до ~40 секунд"


def test_every_scene_is_drawn():
    assert set(cartoon.REQUIRED) == set(re.findall(r"^  (\w+): \{$", SCENES_JS, re.MULTILINE))


def test_facts_from_vacancies(data):
    v = cartoon.facts(data)
    assert v["shift:повар"] == f"15{NBSP}500"  # медиана 15 500, шаг 500
    assert v["month:курьер"] == f"450{NBSP}000"  # заголовок до запятой, шаг 5 000
    assert v["perk:Без опыта"] == "100"  # вниз до сотен: «больше 100»
    assert "shift:повар-универсал" not in v, "меньше 8 вакансий с зарплатой — медиану не показываем"
    assert v["count:shift"] == "10"
    assert v["sched:2/2"] == "20" and v["sched:5/2"] == "0" and v["sched:6/1"] == "0"  # меньше сотни — вниз до десятков
    assert v["sched:night"] == "0"  # одна ночная — «0»: такие цифры в ролик не ставим


def test_missing_fact_is_an_error(data, tmp_path, monkeypatch):
    eps = tmp_path / "eps" / "episodes"
    eps.mkdir(parents=True)
    src = json.loads((ROOT / "content/cartoon/episodes/2026-12-09-do-zarplaty-mesyac.json").read_text("utf-8"))
    src["shots"][3]["ru"]["say"] = "Пекарю платят {shift:пекарь} тенге."
    (eps / "2030-01-01-test.json").write_text(json.dumps(src, ensure_ascii=False), "utf-8")
    monkeypatch.setattr(cartoon, "HERE", tmp_path / "eps")
    errs = cartoon.check("2030-01-01-test", cartoon.facts(data))
    assert any("shift:пекарь" in e for e in errs)


def test_forbidden_words(tmp_path, monkeypatch):
    (tmp_path / "episodes").mkdir()
    src = json.loads((ROOT / "content/cartoon/episodes/2026-12-09-do-zarplaty-mesyac.json").read_text("utf-8"))
    src["shots"][-1]["ru"]["pill"] = "Бесплатно для всех"
    (tmp_path / "episodes" / "2030-01-02-x.json").write_text(json.dumps(src, ensure_ascii=False), "utf-8")
    monkeypatch.setattr(cartoon, "HERE", tmp_path)
    assert any("бесплатно" in e for e in cartoon.check("2030-01-02-x"))


def _ep(folder, name, topic, feature):
    src = json.loads((ROOT / "content/cartoon/episodes/2026-12-09-do-zarplaty-mesyac.json").read_text("utf-8"))
    src.update(topic=topic, feature=feature)
    (folder / "episodes" / f"{name}.json").write_text(json.dumps(src, ensure_ascii=False), "utf-8")


def test_repeats(tmp_path, monkeypatch):
    """12.12 «Работа в 10 минутах от дома» пересказала мультик «Рядом с домом» (08.12) — такое ловит проверка."""
    (tmp_path / "episodes").mkdir()
    (tmp_path / "released.json").write_text(json.dumps(
        [{"date": "2030-01-01", "name": "Рядом с домом", "topic": "ryadom-s-domom", "feature": "ryadom"}], ensure_ascii=False), "utf-8")
    _ep(tmp_path, "2030-01-03-past", "smeny-past", "smeny")
    _ep(tmp_path, "2030-01-05-ryadom-10-minut", "ryadom-s-domom", "ryadom")
    _ep(tmp_path, "2030-01-06-a", "dengi-do-zarplaty", "smeny")
    _ep(tmp_path, "2030-01-09-b", "dengi-na-podarki", "smeny")
    _ep(tmp_path, "2030-01-20-c", "dengi-do-zarplaty", "zarplaty")
    _ep(tmp_path, "2030-01-28-d", "v-teple", "ryadom")
    monkeypatch.setattr(cartoon, "HERE", tmp_path)
    day = "2030-01-05"
    assert cartoon.repeats("2030-01-03-past", day) == [], "вышедшие серии не проверяем"
    errs = cartoon.repeats("2030-01-05-ryadom-10-minut", day)
    assert any("ryadom-s-domom" in e and "Рядом с домом" in e for e in errs), errs
    errs = cartoon.repeats("2030-01-06-a", day)  # 3 дня после вышедшей 03.01 и 3 дня до 09.01
    assert len(errs) == 2 and all("smeny" in e for e in errs), errs
    errs = cartoon.repeats("2030-01-20-c", day)
    assert errs == ["тема «dengi-do-zarplaty» уже была в серии 2030-01-06-a"], "тема — никогда, даже через две недели"
    assert cartoon.repeats("2030-01-28-d", day) == [], "функцию через неделю показать можно"


def test_episode_needs_topic_and_feature(tmp_path, monkeypatch):
    (tmp_path / "episodes").mkdir()
    _ep(tmp_path, "2030-02-01-x", "", "Смены")
    monkeypatch.setattr(cartoon, "HERE", tmp_path)
    errs = cartoon.check("2030-02-01-x")
    assert any(e.startswith("нет topic") for e in errs) and any(e.startswith("нет feature") for e in errs)


def test_released_cartoons_are_listed():
    """Мультики вне серий (cartoons/<папка>) записаны в released.json, иначе их темы можно повторить."""
    rel = cartoon.released()
    assert {r["dir"] for r in rel} == {f"cartoons/{p.name}" for p in (ROOT / "cartoons").iterdir() if (p / "README.md").exists()}  # не __pycache__
    for r in rel:
        assert cartoon.SLUG.fullmatch(r["topic"]) and cartoon.SLUG.fullmatch(r["feature"]) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", r["date"])


def test_chunks_keep_numbers_and_break_on_sentences():
    texts = [c["text"] for c in cartoon.chunks(f"Повару платят 15{NBSP}500 тенге. Всё просто.", 0, 3)]
    assert any(f"15{NBSP}500" in c for c in texts)
    assert texts[-1] == "Всё просто."
    texts = [c["text"] for c in cartoon.chunks("Платят 17 000 за одну смену", 0, 2)]
    assert any("17 000" in c for c in texts), texts
    assert cartoon.spoken(f"платят 15{NBSP}500 и 800-ден") == "платят 15500 и 800-ден"


@pytest.mark.parametrize("ep", cartoon.all_episodes())
def test_upcoming_episodes_follow_reach_rules(ep):
    """Охват по Instagram Agent Skill (Мирас 12.12): хук до 3 с, без приветствий, надпись до 6 слов, в конце одна
    просьба, подпись с хука и хештеги последним абзацем. Сегодняшняя серия уже вышла или собирается — смотрим с завтра."""
    tomorrow = (cartoon.datetime.now(cartoon.ASTANA) + cartoon.timedelta(days=1)).date().isoformat()
    assert cartoon.reach(ep, tomorrow) == []


def test_reach_notes(tmp_path, monkeypatch):
    (tmp_path / "episodes").mkdir()
    src = json.loads((ROOT / "content/cartoon/episodes/2026-12-09-do-zarplaty-mesyac.json").read_text("utf-8"))
    src["shots"][0]["ru"].update(say="Привет! Сегодня расскажу, где найти работу с зарплатой {month:курьер} тенге.",
                                 title="Где найти работу с хорошей зарплатой в Алматы")
    src["shots"][-1]["ru"]["say"] = "Сохрани и отправь другу!"
    src["caption"]["ru"] = "#работа #вакансии"
    (tmp_path / "episodes" / "2030-01-02-x.json").write_text(json.dumps(src, ensure_ascii=False), "utf-8")
    monkeypatch.setattr(cartoon, "HERE", tmp_path)
    notes = [n for n in cartoon.reach("2030-01-02-x", "2030-01-01") if n.startswith("ru:")]
    assert len(notes) == 5 and "сократите" in notes[0] and "приветствие" in notes[1], notes
    assert "6 слов" in notes[2] and "отправить, сохранить" in notes[3] and "хештеги" in notes[4], notes
    assert cartoon.reach("2030-01-02-x", "2030-01-03") == [], "вышедшие серии не смотрим"
    assert cartoon.hook_secs("Курьер или повар — кто получает больше?", "ru") < cartoon.HOOK_MAX
    assert cartoon.hook_secs("За смену {shift:повар} тенге", "ru") == cartoon.hook_secs("За смену 15 500 тенге", "ru")


def test_today_and_next(monkeypatch, tmp_path):
    (tmp_path / "episodes").mkdir()
    for n in ("2030-01-02-a", "2030-01-04-b"):
        (tmp_path / "episodes" / f"{n}.json").write_text("{}", "utf-8")
    monkeypatch.setattr(cartoon, "HERE", tmp_path)
    assert cartoon.today("2030-01-02") == "2030-01-02-a"
    assert cartoon.today("2030-01-03") == ""
    assert cartoon.upcoming("2030-01-03") == "2030-01-04-b"
    assert cartoon.upcoming("2031-01-01") == "2030-01-04-b"


def test_build_timeline_with_dialog(tmp_path, data):
    sr = tts.SR
    voices = tmp_path / "voices"
    for i, d in enumerate((0.6, 0.9, 1.2)):
        t = np.arange(int(d * sr)) / sr
        tts.write_wav(voices / f"{i}.wav", (0.4 * np.sin(2 * np.pi * 180 * t) * (0.5 + 0.5 * np.sin(2 * np.pi * 4 * t))).astype(np.float32))
    ep = "2026-12-12-grafik-2-2"  # в серии диалог подруги и героя
    tl = cartoon.build(ep, "ru", tmp_path / "out", cartoon.facts(data), stand_in=voices)
    shots = tl["shots"]
    assert shots[0]["t0"] == 0 and shots[-1]["t1"] == tl["dur"]
    for a, b in itertools.pairwise(shots):
        assert a["t1"] == b["t0"]
    for s in shots:
        assert s["t1"] - s["t0"] >= cartoon.MIN_SHOT - 1e-6
        for ln in s["lines"]:
            assert s["t0"] <= ln["t0"] < ln["t1"] <= s["t1"]
            assert ln["chunks"][0]["t0"] == ln["t0"]
    talk = next(s for s in shots if s["scene"] == "dialog")
    assert [ln["who"] for ln in talk["lines"]] == ["friend", "hero"]
    assert set(tl["mouth"]) == {"hero", "friend"}
    n = round(tl["dur"] * cartoon.FPS)
    assert all(abs(len(m) - n) <= 2 for m in tl["mouth"].values())
    assert tl["turn"] == next(s["t0"] for s in shots if s.get("turn"))
    assert tl["end"] == shots[-1]["t0"] and tl["stand_in"]
    x, rate = tts.read_wav(tmp_path / "out" / "voice.wav")
    assert rate == sr and abs(len(x) / sr - tl["dur"]) < 0.01
    assert (tmp_path / "out" / "caption.txt").read_text("utf-8").startswith("Два дня работаешь")


def test_built_episodes_have_nothing_tiktok_flagged():
    """14.12 TikTok: предупреждения «мошенничество» — без «ссылки в профиле», «всех вакансий Казахстана» и значка «!»."""
    risky = re.compile(r"ссылк\w* в профил|сілтеме профил|профильдегі сілтеме|все вакансии|барлық вакансия", re.I)
    assert cartoon.tame("Найди смену на вака́нтэ, ссылка в профиле.") == "Найди смену на вака́нтэ."
    assert cartoon.tame("Побей рекорд! Ссылка в профиле.\n\n#работа") == "Побей рекорд!\n\n#работа"
    assert cartoon.tame("На вака́нтэ все вакансии в одной ленте.") == "На вака́нтэ вакансии в одной ленте."
    for ep in cartoon.all_episodes():
        e = cartoon.load(ep)
        for lang in cartoon.LANGS:
            sh = cartoon.shots(e, lang)
            blob = json.dumps(sh, ensure_ascii=False) + cartoon.caption(e, lang, {})
            assert not risky.search(blob), (ep, lang, risky.search(blob).group(0))
            assert all(s.get("icon") != "alert" and "tagline" not in s for s in sh), ep
            assert all(ln["say"] for s in sh for ln in s["lines"]), ep
