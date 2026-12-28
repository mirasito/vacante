import re
import sqlite3
from datetime import date
from pathlib import Path

from vacante import report
from vacante.report import Period

ROOT = Path(__file__).resolve().parents[1]


def server_db() -> sqlite3.Connection:
    """База сервера со всеми миграциями, как её открывает server/src/db.ts."""
    db = sqlite3.connect(":memory:")
    for path in sorted((ROOT / "server" / "migrations").glob("*.sql")):
        db.executescript(path.read_text())
    return db


def run_sql(db: sqlite3.Connection, sql: str) -> str:
    """Как sqlite3 -readonly в режиме .mode list: строки «a|b», команды с точкой пропускаются."""
    body = "\n".join(line for line in sql.splitlines() if not line.startswith("."))
    out = []
    for statement in (s.strip() for s in re.split(r";\s*\n", body)):
        if not statement or all(line.strip().startswith("--") for line in statement.splitlines()):
            continue
        for row in db.execute(statement).fetchall():
            out.append("|".join("" if v is None else str(v) for v in row))
    return "\n".join(out)


def test_due_reports():
    monday_first = date(2026, 12, 1)  # вторник
    assert [p.kind for p in report.due(monday_first)] == ["day", "month"]
    month = report.due(monday_first)[1]
    assert (month.start, month.end) == (date(2026, 11, 1), date(2026, 11, 30))
    monday = date(2026, 12, 7)
    day, week = report.due(monday)
    assert (day.start, day.end) == (date(2026, 12, 6), date(2026, 12, 6))
    assert (week.start, week.end) == (date(2026, 11, 30), date(2026, 12, 6))
    assert [p.kind for p in report.due(date(2026, 12, 9))] == ["day"]
    assert report.due(date(2026, 12, 9), "week")[0].start == date(2026, 11, 30)


def test_previous_periods():
    assert Period("day", date(2026, 12, 6), date(2026, 12, 6)).previous().start == date(2026, 11, 29)
    assert Period("week", date(2026, 11, 30), date(2026, 12, 6)).previous().start == date(2026, 11, 23)
    prev = Period("month", date(2026, 12, 1), date(2026, 12, 31)).previous()
    assert (prev.start, prev.end) == (date(2026, 11, 1), date(2026, 11, 30))


def test_report_sql_counts_people_not_days():
    db = server_db()
    # Приложение: 3 открытия в два дня, одно из них — человек, открывавший вчера
    db.executemany("INSERT INTO funnel_counts (day, source, step, n) VALUES (?, '', 'open', ?)",
                   [("2026-12-05", 2), ("2026-12-06", 1)])
    db.execute("INSERT INTO funnel_returns (day, source, gap, n) VALUES ('2026-12-06', '', 1, 1)")
    # Карта: двое 05.12, один из них снова 06.12; плюс давний человек (gap 20)
    db.executemany("INSERT INTO app_usage (day, platform, feature, people, actions) VALUES (?, ?, ?, ?, ?)",
                   [("2026-12-05", "tg", "map", 2, 3), ("2026-12-06", "tg", "map", 2, 2), ("2026-12-06", "web", "app", 4, 4)])
    db.executemany("INSERT INTO app_usage_returns (day, platform, feature, gap, n) VALUES (?, ?, ?, ?, 1)",
                   [("2026-12-06", "tg", "map", 1), ("2026-12-06", "tg", "map", 20)])
    # Профиль 06.12 в 10:00 по Казахстану и его просмотр с «Показать телефон»
    db.execute("INSERT INTO seekers (id, first_name, lang, consent_version, consent_at, created_at, seen_at) "
               "VALUES (5, 'Айгерим', 'ru', 'v', '2026-12-06T05:00:00Z', '2026-12-06T05:00:00Z', '2026-12-06T05:00:00Z')")
    db.execute("INSERT INTO profiles (seeker_id, name, city, roles, experience, employment, start, updated_at) "
               "VALUES (5, 'Айгерим', 'almaty', '[]', '', '[]', '', '2026-12-06T05:00:00Z')")
    db.execute("INSERT INTO views (seeker_id, phone_shown, at) VALUES (5, 1, '2026-12-06T06:00:00Z')")
    # Кнопки сайта с меткой via — люди; без метки — программа без скрипта страницы, в отчёт не идёт (миграция 0046)
    db.execute("INSERT INTO vacancy_clicks (day, vacancy_id, kind, via, source, n) VALUES "
               "('2026-12-06', 'hh-1', 'wa', 'chatgpt', 'web', 3), ('2026-12-06', 'hh-1', 'hh', 'chatgpt', 'web', 2), "
               "('2026-12-06', 'chan-9', 'call', '', 'web', 7), ('2026-12-06', 'chan-9', 'wa', '', 'more', 4)")

    week = Period("week", date(2026, 12, 5), date(2026, 12, 6))
    n = report.parse_kv(run_sql(db, report.report_sql(week)))
    assert n["app_people"] == 2  # 3 открытия − 1 повторное
    assert n["u_map_people"] == 3  # 4 «первых раза» − 1 повтор в периоде (давний не вычитается)
    assert n["u_map_actions"] == 5
    assert n["u_app_web_people"] == 4
    assert n["profiles_new"] == 1 and n["profiles_total"] == 1
    assert n["emp_phone"] == 1 and n["emp_views"] == 1
    assert n["clicks_direct"] == 3 and n["clicks_hh"] == 2 and n["clicks_vacancies"] == 1
    assert n["city_profiles_almaty"] == 1
    assert n["usage_since"] == date(2026, 12, 5).toordinal()
    # Только второй день: вчерашнее посещение карты в период не попало
    one = report.parse_kv(run_sql(db, report.report_sql(Period("day", date(2026, 12, 6), date(2026, 12, 6)))))
    assert one["u_map_people"] == 2
    assert one["profiles_new"] == 1


def test_bot_numbers_bind_only_used_parameters():
    seen = []

    def query(sql, params):
        seen.append((sql, params))
        return [{"n": 2}]

    n = report.bot_numbers(query, Period("day", date(2026, 12, 6), date(2026, 12, 6)))
    assert n["subs_new"] == 2
    a, b = report.utc_bounds(Period("day", date(2026, 12, 6), date(2026, 12, 6)))
    assert (a, b) == ("2026-12-05 19:00:00", "2026-12-06 19:00:00")
    by = {sql: params for sql, params in seen}
    assert by[report.BOT_QUERIES["subs_active"]] == []
    assert by[report.BOT_QUERIES["subs_new"]] == [a, b]
    assert by[report.BOT_QUERIES["form_open"]] == [a, b, "2026-12-06", "2026-12-06"]


def test_search_numbers_take_last_known_day_for_daily_report():
    rows = [("2026-12-03", 2.0, 60.0), ("2026-12-04", 5.0, 70.0)]
    day = report.search_numbers("google", Period("day", date(2026, 12, 6), date(2026, 12, 6)), rows)
    assert day == {"google_date": float(date(2026, 12, 4).toordinal()), "google_clicks": 5.0, "google_impressions": 70.0}
    week = report.search_numbers("google", Period("week", date(2026, 11, 30), date(2026, 12, 6)), rows)
    assert week == {"google_clicks": 7.0, "google_impressions": 130.0, "google_days": 2.0}


def test_compose_short_message_with_comparison():
    period = Period("day", date(2026, 12, 8), date(2026, 12, 8))
    cur = {"app_people": 70, "src_direct": 350, 
        "site_users": 500, "site_visits": 600, "src_chatgpt": 300, "src_google": 20, "site_map_users": 25,
        "site_vacancy_views": 900, "site_vacancy_users": 300, "site_contact_users": 150,
        "usage_since": float(date(2026, 12, 8).toordinal()), "u_app_people": 80, "u_app_tg_people": 70,
        "u_app_web_people": 10, "u_feed_people": 70, "u_feed_actions": 1400, "u_scroll_people": 40,
        "u_swipe_people": 12, "u_swipe_actions": 40, "u_details_people": 30, "u_details_actions": 90, "u_map_people": 6,
        "profiles_new": 4, "profiles_total": 240, "applied": 11, "applied_people": 7,
        "clicks_direct": 100, "clicks_hh": 80, "clicks_other": 20, "clicks_vacancies": 150,
        "subs_active": 56, "subs_new": 5, "jobs_started": 2, "paid": 0, "paid_sum": 0,
        "google_impressions": 70, "google_clicks": 5, "google_date": float(date(2026, 12, 5).toordinal()),
    }
    prev = {"site_users": 400, "app_people": 60, "profiles_new": 2, "applied": 11,
            "clicks_direct": 90, "clicks_hh": 70, "clicks_other": 40}
    text = report.compose(period, cur, prev, ["Bing"])
    assert "за вт, 8 декабря" in text
    # ChatGPT сидит внутри прямых заходов: доли не перекрываются
    assert "ChatGPT 60%, Google 4,0%, прямые и Telegram 10%" in text
    assert "Сайт: 500 чел. (+25%)" in text
    # Раньше приложение считалось только в Telegram: с другим способом счёта не сравниваем
    assert "Приложение: 80 чел.: Telegram 70, браузер 10" in text
    assert "Лента: 70 (88%), в среднем 20 карточек" in text
    assert "Свайпом («тиндер»): 12 (15%), свайпов 40" in text
    assert "Открыли вакансию целиком: 30 (38%), в среднем 3" in text
    assert "Карта: 6 (7,5%)" in text
    assert "Карта 25 чел. (5,0%)" in text
    assert "в среднем 3 на человека" in text
    assert "Переходы к работодателям: 200 (=)" in text
    assert "Профили: +4 (+100%)" in text
    assert "Google за 05.12: показов 70, кликов 5" in text
    assert "Нет данных: Bing" in text
    assert len(text) < 4096


def test_delta_and_numbers():
    assert report.delta(120, 100) == " (+20%)"
    assert report.delta(80, 100) == " (-20%)"
    assert report.delta(5, 0) == ""
    assert report.num(1234) == "1 234"
    assert report.num(2.25) == "2,2" or report.num(2.25) == "2,3"
    assert report.pct(1, 3) == "33%"


def test_report_sql_cities_have_safe_keys():
    db = server_db()
    db.execute("INSERT INTO seekers (id, first_name, lang, consent_version, consent_at, created_at, seen_at) "
               "VALUES (6, 'Ержан', 'ru', 'v', '2026-12-06T05:00:00Z', '2026-12-06T05:00:00Z', '2026-12-06T05:00:00Z')")
    db.execute("INSERT INTO profiles (seeker_id, name, city, roles, experience, employment, start, updated_at) "
               "VALUES (6, 'Ержан', 'ust-kamenogorsk', '[]', '', '[]', '', '2026-12-06T05:00:00Z')")
    for i, city in enumerate(["ust-kamenogorsk", "ust-kamenogorsk", None]):
        db.execute("INSERT INTO applications (seeker_id, vacancy_id, title, city, created_at, updated_at, sent_at) "
                   "VALUES (6, ?, 'Повар', ?, '2026-12-06T05:00:00Z', '2026-12-06T05:00:00Z', '2026-12-06T06:00:00Z')",
                   (f"v{i}", city))
    n = report.parse_kv(run_sql(db, report.report_sql(Period("day", date(2026, 12, 6), date(2026, 12, 6)))))
    assert n["city_applied_ust_kamenogorsk"] == 2 and n["city_applied_none"] == 1
    assert n["city_profiles_ust_kamenogorsk"] == 1
    assert n["applied"] == 3


class FakeSnapshots:
    """Ветка data в памяти: коммит на каждую полночь, файлы по коммиту."""

    def __init__(self, commits):
        self.commits = commits  # [(когда, {имя файла: содержимое})] по возрастанию

    def sha_at(self, when):
        sha = None
        for i, (at, _) in enumerate(self.commits):
            if at <= when:
                sha = str(i)
        return sha

    def json(self, sha, name):
        return self.commits[int(sha)][1][name]

    def vacancies(self, sha):
        known, info = set(), {}
        for v in self.json(sha, "vacancies.json"):
            known.add(v["id"])
            known.update(v.get("merged_ids") or [])
            info[v["id"]] = (v["source"], v["city"])
        return known, info


def snapshots():
    from datetime import UTC, datetime

    def vac(vid, source, city, merged=()):
        return {"id": vid, "source": source, "city": city, "merged_ids": list(merged)}

    day1 = {"vacancies.json": [vac("ch-1", "telegram", "almaty"), vac("hh-1", "hh", "astana")],
            "posted.json": {"almaty": {"ids": ["ch-1"], "reach": [{"on": "2026-12-06", "subscribers": 100, "views": 10}]},
                            "astana": {"ids": [], "reach": []}},
            "channels.json": {"@vacanteshymkent": {"city": "shymkent", "live": False}}}
    # За день: два новых из каналов (одно склеилось в старую карточку и пришло снова — не новое), hh и работодатель
    day2 = {"vacancies.json": [vac("ch-1", "telegram", "almaty", ["ch-0"]), vac("hh-1", "hh", "astana"),
                               vac("ch-2", "telegram", "almaty"), vac("ch-3", "telegram", "ust-kamenogorsk"),
                               vac("hh-2", "hh", "astana"), vac("bot-7", "bot", "astana")],
            "posted.json": {"almaty": {"ids": ["ch-1", "ch-2"],
                                       "reach": [{"on": "2026-12-06", "subscribers": 100, "views": 10},
                                                 {"on": "2026-12-07", "subscribers": 103, "views": 14}]},
                            "astana": {"ids": ["hh-2", "bot-7"], "reach": []},
                            # Счётчики постов шли весь день: подборка — один пост, хотя id в ней несколько
                            "aktau": {"ids": ["a-1", "a-2", "a-3", "a-4", "a-5"], "reach": [],
                                      "counts_since": "2026-12-05T10:00:00+00:00",
                                      "counts": {"2026-12-05": {"telegram": 9},
                                                 "2026-12-06": {"telegram": 1, "digest": 1, "bot": 1}}}},
            "channels.json": {"@vacanteshymkent": {"city": "shymkent", "live": False}}}
    return FakeSnapshots([(datetime(2026, 12, 5, 19, tzinfo=UTC), day1), (datetime(2026, 12, 6, 19, tzinfo=UTC), day2)])


def test_data_numbers_new_vacancies_and_posts():
    from vacante.report_data import data_numbers, posted_source

    n = data_numbers(snapshots(), Period("day", date(2026, 12, 6), date(2026, 12, 6)))
    assert n["vac_new"] == 4
    assert (n["vac_src_telegram"], n["vac_src_hh"], n["vac_src_bot"], n["vac_src_olx"]) == (2, 1, 1, 0)
    assert n["vac_city_almaty"] == 1 and n["vac_city_ust_kamenogorsk"] == 1 and n["vac_city_astana"] == 2
    assert n["posts_city_almaty"] == 1 and n["posts_city_astana"] == 2  # до счётчиков: новые id
    assert n["posts_city_aktau"] == 3  # по счётчикам, а не 5 новых id
    assert n["posts"] == 6
    assert (n["posts_src_telegram"], n["posts_src_hh"], n["posts_src_bot"], n["posts_src_digest"]) == (2, 1, 2, 1)
    assert posted_source("olx-12") == "olx" and posted_source("rabota_astana-5") == "telegram"


def test_channel_numbers_counters_or_morning_reach():
    from datetime import UTC, datetime

    from vacante.report_data import channel_numbers

    day = Period("day", date(2026, 12, 6), date(2026, 12, 6))
    now = datetime(2026, 12, 7, 4, tzinfo=UTC)
    counts = {"@vacantealmaty": 104, "@vacanteastana": None}
    # Счётчиков бота ещё нет: изменение — подписчики сейчас минус утренний замер первого дня
    n = channel_numbers(snapshots(), day, now, counts.get, None)
    assert n["ch_almaty_subs"] == 104 and n["ch_almaty_net"] == 4 and n["ch_almaty_views"] == 12
    assert "ch_astana_subs" not in n  # ни Telegram, ни замера
    assert "ch_shymkent_subs" not in n and n["ch_counted"] == 0
    # Счётчики идут с прошлого дня: пришли и ушли из них
    members = lambda p: ({"@vacantealmaty": (5.0, 2.0)}, date(2026, 12, 5))
    n = channel_numbers(snapshots(), day, now, counts.get, members)
    assert (n["ch_almaty_joined"], n["ch_almaty_gone"], n["ch_almaty_net"], n["ch_counted"]) == (5, 2, 3, 1)
    # Счётчики начались в этот же день — неполные, берём замер
    members = lambda p: ({"@vacantealmaty": (1.0, 0.0)}, date(2026, 12, 6))
    n = channel_numbers(snapshots(), day, now, counts.get, members)
    assert n["ch_counted"] == 0 and n["ch_almaty_net"] == 4 and n["ch_since"] == date(2026, 12, 6).toordinal()


def test_images_render_every_page():
    from io import BytesIO

    from PIL import Image

    from vacante import report_images

    day = Period("day", date(2026, 12, 7), date(2026, 12, 7))
    cur = {"site_users": 478, "site_visits": 524, "src_chatgpt": 368, "src_google": 5, "src_direct": 416,
           "app_people": 92, "u_app_people": 90, "u_feed_people": 80, "u_feed_actions": 900, "usage_since": day.start.toordinal(),
           "subs_active": 59, "profiles_new": 11, "applied": 18, "clicks_direct": 89, "clicks_hh": 126,
           "jobs_started": 4, "paid": 0, "paid_sum": 0, "vac_new": 792, "vac_src_telegram": 297, "vac_src_hh": 495,
           "posts": 3, "posts_src_telegram": 3, "posts_city_almaty": 3, "vac_city_almaty": 245, "city_applied_almaty": 9,
           "ch_almaty_subs": 1943, "ch_almaty_net": 1, "ch_counted": 0, "google_impressions": 44, "google_clicks": 4,
           "google_date": day.start.toordinal()}
    prev = {"site_users": 430, "profiles_new": 21, "vac_new": 0, "vac_src_hh": 400}
    pages = report_images.render(day, cur, prev, ["Bing"])
    assert len(pages) == 6
    for png in pages:
        img = Image.open(BytesIO(png))
        assert img.width == 1280 and 400 < img.height < 2600
    # Источник не ответил: карточек меньше, а не пустые
    assert len(report_images.render(day, {"site_users": 10}, {}, ["сервер", "бот"])) == 2
    assert report_images.change(12, 10)[:2] == ("+20%", report_images.UP)
    assert report_images.change(5, 10)[0] == "–50%" and report_images.change(5, 0) is None


def test_caption_and_text_have_vacancies():
    day = Period("day", date(2026, 12, 7), date(2026, 12, 7))
    assert report.caption(day, ["Bing"]) == "<b>📊 Vacante за пн, 7 декабря</b>\n<i>Нет данных: Bing</i>"
    text = report.compose(day, {"vac_new": 10, "vac_src_hh": 6, "vac_src_telegram": 4, "posts": 2, "posts_src_hh": 2,
                                "ch_almaty_subs": 1943, "ch_almaty_net": -2}, {}, [])
    assert "Новые: 10 (Telegram 4, hh.kz 6, работодатели 0, OLX 0)" in text
    assert "Каналы: подписчиков 1 943, за период -2" in text


def test_autopost_counts_posts_by_day_and_kind():
    from datetime import UTC, datetime, timedelta

    from vacante.autopost import COUNT_DAYS, count_post

    state: dict = {}
    late = datetime(2026, 12, 7, 18, 59, tzinfo=UTC)  # 23:59 по Казахстану
    count_post(state, "hh", late)
    count_post(state, "digest", late + timedelta(minutes=2))  # уже 8-е
    count_post(state, "hh", late + timedelta(minutes=3))
    assert state["counts"] == {"2026-12-07": {"hh": 1}, "2026-12-08": {"digest": 1, "hh": 1}}
    assert state["counts_since"] == late.isoformat()
    for i in range(COUNT_DAYS + 5):
        count_post(state, "telegram", late + timedelta(days=i + 2))
    assert len(state["counts"]) == COUNT_DAYS and "2026-12-07" not in state["counts"]


def test_outreach_funnel_and_kpis():
    db = server_db()
    db.execute("INSERT INTO employers (id, key, name, first_seen, last_seen) VALUES (7, 'k7', 'Кафе', '2026-12-01', '2026-12-06')")
    db.execute("INSERT INTO wa_chats (id, phone, employer_id, created_at, last_at, stopped_at) "
               "VALUES (1, '77010000001', 7, '2026-12-06T05:00:00Z', '2026-12-06T06:00:00Z', NULL), "
               "(2, '77010000002', NULL, '2026-12-06T05:00:00Z', '2026-12-06T06:00:00Z', '2026-12-06T07:00:00Z')")
    db.execute("INSERT INTO wa_outbox (chat_ref, text, created_at, status, sent_at) VALUES "
               "(1, 'x', '2026-12-06T04:00:00Z', 'sent', '2026-12-06T05:00:00Z'), (2, 'x', '2026-12-06T04:00:00Z', 'sent', '2026-12-06T05:00:00Z')")
    db.execute("INSERT INTO wa_messages (chat_ref, wa_id, author, kind, text, at) VALUES "
               "(1, 'a', 'outreach', 'text', 'x', '2026-12-06T05:00:00Z'), (1, 'b', 'client', 'text', 'спасибо', '2026-12-06T06:00:00Z'), "
               "(2, 'c', 'outreach', 'text', 'x', '2026-12-06T05:00:00Z'), (2, 'd', 'client', 'text', 'нет', '2026-12-06T07:00:00Z')")
    db.execute("INSERT INTO cabinet_hits (day, employer_id, page, n) VALUES ('2026-12-06', 7, 'cabinet', 3), ('2026-12-06', 7, 'pro', 1)")
    db.execute("INSERT INTO funnel_form (day, source, screen, reached, passed) VALUES "
               "('2026-12-06', '', 'q_consent', 10, 8), ('2026-12-06', '', 'consent', 2, 1), ('2026-12-06', '', 'q_roles', 7, 7)")
    # «Работодатель молчит»: ушли две вакансии, на одну откликнулись после сообщения, на другую — до него
    db.execute("INSERT INTO seekers (id, first_name, lang, consent_version, consent_at, created_at, seen_at) "
               "VALUES (6, 'Ержан', 'ru', 'v', '2026-12-05T05:00:00Z', '2026-12-05T05:00:00Z', '2026-12-05T05:00:00Z')")
    db.execute("INSERT INTO reminders (seeker_id, kind, key, text, due_at, created_at, updated_at, status, sent_at, message_id) "
               "VALUES (6, 'status_check', 'answer_day1:1', 'similar:v1,v2', '2026-12-06T05:00:00Z', '2026-12-05T05:00:00Z', "
               "'2026-12-06T05:00:00Z', 'sent', '2026-12-06T05:00:00Z', 9)")
    for vid, sent in (("v1", "2026-12-06T06:00:00Z"), ("v2", "2026-12-06T04:00:00Z"), ("v3", "2026-12-06T06:00:00Z")):
        db.execute("INSERT INTO applications (seeker_id, vacancy_id, title, city, created_at, updated_at, sent_at) "
                   "VALUES (6, ?, 'Повар', 'almaty', ?, ?, ?)", (vid, sent, sent, sent))
    # «Ещё в похожие»: WhatsApp из блока на сайте (more) и в приложении (appmore); обычная кнопка сайта не в счёт
    for source, n_ in (("more", 2), ("appmore", 1), ("web", 5)):
        db.execute("INSERT INTO vacancy_clicks (day, vacancy_id, kind, via, source, n) VALUES ('2026-12-06', 'chan-1', 'wa', 'direct', ?, ?)",
                   (source, n_))
    # Недельная подборка замолчавшим: ушла Ержану, он после неё открыл приложение
    db.execute("INSERT INTO reminders (seeker_id, kind, key, text, due_at, created_at, updated_at, status, sent_at, message_id) "
               "VALUES (6, 'digest', 'digest:2026-12-06:10', 'weekly', '2026-12-06T05:00:00Z', '2026-12-05T05:00:00Z', "
               "'2026-12-06T05:00:00Z', 'sent', '2026-12-06T05:00:00Z', 10)")
    db.execute("UPDATE seekers SET seen_at = '2026-12-06T09:00:00Z' WHERE id = 6")
    n = report.parse_kv(run_sql(db, report.report_sql(Period("week", date(2026, 12, 5), date(2026, 12, 6)))))
    assert n["kpi_more_clicks"] == 3
    assert (n["kpi_weekly_sent"], n["kpi_weekly_back"]) == (1, 1)
    assert (n["kpi_sim_sent"], n["kpi_sim_applied"]) == (1, 1)
    assert (n["wa_letters"], n["wa_replied"], n["wa_stopped"]) == (2, 2, 1)
    assert (n["cab_open"], n["cab_pro_open"], n["cab_login"], n["cab_pro_paid"]) == (1, 1, 0, 0)
    assert (n["kpi_consent_reached"], n["kpi_consent_passed"]) == (12, 9)

    text = report.compose(Period("week", date(2026, 12, 5), date(2026, 12, 6)),
                          {**n, "paid": 6, "applied": 100, "jobs_started": 10, "kpi_first_drop": 2}, {}, [])
    assert "✅ Бросили анкету на первом шаге: 20% (было 56%, цель не больше 30%)" in text
    assert "Ушло 2, ответили 2, «нет» 1 → открыли кабинет 1, вошли 0, сводку включили 0 → «Поднять в топ» открыли 1" in text
    assert "<b>Доработки: показатели</b>" in text
    assert "✅ Оплаты работодателей: 6 (было 2, цель 5)" in text
    assert "⏳ Отклики с профилем: 100 (было 95, цель 150)" in text
    assert "⏳ Прошли экран согласия: 75%" not in text and "⏳ Прошли экран согласия: 75" not in text
    assert "✅ Прошли экран согласия: 75% (было 56%, цель 75%)" in text
    assert "⏳ Отклики из «похожих вакансий»: 1 (было 0, цель 10)" in text
    # В дневном отчёте показателей нет, воронка писем есть
    day = report.compose(Period("day", date(2026, 12, 6), date(2026, 12, 6)), n, {}, [])
    assert "Доработки" not in day and "Письма работодателям" in day
