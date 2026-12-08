"""Слайдшоу из данных vacante (content/slides): темы, цифры на кадрах, подписи, альбом для Telegram."""

import importlib.util
import json
import sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


sl = load("slides", ROOT / "content" / "slides" / "slides.py")
st = load("slides_send_tg", ROOT / "content" / "slides" / "send_tg.py")
DAY = date(2026, 12, 8)


def stats() -> "sl.Stats":
    s = sl.Stats(DAY)
    s.country = {"Курьер": (99, 615_000, 450_000, 700_000), "Повар": (235, 300_000, 231_000, 400_000),
                 "Официант": (80, 200_000, 150_000, 250_000)}
    s.cities = {c: {"Повар": (n, m, m - 50_000, m + 50_000), "Курьер": (6, m * 2, m, m * 3)}
                for c, n, m in [("astana", 83, 325_000), ("almaty", 77, 325_000), ("karaganda", 6, 320_000),
                                ("aktau", 7, 300_000), ("pavlodar", 16, 292_000), ("kostanay", 9, 240_000),
                                ("ust-kamenogorsk", 8, 155_000)]}
    s.cities["astana"].update({"Официант": (20, 210_000, 0, 0), "Кассир": (30, 250_000, 0, 0), "Продавец": (40, 300_000, 0, 0)})
    s.shifts = {"Повар": (168, 17_000, 15_000, 20_000), "Бариста": (12, 12_000, 10_000, 14_000),
                "Официант": (50, 10_000, 8_000, 12_000), "Грузчик": (40, 15_000, 12_000, 18_000),
                "Кассир": (20, 11_000, 9_000, 13_000)}
    s.shift_cities = {"astana": 327, "almaty": 246, "aktau": 107}
    return s


def test_numbers_read_like_speech():
    assert sl.money(615000) == "615\u00a0000\u00a0₸"  # неразрывные пробелы: сумма не рвётся на две строки
    assert sl.how_much_more(615_000, 300_000, "ru") == "в 2 раза больше"
    assert sl.how_much_more(615_000, 300_000, "kk") == "2 есе көп"
    assert sl.how_much_more(250_000, 200_000, "ru") == "на 25% больше"  # меньше полутора раз — проценты
    assert [sl.vac_count(n, "ru") for n in (1, 3, 11, 25)] == ["1 вакансия", "3 вакансии", "11 вакансий", "25 вакансий"]
    assert sl.tag("Продавец-консультант") == "продавецконсультант"
    assert sl.date_label(DAY, "kk") == "8 желтоқсан 2026"  # именительный падеж, не «желтоқсандағы»


def test_compare_hook_blames_the_lower_paid_and_bars_match():
    show = sl.make(stats(), "compare:Повар:Курьер", "ru")
    kinds = [f["kind"] for f in show.frames]
    assert kinds[0] == "hook" and kinds[-2:] == ["app", "follow"] and len(kinds) == 6
    assert "«Повар зарабатывает больше»" in show.frames[0]["bubble"]  # друг ошибается, цифры его опровергают
    nums = show.frames[2]
    assert [r["label"] for r in nums["rows"]] == ["Курьер", "Повар"]
    assert [r["value"] for r in nums["rows"]] == [615_000, 300_000]
    assert "в 2 раза больше" in nums["bubble"]
    assert show.id == "compare-kurer-povar"


def test_city_chart_shows_both_ends_of_the_difference():
    show = sl.make(stats(), "cities:Повар", "ru")
    rows = show.frames[2]["rows"]
    assert len(rows) == 6 and rows[-1]["label"] == "Усть-Каменогорск"  # самый низкий город всегда на графике
    diff = rows[0]["value"] - rows[-1]["value"]
    assert show.frames[2]["bubble"] == f"Разница {sl.money(diff)}!"


def test_caption_has_at_most_five_hashtags_and_both_languages_work():
    for topic in ("compare:Курьер:Повар", "cities:Повар", "city:astana", "shifts"):
        for lang in ("ru", "kk"):
            show = sl.make(stats(), topic, lang, "compare:Курьер:Повар")
            assert show, (topic, lang)
            tags = [w for w in show.caption.split() if w.startswith("#")]
            assert 1 <= len(tags) <= 5 and all(t[1:].isalnum() for t in tags)
            json.dumps(show.frames, ensure_ascii=False)  # кадры уходят в render.mjs как JSON


def test_not_enough_data_gives_no_show():
    s = stats()
    assert sl.make(s, "compare:Курьер:Сварщик", "ru") is None
    s.shifts = {}
    assert sl.make(s, "shifts", "ru") is None


def test_pick_rotates_topics_by_day():
    s = stats()
    pool = sl.topics(s)
    assert "compare:Курьер:Повар" in pool and "compare:Сварщик:Электрик" not in pool
    today, tomorrow = sl.pick(s, DAY), sl.pick(s, date(2026, 12, 9))
    assert len(today) == 2 and today == sl.pick(s, DAY)
    assert today != tomorrow


def test_album_puts_title_on_first_frame(tmp_path):
    (tmp_path / "compare-kurer-povar-ru").mkdir()
    for i in range(1, 7):
        (tmp_path / "compare-kurer-povar-ru" / f"{i:02d}.png").write_bytes(b"png")
    (tmp_path / "specs.json").write_text(json.dumps([{"id": "compare-kurer-povar", "lang": "ru", "frames": []}]))
    (tmp_path / "caption-compare-kurer-povar-ru.txt").write_text("Друг: «Повар…» #работа\n")
    [(title, folder, caption)] = st.items(tmp_path)
    data, files = st.album(folder, title)
    media = json.loads(data["media"])
    assert len(media) == len(files) == 6 and media[0]["caption"].startswith("Слайдшоу 1/1 · RU")
    assert "caption" not in media[1] and media[5]["media"] == "attach://f5"
    msg = st.caption_message(caption)
    assert msg["parse_mode"] == "HTML" and msg["text"].startswith("<code>Друг: «Повар…»")


def test_pairs_with_equal_medians_are_not_in_rotation():
    s = stats()
    s.country["Пекарь"] = (40, 300_000, 250_000, 350_000)  # как у повара: сравнивать нечего
    pool = sl.topics(s)
    assert "compare:Пекарь:Повар" not in pool
    assert all(sl.make(s, t, "ru") for t in pool)


def test_shift_bubble_comes_from_data():
    show = sl.make(stats(), "shifts", "ru")
    assert show.frames[2]["bubble"] == f"Повар: {sl.money(17_000)} за смену!"
    s = stats()
    s.shifts = {k: (n, 9_000, q1, q3) for k, (n, _, q1, q3) in s.shifts.items()}
    assert sl.make(s, "shifts", "ru") is None  # хуку «больше 10 000 не платят» нечего возразить
