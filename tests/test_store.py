from dataclasses import replace
from datetime import datetime, timezone

from vacante.collect import reparse
from vacante.models import RawPost
from vacante.parse import parse_post
from vacante.store import days_on_site, expire, load_vacancies, merge, save_vacancies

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
