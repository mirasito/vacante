"""Сводка Яндекс Метрики сайта для workflow «Метрика»: только числа, без адресов и идентификаторов посетителей.

Токен OAuth с правом «Получение статистики, чтение параметров своих и доверенных счётчиков» лежит
в секрете METRIKA_TOKEN. Номер счётчика — как на сайте (vacante/site/build.py).
"""
import os
import sys
from datetime import datetime, timedelta, timezone

import httpx

API = "https://api-metrika.yandex.net/stat/v1/data"
COUNTER = os.environ.get("METRIKA_COUNTER", "113822258")

REPORTS = [
    ("по дням: визиты, посетители, просмотры, доля роботов %, отказы %",
     {"dimensions": "ym:s:date", "metrics": "ym:s:visits,ym:s:users,ym:s:pageviews,ym:s:robotPercentage,ym:s:bounceRate",
      "sort": "ym:s:date"}),
    # Сегодняшний день ещё идёт: по часам видно, отстаёт ли он от прошлых дней к тому же часу
    ("по дням и часам (время счётчика): визиты, посетители",
     {"dimensions": "ym:s:date,ym:s:hour", "metrics": "ym:s:visits,ym:s:users",
      "sort": "ym:s:date,ym:s:hour", "limit": 500}),
    ("источники трафика",
     {"dimensions": "ym:s:lastTrafficSource", "metrics": "ym:s:visits,ym:s:users,ym:s:robotPercentage", "sort": "-ym:s:visits"}),
    ("сайты-источники (переходы по ссылкам, в том числе из Telegram)",
     {"dimensions": "ym:s:lastReferalSource", "metrics": "ym:s:visits,ym:s:users", "sort": "-ym:s:visits", "limit": 15}),
    ("поисковые системы",
     {"dimensions": "ym:s:lastSearchEngine", "metrics": "ym:s:visits,ym:s:users", "sort": "-ym:s:visits", "limit": 10}),
    ("метки utm_source (ссылки из своих каналов и бота)",
     {"dimensions": "ym:s:lastUTMSource", "metrics": "ym:s:visits,ym:s:users", "sort": "-ym:s:visits", "limit": 15}),
    # Свои ссылки из Telegram на сайт размечает vacante.launch.utm: канал или бот / вид сообщения / город
    ("ссылки из Telegram: utm_medium / utm_campaign / utm_content",
     {"dimensions": "ym:s:lastUTMMedium,ym:s:lastUTMCampaign,ym:s:lastUTMContent", "metrics": "ym:s:visits,ym:s:users",
      "sort": "-ym:s:visits", "filters": "ym:s:lastUTMSource=='telegram'"}),
    ("ChatGPT по дням",
     {"dimensions": "ym:s:date", "metrics": "ym:s:visits,ym:s:users", "sort": "ym:s:date",
      "filters": "ym:s:lastUTMSource=='chatgpt.com'"}),
    ("ChatGPT: на какие страницы приходят",
     {"dimensions": "ym:s:startURLPath", "metrics": "ym:s:visits,ym:s:users", "sort": "-ym:s:visits", "limit": 1000,
      "filters": "ym:s:lastUTMSource=='chatgpt.com'"}),
    ("ChatGPT: города", {"dimensions": "ym:s:regionCity", "metrics": "ym:s:visits,ym:s:users", "sort": "-ym:s:visits",
                         "limit": 10, "filters": "ym:s:lastUTMSource=='chatgpt.com'"}),
    ("ChatGPT: города по неделям",
     {"dimensions": "ym:s:startOfWeek,ym:s:regionCity", "metrics": "ym:s:visits", "sort": "ym:s:startOfWeek,-ym:s:visits",
      "limit": 200, "filters": "ym:s:lastUTMSource=='chatgpt.com'"}),
    # Параметры визитов шлёт vacante/site/static/via.js: contact и to_app — вид нажатой кнопки отклика,
    # post_form — с какой ссылки открыли форму размещения; kind и via приходят с целью «contact»
    ("параметры визитов: нажатия на кнопки отклика и переходы в форму размещения",
     {"dimensions": "ym:s:paramsLevel1,ym:s:paramsLevel2", "metrics": "ym:s:visits,ym:s:users", "sort": "-ym:s:visits"}),
    ("параметры визитов по источникам трафика",
     {"dimensions": "ym:s:paramsLevel1,ym:s:lastTrafficSource", "metrics": "ym:s:visits,ym:s:users",
      "sort": "-ym:s:visits"}),
    ("новые и вернувшиеся посетители",
     {"dimensions": "ym:s:isNewUser", "metrics": "ym:s:visits,ym:s:users", "sort": "-ym:s:visits"}),
    ("устройства", {"dimensions": "ym:s:deviceCategory", "metrics": "ym:s:visits,ym:s:users", "sort": "-ym:s:visits"}),
    ("города", {"dimensions": "ym:s:regionCity", "metrics": "ym:s:visits,ym:s:users", "sort": "-ym:s:visits", "limit": 15}),
    ("самые посещаемые страницы",
     {"dimensions": "ym:pv:URLPath", "metrics": "ym:pv:pageviews,ym:pv:users", "sort": "-ym:pv:pageviews", "limit": 20}),
    # Недели — для трендов за весь период: так длинный период не упирается в «Query is too complicated»
    ("по неделям: визиты, посетители",
     {"dimensions": "ym:s:startOfWeek", "metrics": "ym:s:visits,ym:s:users", "sort": "ym:s:startOfWeek"}),
    ("по неделям: источник трафика",
     {"dimensions": "ym:s:startOfWeek,ym:s:lastTrafficSource", "metrics": "ym:s:visits,ym:s:users",
      "sort": "ym:s:startOfWeek,-ym:s:visits"}),
    ("по неделям: метка utm_source",
     {"dimensions": "ym:s:startOfWeek,ym:s:lastUTMSource", "metrics": "ym:s:visits,ym:s:users",
      "sort": "ym:s:startOfWeek,-ym:s:visits"}),
    ("по неделям: поисковые системы",
     {"dimensions": "ym:s:startOfWeek,ym:s:lastSearchEngine", "metrics": "ym:s:visits,ym:s:users",
      "sort": "ym:s:startOfWeek,-ym:s:visits"}),
    ("соцсети (Instagram, VK и другие)",
     {"dimensions": "ym:s:lastSocialNetwork", "metrics": "ym:s:visits,ym:s:users", "sort": "-ym:s:visits"}),
    ("мессенджеры",
     {"dimensions": "ym:s:lastMessenger", "metrics": "ym:s:visits,ym:s:users", "sort": "-ym:s:visits"}),
    ("сайты-источники по неделям",
     {"dimensions": "ym:s:startOfWeek,ym:s:lastReferalSource", "metrics": "ym:s:visits,ym:s:users",
      "sort": "ym:s:startOfWeek,-ym:s:visits"}),
]


def page_kind(path: str) -> str:
    """Вид страницы сайта по адресу: так видно, какие страницы ChatGPT перестал или продолжает давать."""
    parts = [p for p in path.split("/") if p]
    if not parts:
        return "главная"
    if parts[0] == "v":
        return "вакансия /v/"
    if parts[0] == "smeny" or (len(parts) == 2 and parts[1] == "smeny"):
        return "смены города"
    if len(parts) == 1:
        return "город"
    if len(parts) == 2:
        return "город + профессия или сфера"
    return "другое"


# ChatGPT по дням и виду страницы входа: считается из адресов, поэтому отдельно от REPORTS
CHATGPT_KINDS = {"dimensions": "ym:s:date,ym:s:startURLPath", "metrics": "ym:s:visits", "limit": 10000,
                 "filters": "ym:s:lastUTMSource=='chatgpt.com'"}


def chatgpt_kinds(body: dict) -> list[str]:
    days: dict[str, dict[str, float]] = {}
    for row in body.get("data", []):
        day = str(row["dimensions"][0].get("name") or "—")
        kind = page_kind(str(row["dimensions"][1].get("name") or ""))
        days.setdefault(day, {})
        days[day][kind] = days[day].get(kind, 0) + row["metrics"][0]
    return [f"    {day}: " + ", ".join(f"{kind} {fmt(n)}" for kind, n in sorted(kinds.items(), key=lambda kv: -kv[1]))
            for day, kinds in sorted(days.items())]


def fmt(value) -> str:
    if isinstance(value, float):
        return f"{value:.1f}" if value % 1 else str(int(value))
    return str(value)


def main() -> int:
    token = os.environ.get("METRIKA_TOKEN", "")
    if not token:
        print("::error::Нет секрета METRIKA_TOKEN: как его получить — в .github/workflows/metrika.yml")
        return 1
    days = int(os.environ.get("DAYS", "14"))
    date2 = datetime.now(timezone(timedelta(hours=5))).date()  # день по Казахстану
    date1 = date2 - timedelta(days=days - 1)
    print(f"Счётчик {COUNTER}, с {date1} по {date2}")
    failed = False
    with httpx.Client(timeout=30, headers={"Authorization": f"OAuth {token}"}) as client:
        for title, params in REPORTS:
            r = client.get(API, params={"ids": COUNTER, "date1": str(date1), "date2": str(date2),
                                        "accuracy": "full", "limit": 100, **params})
            print(f"\n--- {title}")
            if r.status_code != 200:
                try:
                    message = r.json().get("message", "")
                except ValueError:
                    message = ""
                print(f"    ошибка {r.status_code} {message}")
                failed = failed or r.status_code in (401, 403)
                continue
            body = r.json()
            for row in body.get("data", []):
                name = " / ".join(str(d.get("name") or "—") for d in row["dimensions"])
                print(f"    {name}: " + ", ".join(fmt(m) for m in row["metrics"]))
            print("    итого: " + ", ".join(fmt(m) for m in body.get("totals", [])))
        r = client.get(API, params={"ids": COUNTER, "date1": str(date1), "date2": str(date2), "accuracy": "full",
                                    **CHATGPT_KINDS})
        print("\n--- ChatGPT по дням: вид страницы входа (визиты)")
        if r.status_code == 200:
            print("\n".join(chatgpt_kinds(r.json())))
        else:
            print(f"    ошибка {r.status_code}")
    if failed:
        print("::error::Метрика не приняла токен: проверьте секрет METRIKA_TOKEN и доступ к счётчику")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
