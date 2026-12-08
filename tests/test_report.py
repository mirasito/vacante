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
    db.execute("INSERT INTO vacancy_clicks (day, vacancy_id, kind, via, source, n) VALUES "
               "('2026-12-06', 'hh-1', 'wa', '', 'web', 3), ('2026-12-06', 'hh-1', 'hh', '', 'web', 2)")

    week = Period("week", date(2026, 12, 5), date(2026, 12, 6))
    n = report.parse_kv(run_sql(db, report.report_sql(week)))
    assert n["app_people"] == 2  # 3 открытия − 1 повторное
    assert n["u_map_people"] == 3  # 4 «первых раза» − 1 повтор в периоде (давний не вычитается)
    assert n["u_map_actions"] == 5
    assert n["u_app_web_people"] == 4
    assert n["profiles_new"] == 1 and n["profiles_total"] == 1
    assert n["emp_phone"] == 1 and n["emp_views"] == 1
    assert n["clicks_direct"] == 3 and n["clicks_hh"] == 2 and n["clicks_vacancies"] == 1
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
