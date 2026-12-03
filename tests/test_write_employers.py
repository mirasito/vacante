import pytest
from cryptography.exceptions import InvalidTag

from vacante.write_employers import (
    MANUAL_TOUCH,
    keypair,
    message,
    one_per_employer,
    parse_jobs,
    reason_to_skip,
    seal,
    stage,
    unseal,
)


def test_parse_jobs():
    assert parse_jobs("payment") == "payment"
    assert parse_jobs("") == "payment"
    assert parse_jobs("unfinished") == "unfinished"
    assert parse_jobs("12, 34") == [12, 34]


def test_stage():
    assert stage({"status": "payment", "step": None}) == "payment"
    assert stage({"status": "draft", "step": None}) == "preview"
    assert stage({"status": "draft", "step": "city"}) == "form"


def test_payment_message_escapes_title_and_reuses_nudge_buttons():
    m = message({"id": 41, "status": "payment", "title": "Повар <ночь>", "employer_chat": 777})
    assert m["chat_id"] == 777
    assert "«Повар &lt;ночь&gt;» (№41), и она остановилась на оплате" in m["text"]
    assert "@manager_vacante" in m["text"]
    assert "счёт" not in m["text"].lower()
    buttons = m["reply_markup"]["inline_keyboard"][0]
    assert buttons[0]["text"] == "💳 Оплатить"
    assert [b["callback_data"] for b in buttons] == [f"nudge:go:41:{MANUAL_TOUCH}", f"nudge:drop:41:{MANUAL_TOUCH}"]


def test_message_without_title():
    m = message({"id": 7, "status": "payment", "title": None, "employer_chat": 1})
    assert "вакансию (№7)" in m["text"]


def test_draft_messages_by_stage_and_kind():
    form = message({"id": 5, "status": "draft", "step": "pay", "kind": "shift", "employer_chat": 1})
    assert "смену (№5), но не закончили" in form["text"]
    assert "Если смена ещё нужна, продолжите" in form["text"]
    assert form["reply_markup"]["inline_keyboard"][0][0]["text"] == "▶️ Продолжить"
    preview = message({"id": 6, "status": "draft", "step": None, "title": "Кассир", "employer_chat": 1})
    assert "«Кассир» (№6), заполнили её, но не отправили" in preview["text"]
    assert preview["reply_markup"]["inline_keyboard"][0][0]["text"] == "👀 Проверить и отправить"


def test_site_drafts_get_site_button():
    m = message({"id": 8, "status": "draft", "step": "title", "came_from": "web_form", "employer_chat": 1})
    keyboard = m["reply_markup"]["inline_keyboard"]
    assert keyboard[0][0]["url"].startswith("https://vacante.kz/app/?tab=post")
    assert keyboard[1][0]["callback_data"] == f"nudge:go:8:{MANUAL_TOUCH}"
    paid = message({"id": 9, "status": "payment", "came_from": "web_form", "employer_chat": 1})
    assert len(paid["reply_markup"]["inline_keyboard"]) == 1


def test_skips():
    base = {"status": "payment", "admin": 0, "paid": 0, "recent": 0}
    assert reason_to_skip(base) is None
    assert reason_to_skip({**base, "status": "draft"}) is None
    assert reason_to_skip({**base, "admin": 1}) == "модератор"
    assert reason_to_skip({**base, "status": "approved"}) == "не черновик и не на оплате"
    assert "Я оплатил" in reason_to_skip({**base, "paid": 1})
    assert "сутки" in reason_to_skip({**base, "recent": 1})
    assert "отменил" in reason_to_skip({**base, "status": "draft", "cancelled_at": "2026-12-03 18:20:00"})


def test_one_message_per_employer_by_newest_job():
    rows = [
        {"id": 3, "employer_chat": 1, "status": "payment"},
        {"id": 9, "employer_chat": 1, "status": "draft"},
        {"id": 4, "employer_chat": 2, "status": "draft"},
        {"id": 10, "employer_chat": 2, "status": "draft", "admin": 1},
    ]
    targets, older = one_per_employer(rows)
    assert sorted(r["id"] for r in targets) == [4, 9]
    assert [r["id"] for r in older] == [3]


def test_seal_roundtrip_only_for_key_owner():
    private, public = keypair()
    jobs = [{"id": 58, "employer_name": "Айгерим @shop", "payments": [{"kind": "post", "status": "pending"}]}]
    box = seal(jobs, public)
    assert "Айгерим" not in box and "shop" not in box
    assert unseal(box, private) == jobs
    other, _ = keypair()
    with pytest.raises(InvalidTag):  # чужой ключ не открывает
        unseal(box, other)
