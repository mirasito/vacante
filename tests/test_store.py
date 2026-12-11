from dataclasses import replace
from datetime import datetime, timezone

from vacante.collect import reparse
from vacante.models import RawPost
from vacante.parse import parse_post
from vacante.store import days_on_site, expire, fold, load_vacancies, merge, save_vacancies

TEXT = "Требуется бариста в кофейню «Зерно», 2/2, 12 000 тг за смену, обучение"


def make(channel: str, post_id: int, text: str = TEXT, day: int = 27):
    raw = RawPost("telegram", channel, post_id, f"https://t.me/{channel}/{post_id}", text,
                  datetime(2026, 10, day, tzinfo=timezone.utc), "almaty")
    return parse_post(raw)


def test_merge_glues_reposts_from_other_channels():
    first = make("chan_a", 1, day=25)
    repost = make("chan_b", 7, TEXT + "\n\nПодписывайтесь на канал", day=27)
    merged = merge([first], [repost])
    assert len(merged) == 1
    assert merged[0].also_seen_in == ["https://t.me/chan_b/7"]
    assert merged[0].posted_at.startswith("2026-10-27")


def test_merge_glues_near_duplicates():
    a = make("chan_a", 1)
    b = make("chan_b", 2, TEXT + " Звоните!")
    assert len(merge([a], [b])) == 1


def test_merge_glues_the_same_post_with_another_set_of_professions():
    text = ("В кофейню «Зерно» требуется бариста. График 2/2 с 8:00 до 20:00, оплата 12 000 тг за смену, "
            "питание, обучение, официальное оформление. Адрес: Абая 10. Звоните 8 701 123 45 67")
    a = make("chan_a", 1, text)
    b = make("chan_a", 2, text.replace("требуется бариста", "требуется бариста и кассир"))
    assert a.title != b.title and "Бариста" in a.title and "Бариста" in b.title
    merged = merge([a], [b])
    assert len(merged) == 1
    # Кассир не пропадает: у карточки название и текст поста, где профессий больше
    assert merged[0].id == a.id and set(merged[0].title.split(", ")) == set(b.title.split(", "))
    assert "кассир" in merged[0].text
    # Обратный порядок: узкий повтор широкую карточку не сужает
    assert merge([b], [a])[0].title == b.title
    # Наборы пересекаются, но ни один не входит в другой — разные вакансии
    d = make("chan_a", 4, text.replace("требуется бариста", "требуется бариста и повар"))
    assert len(merge([b], [d])) == 2
    # Тот же шаблон заведения, но другая профессия — другая вакансия
    c = make("chan_a", 3, text.replace("требуется бариста", "требуется повар"))
    assert len(merge([a], [c])) == 2


def test_merge_keeps_different_vacancies_and_ignores_known_ids():
    a = make("chan_a", 1)
    other = make("chan_a", 2, "Требуется повар в столовую, 300 000 тг, 6/1")
    merged = merge([a], [other, make("chan_a", 1)])
    assert [v.id for v in merged] == ["chan_a-1", "chan_a-2"]


def test_expire_and_roundtrip(tmp_path):
    old, fresh = make("chan_a", 1, day=1), make("chan_a", 2, "Нужен грузчик на склад, 250 000 тг", day=26)
    kept = expire([old, fresh], max_age_days=14, now=datetime(2026, 10, 27, tzinfo=timezone.utc))
    assert [v.id for v in kept] == ["chan_a-2"]
    save_vacancies(tmp_path, kept)
    assert load_vacancies(tmp_path) == kept


def test_employer_vacancies_stay_30_days_others_14():
    now = datetime(2026, 12, 1, tzinfo=timezone.utc)
    channel = make("chan_a", 1, day=10)  # 2026-10-10: старше 14 дней
    # От работодателя (бот, сайт, кабинет): Базовый обещает 30 дней на сайте
    employer_new = replace(make("chan_a", 2, "Нужен грузчик на склад, 250 000 тг"), id="bot-1", source="bot",
                           posted_at="2026-11-10T09:00:00+00:00")
    employer_old = replace(employer_new, id="bot-2", posted_at="2026-10-30T09:00:00+00:00")
    assert [v.id for v in expire([channel, employer_new, employer_old], max_age_days=14, now=now)] == ["bot-1"]
    assert days_on_site(employer_new) == 30 and days_on_site(channel) == 14


def test_reparse_applies_parser_fixes_to_stored_cards():
    kept = make("Chan_A", 1, day=25)
    kept.also_seen_in = ["https://t.me/chan_b/7"]
    kept.employer = None  # как будто старый разбор работодателя не нашёл
    # карточка, которую старый разбор пропустил, а нынешний считает офисной вакансией
    office = replace(kept, id="chan_a-2", text="Требуется бухгалтер-кассир в ТОО, 320 000 тг", title="Кассир")
    result = reparse([kept, office], {"chan_a": "almaty"})
    assert [v.id for v in result] == ["chan_a-1"]
    assert result[0].employer == "Зерно"
    assert result[0].also_seen_in == ["https://t.me/chan_b/7"]
    assert result[0].posted_at.startswith("2026-10-25")


def test_merge_fills_hh_employer_id_on_known_vacancy():
    old = make("chan_a", 1)
    again = replace(make("chan_a", 1), employer_hh="12345")
    assert merge([old], [again])[0].employer_hh == "12345"


def test_hh_vacancy_stays_while_hh_confirms_it_is_open():
    """Вакансия hh уходит через 14 дней, как все, если hh не подтвердил, что она открыта. Подтверждение держит её
    ещё CHECKED_DAYS, но не дольше 30 дней от публикации: столько hh держит вакансию открытой."""
    from datetime import timedelta

    from vacante.store import CHECKED_DAYS, HH_DAYS, leaves_at
    posted = datetime(2026, 11, 1, 9, tzinfo=timezone.utc)
    v = replace(make("chan_a", 1), id="hh-1", source="hh", posted_at=posted.isoformat())
    assert leaves_at(v) == posted + timedelta(days=14) and days_on_site(v) == HH_DAYS == 30
    day = lambda n: posted + timedelta(days=n)  # noqa: E731
    checked = replace(v, checked_at=day(13).isoformat())
    assert leaves_at(checked) == day(13 + CHECKED_DAYS)
    assert [x.id for x in expire([v, replace(checked, id="hh-2")], 14, now=day(15))] == ["hh-2"]
    assert expire([checked], 14, now=day(13 + CHECKED_DAYS) + timedelta(hours=1)) == []
    # Подтверждение на 28-й день не держит дольше 30 дней
    assert leaves_at(replace(v, checked_at=day(28).isoformat())) == day(30)
    # Подтверждение у вакансии из канала ничего не меняет
    channel = replace(v, id="chan_a-1", source="telegram", checked_at=day(13).isoformat())
    assert leaves_at(channel) == day(14) and days_on_site(channel) == 14


def test_merge_takes_the_new_date_when_the_same_vacancy_is_published_again():
    """Работодатель поднял вакансию на hh: та же вакансия с новой датой публикации — место ещё открыто."""
    old = replace(make("chan_a", 1), id="hh-1", source="hh", posted_at="2026-11-01T09:00:00+00:00")
    again = replace(old, posted_at="2026-11-10T09:00:00+00:00")
    assert merge([old], [again])[0].posted_at == "2026-11-10T09:00:00+00:00"
    assert merge([again], [old])[0].posted_at == "2026-11-10T09:00:00+00:00"


def taxi(post_id: int, text: str, point=(43.2255, 76.9018), day: int = 27, **fields):
    """Объявление «Водитель» таксопарка «Hella Good Taxi» в Алматы, как в @rabota4almaty 28.11.2026."""
    lat, lon = point if point else (None, None)
    return replace(make("chan_a", post_id, text, day), title="Водитель", employer="Hella Good Taxi", lat=lat, lon=lon,
                   geo="osm" if point else None, **fields)


HELLA = [
    "Требуются водители на авто компании с ежедневной оплатой от 14.000. Водитель на авто компании. Ежедневные "
    "выплаты 50% водителю каждый день. Набор водителей на авто компании комфорт+ класса",
    "Набор водителей с ежедневной оплатой 400 000 - 600 000 тг. Набор водителей на авто компании комфорт+ класса. "
    "Ежедневные выплаты 50% водителю каждый день после пересменки. Работа в режиме такси",
    "Требуются водители на Byd с ежедневной оплатой от 14.000 за смену. Дневная смена с 10:00 до 22:00, ночная "
    "с 22:00 до 10:00, план только по времени",
]


def test_fold_glues_rewritten_ads_of_one_employer():
    """Три разных текста «Водитель» одного таксопарка: общих слов меньше половины, но вакансия одна. Остаётся
    карточка, что раньше всех была на сайте, страницы двух других ведут на неё (merged_ids)."""
    first = taxi(6967, HELLA[0], day=25)
    other_garage = taxi(6970, HELLA[1], point=(43.3171, 76.9135), day=26)  # 10 км, но текст наполовину общий
    near = taxi(6972, HELLA[2], point=(43.2243, 76.9102), day=27)  # в 700 м
    assert make("chan_a", 1).employer == "Зерно"
    kept, folded = fold([near, other_garage, first], {"chan_a-6967", "chan_a-6970", "chan_a-6972"})
    assert [v.id for v in kept] == ["chan_a-6967"] and {v.id for v in folded} == {"chan_a-6970", "chan_a-6972"}
    card = kept[0]
    assert sorted(card.merged_ids) == ["chan_a-6970", "chan_a-6972"]
    assert sorted(card.also_seen_in) == ["https://t.me/chan_a/6970", "https://t.me/chan_a/6972"]
    assert card.posted_at.startswith("2026-10-27")
    # Повтор пришёл снова (перечитывание каналов): merge узнаёт его по merged_ids, карточка не возвращается
    assert [v.id for v in merge(kept, [taxi(6970, HELLA[1], day=26)])] == ["chan_a-6967"]
    # Новой карточки ещё не было на сайте: её страницы нет, и переход на неё не нужен
    kept, _ = fold([taxi(6967, HELLA[0], day=25), taxi(6972, HELLA[2], point=(43.2243, 76.9102))], {"chan_a-6967"})
    assert kept[0].merged_ids == [] and kept[0].also_seen_in == ["https://t.me/chan_a/6972"]
    # «Про» из кабинета работодателя был у склеенной карточки: он переходит к оставшейся (больший срок)
    paid = replace(taxi(6972, HELLA[2], point=(43.2243, 76.9102)), top_until="2026-11-08T07:00:00+00:00")
    kept, _ = fold([replace(taxi(6967, HELLA[0], day=25), top_until="2026-11-01T07:00:00+00:00"), paid],
                   {"chan_a-6967", "chan_a-6972"})
    assert kept[0].id == "chan_a-6967" and kept[0].top_until == "2026-11-08T07:00:00+00:00"
    assert kept[0].merged_ids == ["chan_a-6972"]  # по нему сбор найдёт срок и в следующий раз (apply_boosts)


def test_fold_keeps_branches_and_other_jobs_apart():
    first = taxi(1, HELLA[0])
    # Другое место дальше 1,5 км и текст другой: филиал сети, своя вакансия
    branch = taxi(2, "Водитель-экспедитор на склад, развозка по магазинам сети, 300 000 тг",
                  point=(43.3171, 76.9135))
    assert len(fold([first, branch], set())[0]) == 2
    # Без точки место неизвестно: тот же работодатель и должность — одна вакансия
    assert len(fold([first, replace(branch, lat=None, lon=None)], set())[0]) == 1
    # Примерная точка (середина улицы) — тоже неизвестно где
    assert len(fold([first, replace(branch, approx=True)], set())[0]) == 1
    # Другая должность, другой работодатель, другой город, работодателя нет — разные вакансии
    for other in (replace(branch, title="Диспетчер", lat=None), replace(branch, employer="Yandex Go", lat=None),
                  replace(branch, city="astana", lat=None), replace(branch, employer=None, lat=None)):
        assert len(fold([first, other], set())[0]) == 2
    # Одна должность входит в набор другой: «Водитель» и «Водитель, Механик» — один пост, название шире
    wide = replace(branch, id="chan_a-3", title="Водитель, Механик", lat=None)
    kept, _ = fold([first, wide], set())
    assert [(v.id, v.title) for v in kept] == [("chan_a-1", "Водитель, Механик")]


def test_fold_never_glues_two_employer_vacancies():
    """Каждую вакансию из бота работодатель разместил и оплатил сам. Повтор из канала клеится к ней, а не наоборот."""
    paid = taxi(1, HELLA[0], day=27, id="bot-1", source="bot")
    again = replace(paid, id="bot-2")
    channel = taxi(5, HELLA[1], day=20)
    kept, _ = fold([channel, paid, again], {"chan_a-5", "bot-1", "bot-2"})
    assert [v.id for v in kept] == ["bot-1", "bot-2"] and kept[0].merged_ids == ["chan_a-5"]
    assert kept[0].title == "Водитель" and kept[0].text == HELLA[0]


def test_fold_glues_ads_of_one_phone_number_without_employer():
    """Работодатель не назван, но номер тот же: переписанное объявление того же человека. Номер, который стоит
    в объявлениях многих должностей (подпись канала, агентство), не в счёт. Разные работодатели с одним номером
    (агентство) — разные вакансии."""
    def seller(post_id, text, key="k1", **fields):
        fields = {"title": "Продавец", "employer": None, **fields}
        return replace(make("chan_a", post_id), text=text, phone_key=key, **fields)
    a = seller(1, "Требуется продавец в бутик женской одежды, график 2/2, 200 000 тг")
    b = seller(2, "Ищем девушку продавца, без опыта, обучим, ЦУМ 2 этаж, оплата 200 000")
    kept, _ = fold([a, b], set())
    assert [v.id for v in kept] == ["chan_a-1"] and kept[0].also_seen_in == ["https://t.me/chan_a/2"]
    # Другой номер или другая должность — разные вакансии
    assert len(fold([seller(1, "Продавец"), seller(2, "Продавец", key="k2")], set())[0]) == 2
    assert len(fold([seller(1, "Продавец"), seller(2, "Кассир", title="Кассир")], set())[0]) == 2
    # Номер агентства: работодатели названы и разные
    assert len(fold([seller(1, "Продавец", employer="Zara"), seller(2, "Продавец", employer="Mango")], set())[0]) == 2
    # Работодатель назван только у одной: тот же номер говорит, что это тот же человек
    kept, _ = fold([seller(1, "Продавец"), seller(2, "Продавец", employer="Zara")], set())
    assert [v.id for v in kept] == ["chan_a-1"]
    # Карточка без номера (hh) склеилась по работодателю: номер ей достаётся от склеенной
    kept, _ = fold([seller(1, "Продавец", key=None, employer="Zara"), seller(2, "Продавец", employer="Zara")], set())
    assert [(v.id, v.phone_key) for v in kept] == [("chan_a-1", "k1")]
    # Первая карточка без работодателя склеилась с «Zara»: «Mango» с тем же номером к ней уже не клеится
    kept, _ = fold([seller(1, "Продавец"), seller(2, "Продавец", employer="Zara"),
                    seller(3, "Продавец", employer="Mango")], set())
    assert [v.id for v in kept] == ["chan_a-1", "chan_a-3"]
    # Номер в объявлениях четырёх разных должностей — подпись канала: по нему не клеим
    noisy = [seller(i, "Работа", key="chan", title=t) for i, t in enumerate(["Продавец", "Повар", "Кассир", "Грузчик"])]
    assert len(fold(noisy + [seller(9, "Продавец рынка", key="chan")], set())[0]) == 5
