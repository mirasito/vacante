import json
from datetime import datetime, timedelta, timezone

import httpx
import pytest

from vacante import collect
from vacante.sources import hh
from vacante.store import load_vacancies, save_vacancies

NOW = datetime(2026, 10, 28, 8, tzinfo=timezone.utc)


@pytest.fixture(autouse=True)
def fresh_app_token(monkeypatch):
    """Каждый тест просит токен приложения заново: выданный в прошлом тесте не в счёт."""
    monkeypatch.setattr(hh, "_issued", {})
    monkeypatch.delenv("RUNNER_TEMP", raising=False)


def item(id_, name="Официант", area="Алматы", salary=None, **extra):
    data = {
        "id": str(id_), "name": name, "area": {"id": "160", "name": area},
        "salary_range": salary, "published_at": "2026-10-28T10:00:00+0500",
        "alternate_url": f"https://hh.kz/vacancy/{id_}",
        "employer": {"id": "1", "name": "Кафе «Зерно»"},
        "address": {"raw": "Алматы, улица Жибек Жолы, 65"},
        "schedule": {"id": "shift", "name": "Сменный график"},
        "snippet": {"requirement": "Опыт <highlighttext>официантом</highlighttext> от года.",
                    "responsibility": "Обслуживание гостей. Питание за счёт компании."},
        # Контакты в выдаче быть не должны, но даже если придут, мы их не берём
        "contacts": {"name": "Анна", "email": "hr@zerno.kz", "phones": [{"formatted": "+7 777 000 00 00"}]},
    }
    data.update(extra)
    return data


def client(handler):
    return httpx.Client(base_url=hh.API, transport=httpx.MockTransport(handler))


def no_sleep(_):
    pass


def test_vacancy_has_only_public_fields():
    v = hh.to_vacancy(item(1, salary={"from": 250000, "to": None, "currency": "KZT", "mode": {"id": "MONTH"}}))
    assert (v.id, v.title, v.employer, v.city, v.address) == (
        "hh-1", "Официант", "Кафе «Зерно»", "almaty", "улица Жибек Жолы, 65")
    assert (v.salary_min, v.salary_max, v.salary_period) == (250000, None, "month")
    assert (v.source, v.source_url, v.posted_at) == ("hh", "https://hh.kz/vacancy/1", "2026-10-28T05:00:00+00:00")
    assert "Питание" in v.perks and "highlighttext" not in v.text
    dumped = json.dumps(v.to_dict(), ensure_ascii=False)
    assert "hr@zerno.kz" not in dumped and "Анна" not in dumped and "777" not in dumped


def test_skips_office_foreign_city_and_odd_salary():
    assert hh.to_vacancy(item(2, name="Бухгалтер")) is None
    assert hh.to_vacancy(item(3, area="Москва")) is None
    v = hh.to_vacancy(item(4, salary={"from": 12000, "currency": "KZT", "mode": {"id": "SHIFT"}}))
    assert (v.salary_min, v.salary_period) == (12000, "day")
    usd = hh.to_vacancy(item(5, salary={"from": 1000, "currency": "USD", "mode": {"id": "MONTH"}}))
    assert usd.salary_min is None and usd.salary_period is None


def test_skips_work_abroad_with_kazakh_area():
    assert hh.to_vacancy(item(6, name="Хостес в клуб (Турция)")) is None
    assert hh.to_vacancy(item(7, name="Комплектовщик-упаковщик, вахта Москва! 7000р за смену")) is None
    assert hh.to_vacancy(item(8, name="Курьер на электровелосипед (Вахта)", snippet={
        "responsibility": "Доставляйте заказы в различных городах России."})) is None
    assert hh.to_vacancy(item(9, name="Продавец-консультант (Алматы, ТРЦ Москва)")) is not None

def test_search_splits_windows_over_2000_and_pages():
    calls = []

    def handler(request):
        p = request.url.params
        calls.append((p["date_from"], p["page"]))
        start = datetime.fromisoformat(p["date_from"])
        end = datetime.fromisoformat(p["date_to"])
        if end - start > timedelta(hours=12):
            return httpx.Response(200, json={"found": 3000, "pages": 20, "items": []})
        page = int(p["page"])
        return httpx.Response(200, json={"found": 150, "pages": 2, "items": [item(f"{start:%H}{page}")]})

    items = hh.search(client(handler), NOW - timedelta(days=1), NOW, no_sleep)
    assert len(items) == 4  # два окна по 12 часов, в каждом две страницы
    assert all(c[1] in ("0", "1") for c in calls)


def test_retries_429_then_succeeds():
    answers = iter([httpx.Response(429), httpx.Response(200, json={"found": 1, "pages": 1, "items": [item(7)]})])
    assert len(hh.search(client(lambda r: next(answers)), NOW - timedelta(hours=1), NOW, no_sleep)) == 1


def test_disabled_by_default(monkeypatch):
    monkeypatch.delenv("HH_SOURCE_ENABLED", raising=False)
    assert hh.collect({}, NOW, client(lambda r: httpx.Response(500)), no_sleep) is None


def test_403_disables_source_without_failing(monkeypatch, caplog):
    monkeypatch.setenv("HH_SOURCE_ENABLED", "true")
    state = {}
    assert hh.collect(state, NOW, client(lambda r: httpx.Response(403, text="forbidden")), no_sleep) is None
    assert "hh_checked_at" not in state
    assert "403" in caplog.text


def test_collect_remembers_window(monkeypatch):
    monkeypatch.setenv("HH_SOURCE_ENABLED", "true")
    seen = []

    def handler(request):
        seen.append(request.url.params["date_from"])
        assert request.url.params["host"] == "hh.kz"
        return httpx.Response(200, json={"found": 1, "pages": 1, "items": [item(8)]})

    state = {}
    assert [v.id for v in hh.collect(state, NOW, client(handler), no_sleep)] == ["hh-8"]
    assert seen[0] == (NOW - hh.FIRST_RUN).isoformat()
    hh.collect(state, NOW + timedelta(hours=1), client(handler), no_sleep)
    assert seen[1] == (NOW - hh.OVERLAP).isoformat()


def test_pipeline_keeps_hh_vacancies_and_survives_403(tmp_path):
    config = tmp_path / "channels.yaml"
    config.write_text("channels: []\n", "utf-8")
    data = tmp_path / "data"
    found = [hh.to_vacancy(item(9))]
    collect.run(config, data, fetch=None, now=NOW, from_hh=lambda state, now: found)
    assert [v.id for v in load_vacancies(data)] == ["hh-9"]
    stats = collect.run(config, data, fetch=None, now=NOW, from_hh=lambda state, now: None)  # 403 или выключен
    assert [v.id for v in load_vacancies(data)] == ["hh-9"] and "hh" not in stats


def token_transport(status=200, body=None, seen=None):
    def handler(request):
        if seen is not None:
            seen.append(request)
        return httpx.Response(status, json=body if body is not None else {"access_token": "APP", "token_type": "bearer"})
    return httpx.MockTransport(handler)


def test_app_token_by_client_credentials(monkeypatch):
    monkeypatch.delenv("HH_TOKEN", raising=False)
    monkeypatch.setenv("HH_CLIENT_ID", "id")
    monkeypatch.setenv("HH_CLIENT_SECRET", "secret")
    seen = []
    assert hh.token_from_env(token_transport(seen=seen)) == "APP"
    request = seen[0]
    assert request.method == "POST" and request.url.path == "/token"
    assert dict(httpx.QueryParams(request.content.decode())) == {
        "grant_type": "client_credentials", "client_id": "id", "client_secret": "secret"}


def test_hh_token_wins_and_no_secrets_means_anonymous(monkeypatch):
    monkeypatch.setenv("HH_TOKEN", "OWN")
    monkeypatch.setenv("HH_CLIENT_ID", "id")
    monkeypatch.setenv("HH_CLIENT_SECRET", "secret")
    assert hh.token_from_env(token_transport(500)) == "OWN"
    for name in ("HH_TOKEN", "HH_CLIENT_ID", "HH_CLIENT_SECRET"):
        monkeypatch.delenv(name)
    assert hh.token_from_env(token_transport(500)) is None


def test_bad_client_secret_skips_source(monkeypatch, caplog):
    monkeypatch.setenv("HH_SOURCE_ENABLED", "true")
    monkeypatch.delenv("HH_TOKEN", raising=False)
    monkeypatch.setenv("HH_CLIENT_ID", "id")
    monkeypatch.setenv("HH_CLIENT_SECRET", "wrong")
    real = hh.app_token
    monkeypatch.setattr(hh, "app_token", lambda i, s, a=None, t=None: real(
        i, s, a, token_transport(400, {"error": "invalid_client"})))
    state = {}
    assert hh.collect(state, NOW, sleep=no_sleep) is None
    assert "hh_checked_at" not in state
    assert "invalid_client" in caplog.text and "wrong" not in caplog.text


def test_schedule_from_new_fields():
    v = hh.to_vacancy(item(9, schedule=None, work_schedule_by_days=[{"id": "TWO_ON_TWO_OFF", "name": "2/2"}],
                           working_hours=[{"id": "HOURS_12", "name": "12 часов"}]))
    assert v.schedule == "2/2, 12 часов"
    assert hh.to_vacancy(item(10, schedule=None)).schedule is None
    assert hh.to_vacancy(item(11)).schedule == "Сменный график"


def test_bilingual_title_goes_russian_with_kazakh_kept():
    v = hh.to_vacancy(item(9, name="Сату менеджер/менеджер по продажам ZERFARM"))
    assert (v.title, v.title_kk) == ("Менеджер по продажам ZERFARM", "Сату менеджер")
    assert hh.to_vacancy(item(10)).title_kk is None


def test_point_from_hh_address_only_inside_the_city():
    almaty = {"raw": "Алматы, улица Жибек Жолы, 65", "lat": 43.2614321, "lng": 76.9452789}
    v = hh.to_vacancy(item(12, address=almaty))
    assert (v.lat, v.lon) == (43.2614, 76.9453)
    # Адрес в Астане у вакансии Алматы, перепутанные широта и долгота, точки нет
    for address in ({"raw": "Астана", "lat": 51.128, "lng": 71.43}, {"raw": "x", "lat": 76.94, "lng": 43.26},
                    {"raw": "x", "lat": None, "lng": None}, {"raw": "x", "lat": "43.26", "lng": "76.94"}, None):
        v = hh.to_vacancy(item(13, address=address))
        assert (v.lat, v.lon) == (None, None), address



def test_point_without_house_number_is_approx():
    # hh ставит точку адреса без номера дома в центр города или района: «рядом» по ней не считаем
    exact = hh.to_vacancy(item(12, address={"raw": "Алматы, улица Жибек Жолы, 65", "lat": 43.2614, "lng": 76.9453}))
    assert exact.approx is False
    for raw in ("Алматы", "Алматы, Бостандыкский район", "Алматы, улица Жибек Жолы"):
        v = hh.to_vacancy(item(12, address={"raw": raw, "lat": 43.2383, "lng": 76.9454}))
        assert (v.lat, v.approx) == (43.2383, True), raw
    assert hh.to_vacancy(item(13, address=None)).approx is False
    assert hh.rough_point(None) and hh.rough_point("мкр. Самал") and not hh.rough_point("мкр. Самал-2, 58")

def test_backfill_rereads_two_weeks_once_for_points(monkeypatch):
    monkeypatch.setenv("HH_SOURCE_ENABLED", "true")
    seen = []

    def handler(request):
        seen.append(request.url.params["date_from"])
        return httpx.Response(200, json={"found": 1, "pages": 1, "items": [item(14)]})

    # Сбор уже шёл до точек: один раз берём две недели, дальше как обычно
    state = {"hh_checked_at": (NOW - timedelta(hours=1)).isoformat()}
    hh.collect(state, NOW, client(handler), no_sleep)
    assert seen[0] == (NOW - hh.BACKFILL).isoformat() and state["hh_backfill"] == hh.BACKFILL_TAG
    hh.collect(state, NOW + timedelta(hours=1), client(handler), no_sleep)
    assert seen[1] == (NOW - hh.OVERLAP).isoformat()


def test_reread_vacancy_brings_its_point_to_the_saved_card(tmp_path):
    config = tmp_path / "channels.yaml"
    config.write_text("channels: []\n", "utf-8")
    data = tmp_path / "data"
    old = hh.to_vacancy(item(15, address={"raw": "Алматы, Абая, 150"}))
    collect.run(config, data, fetch=None, now=NOW, from_hh=lambda state, now: [old])
    again = hh.to_vacancy(item(15, address={"raw": "Алматы, Абая, 150", "lat": 43.2389, "lng": 76.9123}))
    collect.run(config, data, fetch=None, now=NOW, from_hh=lambda state, now: [again])
    [saved] = load_vacancies(data)
    assert (saved.lat, saved.lon) == (43.2389, 76.9123)
    # Следующий прогон без точки её не стирает
    collect.run(config, data, fetch=None, now=NOW, from_hh=lambda state, now: [old])
    assert (load_vacancies(data)[0].lat, load_vacancies(data)[0].lon) == (43.2389, 76.9123)


def test_saved_hh_point_gets_its_source(tmp_path):
    config = tmp_path / "channels.yaml"
    config.write_text("channels: []\n", "utf-8")
    data = tmp_path / "data"
    found = hh.to_vacancy(item(16, address={"raw": "Алматы, Абая, 150", "lat": 43.2389, "lng": 76.9123}))
    assert found.geo == "hh"
    found.geo = None  # так лежат точки, сохранённые до поля geo
    save_vacancies(data, [found])
    collect.run(config, data, fetch=None, now=NOW, from_hh=lambda state, now: None)
    assert load_vacancies(data)[0].geo == "hh"


def card_handler(cards: dict, seen: list | None = None):
    """Карточки hh по id: dict с полями карточки, число — код ответа (404, 403)."""
    def handler(request):
        id_ = request.url.path.rsplit("/", 1)[1]
        if seen is not None:
            seen.append(id_)
        answer = cards[id_]
        if isinstance(answer, int):
            return httpx.Response(answer, json={"errors": [{"type": "not_found"}]})
        return httpx.Response(200, json={"id": id_, **answer})
    return handler


def saved(id_: int, days_ago: float, checked_days_ago: float | None = None):
    v = hh.to_vacancy(item(id_))
    v.posted_at = (NOW - timedelta(days=days_ago)).isoformat()
    if checked_days_ago is not None:
        v.checked_at = (NOW - timedelta(days=checked_days_ago)).isoformat()
    return v


def test_recheck_asks_hh_only_about_vacancies_due_and_reads_only_status(monkeypatch):
    """Проверяем вакансии старше 13 дней без свежего подтверждения, раньше опубликованные первыми. Открытая
    отдаёт дату публикации (поднятая — новую), в архиве и удалённая — None."""
    monkeypatch.setenv("HH_SOURCE_ENABLED", "true")
    young, fresh_check = saved(1, 5), saved(2, 20, checked_days_ago=1)
    open_, archived, deleted, raised = saved(3, 13.5), saved(4, 14), saved(5, 25, checked_days_ago=3.5), saved(6, 16)
    seen = []
    cards = {"3": {"archived": False, "published_at": "2026-10-14T14:00:00+0500"},
             "4": {"archived": True, "published_at": "2026-10-14T10:00:00+0500"}, "5": 404,
             "6": {"archived": False, "published_at": "2026-10-27T10:00:00+0500", "contacts": {"name": "Анна"}}}
    found = hh.recheck([young, fresh_check, open_, archived, deleted, raised], NOW, client(card_handler(cards, seen)),
                       no_sleep)
    assert seen == ["5", "6", "4", "3"]
    assert found == {"hh-3": "2026-10-14T09:00:00+00:00", "hh-4": None, "hh-5": None,
                     "hh-6": "2026-10-27T05:00:00+00:00"}
    # Выключенный источник ничего не спрашивает
    monkeypatch.setenv("HH_SOURCE_ENABLED", "false")
    assert hh.recheck([open_], NOW, client(card_handler({})), no_sleep) is None


def test_recheck_stops_on_403_and_keeps_what_it_learned(monkeypatch, caplog):
    monkeypatch.setenv("HH_SOURCE_ENABLED", "true")
    cards = {"3": {"archived": False, "published_at": "2026-10-14T14:00:00+0500"}, "4": 403}
    found = hh.recheck([saved(3, 20), saved(4, 14), saved(5, 13.5)], NOW, client(card_handler(cards)), no_sleep)
    assert found == {"hh-3": "2026-10-14T09:00:00+00:00"} and "403" in caplog.text
    assert len(hh.due_for_recheck([saved(i, 14) for i in range(hh.RECHECK_LIMIT + 5)], NOW)) == hh.RECHECK_LIMIT


def test_pipeline_keeps_open_hh_vacancies_past_two_weeks_and_drops_closed_ones(tmp_path):
    """Открытая на hh вакансия живёт дольше 14 дней, закрытая уходит сразу и попадает в архив закрытых для 404;
    без ответа hh вакансия живёт по общему сроку."""
    from vacante import closed
    config = tmp_path / "channels.yaml"
    config.write_text("channels: []\n", "utf-8")
    data = tmp_path / "data"
    start = NOW - timedelta(days=13, hours=1)
    first = [hh.to_vacancy(item(i, name=name)) for i, name in ((1, "Официант"), (2, "Повар"), (3, "Бармен"))]
    for v in first:
        v.posted_at = start.isoformat()
    collect.run(config, data, fetch=None, now=NOW, from_hh=lambda state, now: first, check_hh=lambda vs, now: {})
    answers = {"hh-1": start.isoformat(), "hh-2": None}  # hh-3 hh не ответил
    stats = collect.run(config, data, fetch=None, now=NOW, from_hh=lambda state, now: [],
                        check_hh=lambda vs, now: answers)
    assert stats["hh_checked"] == {"open": 1, "closed": 1}
    kept = {v.id: v for v in load_vacancies(data)}
    assert set(kept) == {"hh-1", "hh-3"} and kept["hh-1"].checked_at == NOW.isoformat()
    assert "hh-2" in closed.load(data)
    # Через два дня (15 дней от публикации) остаётся только подтверждённая
    later = NOW + timedelta(days=2)
    collect.run(config, data, fetch=None, now=later, from_hh=lambda state, now: [], check_hh=lambda vs, now: None)
    assert [v.id for v in load_vacancies(data)] == ["hh-1"]


def test_hh_vacancy_stays_while_a_glued_twin_ad_is_open(tmp_path):
    """Работодатель дал на hh два объявления одной вакансии, они склеились в одну карточку. Закрыл то, что у
    карточки, а второе оставил: вакансия остаётся. Закрыты оба — уходит."""
    config = tmp_path / "channels.yaml"
    config.write_text("channels: []\n", "utf-8")
    data = tmp_path / "data"
    start = NOW - timedelta(days=13, hours=1)
    card = hh.to_vacancy(item(1, name="Официант"))
    card.posted_at = start.isoformat()
    card.also_seen_in = ["https://hh.kz/vacancy/9?tech_source=api", "https://t.me/chan/5"]
    card.merged_ids = ["hh-7", "chan-6"]
    assert hh.twin_ids(card) == ["hh-7", "hh-9"]
    collect.run(config, data, fetch=None, now=NOW, from_hh=lambda state, now: [card], check_hh=lambda vs, now: {})
    asked = []

    def check(answers):
        def check_hh(vs, now):
            asked.append([v.id for v in vs])
            return {v.id: answers[v.id] for v in vs if v.id in answers}
        return check_hh

    stats = collect.run(config, data, fetch=None, now=NOW, from_hh=lambda state, now: [],
                        check_hh=check({"hh-1": None, "hh-7": None, "hh-9": start.isoformat()}))
    assert asked == [["hh-1"], ["hh-7", "hh-9"]] and stats["hh_checked"] == {"open": 1, "closed": 0}
    kept = load_vacancies(data)
    assert [v.id for v in kept] == ["hh-1"] and kept[0].checked_at == NOW.isoformat()
    later = NOW + timedelta(days=hh.RECHECK_EVERY.days + 1)
    collect.run(config, data, fetch=None, now=later, from_hh=lambda state, now: [],
                check_hh=check({"hh-1": None, "hh-7": None, "hh-9": None}))
    assert load_vacancies(data) == []


def test_one_app_token_per_job(monkeypatch, tmp_path):
    """hh не выдаёт новый токен приложения сразу после прошлого (403 «app token refresh too early»): сбор, проверка
    вакансий и CRM в одном задании берут один токен — из памяти процесса или из файла во временной папке задания."""
    monkeypatch.delenv("HH_TOKEN", raising=False)
    monkeypatch.setenv("HH_CLIENT_ID", "id")
    monkeypatch.setenv("HH_CLIENT_SECRET", "secret")
    monkeypatch.setenv("RUNNER_TEMP", str(tmp_path))
    seen = []
    assert hh.token_from_env(token_transport(seen=seen)) == "APP"
    assert hh.token_from_env(token_transport(403, {"error": "app token refresh too early"}, seen)) == "APP"
    assert len(seen) == 1
    # Следующий процесс того же задания (python -m vacante crm) берёт токен из файла
    monkeypatch.setattr(hh, "_issued", {})
    assert hh.token_from_env(token_transport(403, {"error": "app token refresh too early"}, seen)) == "APP"
    assert len(seen) == 1 and (tmp_path / "hh-app-token").stat().st_mode & 0o077 == 0


def test_tidy_schedule_shortens_long_hh_lists():
    assert hh.tidy_schedule("6/1, 5/2, 4/4, 4/3, 3/3, 2/2, 1/3, Другое, 24 часа, 12 часов, 8 часов, По договорённости, Другое") \
        == "6/1, 5/2, 4/4 и др., 24 часа, 12 часов"
    assert hh.tidy_schedule("6/1, Другое, 12 часов, Другое") == "6/1, 12 часов"
    assert hh.tidy_schedule("2/2, По договорённости, подработка") == "2/2, подработка"
    assert hh.tidy_schedule("По договорённости") == "По договорённости"
    assert hh.tidy_schedule("5/2, По выходным, 8 часов") == "5/2, По выходным, 8 часов"
