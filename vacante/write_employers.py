"""Разовое сообщение от бота @vacantekz_bot работодателям, чьи вакансии остановились на оплате.

Запускается вручную: Actions → «Написать работодателям» (.github/workflows/employers.yml).
Кому писать, берём из базы бота (Cloudflare D1, только SELECT); пишет сам бот, через Bot API.
Лог workflow открытый (репозиторий публичный), поэтому в нём только номер вакансии, дата и итог,
без названий, имён и chat_id. Модераторам (таблица admins) не пишем: их анкеты обычно проверка бота.
Под сообщением те же кнопки, что под напоминанием об оплате (nudge:go / nudge:drop в bot/src/posting.js);
«какое по счёту» = 9, чтобы в статистике напоминаний эти нажатия было видно отдельно."""

from __future__ import annotations

import html
import os
import sys

import httpx

from vacante import tg
from vacante.digest import D1

MANUAL_TOUCH = 9
TEXT = (
    "Здравствуйте! Это vacante.kz. Вы начали размещать вакансию{title} (№{id}), и она остановилась на оплате.\n\n"
    "Если что-то не получилось или остались вопросы, напишите нам в Telegram @manager_vacante, разберёмся вместе. "
    "Если вакансия ещё нужна, оплатить можно кнопкой ниже: после оплаты проверим и опубликуем, обычно в течение часа. "
    "Если уже не нужна, нажмите «Не нужно», и мы больше не напомним."
)


def parse_jobs(value: str) -> list[int] | None:
    """«payment» (или пусто) — все вакансии на оплате; иначе номера через запятую."""
    value = value.strip().lower()
    if value in ("", "payment"):
        return None
    return [int(part) for part in value.replace(" ", "").split(",") if part]


def message(row: dict) -> dict:
    title = f" «{html.escape(row['title'])}»" if row.get("title") else ""
    tag = f"{row['id']}:{MANUAL_TOUCH}"
    return {
        "chat_id": row["employer_chat"],
        "text": TEXT.format(title=title, id=row["id"]),
        "parse_mode": "HTML",
        "reply_markup": {"inline_keyboard": [[
            {"text": "💳 Оплатить", "callback_data": f"nudge:go:{tag}"},
            {"text": "Не нужно", "callback_data": f"nudge:drop:{tag}"},
        ]]},
    }


def reason_to_skip(row: dict) -> str | None:
    if row.get("admin"):
        return "модератор"
    if row.get("status") != "payment":
        return "не на оплате"
    if row.get("paid"):
        return "уже нажал «Я оплатил», ждём подтверждения"
    return None


def select(db: D1, ids: list[int] | None) -> list[dict]:
    sql = ("SELECT j.id, j.kind, j.title, j.status, j.created_at, j.employer_chat, "
           "EXISTS (SELECT 1 FROM admins a WHERE a.chat_id = j.employer_chat) AS admin, "
           # Нажал «Я оплатил»: платёж ждёт подтверждения, вакансия ещё в payment. Таким не пишем «оплатите»
           "EXISTS (SELECT 1 FROM payments p WHERE p.job_id = j.id AND p.kind = 'post' AND p.status = 'pending') AS paid "
           "FROM jobs j ")
    if ids is None:
        return db.query(sql + "WHERE j.status = 'payment' ORDER BY j.id")
    marks = ", ".join("?" for _ in ids)
    return db.query(sql + f"WHERE j.id IN ({marks}) ORDER BY j.id", ids)


def main() -> int:
    ids = parse_jobs(os.environ.get("JOBS", "payment"))
    send = os.environ.get("SEND", "false").lower() == "true"
    token = os.environ["TELEGRAM_BOT_TOKEN"]
    with httpx.Client(timeout=30) as client:
        db = D1(client, os.environ["CLOUDFLARE_ACCOUNT_ID"], os.environ["CLOUDFLARE_API_TOKEN"])
        rows = select(db, ids)
        if not rows:
            print("Вакансий не нашлось")
            return 0
        failed = 0
        for row in rows:
            head = f"№{row['id']} ({row['kind']}, создана {str(row['created_at'])[:10]}, статус {row['status']})"
            if skip := reason_to_skip(row):
                print(f"{head}: {skip}, пропускаю")
                continue
            if not send:
                print(f"{head}: напишу при запуске с «Отправить»")
                continue
            try:
                tg.check(client.post(tg.url(token, "sendMessage"), json=message(row)))
                print(f"{head}: отправлено")
            except Exception as exc:  # noqa: BLE001 — итог по каждой вакансии, без адреса с токеном
                failed += 1
                print(f"::warning::{head}: не отправлено: {tg.error_text(exc)}")
        return 1 if failed and failed == len(rows) else 0


if __name__ == "__main__":
    sys.exit(main())
