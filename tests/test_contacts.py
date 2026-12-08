from datetime import datetime, timezone

from vacante import contacts
from vacante.collect import reparse, with_contact
from vacante.models import RawPost
from vacante.parse import parse_post
from vacante.site import appfeed
from vacante.sources.telegram import parse_channel_page
from vacante.store import merge

TEXT = "Требуется бариста в кофейню «Зерно», 2/2, 12 000 тг за смену, обучение"


def post(text: str, links: list[str] | None = None, post_id: int = 1, channel: str = "almaty_jobs") -> RawPost:
    return RawPost("telegram", channel, post_id, f"https://t.me/{channel}/{post_id}", text,
                   datetime(2026, 11, 4, tzinfo=timezone.utc), "almaty", links or [])


def test_kinds_from_text_and_links():
    assert contacts.kinds(TEXT + "\nWhatsApp: 8 701 123 45 67") == ["whatsapp", "phone"]
    assert contacts.kinds(TEXT + "\nЗвоните +7 (727) 300-00-00") == ["phone"]
    assert contacts.kinds(TEXT + "\nПишите в ватсап") == ["whatsapp"]
    # Номер спрятан за подписью ссылки
    assert contacts.kinds(TEXT + "\nНаписать в WhatsApp", ["https://wa.me/77011234567"]) == ["whatsapp", "phone"]
    assert contacts.kinds(TEXT + "\nПозвонить", ["tel:+77011234567"]) == ["phone"]
    assert contacts.kinds(TEXT + "\nРезюме: @hr_zerno") == ["telegram"]
    assert contacts.kinds(TEXT + "\nНаписать HR", ["https://t.me/hr_zerno"]) == ["telegram"]
    assert contacts.kinds(TEXT) == []


def test_channel_promo_is_not_a_contact():
    text = TEXT + "\n\nПодписывайтесь на @almaty_jobs\nПо вопросам рекламы: @admin_jobs, 8 777 000 00 00"
    assert contacts.kinds(text, ["https://t.me/almaty_jobs/120", "https://t.me/almaty_jobs"], "almaty_jobs") == []
    # Свой канал в тексте вакансии — тоже не контакт, а вот HR рядом — контакт
    assert contacts.kinds(TEXT + "\nВакансии: t.me/almaty_jobs, резюме @hr_zerno", [], "almaty_jobs") == ["telegram"]


def test_channel_page_keeps_link_addresses():
    html = """<div class="tgme_widget_message" data-post="almaty_jobs/5">
      <div class="tgme_widget_message_text">Требуется бариста<br>
        <a href="https://wa.me/77011234567">Написать в WhatsApp</a><br>
        <a href="https://t.me/almaty_jobs">Подписаться на канал</a></div>
      <a class="tgme_widget_message_date"><time datetime="2026-11-04T05:00:00+00:00"></time></a></div>"""
    [raw] = parse_channel_page(html, "almaty_jobs", "almaty")
    assert raw.links == ["https://wa.me/77011234567"]
    assert "77011234567" not in raw.text


def test_contact_kinds_survive_reparse_and_reach_the_app_feed():
    raw = post(TEXT + "\nWhatsApp 8 701 123 45 67")
    vacancy = with_contact(parse_post(raw), raw)
    assert vacancy.contact == ["whatsapp", "phone"]
    assert "701" not in vacancy.text  # сам номер в карточку не попадает
    # Повторный разбор идёт по очищенному тексту: контакты остаются от исходного поста
    [again] = reparse([vacancy], {"almaty_jobs": "almaty"})
    assert again.contact == ["whatsapp", "phone"]
    item = appfeed.item(again, "https://vacante.kz", datetime(2026, 11, 4, tzinfo=timezone.utc), {})
    assert item["contact"] == ["whatsapp", "phone"]
    assert "contact" not in appfeed.item(parse_post(post(TEXT, post_id=2)), "https://vacante.kz",
                                         datetime(2026, 11, 4, tzinfo=timezone.utc), {})


def test_rescan_fills_contacts_of_cards_saved_before():
    raw = post(TEXT + "\nWhatsApp 8 701 123 45 67")
    saved = parse_post(raw)
    assert saved.contact == []  # сохранена до поиска контактов
    fresh = with_contact(parse_post(raw), raw)
    [result] = merge([saved], [fresh])
    assert result is saved and result.contact == ["whatsapp", "phone"]


def test_salary_range_is_not_a_phone():
    """«237000 - 237000 ₸» — вилка зарплаты, а не номер: сумма остаётся в карточке, контакта из неё нет."""
    text = "Требуется повар в кафе, 5/2\nЗарплата: 237000 - 237000 ₸"
    assert contacts.kinds(text) == []
    assert not contacts.PHONE.search(text)
    card = parse_post(post(text + "\nТел: 87011234567"))
    assert card.salary_min == 237000
    assert contacts.kinds(text + "\nТел: 87011234567") == ["phone"]


def test_phone_key_is_the_same_number_in_any_spelling_and_not_the_number():
    secret = contacts.phone_secret("123:token")
    key = contacts.phone_key(TEXT + "\nWhatsApp 8 701 123 45 67", secret=secret)
    assert key and len(key) == 12 and "701" not in key
    assert contacts.phone_key(TEXT + "\nТел: +7 (701) 123-45-67", secret=secret) == key
    assert contacts.phone_key(TEXT + "\nНаписать", ["https://wa.me/77011234567"], secret=secret) == key
    assert contacts.phone_key(TEXT + "\nТел: 87011234568", secret=secret) != key
    # Номер в подписи канала («по вопросам рекламы») не номер работодателя
    assert contacts.phone_key(TEXT + "\nПо вопросам рекламы: 8 701 123 45 67", secret=secret) is None
    # Без секрета (нет токена бота) отпечатков нет; другой секрет — другой отпечаток
    assert contacts.phone_key(TEXT + "\nWhatsApp 8 701 123 45 67") is None and contacts.phone_secret("") is None
    assert contacts.phone_key(TEXT + "\nWhatsApp 8 701 123 45 67", secret=contacts.phone_secret("other")) != key
    # Отпечаток переживает повторный разбор, как виды контактов
    raw = post(TEXT + "\nWhatsApp 8 701 123 45 67")
    vacancy = with_contact(parse_post(raw), raw, secret)
    assert vacancy.phone_key == key and reparse([vacancy], {"almaty_jobs": "almaty"})[0].phone_key == key


def test_text_duplicate_brings_its_phone_key_to_the_card():
    """Повтор из другого канала склеился по тексту (merge): его номер достаётся карточке, чтобы следующее,
    переписанное объявление с тем же номером склеилось уже по номеру (store.fold)."""
    saved = parse_post(post(TEXT))
    raw = post(TEXT + "\nWhatsApp 8 701 123 45 67", post_id=2)
    repost = with_contact(parse_post(raw), raw, contacts.phone_secret("t"))
    assert saved.phone_key is None and repost.phone_key
    [card] = merge([saved], [repost])
    assert card.id == saved.id and card.phone_key == repost.phone_key
