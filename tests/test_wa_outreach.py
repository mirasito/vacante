import json
import random
import re

from vacante.wa_outreach import candidates, compose, known, main, mobile, times, wa_phone

KEY = "7-0123456789abcdef0123"


def vacancy(id_, employer_id=7, title="Повар", city="astana", phone="+77011112233", **kw):
    return {"id": id_, "employer_id": employer_id, "title": title, "venue": "Кафе", "city": city,
            "source": "telegram", "active": 1, "posted_at": "2026-12-05T10:00:00+00:00",
            "by_kind": {"call": 2, "wa": 1}, "whatsapp": phone, "phone": phone, "wa_chat": 0, **kw}


def export(*vacancies, employers=None, applicants=()):
    return {"employers": employers or [{"id": 7, "name": "Кафе Ромашка", "cabinet": KEY, "wa_chats": 0}],
            "vacancies": list(vacancies), "applicants": list(applicants)}


def test_phone_like_server():
    assert wa_phone("+7 (701) 111-22-33") == "77011112233"
    assert wa_phone("87011112233") == "77011112233"
    assert mobile({"whatsapp": None, "phone": "+77011112233"}) == "77011112233"
    assert mobile({"whatsapp": "+77172123456", "phone": "+77172123456"}) is None  # городской


def test_one_number_up_to_three_distinct_titles():
    data = export(vacancy("rabota4astana-1"), vacancy("rabota4astana-2"), vacancy("rabota4astana-3", title="Бармен"),
                  vacancy("rabota4astana-4", title="Официант"), vacancy("rabota4astana-5", title="Мойщица"))
    [c] = candidates(data)
    assert c["phone"] == "77011112233"
    titles = [v["title"] for v in c["vacancies"]]
    assert len(titles) == 3 and len(set(titles)) == 3


def test_skips_known_chats_logs_optout_generic_and_mixed_numbers():
    assert candidates(export(vacancy("rabota4astana-1", wa_chat=1))) == []
    assert candidates(export(vacancy("rabota4astana-1"),
                             employers=[{"id": 7, "name": "Кафе", "cabinet": KEY, "wa_chats": 2}])) == []
    assert candidates(export(vacancy("rabota4astana-1")), skip_ids={"rabota4astana-1"}) == []
    assert candidates(export(vacancy("rabota4astana-1")), skip_names={"кафе ромашка"}) == []
    assert candidates(export(vacancy("rabota4astana-1")), opt_out=[{"employer": "кафе ромашка", "ids": set()}]) == []
    assert candidates(export(vacancy("rabota4astana-1"),
                             employers=[{"id": 7, "name": "ШАВЕРМА", "cabinet": KEY}])) == []
    mixed = export(vacancy("rabota4astana-1"), vacancy("rabota4almaty-2", city="almaty", phone="+77029998877"))
    assert candidates(mixed) == []
    assert candidates(export(vacancy("hh-1", source="hh"))) == []
    assert candidates(export(vacancy("rabota4astana-1", active=0))) == []


def test_applicants_counted_as_people_not_applications():
    data = export(vacancy("rabota4astana-1"), vacancy("rabota4astana-2", title="Бармен"),
                  applicants=[{"app": 1, "vacancy_id": "rabota4astana-1", "phone": "+77050000001"},
                              {"app": 2, "vacancy_id": "rabota4astana-2", "phone": "+77050000001"},
                              {"app": 3, "vacancy_id": "rabota4astana-2", "phone": "+77050000002"}])
    [c] = candidates(data)
    assert c["applicants"] == 2


def test_known_name_prefix():
    assert known("Sezim market, мини-маркет", {"sezim market"})
    assert not known("Сайрам", {"с"})


def test_more_clicks_first():
    data = export(vacancy("rabota4astana-1", employer_id=7),
                  vacancy("rabota4astana-2", employer_id=8, phone="+77015554433", by_kind={"call": 9}),
                  employers=[{"id": 7, "name": "А", "cabinet": KEY}, {"id": 8, "name": "Б", "cabinet": "8-ab"}])
    assert [c["label"] for c in candidates(data)] == ["Б", "А"]


def test_mass_hiring_first_even_with_fewer_clicks():
    # 15.12 «Про» купили за грузчиков: работодателям массового набора пишем первыми
    data = export(vacancy("rabota4astana-1", employer_id=7, by_kind={"call": 9}),
                  vacancy("rabota4astana-2", employer_id=8, phone="+77015554433", title="Грузчик", by_kind={}),
                  vacancy("rabota4astana-3", employer_id=9, phone="+77015554400", title="Уборщица"),
                  employers=[{"id": 7, "name": "А", "cabinet": KEY}, {"id": 8, "name": "Склад Б", "cabinet": "8-ab"},
                             {"id": 9, "name": "В", "cabinet": "9-ab"}])
    found = candidates(data)
    assert [c["label"] for c in found] == ["Склад Б", "А", "В"]
    assert [c["mass"] for c in found] == [True, False, False]  # «уборщица» — не «сборщица»


def test_mass_vacancy_kept_and_first_among_many_titles():
    data = export(vacancy("rabota4astana-1", by_kind={"call": 9}), vacancy("rabota4astana-2", title="Бармен", by_kind={"call": 8}),
                  vacancy("rabota4astana-3", title="Официант", by_kind={"call": 7}),
                  vacancy("rabota4astana-4", title="Грузчик", by_kind={}))
    [c] = candidates(data)
    assert c["mass"] and len(c["vacancies"]) == 3
    assert c["vacancies"][0]["id"] == "rabota4astana-4"  # и ссылка «Поднять в топ» — на неё


def test_mass_letter_speaks_of_mass_hiring_and_example():
    [c] = candidates(export(vacancy("rabota4astana-1", title="Разнорабочий")))
    for seed in range(6):
        t = compose(c, random.Random(seed), {"astana": "vacanteastana"})
        assert re.search(r"много и сразу|массового набора", t) and "33 отклика" in t and "4 000 ₸" in t
    [c] = candidates(export(vacancy("rabota4astana-1")))
    t = compose(c, random.Random(1), {"astana": "vacanteastana"})
    assert "33 отклика" in t and not re.search(r"много и сразу|массового набора", t)


def test_compose_has_links_and_stop_word_and_varies():
    data = export(vacancy("rabota4astana-1"), applicants=[{"vacancy_id": "rabota4astana-1"}])
    [c] = candidates(data)
    texts = {compose(c, random.Random(seed), {"astana": "vacanteastana"}) for seed in range(12)}
    assert len(texts) > 6
    for t in texts:
        assert "https://vacante.kz/v/rabota4astana-1/" in t
        assert f"https://p.vacante.kz/e/{KEY}" in t
        assert f"start=otk_{KEY}" in t
        assert f"/e/{KEY}/pro/rabota4astana-1" in t
        assert "«нет»" in t and "4 000 ₸" in t and "@vacanteastana" in t and "@rabota4astana" in t
        assert "77011112233" not in t
        assert "1 чел." in t
        assert re.search(r"«Позвонить» — 2 раза", t)


def test_clicks_line_pronoun_agrees_with_number_of_vacancies():
    one = candidates(export(vacancy("rabota4astana-1")))[0]
    two = candidates(export(vacancy("rabota4astana-1"), vacancy("rabota4astana-2", title="Официант")))[0]
    seen = set()
    for seed in range(40):
        t1 = compose(one, random.Random(seed), {"astana": "vacanteastana"})
        t2 = compose(two, random.Random(seed), {"astana": "vacanteastana"})
        assert "на ним" not in t2 and "на них" not in t1 and "по ним" not in t1.lower()
        seen |= {p for p in ("нажали на них", "по ним", "нажали на ней", "по ней") if p in (t1 + t2).lower()}
    assert seen == {"нажали на них", "по ним", "нажали на ней", "по ней"}


def test_times():
    assert [times(n) for n in (1, 2, 5, 12, 22)] == ["1 раз", "2 раза", "5 раз", "12 раз", "22 раза"]


def test_main_writes_queue_without_printing_numbers(tmp_path, capsys):
    src = tmp_path / "export.json"
    src.write_text(json.dumps(export(vacancy("rabota4astana-1")), ensure_ascii=False), "utf-8")
    out = tmp_path / "queue.json"
    assert main([str(src), str(out), "--count", "5", "--seed", "1"]) == 0
    [m] = json.loads(out.read_text("utf-8"))["messages"]
    assert m["vacancy"] == "rabota4astana-1" and m["phone"] == "77011112233" and m["label"] == "Кафе Ромашка"
    printed = capsys.readouterr().out
    assert "77011112233" not in printed and "Кафе Ромашка" in printed
