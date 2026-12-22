"""Первые письма работодателям в WhatsApp Мираса на сервере: кого выбрать и что написать.

Мирас 09.12: «запусти рассылку на 20 людей … рандомные интервалы … чуть чуть текст меняй», 12.12 на карточке:
«Да, 20 каждый день». Отправляет сервер сам (server/src/whatsapp.ts): не больше 20 в день, 10:00–20:00 по
Астане, паузы 20–40 минут, только на номер из объявления этой же вакансии и только тем, кому ещё не писали.
Здесь — только выбор работодателей и текст; как запускать каждый день — .claude/skills/wa-outreach/SKILL.md.

Вход — расшифрованная выгрузка workflow «Отклики работодателям» (applicants.yml, server/deploy/applicants.sql):
работодатели с ключом кабинета, их вакансии с нажатиями и контактом из поста, отклики с профилем.
Выход — queue.json {messages: [{vacancy, phone, text, label}]} для запечатывания ключом сервера
(node server/tools/box.ts seal) и workflow «WhatsApp» (whatsapp.yml, поле box). В вывод скрипта номера не идут.

Запуск: python -m vacante.wa_outreach <export.json> <queue.json> [--count 20] [--skip skip.txt] [--seed N]
"""

from __future__ import annotations

import argparse
import json
import random
import re
import sys
from datetime import datetime
from pathlib import Path

import yaml

from vacante import optout
from vacante.parse import CITIES

ROOT = Path(__file__).resolve().parent.parent
SITE = "https://vacante.kz"
CABINET = "https://p.vacante.kz/e"
BOT = "https://t.me/vacantekz_bot"
PRICE, DAYS = "4 000 ₸", 14  # bot/wrangler.toml: BOOST_PRICE, BOOST_DAYS
MONTHS = ("января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября",
          "ноября", "декабря")
MAX_VACANCIES = 3

# В CRM под одним общим названием склеены разные фирмы: кабинет показал бы им чужие отклики (12-07)
GENERIC = {"шаверма", "мико", "coffee boom", "саяхат", "аура", "jana post", "барс", "тойып ал", "сотрудники",
           "работа", "вакансия", "ип", "тоо", "кафе", "ресторан", "магазин", "записаться в офис"}
# Массовый набор: грузчики, разнорабочие, склад. Мирас 15.12, после двух оплат «Про» за грузчиков в Алматы и
# Астане (№95, №96): «таких же ищи других» — им пишем первыми. То же в server/deploy/applicants.sql (mass).
MASS = re.compile(r"грузчик|разнорабоч|подсобн|сборщи|комплектовщи|упаковщи|фасовщи|сортировщи|склад|кладовщ", re.I)
# Пример для письма: «Повар в цех» (Cubanos, Алматы) на «Про» 01–15.12 — 33 отклика в боте
PROOF = ["Для примера: вакансия на «Про» в Алматы собрала 33 отклика за 2 недели.",
         "Например, вакансия на «Про» в Алматы получила 33 отклика за 14 дней."]
# Кому писали не с этого WhatsApp (Telegram @manager_vacante) или кто уже платит: на сервере их чата нет.
# Остальных, кому писали в декабре из WhatsApp Web, сервер знает (импорт 12-09) и сам не даст написать снова.
OUTSIDE = {"cubanos", "ilp group", "bravos", "seventy", "lamaro", "la maro", "dodo pizza", "додо пицца"}


def wa_phone(raw: str | None) -> str | None:
    """Номер как его хранит сервер (waPhone в server/src/whatsapp.ts): только цифры, 8… → 7…"""
    digits = re.sub(r"\D", "", raw or "")
    if len(digits) == 11 and digits.startswith("8"):
        digits = "7" + digits[1:]
    return digits if re.fullmatch(r"\d{10,15}", digits) else None


def mobile(v: dict) -> str | None:
    """Мобильный номер Казахстана из поста вакансии: сначала WhatsApp, потом телефон."""
    for raw in (v.get("whatsapp"), v.get("phone")):
        phone = wa_phone(raw)
        if phone and re.fullmatch(r"7(?:70\d|747|77\d)\d{7}", phone):  # мобильные коды, не городские 7172…
            return phone
    return None


def norm(text: str | None) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[«»\"“”'`]", "", text or "")).strip().casefold()


def channel_of(vacancy_id: str) -> str | None:
    """Канал, откуда пост: id вакансии «rabota4almaty-6919» → «rabota4almaty»."""
    head, _, tail = vacancy_id.rpartition("-")
    return head if head and tail.isdigit() and re.fullmatch(r"[A-Za-z0-9_]{4,}", head) else None


def own_channels() -> dict[str, str | None]:
    data = yaml.safe_load((ROOT / "config" / "own_channels.yaml").read_text("utf-8")) or {}
    return {city: (c or {}).get("username") for city, c in (data.get("channels") or {}).items()}


def load_skip(path: Path | None) -> tuple[set[str], set[str]]:
    """Кому уже писали вне сервера (журналы в памяти проекта): строки с id вакансий и названиями."""
    ids: set[str] = set()
    names: set[str] = set()
    if path is None or not path.exists():
        return ids, names
    for line in path.read_text("utf-8").splitlines():
        line = line.split("#", 1)[0].strip()
        if not line:
            continue
        if channel_of(line) or line.startswith("hh-"):
            ids.add(line)
        else:
            names.add(norm(line))
    return ids, names


def candidates(export: dict, skip_ids: set[str] = frozenset(), skip_names: set[str] = frozenset(),
               opt_out: list[dict] | None = None) -> list[dict]:
    """Работодатели, которым можно написать первое письмо, лучшие первыми: сначала массовый набор (MASS), внутри —
    больше нажатий выше.

    Берём активные вакансии из Telegram-каналов с мобильным номером в посте. У работодателя — один номер:
    номер его вакансии с наибольшим числом нажатий; в письмо идут до трёх вакансий с ЭТИМ же номером и
    разными должностями. Пропускаем тех, кому уже писали (чат на сервере, журналы), кто просил убрать
    вакансии, общие названия CRM и работодателей, у которых в разных вакансиях разные номера.
    """
    blocked = {norm(r["employer"]) for r in opt_out or []}
    blocked_ids = {i for r in opt_out or [] for i in r.get("ids", ())}
    by_employer: dict[int, list[dict]] = {}
    for v in export.get("vacancies", []):
        by_employer.setdefault(v["employer_id"], []).append(v)
    # Кто откликнулся с профилем: один человек на трёх вакансиях работодателя — это один человек, не три
    applicants: dict[str, set[str]] = {}
    for a in export.get("applicants", []):
        who = str(a.get("phone") or a.get("name") or a.get("app"))
        applicants.setdefault(a["vacancy_id"], set()).add(who)

    out = []
    for e in export.get("employers", []):
        name = (e.get("name") or "").strip()
        key = e.get("cabinet")
        vacancies = by_employer.get(e["id"], [])
        if not name or not key or norm(name) in GENERIC or norm(name) in blocked or known(name, skip_names | OUTSIDE):
            continue
        if e.get("wa_chats"):  # у сервера уже есть чат WhatsApp с этим работодателем
            continue
        if any(v["id"] in skip_ids or v["id"] in blocked_ids or v.get("wa_chat") for v in vacancies):
            continue
        live = [v for v in vacancies if v.get("source") == "telegram" and v.get("active") and mobile(v)]
        if not live:
            continue
        phones = {mobile(v) for v in vacancies if mobile(v)}
        if len(phones) > 1:
            continue  # разные номера — возможно, разные фирмы под одним названием
        live.sort(key=lambda v: v.get("posted_at") or "", reverse=True)  # при равных нажатиях — свежие
        live.sort(key=clicks, reverse=True)
        # Вакансия массового набора — первой, даже если нажатий меньше: иначе у работодателя с четырьмя должностями
        # грузчик выпал бы за предел трёх и письмо ушло бы без пометки «массовый набор» (замечание Codex к #334)
        live.sort(key=lambda v: bool(MASS.search(v.get("title") or "")), reverse=True)
        phone = mobile(live[0])
        picked, titles = [], set()
        for v in live:
            t = norm(v.get("title"))
            if mobile(v) != phone or (t, v.get("city")) in titles:
                continue
            titles.add((t, v.get("city")))
            picked.append(v)
            if len(picked) == MAX_VACANCIES:
                break
        out.append({
            "employer_id": e["id"], "label": name, "cabinet": key, "phone": phone, "vacancies": picked,
            "applicants": len(set().union(*(applicants.get(v["id"], set()) for v in vacancies if mobile(v) == phone))),
            "score": sum(clicks(v) for v in picked),
            "mass": any(MASS.search(v.get("title") or "") for v in picked),
        })
    out.sort(key=lambda c: max(v.get("posted_at") or "" for v in c["vacancies"]), reverse=True)
    out.sort(key=lambda c: c["score"], reverse=True)
    out.sort(key=lambda c: c["mass"], reverse=True)
    return out


def known(name: str, names: set[str]) -> bool:
    """Название из журнала: точное совпадение или длинное название в начале («Sezim market, мини-маркет»)."""
    n = norm(name)
    return n in names or any(len(x) >= 5 and n.startswith(x) for x in names)


def clicks(v: dict) -> int:
    k = v.get("by_kind") or {}
    return int(k.get("call", 0)) + int(k.get("wa", 0)) + int(k.get("tg", 0))


def times(n: int) -> str:
    """«1 раз», «2 раза», «5 раз»."""
    if n % 10 in (2, 3, 4) and n % 100 not in (12, 13, 14):
        return f"{n} раза"
    return f"{n} раз"


def city_name(city: str | None) -> str:
    return CITIES.get(city or "", (city or "",))[0] or "Казахстан"


def day(posted_at: str | None) -> str | None:
    try:
        d = datetime.fromisoformat((posted_at or "").replace("Z", "+00:00"))
    except ValueError:
        return None
    return f"{d.day} {MONTHS[d.month - 1]}"


def compose(c: dict, rng: random.Random, channels: dict[str, str | None] | None = None) -> str:
    """Текст первого письма: каждый блок — случайный из нескольких вариантов, чтобы письма не были одинаковыми."""
    channels = own_channels() if channels is None else channels
    pick = rng.choice
    vs = c["vacancies"]
    first = vs[0]
    city = first.get("city")
    lines: list[str] = []

    hello = pick(["Здравствуйте!", "Добрый день!", "Здравствуйте 👋", "Добрый день 👋", "Здравствуйте."])
    intro = pick([
        "Пишем из vacante.kz — это сайт и Telegram-каналы с вакансиями для рабочих профессий в Казахстане.",
        "Это vacante.kz: собираем вакансии из открытых Telegram-каналов Казахстана на один сайт.",
        "Пишу из vacante.kz, сайта вакансий для рабочих профессий по всему Казахстану.",
        "Это vacante.kz — сайт и приложение с вакансиями из Telegram-каналов Казахстана.",
    ])
    lines.append(f"{hello} {intro}")

    def where(v: dict) -> str:
        src = channel_of(v["id"])
        return f"{city_name(v.get('city'))}" + (f", из канала @{src}" if src else "")

    if len(vs) == 1:
        lines.append(pick([
            "Ваша вакансия «{t}» ({w}) есть у нас на сайте: {u}",
            "Нашли у себя вашу вакансию «{t}» ({w}): {u}",
            "Ваша вакансия «{t}» ({w}) опубликована у нас: {u}",
        ]).format(t=first["title"], w=where(first), u=f"{SITE}/v/{first['id']}/"))
    else:
        lines.append(pick(["Ваши вакансии есть у нас на сайте:", "Нашли у себя ваши вакансии:",
                           "Ваши вакансии опубликованы у нас:"]))
        lines.append("\n".join(f"• «{v['title']}» ({where(v)}): {SITE}/v/{v['id']}/" for v in vs))

    calls = sum(int((v.get("by_kind") or {}).get("call", 0)) for v in vs)
    was = sum(int((v.get("by_kind") or {}).get("wa", 0)) for v in vs)
    since = day(min((v.get("posted_at") or "" for v in vs), default=""))
    if calls or was:
        parts = [p for p in (f"«Позвонить» — {times(calls)}" if calls else "",
                             f"«WhatsApp» — {times(was)}" if was else "") if p]
        po = "ней" if len(vs) == 1 else "ним"  # «по ней / по ним»
        na = "ней" if len(vs) == 1 else "них"  # «на ней / на них»
        lines.append(pick([
            f"{'С ' + since + ' п' if since else 'П'}о {po} через vacante.kz нажали {', '.join(parts)}.",
            f"Соискатели уже нажали на {na} {', '.join(parts)}" + (f" (с {since})." if since else "."),
        ]))
    if c.get("applicants"):
        n = c["applicants"]
        lines.append(pick([f"Ещё откликнулись с профилем: {n} чел. — имена и телефоны в кабинете.",
                           f"С профилем откликнулись {n} чел., их видно в кабинете."]))

    key = c["cabinet"]
    lines.append(pick([
        "Ваш кабинет — все вакансии, нажатия и отклики: {u}\nВход по номеру, на который пришло это сообщение.",
        "Все ваши вакансии, нажатия и отклики в кабинете: {u} (вход по этому номеру).",
        "Кабинет с вакансиями и откликами: {u} — входите по номеру, на который пришло сообщение.",
    ]).format(u=f"{CABINET}/{key}"))
    lines.append(pick([
        "Сводку каждый день в Telegram можно включить одной кнопкой: {u}",
        "Если удобно, сводка по откликам будет приходить каждый день в Telegram: {u}",
        "Ежедневная сводка в Telegram — одна кнопка: {u}",
    ]).format(u=f"{BOT}?start=otk_{key}"))

    own = channels.get(city or "")
    where_post = f"в нашем канале @{own}" if own else "в нашем Telegram-канале города"
    lines.append(pick([
        f"Когда людей нужно много и сразу, берут «Про»: {DAYS} дней первой в списке по городу {city_name(city)} с 🔥, "
        f"закреплённый пост {where_post} и повтор через неделю — {PRICE}.",
        f"Для массового набора есть «Про» — {PRICE} за {DAYS} дней: вакансия первая в списке по городу "
        f"{city_name(city)} с 🔥, закреп {where_post}, повтор через неделю.",
    ] if c.get("mass") else [
        f"Если нужны люди быстрее: «Про» на {DAYS} дней — {PRICE}. Вакансия первая в списке по городу "
        f"{city_name(city)} с 🔥, закреплённый пост {where_post} и повтор через неделю.",
        f"Можно поднять вакансию в топ: {DAYS} дней первой в списке по городу {city_name(city)} с 🔥, "
        f"закреп {where_post} и повтор через неделю — {PRICE}.",
        f"Чтобы откликались чаще, есть «Про»: {DAYS} дней первой в списке по городу {city_name(city)}, пометка 🔥, "
        f"закреплённый пост {where_post}, повтор через неделю. Стоит {PRICE}.",
    ]))
    lines.append(pick(PROOF))
    lines.append(pick(["🔥 Поднять в топ: {u}", "🔥 Поднять вакансию в топ: {u}", "Подключить «Про»: {u}"])
                 .format(u=f"{CABINET}/{key}/pro/{first['id']}"))
    lines.append(pick([
        "Если неактуально, просто ответьте «нет», и мы больше не напишем.",
        "Если не нужно, ответьте «нет» — больше не побеспокоим.",
        "Неактуально — напишите «нет», и больше писать не будем.",
    ]))
    lines.append(pick(["🤖 Ассистент vacante.kz", "🤖 ассистент vacante.kz", "— ассистент vacante.kz 🤖"]))
    return "\n\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("export", type=Path)
    p.add_argument("queue", type=Path)
    p.add_argument("--count", type=int, default=20)
    p.add_argument("--offset", type=int, default=0, help="пропустить первых N кандидатов (повторный проход)")
    p.add_argument("--skip", type=Path)
    p.add_argument("--seed", type=int)
    a = p.parse_args(argv)
    export = json.loads(a.export.read_text("utf-8"))
    skip_ids, skip_names = load_skip(a.skip)
    found = candidates(export, skip_ids, skip_names, optout.load(ROOT / "config"))
    chosen = found[a.offset:a.offset + a.count]
    rng = random.Random(a.seed)
    channels = own_channels()
    messages = [{"vacancy": c["vacancies"][0]["id"], "phone": c["phone"], "label": c["label"],
                 "text": compose(c, rng, channels)} for c in chosen]
    a.queue.write_text(json.dumps({"messages": messages}, ensure_ascii=False), "utf-8")
    a.queue.chmod(0o600)
    print(f"кандидатов {len(found)}, в очереди {len(messages)}")
    for c in chosen:  # без номеров: название и вакансии
        mark = ", массовый набор" if c["mass"] else ""
        print(f"- {c['label']}: {', '.join(v['id'] for v in c['vacancies'])} (нажатий {c['score']}{mark})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
