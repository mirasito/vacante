import json
import re
from datetime import datetime, timedelta, timezone

from vacante.models import RawPost
from vacante.parse import parse_post
from vacante.site import build as site
from vacante.site.build import build, money, plural
from vacante.store import save_vacancies


def test_build_writes_city_category_and_vacancy_pages(tmp_path):
    raw = RawPost("telegram", "chan", 5, "https://t.me/chan/5",
                  "Ресторан Ramen77 ищет официанта, 14 000–18 000 тг в день, 2/2, питание",
                  datetime(2026, 10, 27, tzinfo=timezone.utc), "almaty")
    save_vacancies(tmp_path / "data", [parse_post(raw)])
    out = tmp_path / "public"
    count = build(tmp_path / "data", out, "https://vacante.kz", now=datetime(2026, 10, 27, 12, tzinfo=timezone.utc))
    # главная, город, город+сфера, вакансия, конфиденциальность, «Claude и ChatGPT», «Работодателям», оферта, «Зарплаты»
    # и две страницы «Подработка и смены» (оплата за смену): по-русски и по-казахски
    assert count == 22
    page = (out / "v" / "chan-5" / "index.html").read_text("utf-8")
    assert "Официант" in page and "14 000 – 18 000 ₸/день" in page
    assert 'href="https://t.me/chan/5"' in page
    # Главная кнопка ведёт в веб-приложение на эту вакансию (Telegram не нужен); оригинал объявления второй ссылкой
    assert 'class="apply" href="https://vacante.kz/app/?tgWebAppStartParam=sweb_a_almaty_chan-5"' in page
    assert 'class="apply tertiary" href="https://t.me/chan/5"' in page
    assert page.index('tgWebAppStartParam=sweb_a_almaty_chan-5') < page.index('class="apply tertiary"')
    assert '"@type": "JobPosting"' in page
    assert (out / "almaty" / "horeca" / "index.html").exists()
    assert "https://vacante.kz/almaty/" in (out / "sitemap.xml").read_text("utf-8")
    assert (out / "CNAME").read_text().strip() == "vacante.kz"


def test_links_follow_base_path_on_github_pages(tmp_path):
    raw = RawPost("telegram", "chan", 6, "https://t.me/chan/6", "Требуется повар, 300 000 тг",
                  datetime(2026, 10, 27, tzinfo=timezone.utc), "astana")
    save_vacancies(tmp_path / "data", [parse_post(raw)])
    out = tmp_path / "public"
    build(tmp_path / "data", out, "https://mirasito.github.io/vacante", now=datetime(2026, 10, 27, tzinfo=timezone.utc))
    home = (out / "index.html").read_text("utf-8")
    assert 'href="/vacante/static/style.css"' in home and '<script defer src="/vacante/static/via.js"' in home
    assert 'href="/vacante/v/chan-6/"' in home
    assert 'href="/v/' not in home
    assert not (out / "CNAME").exists()


def test_vacancy_page_shows_address_with_2gis(tmp_path):
    raw = RawPost("telegram", "chan", 7, "https://t.me/chan/7", "Требуется повар, 300 000 тг\n📍 Адрес: ул. Сыганак, 2",
                  datetime(2026, 10, 27, tzinfo=timezone.utc), "astana")
    save_vacancies(tmp_path / "data", [parse_post(raw)])
    build(tmp_path / "data", tmp_path / "public", now=datetime(2026, 10, 27, tzinfo=timezone.utc))
    page = (tmp_path / "public" / "v" / "chan-7" / "index.html").read_text("utf-8")
    assert "<dt>Адрес</dt><dd>ул. Сыганак, 2" in page
    assert 'href="https://2gis.kz/astana/search/%D1%83%D0%BB.%20%D0%A1%D1%8B%D0%B3%D0%B0%D0%BD%D0%B0%D0%BA%2C%202"' in page


def test_list_has_filters_and_counts_in_russian(tmp_path):
    raw = RawPost("telegram", "chan", 8, "https://t.me/chan/8",
                  "Ресторан Ramen77 ищет официанта, 14 000–18 000 тг в день, без опыта, питание",
                  datetime(2026, 10, 27, tzinfo=timezone.utc), "almaty")
    save_vacancies(tmp_path / "data", [parse_post(raw)])
    build(tmp_path / "data", tmp_path / "public", now=datetime(2026, 10, 27, tzinfo=timezone.utc))
    home = (tmp_path / "public" / "index.html").read_text("utf-8")
    assert "<title>Работа в Казахстане: 1 вакансия — без опыта, подработка и смены | vacante.kz</title>" in home
    assert 'data-pay="396000"' in home  # 18 000 за смену × 22 смены
    assert 'data-sort-pay="308000"' in home  # «По зарплате» сортирует по нижней границе: 14 000 × 22
    assert 'data-perks="Питание|Без опыта|Смены и подработка"' in home  # оплата за смену
    assert 'data-perk="Без опыта"' in home and 'value="300000"' in home
    # Сортировка, свежесть и сфера; оплата за смену видна и в пересчёте на месяц
    assert 'id="sort"' in home and 'id="fresh"' in home and '<option value="horeca" data-label="Кафе и рестораны">' in home
    assert 'data-posted="2026-10-27T00:00:00+00:00"' in home
    assert f'<span class="pill monthly">≈ {money(308000)} – {money(396000)} ₸/мес</span>' in home
    city = (tmp_path / "public" / "almaty" / "index.html").read_text("utf-8")
    assert 'id="cat"' in city and 'href="/almaty/horeca/">Кафе и рестораны <small>1</small>' in city
    category = (tmp_path / "public" / "almaty" / "horeca" / "index.html").read_text("utf-8")
    assert 'id="cat"' not in category and 'id="fresh"' in category
    assert [plural(n, "вакансия", "вакансии", "вакансий") for n in (1, 3, 5, 11, 21, 522)] == [
        "вакансия", "вакансии", "вакансий", "вакансий", "вакансия", "вакансии"]


def test_search_tags_and_metrika_only_when_set(tmp_path, monkeypatch):
    raw = RawPost("telegram", "chan", 9, "https://t.me/chan/9", "Требуется повар, 300 000 тг",
                  datetime(2026, 10, 27, tzinfo=timezone.utc), "astana")
    save_vacancies(tmp_path / "data", [parse_post(raw)])
    monkeypatch.setattr(site, "SITE_TAGS", {"google_verification": "", "yandex_verification": "", "metrika_id": ""})
    build(tmp_path / "data", tmp_path / "a", now=datetime(2026, 10, 27, tzinfo=timezone.utc))
    plain = (tmp_path / "a" / "index.html").read_text("utf-8")
    assert "verification" not in plain and "mc.yandex.ru" not in plain
    assert 'data-metrika=""' in plain  # скрипту счётчиков (static/via.js) звать нечего
    monkeypatch.setattr(site, "SITE_TAGS", {"google_verification": "g123", "yandex_verification": "y456",
                                            "metrika_id": "98765432"})
    build(tmp_path / "data", tmp_path / "b", now=datetime(2026, 10, 27, tzinfo=timezone.utc))
    home = (tmp_path / "b" / "index.html").read_text("utf-8")
    assert '<meta name="google-site-verification" content="g123">' in home
    assert '<meta name="yandex-verification" content="y456">' in home
    assert 'ym(98765432, "init"' in home and 'data-metrika="98765432"' in home


def test_list_links_to_more_vacancies_elsewhere(tmp_path):
    raw = RawPost("telegram", "chan", 8, "https://t.me/chan/8", "Требуется официант, 300 000 тг",
                  datetime(2026, 10, 27, tzinfo=timezone.utc), "almaty")
    save_vacancies(tmp_path / "data", [parse_post(raw)])
    out = tmp_path / "public"
    build(tmp_path / "data", out, now=datetime(2026, 10, 27, tzinfo=timezone.utc))
    city = (out / "almaty" / "index.html").read_text("utf-8")
    assert 'href="https://hh.kz/search/vacancy?area=160"' in city
    assert 'href="https://www.olx.kz/rabota/"' in city
    horeca = (out / "almaty" / "horeca" / "index.html").read_text("utf-8")
    assert "area=160&amp;text=%D0%BE%D1%84" in horeca
    assert "Разместите вакансию прямо здесь" in city and "900 ₸" not in city
    assert site.more_links("astana")[1] == ("OLX", "https://www.olx.kz/rabota/astana/")
    assert site.more_links(None)[0] == ("hh.kz", "https://hh.kz/search/vacancy?area=40")


def test_kazakh_version_with_language_switch_and_hreflang(tmp_path):
    raw = RawPost("telegram", "chan", 9, "https://t.me/chan/9",
                  "Ресторан Ramen77 ищет официанта, 14 000–18 000 тг в день, без опыта, питание",
                  datetime(2026, 10, 27, tzinfo=timezone.utc), "almaty")
    save_vacancies(tmp_path / "data", [parse_post(raw)])
    out = tmp_path / "public"
    build(tmp_path / "data", out, now=datetime(2026, 10, 27, tzinfo=timezone.utc))
    kk = (out / "kk" / "almaty" / "index.html").read_text("utf-8")
    assert '<html lang="kk">' in kk and "Алматыдағы жұмыс" in kk
    assert "<h3>Даяшы</h3>" in kk and "14\xa0000 – 18\xa0000 ₸/күн" in kk
    assert "≈ 308\xa0000 – 396\xa0000 ₸/ай" in kk
    assert 'href="/kk/v/chan-9/"' in kk and "Тәжірибесіз" in kk and 'data-perk="Без опыта"' in kk
    assert '<link rel="alternate" hreflang="ru" href="https://vacante.kz/almaty/">' in kk
    assert '<a href="/almaty/" hreflang="ru"' in kk
    ru = (out / "almaty" / "index.html").read_text("utf-8")
    assert '<link rel="alternate" hreflang="kk" href="https://vacante.kz/kk/almaty/">' in ru
    assert "Работа в Алматы" in ru and "<h3>Официант</h3>" in ru
    page = (out / "kk" / "v" / "chan-9" / "index.html").read_text("utf-8")
    assert "<h1>Даяшы</h1>" in page and "Ramen77" in page and "JobPosting" not in page
    # Текст вакансии один на оба языка: каноническая у казахской копии русская, hreflang нет, в sitemap её нет
    assert '<link rel="canonical" href="https://vacante.kz/v/chan-9/">' in page and "hreflang=\"ru\" href=\"https" not in page
    assert '<a href="/v/chan-9/" hreflang="ru"' in page  # переключатель языка для людей остаётся
    ru_page = (out / "v" / "chan-9" / "index.html").read_text("utf-8")
    assert '<link rel="canonical" href="https://vacante.kz/v/chan-9/">' in ru_page and 'rel="alternate"' not in ru_page
    assert (out / "kk" / "almaty" / "horeca" / "index.html").exists()
    assert "Кафе мен мейрамханалар: Алматыдағы жұмыс" in (out / "kk" / "almaty" / "horeca" / "index.html").read_text()
    sitemap = (out / "sitemap.xml").read_text("utf-8")
    assert "<loc>https://vacante.kz/kk/</loc>" in sitemap
    assert '<xhtml:link rel="alternate" hreflang="kk" href="https://vacante.kz/kk/almaty/"/>' in sitemap
    assert "<loc>https://vacante.kz/v/chan-9/</loc>" in sitemap and "kk/v/" not in sitemap


def test_kazakh_title_from_hh(tmp_path):
    from vacante.sources import hh
    v = hh.to_vacancy({"id": "5", "name": "Сату менеджер/Менеджер по продажам", "area": {"name": "Алматы"},
                       "published_at": "2026-10-28T10:00:00+0500", "alternate_url": "https://hh.kz/vacancy/5",
                       "employer": {"name": "ZERFARM"}})
    save_vacancies(tmp_path / "data", [v])
    build(tmp_path / "data", tmp_path / "public", now=datetime(2026, 10, 28, tzinfo=timezone.utc))
    assert "<h1>Менеджер по продажам</h1>" in (tmp_path / "public" / "v" / "hh-5" / "index.html").read_text()
    assert "<h1>Сату менеджер</h1>" in (tmp_path / "public" / "kk" / "v" / "hh-5" / "index.html").read_text()


def test_build_writes_app_feed_by_city(tmp_path):
    raw = RawPost("telegram", "chan", 9, "https://t.me/chan/9",
                  "Кофейня ищет бариста, 250 000 тг, питание, без опыта",
                  datetime(2026, 10, 27, tzinfo=timezone.utc), "astana")
    save_vacancies(tmp_path / "data", [parse_post(raw)])
    out = tmp_path / "public"
    build(tmp_path / "data", out, "https://vacante.kz", now=datetime(2026, 10, 27, 12, tzinfo=timezone.utc))
    import json
    index = json.loads((out / "app" / "data" / "index.json").read_text("utf-8"))
    assert index["cities"] == [{"slug": "astana", "name": "Астана", "name_kk": "Астана", "count": 1, "at": [51.128, 71.4304]}]
    # Профессии для анкеты: частые в вакансиях первыми, с казахскими названиями
    assert index["roles"][0] == {"title": "Бариста", "title_kk": "Бариста", "category": "horeca",
                                 "key": site.appfeed.role_key("Бариста")}
    assert {"title": "Официант", "title_kk": "Даяшы", "category": "horeca",
            "key": site.appfeed.role_key("Официант")} in index["roles"]
    assert len({r["title"] for r in index["roles"]}) == len(index["roles"])
    feed = json.loads((out / "app" / "data" / "astana.json").read_text("utf-8"))
    card = feed["vacancies"][0]
    assert card["title"] == "Бариста" and card["url"] == "https://vacante.kz/v/chan-9/"
    assert card["pay"].replace("\xa0", " ") == "от 250 000 ₸/мес" and "Тамақ" in card["perks_kk"]
    # Число для фильтра «Зарплата от»
    assert card["pay_month"] == 250000


def test_app_feed_writes_role_files_beyond_city_feed(tmp_path, monkeypatch):
    import json
    from vacante.site import appfeed
    monkeypatch.setattr(appfeed, "PER_CITY", 2)
    now = datetime(2026, 10, 27, 12, tzinfo=timezone.utc)
    texts = ["Требуется повар, 300 000 тг", "Требуется кассир", "Требуется официант", "Требуется официант, 200 000 тг",
             "Требуется бармен-официант"]
    vs = [parse_post(RawPost("telegram", "chan", i, f"https://t.me/chan/{i}", t, now, "almaty"))
          for i, t in enumerate(texts)]
    appfeed.write(tmp_path, vs, "https://vacante.kz", now, {})
    data = tmp_path / "app" / "data"
    city = json.loads((data / "almaty.json").read_text("utf-8"))
    assert len(city["vacancies"]) == 2 and city["total"] == 5 and city["pages"] == 3
    # Остальные страницами: p2 и p3, вместе со страницей города все 5 без повторов
    rest = [v["id"] for n in (2, 3) for v in json.loads((data / "almaty" / f"p{n}.json").read_text("utf-8"))["vacancies"]]
    assert sorted(rest + [v["id"] for v in city["vacancies"]]) == sorted(v.id for v in vs)
    # Список id в порядке ленты: по нему ссылка на вакансию находит её страницу (номер // per_page + 1)
    ids = json.loads((data / "almaty" / "ids.json").read_text("utf-8"))
    assert ids["per_page"] == 2 and ids["ids"] == [v["id"] for v in city["vacancies"]] + rest
    # Официанты дальше первых двух: файл профессии со всеми ними; повар и кассир уже в ленте, файла нет
    waiters = json.loads((data / "almaty" / f"{appfeed.role_key('Официант')}.json").read_text("utf-8"))
    assert waiters["role"] == "Официант" and len(waiters["vacancies"]) >= 2
    assert all("Официант" in v["title"].split(", ") for v in waiters["vacancies"])
    assert not (data / "almaty" / f"{appfeed.role_key('Повар')}.json").exists()


def test_chatgpt_search_file_has_whole_city(tmp_path, monkeypatch):
    import json
    from vacante.site import appfeed
    monkeypatch.setattr(appfeed, "PER_CITY", 1)
    now = datetime(2026, 10, 27, 12, tzinfo=timezone.utc)
    vs = [parse_post(RawPost("telegram", "chan", i, f"https://t.me/chan/{i}", t, now, "almaty"))
          for i, t in enumerate(["Требуется повар, 300 000 тг", "Требуется кассир", "Требуется официант"])]
    appfeed.write(tmp_path, vs, "https://vacante.kz", now, {})
    found = json.loads((tmp_path / "app" / "data" / "almaty" / "search.json").read_text("utf-8"))["vacancies"]
    # Все страницы города сразу, а не только первая, и только поля для поиска
    assert [v["id"] for v in found] == [v.id for v in vs]
    assert found[0]["pay"] and found[0]["text"] and "pay_kk" not in found[0] and "url" not in found[0]


def test_privacy_page_in_both_languages_and_linked_from_footer(tmp_path):
    raw = RawPost("telegram", "chan", 10, "https://t.me/chan/10", "Требуется повар, 300 000 тг",
                  datetime(2026, 10, 27, tzinfo=timezone.utc), "astana")
    save_vacancies(tmp_path / "data", [parse_post(raw)])
    out = tmp_path / "public"
    build(tmp_path / "data", out, "https://vacante.kz", now=datetime(2026, 10, 27, 12, tzinfo=timezone.utc))
    ru = (out / "privacy" / "index.html").read_text("utf-8")
    kk = (out / "kk" / "privacy" / "index.html").read_text("utf-8")
    assert "<h1>Политика конфиденциальности</h1>" in ru and "только на вашем устройстве" in ru
    assert "<h1>Құпиялылық саясаты</h1>" in kk and '<html lang="kk">' in kk
    # Профиль соискателя хранится на сервере в Казахстане, а не на устройстве
    assert '<h2 id="p2">Профиль соискателя</h2>' in ru and "на сервере Vacante в Казахстане" in ru
    assert '<h2 id="p2">Үміткер профилі</h2>' in kk and "Қазақстандағы Vacante серверінде" in kk
    # Оглавление сверху: ссылки на каждый раздел, на казахском — своя подпись
    assert '<nav class="toc" aria-label="Содержание">' in ru and '<a href="#p2">Профиль соискателя</a>' in ru
    assert '<nav class="toc" aria-label="Мазмұны">' in kk
    assert ru.index('<nav class="toc"') < ru.index('<h2 id="p1">')
    # Видеокружок: что хранится и как его убрать
    assert "Видеокружок до минуты" in ru and "«Удалить кружок»" in ru
    assert "бейнехабарды бот чатында" in kk and "«Бейнехабарды жою»" in kk
    # Фото и дом: метаданные фото удаляются, дом — округлённая точка, которую работодатель не видит
    assert "место съёмки, модель телефона и дата (EXIF) удаляются" in ru and "«Удалить фото»" in ru
    assert "округлённая до 0,005° (300–500 метров), без адреса" in ru and "Работодатели точку не видят" in ru
    assert "(EXIF)" in kk and "«Фотоны жою»" in kk and "0,005°-қа дейін (300–500 метр)" in kk
    # Фото и кружок в превью ссылки: только по галочке, превью и копия кружка остаются в чатах и у Telegram
    assert "«Показывать фото и кружок в превью ссылки»" in ru and "Имени и других данных анкеты в превью нет" in ru
    assert "Telegram скачивает картинку и кружок на свои серверы" in ru
    assert "«Сілтеме превьюінде фото мен бейнехабарды көрсету»" in kk and "Telegram-да қалады" in kk
    # Отклики: номер работодателя берётся из открытого поста и хранится на сервере в Казахстане,
    # на страницах сайта и в открытых данных его нет; нажатия на кнопки связи считаются без имён
    assert "<h2 id=\"p3\">Отклики</h2>" in ru and "храним на сервере в Казахстане" in ru and "работает 60 дней" in ru
    assert "На страницах сайта и в открытых данных номеров нет" in ru and "не записываем, кто нажал" in ru
    assert "Мы его не сохраняем" not in ru and "Біз оны сақтамаймыз" not in kk
    assert '<h2 id="p3">Өтінімдер</h2>' in kk and "Қазақстандағы серверде сақтаймыз" in kk and "60 күн жұмыс істейді" in kk
    # Напоминания: не больше двух в день с 9 до 21
    assert '<h2 id="p5">Напоминания</h2>' in ru and "не больше двух напоминаний в день" in ru
    assert '<h2 id="p5">Еске салғыштар</h2>' in kk and "күніне екіден көп емес" in kk
    # Цель недели и достижения: видит только сам человек, рейтинга нет
    assert '<h2 id="p6">Цель недели и достижения</h2>' in ru and "Рейтингов и сравнения с другими людьми нет" in ru
    assert '<h2 id="p6">Апта мақсаты және жетістіктер</h2>' in kk and "Рейтинг және басқа адамдармен салыстыру жоқ" in kk
    home = (out / "index.html").read_text("utf-8")
    assert 'href="/privacy/"' in home and 'href="/app/"' in home
    assert 'href="/kk/privacy/"' in (out / "kk" / "index.html").read_text("utf-8")


def test_assistants_page_tells_how_to_connect_and_links_privacy(tmp_path):
    raw = RawPost("telegram", "chan", 10, "https://t.me/chan/10", "Требуется повар, 300 000 тг",
                  datetime(2026, 10, 27, tzinfo=timezone.utc), "astana")
    save_vacancies(tmp_path / "data", [parse_post(raw)])
    out = tmp_path / "public"
    build(tmp_path / "data", out, "https://vacante.kz", now=datetime(2026, 12, 24, 12, tzinfo=timezone.utc))
    ru = (out / "claude-chatgpt" / "index.html").read_text("utf-8")
    kk = (out / "kk" / "claude-chatgpt" / "index.html").read_text("utf-8")
    assert "<h1>Поиск работы в Claude и ChatGPT</h1>" in ru and "<h1>Claude және ChatGPT арқылы жұмыс іздеу</h1>" in kk
    for page in (ru, kk):
        # Адреса сервера из server/src/chatgpt-app.ts и раздел по-английски для проверяющих каталогов
        assert "<code>https://api.vacante.kz/mcp/claude</code>" in page and "<code>https://api.vacante.kz/mcp</code>" in page
        assert "search_vacancies" in page and '<div lang="en">' in page
    # Все города, по которым ищет инструмент
    assert "Талдыкорган" in ru and "Кокшетау" in ru
    assert 'href="/privacy/"' in ru and 'href="/kk/privacy/"' in kk
    assert 'href="/claude-chatgpt/"' in (out / "index.html").read_text("utf-8")
    assert "https://vacante.kz/claude-chatgpt/" in (out / "sitemap.xml").read_text("utf-8")
    # В политике названы все помощники и метки в ссылках
    privacy = (out / "privacy" / "index.html").read_text("utf-8")
    assert "«chatgpt_app», «claude_app» или «gemini_app»" in privacy


def test_oferta_page_in_both_languages_with_prices_requisites_and_links(tmp_path):
    raw = RawPost("telegram", "chan", 10, "https://t.me/chan/10", "Требуется повар, 300 000 тг",
                  datetime(2026, 10, 27, tzinfo=timezone.utc), "astana")
    save_vacancies(tmp_path / "data", [parse_post(raw)])
    out = tmp_path / "public"
    build(tmp_path / "data", out, "https://vacante.kz", now=datetime(2026, 12, 1, 12, tzinfo=timezone.utc))
    ru = (out / "oferta" / "index.html").read_text("utf-8")
    kk = (out / "kk" / "oferta" / "index.html").read_text("utf-8")
    assert "<h1>Публичная оферта на размещение вакансий</h1>" in ru and "Редакция от 1 декабря 2026 года." in ru
    assert "<h1>Вакансияларды орналастыруға арналған жария оферта</h1>" in kk and '<html lang="kk">' in kk
    assert "2026 жылғы 1 желтоқсандағы редакция." in kk
    # Акцепт — оплата; ссылки на статьи ГК РК о публичной оферте и акцепте
    assert "пункта 5 статьи 395 Гражданского кодекса" in ru and "пункт 3 статьи 396" in ru
    assert "395-бабының 5-тармағы" in kk and "396-бабының 3-тармағы" in kk
    # Цены из настроек бота, Базовый — 30 дней, пакеты со сроком
    prices = site.employer_prices()
    assert f"<b>Базовый</b> — {money(prices['post'])} ₸ за одну вакансию: вакансия на сайте и в приложении 30 дней" in ru
    assert f"<b>Про</b> — {money(prices['pro'])} ₸ за одну вакансию на {prices['days']} дней" in ru
    for pack in prices["packs"]:
        assert f"{money(pack['price'])} ₸, использовать в течение {pack['days']} дней" in ru
        assert f"{money(pack['price'])} ₸, төлем расталған күннен бастап {pack['days']} күн" in kk
    assert f"<b>Базалық</b> — бір вакансия үшін {money(prices['post'])} ₸" in kk
    # Возврат при отказе на проверке, исполнитель и контакты; пустые реквизиты не показываются
    assert "возвращает оплату полностью" in ru and "төлемді толық қайтарады" in kk
    assert "ТОО «Vacante» (далее — Исполнитель)" in ru and "«Vacante» ЖШС (бұдан әрі — Орындаушы)" in kk
    assert 'href="mailto:vacante.kz@gmail.com"' in ru and 'href="https://t.me/vacantekz_bot"' in ru
    # Реквизиты из config/company.yaml: БИН, банк и адрес на обоих языках
    assert "<dt>БИН</dt><dd>221140001702</dd>" in ru and "<dt>БСН</dt><dd>221140001702</dd>" in kk
    assert "<dt>ИИК</dt><dd>KZ35601A871011548041</dd>" in ru and "<dt>БСК</dt><dd>HSBKKZKX</dd>" in kk
    assert "Народный Банк Казахстана" in ru and "Қазақстан Халық Банкі" in kk
    assert "район Есиль" in ru and "Есіл ауданы" in kk and "<dt>Басшы</dt>" in kk
    assert 'href="/privacy/"' in ru and 'href="/kk/privacy/"' in kk
    # Ссылка из подвала каждой страницы и со страницы «Работодателям»
    assert 'href="/oferta/"' in (out / "index.html").read_text("utf-8")
    assert 'href="/kk/oferta/"' in (out / "kk" / "index.html").read_text("utf-8")
    assert "условия <a href=\"/oferta/\">публичной оферты</a>" in (out / "rabotodatelyam" / "index.html").read_text("utf-8")
    assert '<a href="/kk/oferta/">жария оферта</a>' in (out / "kk" / "rabotodatelyam" / "index.html").read_text("utf-8")
    # Обе версии в sitemap
    sitemap = (out / "sitemap.xml").read_text("utf-8")
    assert "https://vacante.kz/oferta/" in sitemap and "https://vacante.kz/kk/oferta/" in sitemap


def test_company_details_fill_requisites_and_skip_empty(tmp_path):
    path = tmp_path / "company.yaml"
    path.write_text('name: ТОО «Vacante»\nbin: "123456789012"\naddress: ""\nemail: a@b.kz\n', "utf-8")
    details = site.company_details(path)
    assert details["bin"] == "123456789012" and details["email"] == "a@b.kz" and "address" not in details
    assert details["name_kk"] == "«Vacante» ЖШС"  # по умолчанию
    assert site.company_details(tmp_path / "missing.yaml")["name"] == "ТОО «Vacante»"


def test_employers_page_linked_from_header_and_feed_has_channels(tmp_path):
    raw = RawPost("telegram", "chan", 11, "https://t.me/chan/11", "Требуется повар, 300 000 тг",
                  datetime(2026, 10, 27, tzinfo=timezone.utc), "astana")
    save_vacancies(tmp_path / "data", [parse_post(raw)])
    out = tmp_path / "public"
    build(tmp_path / "data", out, "https://vacante.kz", now=datetime(2026, 10, 27, 12, tzinfo=timezone.utc))
    ru = (out / "rabotodatelyam" / "index.html").read_text("utf-8")
    kk = (out / "kk" / "rabotodatelyam" / "index.html").read_text("utf-8")
    assert "<h1>Найдите сотрудников через vacante.kz</h1>" in ru and "https://t.me/vacantekz_bot?start=post" in ru
    assert 'href="https://t.me/vacanteastana">Астана</a>' in ru
    assert "<h1>Қызметкерлерді vacante.kz арқылы табыңыз</h1>" in kk
    # Цены тарифов берутся из bot/wrangler.toml
    prices = site.employer_prices()
    assert prices and f"{site.money(prices['pro'])} ₸" in ru and f"{site.money(prices['post'])} ₸" in ru
    assert "Пакеты Про:" in ru and "Про пакеттері:" in kk
    # Шаги карточками со значками, тарифы таблицей: что входит в Базовый и что добавляет Про
    assert ru.count('<span class="step-icon">') == 4 and kk.count('<span class="step-icon">') == 4
    assert '<table class="compare">' in ru and '<table class="compare">' in kk
    assert '<th scope="row">Первой в списке города с пометкой «Срочно»</th><td class="no">' in ru
    assert '<th scope="row">Отклики сразу в Telegram</th><td><svg' in ru and "🔥" not in ru
    # В шапке яркая кнопка соискателя (подписка в боте), «Работодателям» — ссылкой на тарифы; в подвале форма и тарифы
    home = (out / "index.html").read_text("utf-8")
    assert '<a class="for-employers" href="/rabotodatelyam/">Работодателям</a>' in home
    assert 'id="seeker-cta" href="https://t.me/vacantekz_bot?start=podborka"' in home and "Подборка в Telegram" in home
    assert 'data-mine="/app/?tab=applications"' in home and "Мои отклики" in home
    assert 'from=site_header' not in home and 'href="/app/?tab=post&amp;from=site_footer"' in home
    city = (out / "astana" / "index.html").read_text("utf-8")
    assert '?start=podborka_astana"' in city and 'data-mine="/app/?tab=applications&amp;city=astana"' in city
    kk_city = (out / "kk" / "astana" / "index.html").read_text("utf-8")
    assert '<a class="for-employers" href="/kk/rabotodatelyam/">Жұмыс берушілерге</a>' in kk_city
    assert "Telegram-да іріктеме" in kk_city and "city=astana&amp;lang=kk" in kk_city
    assert 'href="/rabotodatelyam/">Тарифы и как это работает' in home
    assert 'href="/kk/rabotodatelyam/">' in (out / "kk" / "index.html").read_text("utf-8")
    assert 'href="/app/?tab=post&amp;from=land"' in ru
    # Бот по feed.json пишет работодателю, в каком канале выйдет вакансия
    feed = json.loads((out / "feed.json").read_text("utf-8"))
    assert feed["channels"]["astana"] == "@vacanteastana" and feed["channels"]["almaty"] == "@vacantealmaty"


def test_employers_page_shows_live_numbers_and_find_your_vacancy(tmp_path):
    raw = RawPost("telegram", "chan", 12, "https://t.me/chan/12", "Требуется повар, 300 000 тг",
                  datetime(2026, 12, 14, tzinfo=timezone.utc), "almaty")
    data = tmp_path / "data"
    save_vacancies(data, [parse_post(raw)])
    out = tmp_path / "public"
    now = datetime(2026, 12, 14, 12, tzinfo=timezone.utc)
    # Цифр сервера нет: блока нет, а поиск своей вакансии есть
    build(data, out, "https://vacante.kz", now=now)
    ru = (out / "rabotodatelyam" / "index.html").read_text("utf-8")
    assert "vacante.kz в цифрах" not in ru
    assert '<form class="find" data-home="">' in ru and '<option value="almaty">Алматы</option>' in ru
    # Свежие цифры с сервера (crm_sync) и подписчики из bot.json
    (data / "numbers.json").write_text(json.dumps({"clicks": 1678, "direct": 826, "reached": 373, "profiles": 291,
                                                   "updated_at": "2026-12-14T11:00:00+00:00"}), "utf-8")
    (data / "bot.json").write_text(json.dumps({"subscribers": [{"city": "almaty", "total": 900, "active": 800},
                                                               {"city": "astana", "total": 300, "active": 250}]}), "utf-8")
    build(data, out, "https://vacante.kz", now=now)
    ru = (out / "rabotodatelyam" / "index.html").read_text("utf-8")
    assert "vacante.kz в цифрах" in ru
    assert f"<b>{site.money(1678)}</b> переходов соискателей к работодателям за неделю" in ru
    assert f"<b>826</b> из них напрямую, звонком или сообщением: их получили 373 вакансии" in ru
    assert f"<b>{site.money(1050)}</b> подписчиков получают подборки" in ru
    assert "<b>1</b> вакансия на сайте сейчас" in ru
    assert "vacante.kz сандармен" in (out / "kk" / "rabotodatelyam" / "index.html").read_text("utf-8")
    # Цифры старше двух суток не показываем
    (data / "numbers.json").write_text(json.dumps({"clicks": 1678, "direct": 826, "reached": 373, "profiles": 291,
                                                   "updated_at": "2026-12-11T11:00:00+00:00"}), "utf-8")
    build(data, out, "https://vacante.kz", now=now)
    assert "vacante.kz в цифрах" not in (out / "rabotodatelyam" / "index.html").read_text("utf-8")
    # На странице вакансии из канала — «Это ваша вакансия? Поднять в топ» через менеджера с готовым текстом
    page = (out / "v" / "chan-12" / "index.html").read_text("utf-8")
    assert '<p class="own">Это ваша вакансия? <a href="https://t.me/manager_vacante?text=' in page
    assert "https%3A//vacante.kz/v/chan-12/" in page or "https%3A%2F%2Fvacante.kz%2Fv%2Fchan-12%2F" in page


def test_hh_page_offers_similar_vacancies_with_a_number_in_the_post(tmp_path):
    from dataclasses import replace

    from vacante.sources import hh
    job = hh.to_vacancy({"id": "7", "name": "Повар", "area": {"name": "Алматы"},
                         "published_at": "2026-10-27T10:00:00+0500", "alternate_url": "https://hh.kz/vacancy/7",
                         "employer": {"name": "Кафе"}})

    def post(n, contact):
        raw = RawPost("telegram", "chan", n, f"https://t.me/chan/{n}", f"Требуется повар {n}, 300 000 тг",
                      datetime(2026, 10, 27, n % 24, tzinfo=timezone.utc), "almaty")
        return replace(parse_post(raw), contact=contact)
    posts = [post(1, ["whatsapp"]), post(2, ["phone"]), post(3, ["telegram"]), post(4, [])]
    assert all(p.category == job.category for p in posts)
    save_vacancies(tmp_path / "data", [job, *posts])
    build(tmp_path / "data", tmp_path / "public", now=datetime(2026, 10, 27, 12, tzinfo=timezone.utc))
    page = (tmp_path / "public" / "v" / "hh-7" / "index.html").read_text("utf-8")
    block = page[page.index('<div class="direct-alts">'):page.index("</div>", page.index('<div class="direct-alts">'))]
    assert "Нет аккаунта hh.kz?" in block
    assert "/v/chan-1/" in block and "/v/chan-2/" in block
    assert "/v/chan-3/" not in block and "/v/chan-4/" not in block  # только с номером в посте
    assert "hh.kz аккаунтыңыз жоқ па?" in (tmp_path / "public" / "kk" / "v" / "hh-7" / "index.html").read_text("utf-8")
    # У постов из каналов блока нет: там свои кнопки WhatsApp и звонка
    assert 'class="direct-alts"' not in (tmp_path / "public" / "v" / "chan-1" / "index.html").read_text("utf-8")


def test_lists_rank_direct_contacts_and_responsive_employers_higher_and_hh_lower(tmp_path):
    from dataclasses import replace

    from vacante.sources import hh
    now = datetime(2026, 12, 23, 12, tzinfo=timezone.utc)

    def post(n, contact, hours_ago):
        raw = RawPost("telegram", "chan", n, f"https://t.me/chan/{n}", f"Требуется повар {n}, 300 000 тг",
                      datetime(2026, 12, 23, 12, tzinfo=timezone.utc), "almaty")
        at = (now - timedelta(hours=hours_ago)).isoformat()
        return replace(parse_post(raw), contact=contact, posted_at=at)
    job = hh.to_vacancy({"id": "7", "name": "Повар", "area": {"name": "Алматы"},
                         "published_at": "2026-12-23T16:00:00+0500", "alternate_url": "https://hh.kz/vacancy/7"})
    items = [
        job,                                  # hh.kz сегодня, час назад: как будто двое суток назад
        post(1, ["whatsapp"], 30),            # WhatsApp, вчера
        post(2, [], 10),                      # только пост, 10 часов назад: как будто 34 часа
        post(3, ["phone"], 60),               # телефон, 2,5 дня назад
        post(4, [], 55),                      # только пост, но работодатель отвечает: −сутки и +сутки, 55 часов
    ]
    responsive = {"chan-4"}
    ranked = [v.id for v in sorted(items, key=lambda v: site.rank_key(v, now, responsive))]
    assert ranked == ["chan-1", "chan-2", "hh-7", "chan-4", "chan-3"]
    # Список отвечающих с сервера: свежий берём, старше трёх суток — нет
    (tmp_path / "responsive.json").write_text(json.dumps({"vacancies": ["chan-4"], "employers": 1,
                                                          "updated_at": "2026-12-23T11:00:00+00:00"}), "utf-8")
    assert site.responsive_ids(tmp_path, now) == {"chan-4"}
    assert site.responsive_ids(tmp_path, now + timedelta(days=4)) == set()
    assert site.responsive_ids(tmp_path / "нет", now) == set()


def test_after_contact_offers_the_same_message_to_similar_vacancies_with_whatsapp(tmp_path):
    from dataclasses import replace

    def post(n, contact, top=False):
        raw = RawPost("telegram", "chan", n, f"https://t.me/chan/{n}", f"Требуется повар {n}, 300 000 тг",
                      datetime(2026, 10, 27, n % 24, tzinfo=timezone.utc), "almaty")
        return replace(parse_post(raw), contact=contact)
    posts = [post(1, ["whatsapp", "phone"]), post(2, ["whatsapp"]), post(3, ["phone"]), post(4, ["whatsapp"]),
             post(5, ["whatsapp"]), post(6, ["whatsapp"])]
    save_vacancies(tmp_path / "data", posts)
    build(tmp_path / "data", tmp_path / "public", now=datetime(2026, 10, 27, 12, tzinfo=timezone.utc))
    page = (tmp_path / "public" / "v" / "chan-1" / "index.html").read_text("utf-8")
    box = page[page.index('<div class="after-contact"'):page.index('data-offer="close"')]
    block = box[box.index('<div class="more-alts">'):box.index("</div>", box.index('<div class="more-alts">'))]
    assert "Отправить такое же сообщение в похожие вакансии?" in block
    # Три похожие с WhatsApp в посте, каждая ссылкой /go/…/wa с меткой more; без самой вакансии и без поста только с номером
    links = re.findall(r'href="([^"]+)"', block)
    assert len(links) == 3 and all("/go/chan-" in u and "/wa?s=more" in u for u in links)
    assert not any("/go/chan-1/" in u or "/go/chan-3/" in u for u in links)
    assert "Дәл осындай хабарламаны ұқсас вакансияларға да жіберейік пе?" in (
        tmp_path / "public" / "kk" / "v" / "chan-1" / "index.html").read_text("utf-8")


def test_vacancy_page_offers_telegram_subscription_before_contact(tmp_path):
    raw = RawPost("telegram", "chan", 31, "https://t.me/chan/31", "Требуется повар, 300 000 тг",
                  datetime(2026, 10, 27, tzinfo=timezone.utc), "almaty")
    save_vacancies(tmp_path / "data", [parse_post(raw)])
    build(tmp_path / "data", tmp_path / "public", now=datetime(2026, 10, 27, 12, tzinfo=timezone.utc))
    page = (tmp_path / "public" / "v" / "chan-31" / "index.html").read_text("utf-8")
    box = page[page.index('<div class="sub-page" id="sub-page">'):page.index("</div>", page.index('id="sub-page"'))]
    assert "Новые вакансии в Алматы каждый день в Telegram: бот пришлёт их сам, бесплатно." in box
    assert 'href="https://t.me/vacantekz_bot?start=podborka_almaty" data-offer="page"' in box
    # Видна сразу, до плашки после контакта, и не скрыта
    assert page.index('id="sub-page"') < page.index('id="after-contact"') and "hidden" not in box.split(">")[0]
    kk = (tmp_path / "public" / "kk" / "v" / "chan-31" / "index.html").read_text("utf-8")
    assert "Алматыдағы жаңа вакансиялар күн сайын Telegram-да: бот өзі жібереді, тегін." in kk


def test_vacancy_page_has_whatsapp_and_call_buttons_when_post_has_contacts(tmp_path):
    raw = RawPost("telegram", "chan", 31, "https://t.me/chan/31", "Требуется повар, 300 000 тг",
                  datetime(2026, 10, 27, tzinfo=timezone.utc), "almaty")
    from dataclasses import replace
    save_vacancies(tmp_path / "data", [replace(parse_post(raw), contact=["whatsapp", "phone"])])
    build(tmp_path / "data", tmp_path / "public", "https://vacante.kz", now=datetime(2026, 10, 27, 12, tzinfo=timezone.utc))
    page = (tmp_path / "public" / "v" / "chan-31" / "index.html").read_text("utf-8")
    # Кнопки сразу ведут к работодателю через сервер, где хранится номер; на самой странице номера нет
    assert '<a class="apply" href="https://api.vacante.kz/go/chan-31/wa?s=web&amp;t=%D0%9F%D0%BE%D0%B2%D0%B0%D1%80" rel="nofollow"><svg class="i"' in page
    assert "</svg> Написать в WhatsApp</a>" in page and "💬" not in page  # значок вместо эмодзи
    assert '<a class="apply" href="https://api.vacante.kz/go/chan-31/call?s=web&amp;t=%D0%9F%D0%BE%D0%B2%D0%B0%D1%80" rel="nofollow"><svg' in page
    assert "</svg> Позвонить</a>" in page
    # Под кнопками отклика строка о безопасности со ссылкой, куда написать, если просят деньги
    assert '<p class="safety"><svg class="i"' in page and "Не платите за трудоустройство, обучение или форму" in page
    assert page.index('<p class="safety">') < page.index("<h2>Описание</h2>")
    assert "Откликнуться в приложении" not in page  # есть способы связи: общая кнопка не нужна
    assert "wa.me" not in page and "tel:" not in page
    # Профиль можно сделать и придя с сайта: кнопка ведёт в приложение на эту вакансию
    assert ('<a class="apply second" href="https://t.me/vacantekz_bot?startapp=swebpf_a_almaty_chan-31" data-kind="pf" '
            'data-id="chan-31" rel="nofollow"><svg class="i"') in page and "</svg> Откликнуться с профилем</a>" in page
    assert "С профилем отвечают охотнее" in page
    kk = (tmp_path / "public" / "kk" / "v" / "chan-31" / "index.html").read_text("utf-8")
    assert "WhatsApp-қа жазу" in kk and "Қоңырау шалу" in kk


def test_long_lists_load_rest_from_city_cards_and_profession_pages(tmp_path, monkeypatch):
    import json
    monkeypatch.setattr(site, "PAGE_SIZE", 2)
    posts = [RawPost("telegram", "chan", i, f"https://t.me/chan/{i}", f"Требуется официант в кафе Ромашка, 250 000 тг, №{i}",
                     datetime(2026, 10, 27, i, tzinfo=timezone.utc), "almaty") for i in range(1, 5)]
    save_vacancies(tmp_path / "data", [parse_post(p) for p in posts])
    out = tmp_path / "public"
    build(tmp_path / "data", out, "https://vacante.kz", now=datetime(2026, 10, 27, 12, tzinfo=timezone.utc))
    city = (out / "almaty" / "index.html").read_text("utf-8")
    assert city.count('<a class="card') == 2 and 'data-src="/almaty/cards.json"' in city and 'id="more"' in city
    rows = json.loads((out / "almaty" / "cards.json").read_text("utf-8"))
    assert len(rows) == 4 and "data-search" not in rows[0][1]
    # Профессия берёт карточки из файла города по своим id
    prof = (out / "almaty" / "oficiant" / "index.html").read_text("utf-8")
    assert "Официант: вакансии в Алматы" in prof and 'data-src="/almaty/cards.json"' in prof and "data-ids=" in prof
    assert not (out / "almaty" / "oficiant" / "cards.json").exists()
    assert "Даяшы: Алматыдағы жұмыс" in (out / "kk" / "almaty" / "oficiant" / "index.html").read_text("utf-8")
    # Профессия на 4 вакансии закрыта от Google (site.GOOGLE_LIST_MIN), но в полной карте для IndexNow есть
    assert "<loc>https://vacante.kz/almaty/oficiant/</loc>" in (out / "sitemap-all.xml").read_text("utf-8")
    assert "<loc>https://vacante.kz/almaty/oficiant/</loc>" not in (out / "sitemap.xml").read_text("utf-8")
    page = (out / "v" / "chan-1" / "index.html").read_text("utf-8")
    assert '"BreadcrumbList"' in page and 'href="/almaty/oficiant/"' in page and 'class="similar"' in page
    assert '<meta property="og:title"' in page
    assert (out / f"{site.INDEXNOW_KEY}.txt").read_text() == site.INDEXNOW_KEY


def test_job_posting_escapes_text_and_adds_address():
    from vacante.models import Vacancy
    v = Vacancy(id="c-1", title="Повар", category="horeca", city="astana", salary_min=None, salary_max=None,
                salary_period=None, schedule="5/2", perks=[], employer="Кафе", text="Повар <нужен>\nсрочно",
                source="telegram", source_url="https://t.me/c/1", posted_at="2026-11-01T10:00:00+00:00",
                fingerprint="x", address="ул. Сыганак, 2")
    import json
    data = json.loads(site.job_posting_ld(v, "https://vacante.kz"))
    assert data["description"] == "Повар &lt;нужен&gt;<br>срочно"
    assert data["jobLocation"]["address"]["streetAddress"] == "ул. Сыганак, 2" and data["workHours"] == "5/2"


def test_search_ping_sends_only_new_urls_and_own_vacancies_first_to_google(monkeypatch):
    from vacante import searchping
    old = "<url><loc>https://vacante.kz/</loc></url><url><loc>https://vacante.kz/v/a-1/</loc></url>"
    new = old + "".join(f"<url><loc>https://vacante.kz/{p}/</loc></url>"
                        for p in ["v/hh-5", "v/a-2", "kk/v/a-2", "v/olx-7"])
    urls = searchping.new_urls(old, new)
    assert urls == ["https://vacante.kz/v/hh-5/", "https://vacante.kz/v/a-2/", "https://vacante.kz/kk/v/a-2/",
                    "https://vacante.kz/v/olx-7/"]
    # Только свои вакансии: hh закрыты от Google (site.GOOGLE_HH), OLX и казахские копии не отправляем
    assert searchping.google_order(urls) == ["https://vacante.kz/v/a-2/"]
    monkeypatch.setattr(searchping, "GOOGLE_HH", True)
    assert searchping.google_order(urls) == ["https://vacante.kz/v/a-2/", "https://vacante.kz/v/hh-5/"]


def test_index_check_samples_every_kind_of_page_and_gives_spare_quota_to_vacancies():
    from datetime import date

    from vacante import searchping
    assert searchping.page_group("https://vacante.kz/kk/v/hh-5/") == "вакансия hh (kk)"
    assert searchping.page_group("https://vacante.kz/v/rabota4almaty-7/") == "вакансия из каналов и от работодателей"
    assert searchping.page_group("https://vacante.kz/almaty/") == "город или раздел"
    assert searchping.page_group("https://vacante.kz/kk/almaty/povar/") == "сфера, профессия или смены в городе (kk)"
    assert searchping.page_group("https://vacante.kz/") == "главная"
    xml = ('<url><loc>https://vacante.kz/</loc><lastmod>2026-11-27</lastmod>\n</url>'
           + "".join(f'<url><loc>https://vacante.kz/v/hh-{i}/</loc><lastmod>2026-11-{10 + i:02}</lastmod></url>'
                     for i in range(1, 18)))
    pages = searchping.sitemap_pages(xml)
    assert len(pages) == 18 and pages[0] == ("https://vacante.kz/", "2026-11-27")
    sample = searchping.inspect_sample(pages, 10, date(2026, 11, 27), "день")
    # Главная одна, остальные девять мест достались вакансиям; свежими считаются страницы моложе трёх дней
    assert [g for g, _, _ in sample].count("главная") == 1 and len(sample) == 10
    assert all(fresh == (url.endswith(("hh-15/", "hh-16/", "hh-17/")) or group == "главная") for group, url, fresh in sample)
    assert sample == searchping.inspect_sample(pages, 10, date(2026, 11, 27), "день")


def test_index_check_survives_a_page_google_did_not_answer_for():
    import httpx

    from vacante import searchping

    def answer(request: httpx.Request) -> httpx.Response:
        url = json.loads(request.content)["inspectionUrl"]
        if url.endswith("/slow/"):
            raise httpx.ReadTimeout("нет ответа", request=request)
        if url.endswith("/quota/"):
            return httpx.Response(429, text="Quota exceeded")
        return httpx.Response(200, json={"inspectionResult": {"indexStatusResult": {"verdict": "PASS"}}})

    with httpx.Client(transport=httpx.MockTransport(answer)) as client:
        ask = lambda path: searchping._inspect_one(client, {}, "https://vacante.kz/", f"https://vacante.kz{path}")  # noqa: E731
        assert ask("/v/a-1/") == (200, {"indexStatusResult": {"verdict": "PASS"}})
        # Сбой сети и отказ по квоте возвращаются кодом, а не исключением: отчёт считается по остальным страницам
        assert ask("/slow/") == (0, "ReadTimeout")
        assert ask("/quota/") == (429, "Quota exceeded")


def test_footer_has_google_preferred_source_button(tmp_path):
    raw = RawPost("telegram", "chan", 11, "https://t.me/chan/11", "Требуется повар, 300 000 тг",
                  datetime(2026, 10, 27, tzinfo=timezone.utc), "astana")
    save_vacancies(tmp_path / "data", [parse_post(raw)])
    build(tmp_path / "data", tmp_path / "public", now=datetime(2026, 10, 27, tzinfo=timezone.utc))
    link = 'href="https://www.google.com/preferences/source?q=vacante.kz"'
    assert link in (tmp_path / "public" / "index.html").read_text("utf-8")
    assert "таңдаулы дереккөздерге" in (tmp_path / "public" / "kk" / "v" / "chan-11" / "index.html").read_text("utf-8")


def test_reply_buttons_are_marked_for_click_counters(tmp_path):
    import re
    from dataclasses import replace

    from tests.test_olx import offer
    from vacante import direct
    from vacante.sources import hh, olx

    def chan(post_id: int, contact: list[str]):
        raw = RawPost("telegram", "chan", post_id, f"https://t.me/chan/{post_id}", "Требуется повар, 300 000 тг",
                      datetime(2026, 11, 6, tzinfo=timezone.utc), "almaty")
        return replace(parse_post(raw), contact=contact)

    job = {"id": 8, "kind": "vacancy", "city": "almaty", "title": "официант", "company": "Кафе «Зерно»",
           "salary": "12 000 ₸ за смену", "schedule": "2/2", "address": "Абая, 10", "details": "",
           "approved_at": "2026-11-06 07:00:00"}
    shift = {**job, "id": 9, "kind": "shift", "shift_date": "2026-11-07", "shift_start": "10:00", "shift_end": "22:00",
             "need": 3}
    from_hh = hh.to_vacancy({"id": "5", "name": "Менеджер по продажам", "area": {"name": "Алматы"},
                             "published_at": "2026-11-06T10:00:00+0500", "alternate_url": "https://hh.kz/vacancy/5",
                             "employer": {"name": "ZERFARM"}})
    save_vacancies(tmp_path / "data", [chan(41, ["whatsapp", "phone"]), chan(42, []), from_hh,
                                       olx.to_vacancy(offer(101, created="2026-11-06T10:00:00+05:00")),
                                       direct.to_vacancy(job), direct.to_vacancy(shift)])
    out = tmp_path / "public"
    build(tmp_path / "data", out, "https://vacante.kz", now=datetime(2026, 11, 6, 12, tzinfo=timezone.utc))

    def marks(vacancy_id: str, lang: str = "") -> list[tuple[str, str]]:
        """Отмеченные ссылки карточки по порядку: (вид нажатия, адрес). У каждой id этой вакансии."""
        page = (out / lang / "v" / vacancy_id / "index.html").read_text("utf-8")
        found = re.findall(r'<a [^>]*href="([^"]+)" data-kind="([^"]+)" data-id="([^"]+)"', page)
        assert {i for _, _, i in found} == {vacancy_id} and page.count("data-kind=") == len(found)
        return [(kind, url) for url, kind, _ in found]

    app = "https://vacante.kz/app/?tgWebAppStartParam="
    # Смена и вакансия от работодателя: одна кнопка в бот, ссылки «Источник» нет. Адрес «в 2ГИС» тоже отмечен (map):
    # сервер считает, сколько людей уходит смотреть заведение на карте (с 07.12, так же «Instagram» — ig)
    gis = ("map", "https://2gis.kz/almaty/search/%D0%90%D0%B1%D0%B0%D1%8F%2C%2010")
    assert marks("bot-9") == [gis, ("take", "https://t.me/vacantekz_bot?start=take_9")]
    assert marks("bot-8") == [gis, ("bot", "https://t.me/vacantekz_bot?start=apply_8")]
    # Пост из канала с контактами: прямые кнопки без отметки (их нажатия сервер считает на переходе /go/),
    # дальше отклик с профилем, оригинал и ссылка «Источник»
    # (отклик с профилем: профиль заводится в Telegram, ссылка туда)
    assert marks("chan-41") == [("pf", "https://t.me/vacantekz_bot?startapp=swebpf_a_almaty_chan-41"), ("orig", "https://t.me/chan/41"),
                                ("orig", "https://t.me/chan/41")]
    direct_buttons = re.findall(r'<a class="apply" href="https://api\.vacante\.kz/go/chan-41/(\w+)\?[^"]*" rel="nofollow">',
                                (out / "v" / "chan-41" / "index.html").read_text("utf-8"))
    assert direct_buttons == ["wa", "call"]
    # Пост из канала без контактов: кнопка в приложение, оригинал и ссылка «Источник»
    assert marks("chan-42") == [("app", app + "sweb_a_almaty_chan-42"), ("orig", "https://t.me/chan/42"),
                                ("orig", "https://t.me/chan/42")]
    # hh.kz и OLX: откликнуться можно только там, главная кнопка туда; приложение вторым — следить за откликом
    assert marks("hh-5") == [("hh", "https://hh.kz/vacancy/5"), ("app", app + "sweb_a_almaty_hh-5"),
                             ("hh", "https://hh.kz/vacancy/5")]
    olx_url = "https://www.olx.kz/d/obyavlenie/oficiant-ID101.html"
    assert marks("olx-101") == [("olx", olx_url), ("app", app + "sweb_a_almaty_olx-101"), ("olx", olx_url)]
    # Казахская версия отмечена так же
    assert marks("hh-5", "kk") == marks("hh-5") and marks("bot-9", "kk") == marks("bot-9")
    # В списках кнопок отклика нет: карточка ведёт на страницу вакансии
    assert "data-kind=" not in (out / "almaty" / "index.html").read_text("utf-8")


def test_counter_script_on_every_page_except_admin(tmp_path):
    raw = RawPost("telegram", "chan", 12, "https://t.me/chan/12", "Требуется повар, 300 000 тг",
                  datetime(2026, 10, 27, tzinfo=timezone.utc), "astana")
    save_vacancies(tmp_path / "data", [parse_post(raw)])
    out = tmp_path / "public"
    build(tmp_path / "data", out, "https://vacante.kz", now=datetime(2026, 10, 27, 12, tzinfo=timezone.utc))
    # Скрипту нужны адрес сервера со счётчиками нажатий и номер счётчика Метрики
    tag = ('<script defer src="/static/via.js" data-api="https://api.vacante.kz" '
           f'data-metrika="{site.SITE_TAGS["metrika_id"]}"></script>')
    for name in ("index.html", "astana/index.html", "astana/horeca/index.html", "v/chan-12/index.html", "kk/index.html",
                 "kk/v/chan-12/index.html", "privacy/index.html", "rabotodatelyam/index.html", "404.html"):
        assert (out / name).read_text("utf-8").count(tag) == 1, name
    assert (out / "static" / "via.js").read_bytes() == (site.HERE / "static" / "via.js").read_bytes()
    # Админка — страница владельца: посетителей на ней нет, счётчики не нужны
    assert "via.js" not in (out / "admin" / "index.html").read_text("utf-8")


def test_list_filters_keep_foreign_parameters_in_address(tmp_path):
    raw = RawPost("telegram", "chan", 13, "https://t.me/chan/13", "Требуется повар, 300 000 тг",
                  datetime(2026, 10, 27, tzinfo=timezone.utc), "astana")
    save_vacancies(tmp_path / "data", [parse_post(raw)])
    build(tmp_path / "data", tmp_path / "public", now=datetime(2026, 10, 27, tzinfo=timezone.utc))
    home = (tmp_path / "public" / "index.html").read_text("utf-8")
    save = home[home.index("function save() {"):home.index("function render(")]
    # Фильтры пишут в адрес только свои параметры. Раньше адрес собирался с нуля, и метки utm_source с yclid
    # пропадали из него раньше, чем запускалась Метрика: визит из ChatGPT записывался без источника
    assert "const p = new URLSearchParams(location.search);" in save and "new URLSearchParams()" not in save
    assert "for (const own of ['q', 'sort', 'fresh', 'cat', 'pay', 'perks']) p.delete(own);" in save
    assert "history.replaceState(null, '', (qs ? `?${qs}` : location.pathname) + location.hash);" in save
    # Этот код стоит на странице раньше Метрики: она читает адрес уже после него
    assert home.index("function save() {") < home.index("mc.yandex.ru/metrika/tag.js")


def test_utm_marks_only_in_links_that_go_to_telegram(tmp_path):
    raw = RawPost("telegram", "chan", 14, "https://t.me/chan/14", "Требуется повар, 300 000 тг",
                  datetime(2026, 10, 27, tzinfo=timezone.utc), "astana")
    save_vacancies(tmp_path / "data", [parse_post(raw)])
    out = tmp_path / "public"
    build(tmp_path / "data", out, "https://vacante.kz", now=datetime(2026, 10, 27, 12, tzinfo=timezone.utc))
    # Примеры вакансий бот показывает сразу после подписки: ссылка на сайт помечена как «examples»
    feed = json.loads((out / "feed.json").read_text("utf-8"))
    assert feed["vacancies"][0]["html"].startswith(
        '<b><a href="https://vacante.kz/v/chan-14/?utm_source=telegram&amp;utm_medium=bot&amp;utm_campaign=examples'
        '&amp;utm_content=astana">Повар</a></b>')
    # На страницах сайта, в sitemap и в лентах приложения адреса остаются без меток
    texts = [f for f in out.rglob("*") if f.suffix in (".html", ".xml", ".json", ".txt") and f.name != "feed.json"]
    assert texts and not [f for f in texts if "utm_medium" in f.read_text("utf-8")]
    assert json.loads((out / "app" / "data" / "astana.json").read_text("utf-8"))["vacancies"][0]["url"] == (
        "https://vacante.kz/v/chan-14/")


def test_similar_links_reach_every_vacancy_of_the_sphere():
    from collections import Counter

    from vacante.site.build import similar_of
    items = list(range(100))
    assert similar_of(items, 0) == [1, 2, 3, 4, 33, 66]  # у самой новой соседи только старше
    assert similar_of(items, 50) == [48, 49, 51, 52, 83, 16]
    assert similar_of(list(range(5)), 2) == [0, 1, 3, 4]  # короткий список: все остальные
    links = Counter(j for i in items for j in similar_of(items, i))
    # Раньше все ссылались на шесть новейших; теперь на каждую вакансию ведут ссылки хотя бы с четырёх других
    assert all(j != i for i in items for j in similar_of(items, i))
    assert len(links) == 100 and min(links.values()) >= 4 and max(links.values()) <= 8


def test_ld_json_cannot_break_out_of_script_tag():
    import json
    from vacante.site.build import ld_json
    data = {"name": "Кафе <!--<script> & </script><b>"}
    text = ld_json(data)
    assert "<" not in text and ">" not in text and "&" not in text
    assert json.loads(text) == data


def test_map_view_on_lists_with_points_and_link_from_vacancy_page(tmp_path, monkeypatch):
    monkeypatch.setattr(site, "PAGE_SIZE", 2)
    posts = [RawPost("telegram", "chan", i, f"https://t.me/chan/{i}", f"Требуется официант в кафе Ромашка, 250 000 тг, №{i}",
                     datetime(2026, 10, 27, i, tzinfo=timezone.utc), "almaty") for i in range(1, 5)]
    items = [parse_post(p) for p in posts]
    # Две вакансии в одном доме, третья в 300 м, четвёртая без адреса
    for v, (lat, lon) in zip(items, [(43.2380, 76.9450), (43.2380, 76.9450), (43.2407, 76.9450)]):
        v.lat, v.lon, v.geo = lat, lon, "osm"
    items[2].approx = True
    save_vacancies(tmp_path / "data", items)
    out = tmp_path / "public"
    build(tmp_path / "data", out, "https://vacante.kz", now=datetime(2026, 10, 27, 12, tzinfo=timezone.utc))
    city = (out / "almaty" / "index.html").read_text("utf-8")
    # Кнопки «Списком / На карте» и карта: библиотека и скрипт карты не в странице, а грузятся по нажатию
    assert 'id="as-map"' in city and 'id="map-chip"' in city and 'id="map-view"' in city
    assert f'data-tiles="{site.MAP_TILES}"' in city and 'data-js="/static/leaflet.js"' in city
    assert '<script src="/static/leaflet.js"' not in city and "leaflet.css" not in city.split('id="map-view"')[0]
    assert (out / "static" / "leaflet.js").exists() and (out / "static" / "map.js").exists()
    # Точки в карточках страницы (на ней две новые: №4 без адреса и №3 с примерной точкой) и в строках cards.json
    assert 'data-lat="43.2407" data-lon="76.945" data-approx="1"' in city
    rows = {r[0]: r for r in json.loads((out / "almaty" / "cards.json").read_text("utf-8"))}
    assert rows["chan-1"][7:] == [43.238, 76.945] and rows["chan-3"][7:] == [43.2407, 76.945, 1] and len(rows["chan-4"]) == 7
    kk = (out / "kk" / "almaty" / "index.html").read_text("utf-8")
    texts = json.loads(kk.split('id="map-texts">', 1)[1].split("</script>", 1)[0])
    assert "Картада" in kk and texts["near"] == "Маған жақын" and texts["inArea"] == "Картаның осы бөлігінде: {n}"
    # Страница вакансии: ссылка на карту города с ней и сколько вакансий рядом (примерная точка не считается)
    page = (out / "v" / "chan-1" / "index.html").read_text("utf-8")
    assert 'href="/almaty/#map=chan-1"' in page and "Рядом, в пределах 1 км, ещё 1 вакансия." in page
    assert 'href="/almaty/#map=chan-4"' not in (out / "v" / "chan-4" / "index.html").read_text("utf-8")


def test_city_map_shows_other_cities_and_links_to_the_whole_country(tmp_path):
    # Карта Алматы — только вакансии Алматы: остальные города на ней метками со ссылкой на их карту,
    # под картой ссылка на карту всей страны (раньше казалось, что в других городах вакансий на карте нет)
    posts = [RawPost("telegram", "chan", i, f"https://t.me/chan/{i}", f"Требуется официант, 250 000 тг, №{i}",
                     datetime(2026, 10, 27, i, tzinfo=timezone.utc), city) for i, city in
             enumerate(["almaty", "almaty", "astana", "shymkent"], 1)]
    items = [parse_post(p) for p in posts]
    for v, (lat, lon) in zip(items, [(43.2380, 76.9450), (43.2400, 76.9400), (51.1280, 71.4304), (42.3155, 69.5869)]):
        v.lat, v.lon, v.geo = lat, lon, "osm"
    save_vacancies(tmp_path / "data", items)
    out = tmp_path / "public"
    build(tmp_path / "data", out, "https://vacante.kz", now=datetime(2026, 10, 27, 12, tzinfo=timezone.utc))
    city = (out / "almaty" / "index.html").read_text("utf-8")
    others = json.loads(city.split('id="map-cities">', 1)[1].split("</script>", 1)[0])
    assert sorted(others, key=lambda c: c["name"]) == [{"name": "Астана", "n": 1, "at": [51.128, 71.4304], "url": "/astana/#map"},
                      {"name": "Шымкент", "n": 1, "at": [42.3155, 69.5869], "url": "/shymkent/#map"}]
    assert "На карте только Алматы." in city and 'href="/#map">Все города на карте →' in city
    assert '<nav class="chips" id="cities"' in city
    kk = (out / "kk" / "almaty" / "index.html").read_text("utf-8")
    assert '"url": "/kk/astana/#map"' in kk and "Картада тек" in kk and 'href="/kk/#map">Барлық қалалар картада →' in kk
    # Карта всей страны: все города и так на ней, меток городов и ссылки нет
    home = (out / "index.html").read_text("utf-8")
    assert 'id="map-view"' in home and 'id="map-cities"' not in home and "Все города на карте" not in home
    # Приложение: у городов в index.json центр, по нему на карте приложения стоят метки других городов
    index = json.loads((out / "app" / "data" / "index.json").read_text("utf-8"))
    assert {c["slug"]: c["at"] for c in index["cities"]}["astana"] == [51.128, 71.4304]


def test_map_hidden_when_no_vacancy_has_a_point(tmp_path):
    raw = RawPost("telegram", "chan", 9, "https://t.me/chan/9", "Требуется повар, 300 000 тг",
                  datetime(2026, 10, 27, tzinfo=timezone.utc), "astana")
    save_vacancies(tmp_path / "data", [parse_post(raw)])
    build(tmp_path / "data", tmp_path / "public", now=datetime(2026, 10, 27, tzinfo=timezone.utc))
    city = (tmp_path / "public" / "astana" / "index.html").read_text("utf-8")
    assert 'id="map-view"' not in city and 'id="as-map"' not in city and 'id="map-chip"' not in city


def test_nearby_counts_within_a_kilometre_and_skips_approximate_points():
    from types import SimpleNamespace as V
    a = V(id="a", lat=43.2380, lon=76.9450, approx=False)
    b = V(id="b", lat=43.2380, lon=76.9560, approx=False)  # ~890 м на восток
    c = V(id="c", lat=43.2380, lon=76.9600, approx=False)  # ~1.2 км от a
    d = V(id="d", lat=43.2381, lon=76.9451, approx=True)
    e = V(id="e", lat=None, lon=None, approx=False)
    assert site.nearby_counts([a, b, c, d, e]) == {"a": 1, "b": 2, "c": 1}


def test_salary_page_with_country_city_and_shift_tables_csv_and_dataset(tmp_path, monkeypatch):
    monkeypatch.setattr(site, "SALARY_COUNTRY_MIN", 5)
    monkeypatch.setattr(site, "SALARY_CITY_ROWS", 1)
    day = datetime(2026, 12, 7, tzinfo=timezone.utc)
    posts = [RawPost("telegram", "chan", i, f"https://t.me/chan/{i}", f"Требуется повар, {pay} 000 тг", day, "astana")
             for i, pay in enumerate((250, 270, 300, 320, 350), 1)]
    posts += [RawPost("telegram", "chan", 10 + i, f"https://t.me/chan/{10 + i}",
                      f"Повар на смену, {pay} 000 тг в день", day, "astana")
              for i, pay in enumerate((12, 14, 15, 16, 18), 1)]
    save_vacancies(tmp_path / "data", [parse_post(raw) for raw in posts])
    out = tmp_path / "public"
    build(tmp_path / "data", out, "https://vacante.kz", now=datetime(2026, 12, 7, 20, tzinfo=timezone.utc))
    ru = (out / "zarplaty" / "index.html").read_text("utf-8")
    assert "<h1>Зарплаты рабочих профессий в Казахстане</h1>" in ru
    # Дата по времени Казахстана: 20:00 UTC 7 декабря — уже 8 декабря в Астане
    assert "по 5 активным вакансиям с месячной оплатой на 8 декабря 2026 года" in ru
    # Вакансии с оплатой за смену в месячное число не входят, у таблицы смен своё
    assert "5 вакансий с оплатой за день или смену" in ru and "оплата за смену по 5 вакансиям" in ru
    # По стране, в месяц (суммы через неразрывный пробел): медиана 300 000, средняя половина 270 000 – 320 000; за смену медиана 15 000
    assert "<th scope=\"row\">Повар</th><td>300\xa0000 ₸</td><td>270\xa0000&nbsp;– 320\xa0000</td><td>5</td>" in ru
    assert "<td>15\xa0000 ₸</td><td>14\xa0000&nbsp;– 16\xa0000</td>" in ru
    # В таблице города профессия ведёт на свою страницу
    assert '<h3 id="astana">Астана</h3>' in ru and '<a href="/astana/povar/">Повар</a>' in ru
    assert '"@type": "Dataset"' in ru and "https://vacante.kz/zarplaty/zarplaty.csv" in ru
    rows = (out / "zarplaty" / "zarplaty.csv").read_text("utf-8").lstrip("\ufeff").splitlines()
    assert rows[0].startswith("Где,Профессия,Оплата,Вакансий")
    assert "Казахстан,Повар,в месяц,5,300000,270000,320000" in rows
    assert "Астана,Повар,в месяц,5,300000,270000,320000" in rows
    assert "Казахстан,Повар,за смену,5,15000,14000,16000" in rows
    kk = (out / "kk" / "zarplaty" / "index.html").read_text("utf-8")
    assert "<h1>Қазақстандағы жұмысшы мамандықтарының жалақысы</h1>" in kk and "Аспаз" in kk
    assert '<a href="/kk/astana/povar/">Аспаз</a>' in kk
    # Ссылка в подвале каждой страницы и адрес в карте сайта
    assert 'href="/zarplaty/">Зарплаты по профессиям</a>' in (out / "index.html").read_text("utf-8")
    assert 'href="/kk/zarplaty/">Мамандықтар бойынша жалақы</a>' in (out / "kk" / "index.html").read_text("utf-8")
    assert "https://vacante.kz/zarplaty/" in (out / "sitemap.xml").read_text("utf-8")


def test_shifts_page_puts_part_time_first_and_says_where_full_week_is(tmp_path):
    texts = [
        (1, "Продавец в магазин, 12 000 тг за смену, 5/2"),
        (2, "Официант, 14 000 тг за смену, 2/2"),
        (3, "Разнорабочие на завтра, подработка, 10 000 тг за смену"),
    ]
    posts = [parse_post(RawPost("telegram", "chan", n, f"https://t.me/chan/{n}", text,
                                datetime(2026, 10, 27, n, tzinfo=timezone.utc), "almaty")) for n, text in texts]
    save_vacancies(tmp_path / "data", posts)
    out = tmp_path / "public"
    build(tmp_path / "data", out, "https://vacante.kz", now=datetime(2026, 10, 27, 12, tzinfo=timezone.utc))
    page = (out / "almaty" / "smeny" / "index.html").read_text("utf-8")
    # Подработка первой, полная неделя 5/2 последней, хоть она и свежее
    assert page.index('href="/v/chan-3/"') < page.index('href="/v/chan-2/"') < page.index('href="/v/chan-1/"')
    assert ("Сначала подработка и почасовая (1), потом сменный график с оплатой за смену (1). "
            "В конце списка работа на всю неделю, 5/2 или 6/1, с оплатой за смену (1).") in page
    # «Выйти сегодня–завтра»: есть одна такая, у неё условие для фильтра
    assert 'data-perk="Сегодня или завтра"' in page and "Выйти сегодня–завтра <small>1</small>" in page
    assert "Сегодня или завтра" in page[page.index('href="/v/chan-3/"'):page.index('href="/v/chan-3/"') + 600]
    kk = (out / "kk" / "almaty" / "smeny" / "index.html").read_text("utf-8")
    assert "Бүгін–ертең шығу" in kk and "Алдымен қосымша жұмыс" in kk
