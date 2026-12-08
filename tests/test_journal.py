import json
from datetime import datetime, timezone

import httpx
import pytest
from cryptography.exceptions import InvalidTag

from vacante import collect
from vacante.journal import snippet
from vacante.models import RawPost
from vacante.parse import REJECT_REASONS, explain
from vacante.site.admin import unseal
from vacante.site.build import build
from vacante.store import save_vacancies

NOW = datetime(2026, 10, 27, 12, tzinfo=timezone.utc)
BARISTA = "Требуется бариста в кофейню «Зерно», 2/2, 12 000 тг за смену, обучение"


def raw(channel: str, post_id: int, text: str, hour: int = 9) -> RawPost:
    return RawPost("telegram", channel, post_id, f"https://t.me/{channel}/{post_id}", text,
                   datetime(2026, 10, 27, hour, tzinfo=timezone.utc), "almaty")


@pytest.mark.parametrize("text, reason", [
    ("Ищу работу официантом, опыт 3 года", "not_vacancy"),
    ("Работа в телефоне без вложений! Нужен курьер", "scam"),
    ("Всем доброе утро, хорошего дня!", "no_profession"),
    ("Официант Айгерим — лучший сотрудник месяца", "no_hiring"),
    ("Требуется инженер по охране труда, водитель служебного авто, 300 000 тг", "white_collar"),
    ("#вахтаРоссия Требуются разнорабочие, 23 000 тенге за смену. Выезд из города #Костанай", "abroad"),
    ("Требуется официант в ресторан в Ташкенте, оплата 5 000 000 сум", "abroad"),
    ("Требуется официант, оплата 5 000 000 сум, Ташкент", "foreign"),
])
def test_explain_names_the_reason(text, reason):
    vacancy, why = explain(raw("chan", 1, text))
    assert vacancy is None and why == reason and why in REJECT_REASONS


def test_explain_accepts_vacancy():
    vacancy, why = explain(raw("chan", 1, BARISTA))
    assert vacancy.title == "Бариста" and why is None


def test_snippet_has_no_phones_and_is_short():
    text = "Требуется повар\nЗвоните +7 701 123 45 67\n" + "Очень длинное описание " * 20
    s = snippet(text)
    assert s.startswith("Требуется повар · Звоните") and "701" not in s and len(s) <= 140


def run_collect(tmp_path, posts_by_channel, calls=None):
    config = tmp_path / "channels.yaml"
    config.write_text("channels:\n" + "".join(f"  - username: {c}\n    city: almaty\n" for c in posts_by_channel), "utf-8")

    def fetch(client, name, city, since_id=0, max_age_days=14):
        if calls is not None:
            calls.append((name, since_id))
        posts = posts_by_channel[name]
        if isinstance(posts, Exception):
            raise posts
        return [p for p in posts if p.post_id > since_id]

    return collect.run(config, tmp_path / "data", fetch=fetch, now=NOW)


def test_collect_records_every_post_with_its_fate(tmp_path):
    calls = []
    channels = {
        "chan_a": [raw("chan_a", 1, BARISTA, 8), raw("chan_a", 2, "Ищу работу официантом, опыт 3 года")],
        "chan_b": [raw("chan_b", 5, BARISTA + "\nПодписывайтесь на канал"),
                   raw("chan_b", 6, "Требуется инженер по охране труда, водитель, 300 000 тг")],
        "chan_c": httpx.ConnectError("нет связи"),
    }
    run_collect(tmp_path, channels, calls)
    journal = json.loads((tmp_path / "data" / "journal.json").read_text("utf-8"))
    fate = {p["id"]: (p["status"], p["reason"], p["vacancy"]) for p in journal["posts"]}
    assert fate == {
        "chan_a-1": ("accepted", None, "chan_a-1"),
        "chan_a-2": ("rejected", "not_vacancy", None),
        "chan_b-5": ("duplicate", None, "chan_a-1"),
        "chan_b-6": ("rejected", "white_collar", None),
    }
    assert journal["channels"]["chan_a"]["new_posts"] == 2 and journal["channels"]["chan_a"]["error"] is None
    assert journal["channels"]["chan_c"]["error"] == "ConnectError"

    # Дальше каналы читаются с последнего поста, а журнал дополняется
    calls.clear()
    channels["chan_a"].append(raw("chan_a", 3, "Требуется повар, 400 000 тг", 11))
    channels["chan_c"] = []
    run_collect(tmp_path, channels, calls)
    assert ("chan_a", 2) in calls
    journal = json.loads((tmp_path / "data" / "journal.json").read_text("utf-8"))
    assert len(journal["posts"]) == 5 and journal["channels"]["chan_c"]["error"] is None


def test_first_run_with_journal_rereads_channels_without_duplicating(tmp_path):
    channels = {"chan_a": [raw("chan_a", 1, BARISTA)]}
    run_collect(tmp_path, channels)
    (tmp_path / "data" / "journal.json").unlink()  # как при первом запуске после выкладки админки
    calls = []
    run_collect(tmp_path, channels, calls)
    assert calls == [("chan_a", 0)]
    vacancies = json.loads((tmp_path / "data" / "vacancies.json").read_text("utf-8"))
    assert [v["id"] for v in vacancies] == ["chan_a-1"] and vacancies[0]["also_seen_in"] == []


def test_card_dropped_by_new_rules_is_marked_rejected(tmp_path, monkeypatch):
    channels = {"chan_a": [raw("chan_a", 1, BARISTA)]}
    run_collect(tmp_path, channels)
    # Правила разбора ужесточились: та же карточка при повторном разборе отбрасывается
    monkeypatch.setattr(collect, "explain", lambda post: (None, "white_collar"))
    run_collect(tmp_path, channels)
    journal = json.loads((tmp_path / "data" / "journal.json").read_text("utf-8"))
    assert [(p["status"], p["reason"]) for p in journal["posts"]] == [("rejected", "white_collar")]


def test_admin_page_and_data(tmp_path):
    channels = {
        "chan_a": [raw("chan_a", 1, BARISTA, 8), raw("chan_a", 2, "Ищу работу официантом, опыт 3 года")],
        "chan_b": [raw("chan_b", 5, BARISTA + "\nПодписывайтесь на канал")],
    }
    run_collect(tmp_path, channels)
    data = tmp_path / "data"
    (data / "bot.json").write_text(json.dumps({"updated_at": NOW.isoformat(), "subscribers": [
        {"city": "almaty", "total": 3, "active": 2}, {"city": None, "total": 1, "active": 1}]}), "utf-8")
    build(data, tmp_path / "out", now=NOW, admin_password="ключ от админки")

    page = (tmp_path / "out" / "admin" / "index.html").read_text("utf-8")
    assert 'name="robots" content="noindex, nofollow"' in page and "mc.yandex" not in page
    assert "/admin/" not in (tmp_path / "out" / "sitemap.xml").read_text("utf-8")

    # Данные лежат только зашифрованными: без пароля из них ничего не прочитать
    sealed = (tmp_path / "out" / "admin" / "sealed-main.json").read_text("utf-8")
    assert "chan_a" not in sealed and not (tmp_path / "out" / "admin" / "data.json").exists()
    with pytest.raises(InvalidTag):
        unseal(json.loads(sealed), "не тот пароль")
    admin = unseal(json.loads(sealed), "ключ от админки")
    t = admin["totals"]
    assert (t["on_site"], t["posts"], t["accepted"], t["duplicate"], t["rejected"], t["new_24h"]) == (1, 3, 1, 1, 1, 1)
    a = next(s for s in admin["sources"] if s["name"] == "chan_a")
    assert (a["posts"], a["accepted"], a["rejected"], a["on_site"], a["city"]) == (2, 1, 1, 1, "Алматы")
    assert admin["reasons"] == [{"code": "not_vacancy", "label": "Резюме или объявление", "count": 1}]
    assert admin["by_city"] == [["Алматы", 1]]
    assert [s["city"] for s in admin["bot"]["subscribers"]] == ["Алматы", "Весь Казахстан"]
    assert [a["city"] for a in admin["autopost"]] == ["Астана", "Алматы"]
    assert not any(a["capped"] for a in admin["autopost"])
    # CRM заведений — отдельным файлом с той же солью: страница выводит ключ один раз и грузит CRM по вкладке
    assert "crm" not in admin and admin["crm_sealed"] == "sealed-crm.json" and 'loadSealed("sealed-main.json")' in page
    crm_box = json.loads((tmp_path / "out" / "admin" / "sealed-crm.json").read_text("utf-8"))
    assert crm_box["salt"] == json.loads(sealed)["salt"] and crm_box["iv"] != json.loads(sealed)["iv"]
    assert isinstance(unseal(crm_box, "ключ от админки"), list)
    assert not (tmp_path / "out" / "admin" / "sealed.json").exists()  # старая страница из кэша не примет новый формат


def test_admin_seal_compresses_before_encrypting():
    """Шифротекст не сжимается при отдаче, поэтому сжимаем до шифрования: 5+ МБ админки превращались в 5+ МБ трафика."""
    from vacante.site.admin import seal
    payload = {"posts": [{"title": "Повар в кафе", "snippet": "Требуется повар, график 2/2, питание"}] * 2000}
    box = seal(payload, "пароль")
    assert (box["v"], box["zip"]) == (2, "gzip")
    assert len(box["data"]) < len(json.dumps(payload, ensure_ascii=False).encode()) / 20
    assert unseal(box, "пароль") == payload
    # Старый формат (v1, без сжатия) по-прежнему читается
    import base64
    import os

    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    from vacante.site.admin import ITERATIONS, _key
    salt, iv = os.urandom(16), os.urandom(12)
    data = AESGCM(_key("пароль", salt, ITERATIONS)).encrypt(iv, json.dumps({"a": 1}).encode(), None)
    old = {"v": 1, "iter": ITERATIONS, **{k: base64.b64encode(b).decode() for k, b in (("salt", salt), ("iv", iv), ("data", data))}}
    assert unseal(old, "пароль") == {"a": 1}


def test_admin_marks_autopost_count_at_the_memory_limit(tmp_path):
    from vacante import autopost
    from vacante.site import admin as admin_site
    assert admin_site.AUTOPOST_KEEP == autopost.KEEP
    (tmp_path / "posted.json").write_text(json.dumps({"astana": {"ids": [f"a-{i}" for i in range(autopost.KEEP)],
                                                                 "titles": ["Повар"] * autopost.KEEP, "last_at": None}}), "utf-8")
    data = admin_site.admin_data(tmp_path, [], {"astana": "https://t.me/vacanteastana"}, NOW)
    assert (data["autopost"][0]["count"], data["autopost"][0]["capped"]) == (autopost.KEEP, True)


def test_admin_has_no_data_without_password(tmp_path):
    run_collect(tmp_path, {"chan_a": [raw("chan_a", 1, BARISTA)]})
    build(tmp_path / "data", tmp_path / "out", now=NOW)
    assert sorted(p.name for p in (tmp_path / "out" / "admin").iterdir()) == ["index.html"]


def test_parser_change_rereads_channels(tmp_path, monkeypatch):
    channels = {"chan_a": [raw("chan_a", 1, BARISTA)]}
    run_collect(tmp_path, channels)
    calls = []
    run_collect(tmp_path, channels, calls)
    assert calls == [("chan_a", 1)]
    monkeypatch.setattr(collect, "parser_version", lambda: "new-rules")
    calls.clear()
    run_collect(tmp_path, channels, calls)
    assert calls == [("chan_a", 0)]


def test_admin_has_funnel_tab(tmp_path):
    run_collect(tmp_path, {"chan_a": [raw("chan_a", 1, BARISTA)]})
    build(tmp_path / "data", tmp_path / "out", now=NOW, admin_password="ключ от админки")
    page = (tmp_path / "out" / "admin" / "index.html").read_text("utf-8")
    assert 'data-tab="funnel"' in page and 'id="tab-funnel"' in page and "Воронка" in page
    # Шаги полной анкеты и честный итог за период: таблица и подпись про людей, а не сумму дней
    assert 'id="funnel-form"' in page and "Где вы живёте (дом)" in page
    assert 'id="funnel-returns"' in page and "opened_daily" in page
    admin = unseal(json.loads((tmp_path / "out" / "admin" / "sealed-main.json").read_text("utf-8")), "ключ от админки")
    # Числа воронки лежат только на сервере в Казахстане: страница получает адрес, а не данные
    assert admin["funnel_api"] == "https://api.vacante.kz/admin/funnel"
    assert "funnel" not in {k for k in admin if k != "funnel_api"}


def test_disabled_channel_cards_leave_the_site(tmp_path):
    """Канал отключили (enabled: false) — его уже собранные карточки уходят с сайта, а не висят ещё две недели."""
    cook = "Требуется повар в столовую, 5/2, 300 000 тг, питание. Звоните 8 701 123 45 67"
    channels = {"chan_a": [raw("chan_a", 1, BARISTA, 8)], "chan_b": [raw("chan_b", 5, cook, 6)]}
    run_collect(tmp_path, channels)
    saved = lambda: {v["id"] for v in json.loads((tmp_path / "data" / "vacancies.json").read_text("utf-8"))}  # noqa: E731
    assert saved() == {"chan_a-1", "chan_b-5"}
    config = tmp_path / "channels.yaml"
    config.write_text("channels:\n  - username: chan_a\n    city: almaty\n"
                      "  - {username: chan_b, city: almaty, enabled: false}\n", "utf-8")
    collect.run(config, tmp_path / "data", fetch=lambda client, name, city, since_id=0, max_age_days=14: [], now=NOW)
    assert saved() == {"chan_a-1"}


TAXI = [  # три объявления таксопарка из @rabota4almaty 28.11.2026 (шаблон poiskraboty.kz): вакансия одна
    "🏭 Hella Good Taxi приглашает на работу (Алматы)\n\n• Требуются водители на авто компании с ежедневной оплатой "
    "от 14.000 — З/П: 350 000 - 500 000 тг\n Водитель на авто компании. Ежедневные выплаты 50% водителю каждый день."
    "\n\n📍 Адрес: Алматы, Бостандыкский район, Тимирязева 42к16\n\n#Алматы #вакансия #ежедневная_оплата",
    "🏭 Hella Good Taxi приглашает на работу (Алматы)\n\n• Набор водителей с ежедневной оплатой — З/П: 400 000 - "
    "600 000 тг\n Набор водителей на авто компании комфорт+ класса. Работа в режиме такси\n\n📍 Адрес: Алматы, "
    "Жетысуский район, Айнабулак 2 42в\n\n#Алматы #вакансия #ежедневная_оплата #ночная_смена",
    "🏭 Hella Good Taxi приглашает на работу (Алматы)\n\n• Требуются водители на Byd с ежедневной оплатой от 14.000 "
    "за смену — З/П: 350 000 - 800 000 тг\n Дневная смена с 10:00 до 22:00, ночная с 22:00 до 10:00\n\n📍 Адрес: "
    "Алматы, Бостандыкский район, Тимирязева 42\n\n#Алматы #вакансия #ночная_смена",
]


def test_collect_folds_rewritten_ads_of_one_employer(tmp_path):
    channels = {"rabota4almaty": [raw("rabota4almaty", 6967, TAXI[0], 9)]}
    run_collect(tmp_path, channels)
    channels["rabota4almaty"] += [raw("rabota4almaty", 6970, TAXI[1], 11), raw("rabota4almaty", 6972, TAXI[2], 13)]
    stats = run_collect(tmp_path, channels)
    assert stats["folded"] == 2
    data = tmp_path / "data"
    vacancies = json.loads((data / "vacancies.json").read_text("utf-8"))
    assert [(v["id"], v["title"], v["employer"]) for v in vacancies] == [
        ("rabota4almaty-6967", "Водитель", "Hella Good Taxi")]
    # Новые посты страниц на сайте не имели: переходы для них не нужны
    assert vacancies[0]["merged_ids"] == [] and len(vacancies[0]["also_seen_in"]) == 2
    assert vacancies[0]["posted_at"] == "2026-10-27T13:00:00+00:00"
    journal = json.loads((data / "journal.json").read_text("utf-8"))
    assert {p["id"]: (p["status"], p["vacancy"]) for p in journal["posts"]} == {
        "rabota4almaty-6967": ("accepted", "rabota4almaty-6967"),
        "rabota4almaty-6970": ("duplicate", "rabota4almaty-6967"),
        "rabota4almaty-6972": ("duplicate", "rabota4almaty-6967")}


def test_collect_folds_cards_already_on_the_site_and_their_pages_lead_to_the_kept_one(tmp_path):
    """Карточки, которые до склейки по работодателю стояли на сайте порознь: остаётся первая, адреса других ведут
    на неё, в архив закрытых (страница 404) они не попадают."""
    channels = {"rabota4almaty": [raw("rabota4almaty", 6967 + 3 * i, text, 9 + i) for i, text in enumerate(TAXI)]}
    data = tmp_path / "data"
    saved = [explain(p)[0] for p in channels["rabota4almaty"]]
    save_vacancies(data, saved)
    run_collect(tmp_path, channels)
    vacancies = json.loads((data / "vacancies.json").read_text("utf-8"))
    assert [v["id"] for v in vacancies] == ["rabota4almaty-6967"]
    assert vacancies[0]["merged_ids"] == ["rabota4almaty-6970", "rabota4almaty-6973"]
    closed_file = data / "closed.json"
    assert not closed_file.exists() or "rabota4almaty-6970" not in closed_file.read_text("utf-8")
    out = tmp_path / "out"
    build(data, out, "https://vacante.kz", now=NOW)
    page = (out / "v" / "rabota4almaty-6970" / "index.html").read_text("utf-8")
    assert 'url=/v/rabota4almaty-6967/"' in page and 'content="noindex"' in page
    assert 'href="https://vacante.kz/v/rabota4almaty-6967/"' in page
    assert 'url=/kk/v/rabota4almaty-6967/"' in (out / "kk" / "v" / "rabota4almaty-6973" / "index.html").read_text()
    assert "rabota4almaty-6970" not in (out / "sitemap-all.xml").read_text("utf-8")
    # Посты приходят снова (перечитывание каналов): карточки не возвращаются
    (data / "journal.json").unlink()
    run_collect(tmp_path, channels)
    vacancies = json.loads((data / "vacancies.json").read_text("utf-8"))
    assert [(v["id"], v["merged_ids"]) for v in vacancies] == [
        ("rabota4almaty-6967", ["rabota4almaty-6970", "rabota4almaty-6973"])]


def test_collect_folds_rewritten_ads_with_the_same_number(tmp_path, monkeypatch):
    """Работодатель не назван, текст переписан, номер тот же: одна карточка. В данных только отпечаток номера."""
    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", "123:token")
    channels = {"chan_a": [
        raw("chan_a", 1, "Требуется продавец в бутик женской одежды, график 2/2, 200 000 тг. Звоните 8 701 123 45 67", 8),
        raw("chan_a", 2, "Ищем продавца! Без опыта, обучим. ЦУМ, 2 этаж. Оплата 200 000 тг. WhatsApp +7 701 123-45-67", 10),
        raw("chan_a", 3, "Требуется продавец в магазин продуктов, 180 000 тг. Тел 8 702 000 11 22", 11)]}
    stats = run_collect(tmp_path, channels)
    assert stats["folded"] == 1
    data = (tmp_path / "data" / "vacancies.json").read_text("utf-8")
    vacancies = json.loads(data)
    assert sorted((v["id"], v["title"]) for v in vacancies) == [("chan_a-1", "Продавец"), ("chan_a-3", "Продавец")]
    assert all(v["phone_key"] for v in vacancies) and "701" not in data and "1234567" not in data
