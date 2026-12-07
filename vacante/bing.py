"""Сводка Bing Webmaster Tools для workflow «Поиск Bing»: показы и клики в Bing по неделям, запросы, страницы,
обход сайта роботом и карты сайта. Только числа и адреса страниц сайта, без посетителей.

Bing важен не сам по себе: из его индекса ищет ChatGPT, а с ChatGPT приходит три четверти посетителей сайта
(Яндекс Метрика, декабрь 2026). Что Bing видит и показывает, то ChatGPT и может найти.

Ключ API лежит в секрете BING_WEBMASTER_KEY (Bing Webmaster → значок настроек → API access → API Key → Generate).
Сайт должен быть добавлен и подтверждён в кабинете того же аккаунта.

    python -m vacante.bing report [строк]       — сводка; строк — сколько запросов и страниц показать (по умолчанию 30)
    python -m vacante.bing sitemap               — отправить карты сайта в Bing, если их там ещё нет

Bing отдаёт всё, что у него есть, без выбора периода; показы, клики и обход — по дням (так отвечает API
для vacante.kz 07.12; в старых описаниях API — недельные суммы).
"""
import os
import re
import sys
from datetime import datetime, timezone

import httpx

API = "https://ssl.bing.com/webmaster/api.svc/json"
HOST = "vacante.kz"
SITEMAPS = ["https://vacante.kz/sitemap.xml", "https://vacante.kz/sitemap-all.xml"]

_DATE = re.compile(r"/Date\((-?\d+)(?:[+-]\d{4})?\)/")


def day(value) -> str:
    """Дата Bing вида «/Date(1764892800000)/» — ГГГГ-ММ-ДД (UTC). Что не похоже на дату, отдаём как есть."""
    m = _DATE.search(str(value or ""))
    if not m:
        return str(value or "")
    return datetime.fromtimestamp(int(m.group(1)) / 1000, tz=timezone.utc).strftime("%Y-%m-%d")


class Bing:
    def __init__(self, client: httpx.Client, key: str):
        self.client = client
        self.key = key

    def get(self, method: str, **params) -> list | dict:
        r = self.client.get(f"{API}/{method}", params={**params, "apikey": self.key})
        if r.status_code >= 400:
            # Bing отвечает {"ErrorCode": 3, "Message": "InvalidApiKey"}: текст ошибки без ключа
            raise RuntimeError(f"{method}: HTTP {r.status_code} {r.text[:200]}")
        return r.json().get("d")

    def post(self, method: str, body: dict) -> None:
        r = self.client.post(f"{API}/{method}", params={"apikey": self.key}, json=body)
        if r.status_code >= 400:
            raise RuntimeError(f"{method}: HTTP {r.status_code} {r.text[:200]}")


def site_url(sites: list[dict]) -> tuple[str, bool]:
    """Адрес сайта, как он записан в кабинете (с www или без, со слешем), и подтверждён ли он."""
    ours = [s for s in sites or [] if HOST in str(s.get("Url", "")).lower()]
    if not ours:
        raise SystemExit(f"В кабинете Bing нет сайта {HOST}: добавьте его (можно импортом из Google Search Console)")
    # Без www — главный адрес сайта; если есть только с www, берём его
    ours.sort(key=lambda s: ("www." in str(s["Url"]).lower(), not s.get("IsVerified")))
    return ours[0]["Url"], bool(ours[0].get("IsVerified"))


def cell(value) -> str:
    """Значение для таблицы: даты Bing — ГГГГ-ММ-ДД, «никогда» (1601 год) — прочерк."""
    if _DATE.search(str(value or "")):
        d = day(value)
        return "—" if d < "2000" else d
    return "" if value is None else str(value)


def table(rows: list[dict], columns: list[tuple[str, str]]) -> str:
    """Простая таблица: columns — (ключ, заголовок). Даты Bing переводим в ГГГГ-ММ-ДД."""
    if not rows:
        return "    (пусто)"
    cells = [[cell(r.get(k)) for k, _ in columns] for r in rows]
    heads = [h for _, h in columns]
    widths = [max(len(h), *(len(c[i]) for c in cells)) for i, h in enumerate(heads)]
    line = lambda values: "  ".join(v.ljust(w) for v, w in zip(values, widths)).rstrip()  # noqa: E731
    return "\n".join([line(heads), line(["-" * w for w in widths]), *(line(c) for c in cells)])


def by_date(rows: list[dict]) -> list[dict]:
    """Строки Bing по датам: складываем показы и клики одной даты (в ответе бывает по строке на запрос)."""
    out: dict[str, dict] = {}
    for r in rows or []:
        d = day(r.get("Date"))
        acc = out.setdefault(d, {"Date": d, "Impressions": 0, "Clicks": 0})
        acc["Impressions"] += int(r.get("Impressions") or 0)
        acc["Clicks"] += int(r.get("Clicks") or 0)
    return [out[d] for d in sorted(out)]


def top(rows: list[dict], key: str, n: int) -> list[dict]:
    """Запросы или страницы за всё время: суммы по ключу, сначала по показам."""
    acc: dict[str, dict] = {}
    for r in rows or []:
        name = str(r.get(key) or "")
        a = acc.setdefault(name, {key: name, "Impressions": 0, "Clicks": 0, "pos": 0.0, "_w": 0})
        imp = int(r.get("Impressions") or 0)
        a["Impressions"] += imp
        a["Clicks"] += int(r.get("Clicks") or 0)
        pos = r.get("AvgImpressionPosition")
        if pos not in (None, -1) and imp:
            a["pos"] += float(pos) * imp
            a["_w"] += imp
    rows_out = sorted(acc.values(), key=lambda a: (-a["Impressions"], -a["Clicks"], a[key]))[:n]
    for a in rows_out:
        a["Position"] = f"{a['pos'] / a['_w']:.1f}" if a["_w"] else "—"
    return rows_out


def report(bing: Bing, n: int = 30) -> str:
    url, verified = site_url(bing.get("GetUserSites"))
    parts = [f"сайт в кабинете: {url}, подтверждён: {'да' if verified else 'нет'}"]
    if not verified:
        parts.append("Сайт не подтверждён: данных Bing не даст, пока его не подтвердить в кабинете.")
        return "\n".join(parts)
    sections = [
        ("показы и клики в Bing по дням",
         lambda: table(by_date(bing.get("GetRankAndTrafficStats", siteUrl=url)),
                       [("Date", "day"), ("Impressions", "impressions"), ("Clicks", "clicks")])),
        (f"запросы за всё время: топ-{n} по показам",
         lambda: table(top(bing.get("GetQueryStats", siteUrl=url), "Query", n),
                       [("Query", "query"), ("Impressions", "impressions"), ("Clicks", "clicks"), ("Position", "position")])),
        (f"страницы за всё время: топ-{n} по показам",
         lambda: table(top(bing.get("GetPageStats", siteUrl=url), "Query", n),
                       [("Query", "page"), ("Impressions", "impressions"), ("Clicks", "clicks"), ("Position", "position")])),
        ("обход сайта роботом Bing по дням (последние 30): страниц обошёл, в индексе, ошибок, заблокировано robots.txt",
         lambda: table(sorted(bing.get("GetCrawlStats", siteUrl=url) or [], key=lambda r: day(r.get("Date")))[-30:],
                       [("Date", "day"), ("CrawledPages", "crawled"), ("InIndex", "in_index"), ("CrawlErrors", "errors"),
                        ("Code4xx", "4xx"), ("Code5xx", "5xx"), ("BlockedByRobotsTxt", "robots"),
                        ("InLinks", "inlinks")])),
        ("карты сайта в Bing",
         lambda: table(bing.get("GetFeeds", siteUrl=url),
                       [("Url", "url"), ("Status", "status"), ("UrlCount", "urls"), ("LastCrawled", "last_crawled"),
                        ("Submitted", "submitted")])),
        ("сколько адресов можно отправить сегодня и в месяц (кнопкой или API; IndexNow сюда не входит)",
         lambda: str(bing.get("GetUrlSubmissionQuota", siteUrl=url))),
    ]
    for title, fetch in sections:
        try:
            body = fetch()
        except (httpx.HTTPError, RuntimeError) as exc:
            body = f"    ошибка: {exc}"
        parts.append(f"\n--- {title} ---\n{body}")
    return "\n".join(parts)


def submit_sitemaps(bing: Bing) -> str:
    url, verified = site_url(bing.get("GetUserSites"))
    if not verified:
        return f"{url}: сайт не подтверждён, карты не отправляем"
    have = {str(f.get("Url", "")).rstrip("/") for f in bing.get("GetFeeds", siteUrl=url) or []}
    lines = []
    for feed in SITEMAPS:
        if feed.rstrip("/") in have:
            lines.append(f"{feed}: уже есть")
            continue
        bing.post("SubmitFeed", {"siteUrl": url, "feedUrl": feed})
        lines.append(f"{feed}: отправлена")
    return "\n".join(lines)


def main(argv: list[str]) -> None:
    key = os.environ.get("BING_WEBMASTER_KEY", "")
    if not key:
        # Без ключа не падаем: запуск при правке на ветке иначе краснел бы, пока Мирас не добавил секрет
        print("Нет секрета BING_WEBMASTER_KEY: Bing Webmaster → настройки → API access → API Key, "
              "потом GitHub → Settings → Secrets → Actions (см. .github/workflows/bing.yml)")
        return
    with httpx.Client(timeout=60) as client:
        bing = Bing(client, key)
        if argv[:1] == ["sitemap"]:
            print(submit_sitemaps(bing))
        else:
            print(report(bing, int(argv[1]) if len(argv) > 1 and argv[1].isdigit() else 30))


if __name__ == "__main__":
    main(sys.argv[1:])
