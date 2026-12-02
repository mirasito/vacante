"""Разовое сообщение от бота @vacantekz_bot работодателям, которые начали вакансию и не закончили:
бросили анкету, не отправили заполненную или выбрали тариф и не оплатили.

Запускается вручную: Actions → «Написать работодателям» (.github/workflows/employers.yml).
Кому писать, берём из базы бота (Cloudflare D1); пишет сам бот, через Bot API. После отправки ставим вакансии
nudged_at, как обычное напоминание: так автоматическое напоминание не придёт следом в тот же день.
Лог workflow открытый (репозиторий публичный), поэтому в нём только номер вакансии, дата и итог,
без названий, имён и chat_id. Модераторам (таблица admins) не пишем: их анкеты обычно проверка бота.
Одному работодателю одно сообщение, по последней его вакансии. Кому бот уже писал за последние сутки, пропускаем.
Под сообщением те же кнопки, что под обычным напоминанием (nudge:go / nudge:drop в bot/src/posting.js);
«какое по счёту» = 9, чтобы в статистике напоминаний эти нажатия было видно отдельно."""

from __future__ import annotations

import html
import os
import sys

import httpx

from vacante import tg
from vacante.digest import D1

MANUAL_TOUCH = 9
RECENT_HOURS = 20  # как в nudgeDrafts: одному работодателю не чаще раза в сутки

STOPPED = {
    "payment": "и она остановилась на оплате",
    "preview": "заполнили её, но не отправили",
    "form": "но не закончили",
}
NEXT = {
    "payment": "оплатить можно кнопкой ниже: после оплаты проверим и опубликуем, обычно в течение часа",
    "preview": "проверьте карточку и отправьте кнопкой ниже, это одна кнопка",
    "form": "продолжите кнопкой ниже: анкета сохранилась с того места, где вы остановились",
}
BUTTON = {"payment": "💳 Оплатить", "preview": "👀 Проверить и отправить", "form": "▶️ Продолжить"}
TEXT = (
    "Здравствуйте! Это vacante.kz. Вы начали размещать {what}{title} (№{id}), {stopped}.\n\n"
    "Если что-то не получилось или остались вопросы, напишите нам в Telegram @manager_vacante, разберёмся вместе. "
    "Если {what_short} ещё нужна, {next}. "
    "Если уже не нужна, нажмите «Не нужно», и мы больше не напомним."
)


def parse_jobs(value: str) -> str | list[int]:
    """«payment» (или пусто) — все на оплате; «unfinished» — все незаконченные; иначе номера через запятую."""
    value = value.strip().lower()
    if value in ("", "payment"):
        return "payment"
    if value in ("unfinished", "all", "все"):
        return "unfinished"
    return [int(part) for part in value.replace(" ", "").split(",") if part]


def stage(row: dict) -> str:
    """Где остановился, как nudgeStage в bot/src/employer.js (пустую и начатую анкету не различаем)."""
    if row.get("status") == "payment":
        return "payment"
    return "preview" if not row.get("step") else "form"


def message(row: dict, site: str = "https://vacante.kz") -> dict:
    where = stage(row)
    shift = row.get("kind") == "shift"
    title = f" «{html.escape(row['title'])}»" if row.get("title") else ""
    tag = f"{row['id']}:{MANUAL_TOUCH}"
    keyboard = [[
        {"text": BUTTON[where], "callback_data": f"nudge:go:{tag}"},
        {"text": "Не нужно", "callback_data": f"nudge:drop:{tag}"},
    ]]
    # Начатую в форме на сайте можно закончить там же, как в обычном напоминании
    if where != "payment" and str(row.get("came_from") or "").startswith("web"):
        keyboard.insert(0, [{"text": "🌐 Продолжить на сайте",
                             "url": f"{site}/app/?tab=post&from=nudge&utm_source=bot&utm_medium=nudge"}])
    return {
        "chat_id": row["employer_chat"],
        "text": TEXT.format(what="смену" if shift else "вакансию", what_short="смена" if shift else "вакансия",
                            title=title, id=row["id"], stopped=STOPPED[where], next=NEXT[where]),
        "parse_mode": "HTML",
        "reply_markup": {"inline_keyboard": keyboard},
    }


def reason_to_skip(row: dict) -> str | None:
    if row.get("admin"):
        return "модератор"
    if row.get("status") not in ("draft", "payment"):
        return "не черновик и не на оплате"
    if row.get("paid"):
        return "уже нажал «Я оплатил», ждём подтверждения"
    if row.get("recent"):
        return "бот уже писал ему за последние сутки"
    return None


def one_per_employer(rows: list[dict]) -> tuple[list[dict], list[dict]]:
    """Одному работодателю одно сообщение: по самой новой вакансии. Возвращает (кому писать, остальные)."""
    latest: dict = {}
    for row in rows:
        if reason_to_skip(row) is None:
            chat = row["employer_chat"]
            if chat not in latest or row["id"] > latest[chat]["id"]:
                latest[chat] = row
    chosen = {row["id"] for row in latest.values()}
    return [r for r in rows if r["id"] in chosen], [r for r in rows if r["id"] not in chosen and reason_to_skip(r) is None]


def select(db: D1, ids: str | list[int]) -> list[dict]:
    sql = ("SELECT j.id, j.kind, j.title, j.status, j.step, j.came_from, j.created_at, j.employer_chat, "
           "EXISTS (SELECT 1 FROM admins a WHERE a.chat_id = j.employer_chat) AS admin, "
           # Нажал «Я оплатил»: платёж ждёт подтверждения, вакансия ещё в payment. Таким не пишем «оплатите»
           "EXISTS (SELECT 1 FROM payments p WHERE p.job_id = j.id AND p.kind = 'post' AND p.status = 'pending') AS paid, "
           "EXISTS (SELECT 1 FROM jobs o WHERE o.employer_chat = j.employer_chat "
           f"AND o.nudged_at > datetime('now', '-{RECENT_HOURS} hours')) AS recent "
           "FROM jobs j ")
    if ids == "payment":
        return db.query(sql + "WHERE j.status = 'payment' ORDER BY j.id")
    if ids == "unfinished":
        return db.query(sql + "WHERE j.status IN ('draft', 'payment') ORDER BY j.id")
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
        targets, older = one_per_employer(rows)
        older_ids = {r["id"] for r in older}
        target_ids = {r["id"] for r in targets}
        sent = failed = 0
        for row in rows:
            head = (f"№{row['id']} ({row['kind']}, создана {str(row['created_at'])[:10]}, "
                    f"статус {row['status']}, этап {stage(row)})")
            if skip := reason_to_skip(row):
                print(f"{head}: {skip}, пропускаю")
                continue
            if row["id"] in older_ids:
                print(f"{head}: у этого работодателя есть вакансия новее, пишу по ней")
                continue
            if row["id"] not in target_ids:
                continue
            if not send:
                print(f"{head}: напишу при запуске с «Отправить»")
                continue
            try:
                tg.check(client.post(tg.url(token, "sendMessage"), json=message(row)))
                print(f"{head}: отправлено")
                sent += 1
            except Exception as exc:  # noqa: BLE001 — итог по каждой вакансии, без адреса с токеном
                failed += 1
                print(f"::warning::{head}: не отправлено: {tg.error_text(exc)}")
                continue
            try:
                db.query("UPDATE jobs SET nudged_at = datetime('now') WHERE id = ?", [row["id"]])
            except Exception as exc:  # noqa: BLE001 — отметка не главное, сообщение уже ушло
                print(f"::warning::{head}: не отметил в базе: {type(exc).__name__}")
        print(f"Итого: к отправке {len(targets)}, отправлено {sent}, не отправлено {failed}")
        return 1 if failed and not sent else 0


if __name__ == "__main__":
    sys.exit(main())
