from vacante.write_employers import MANUAL_TOUCH, message, parse_jobs, reason_to_skip


def test_parse_jobs():
    assert parse_jobs("payment") is None
    assert parse_jobs("") is None
    assert parse_jobs("12, 34") == [12, 34]


def test_message_escapes_title_and_reuses_nudge_buttons():
    m = message({"id": 41, "title": "Повар <ночь>", "employer_chat": 777})
    assert m["chat_id"] == 777
    assert "«Повар &lt;ночь&gt;» (№41)" in m["text"]
    assert "@manager_vacante" in m["text"]
    assert "счёт" not in m["text"].lower()
    buttons = m["reply_markup"]["inline_keyboard"][0]
    assert [b["callback_data"] for b in buttons] == [f"nudge:go:41:{MANUAL_TOUCH}", f"nudge:drop:41:{MANUAL_TOUCH}"]


def test_message_without_title():
    m = message({"id": 7, "title": None, "employer_chat": 1})
    assert "вакансию (№7)" in m["text"]


def test_skips_admins_paid_and_not_payment():
    base = {"status": "payment", "admin": 0, "paid": 0}
    assert reason_to_skip(base) is None
    assert reason_to_skip({**base, "admin": 1}) == "модератор"
    assert reason_to_skip({**base, "status": "approved"}) == "не на оплате"
    assert "Я оплатил" in reason_to_skip({**base, "paid": 1})
