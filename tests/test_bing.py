import json

import httpx

from vacante import bing


def fake(calls: list, feeds: int = 2):
    sites = [{"Url": "https://www.vacante.kz/", "IsVerified": True}, {"Url": "https://vacante.kz/", "IsVerified": True},
             {"Url": "https://example.com/", "IsVerified": True}]
    week = "/Date(1764979200000)/"  # 2025-12-06
    data = {
        "GetUserSites": sites,
        "GetRankAndTrafficStats": [{"Date": week, "Impressions": 120, "Clicks": 4},
                                   {"Date": "/Date(1764374400000)/", "Impressions": 80, "Clicks": 1}],
        "GetQueryStats": [{"Date": week, "Query": "работа повар алматы", "Impressions": 30, "Clicks": 2, "AvgImpressionPosition": 4},
                          {"Date": week, "Query": "работа повар алматы", "Impressions": 10, "Clicks": 0, "AvgImpressionPosition": 8},
                          {"Date": week, "Query": "вакансии астана", "Impressions": 50, "Clicks": 1, "AvgImpressionPosition": -1}],
        "GetPageStats": [{"Date": week, "Query": "https://vacante.kz/almaty/", "Impressions": 60, "Clicks": 3,
                          "AvgImpressionPosition": 5}],
        "GetCrawlStats": [{"Date": week, "CrawledPages": 900, "InIndex": 4000, "CrawlErrors": 2, "Code4xx": 1, "Code5xx": 0,
                           "BlockedByRobotsTxt": 0, "InLinks": 12}],
        "GetFeeds": [{"Url": "https://vacante.kz/sitemap.xml", "Status": "Success", "UrlCount": 5000,
                      "LastCrawled": week, "Submitted": week},
                     {"Url": "https://vacante.kz/sitemap-all.xml", "Status": "Pending", "UrlCount": 0,
                      "LastCrawled": "/Date(-11644473600000)/", "Submitted": week}],
        "GetUrlSubmissionQuota": {"DailyQuota": 100, "MonthlyQuota": 2800},
    }
    data["GetFeeds"] = data["GetFeeds"][:feeds]

    def handler(request: httpx.Request) -> httpx.Response:
        method = request.url.path.rsplit("/", 1)[-1]
        calls.append((request.method, method, dict(request.url.params),
                      json.loads(request.content) if request.content else None))
        assert request.url.params["apikey"] == "k"
        if method == "SubmitFeed":
            return httpx.Response(200, json={"d": None})
        if method != "GetUserSites":
            assert request.url.params["siteUrl"] == "https://vacante.kz/"
        return httpx.Response(200, json={"d": data[method]})

    return bing.Bing(httpx.Client(transport=httpx.MockTransport(handler)), "k")


def test_date_and_site():
    assert bing.day("/Date(1764979200000)/") == "2025-12-06"
    assert bing.day("/Date(1764979200000-0800)/") == "2025-12-06"
    assert bing.day("2025-12-06") == "2025-12-06"
    # Адрес без www важнее; подтверждён ли — из кабинета
    assert bing.site_url([{"Url": "https://www.vacante.kz/", "IsVerified": True},
                          {"Url": "https://vacante.kz/", "IsVerified": False}]) == ("https://vacante.kz/", False)


def test_report_sums_queries_and_weeks():
    calls = []
    out = bing.report(fake(calls), 10)
    assert "сайт в кабинете: https://vacante.kz/, подтверждён: да" in out
    assert "2025-11-29  80           1" in out and "2025-12-06  120          4" in out
    # Один запрос в двух строках: показы сложены, позиция взвешена по показам; -1 (нет позиции) — прочерк
    assert "работа повар алматы  40           2       5.0" in out
    assert "вакансии астана      50           1       —" in out
    assert out.index("вакансии астана") < out.index("работа повар алматы")  # сначала по показам
    assert "https://vacante.kz/almaty/" in out and "900" in out and "Success" in out and "DailyQuota" in out
    assert "ошибка" not in out and "/Date(" not in out
    # Карта, которую Bing ещё не читал: дата «никогда» (1601 год) — прочерк
    assert "https://vacante.kz/sitemap-all.xml  Pending  0     —" in out


def test_sitemap_sends_only_missing():
    calls = []
    assert bing.submit_sitemaps(fake(calls)) == ("https://vacante.kz/sitemap.xml: уже есть\n"
                                                  "https://vacante.kz/sitemap-all.xml: уже есть")
    assert [c for c in calls if c[0] == "POST"] == []
    # Полной карты в Bing нет: отправляем только её
    calls = []
    assert bing.submit_sitemaps(fake(calls, feeds=1)) == ("https://vacante.kz/sitemap.xml: уже есть\n"
                                                           "https://vacante.kz/sitemap-all.xml: отправлена")
    assert [c for c in calls if c[0] == "POST"] == [("POST", "SubmitFeed", {"apikey": "k"},
                                                     {"siteUrl": "https://vacante.kz/", "feedUrl": "https://vacante.kz/sitemap-all.xml"})]
