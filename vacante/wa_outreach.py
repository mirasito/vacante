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
from pathlib import Path


from vacante import optout
from vacante.parse import CITIES

ROOT = Path(__file__).resolve().parent.parent
MAX_VACANCIES = 3
LOCATIVE = {"almaty": "Алматы", "astana": "Астане", "shymkent": "Шымкенте", "karaganda": "Караганде",
            "aktobe": "Актобе", "atyrau": "Атырау", "aktau": "Актау", "pavlodar": "Павлодаре",
            "ust-kamenogorsk": "Усть-Каменогорске", "semey": "Семее", "kostanay": "Костанае", "uralsk": "Уральске",
            "taraz": "Таразе", "turkestan": "Туркестане", "petropavlovsk": "Петропавловске",
            "kyzylorda": "Кызылорде", "kokshetau": "Кокшетау", "taldykorgan": "Талдыкоргане"}

# В CRM под одним общим названием склеены разные фирмы: кабинет показал бы им чужие отклики (12-07)
GENERIC = {"шаверма", "мико", "coffee boom", "саяхат", "аура", "jana post", "барс", "тойып ал", "сотрудники",
           "работа", "вакансия", "ип", "тоо", "кафе", "ресторан", "магазин", "записаться в офис"}
# Массовый набор: грузчики, разнорабочие, склад. Мирас 15.12, после двух оплат «Про» за грузчиков в Алматы и
# Астане (№95, №96): «таких же ищи других» — им пишем первыми. То же в server/deploy/applicants.sql (mass).
MASS = re.compile(r"грузчик|разнорабоч|подсобн|сборщи|комплектовщи|упаковщи|фасовщи|сортировщи|склад|кладовщ", re.I)
# Пример для письма: «Грузчик» в Алматы на «Про» с 15.12 — 20 откликов в боте за 2 дня (№95, stats.yml 17.12)
PROOF = ["На прошлой неделе «Грузчик» в Алматы собрал у нас 20 откликов за 2 дня.",
         "Для примера: «Грузчик» в Алматы на «Про» собрал у нас 20 откликов за 2 дня."]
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


def city_in(city: str | None) -> str:
    """Город для «в …»: «Астане», «Алматы» (как vacante/site/build.py _LOCATIVE)."""
    return LOCATIVE.get(city or "") or (city_name(city) if city in CITIES else "Казахстане")


def compose(c: dict, rng: random.Random) -> str:
    """Короткое первое письмо без ссылок (Мирас 17.12, карточка «Запустить новое письмо»): вопрос про вакансию,
    сколько у нас нажали, пример «Про» и «Поднять вашу так же?». ~220 длинных писем с четырьмя ссылками дали
    0 оплат и 0 входов в кабинет. Ссылки на кабинет и «Поднять в топ» ассистент присылает тем, кто ответил
    (.claude/skills/answer-chats, поле links в разговоре). Блоки чуть меняются, чтобы письма не были одинаковыми."""
    pick = rng.choice
    vs = c["vacancies"]
    first = vs[0]
    where = city_in(first.get("city"))
    hello = pick(["Здравствуйте!", "Добрый день!", "Здравствуйте 👋", "Добрый день 👋"])
    lines = [hello + " " + pick([
        "Вы ещё ищете людей на вакансию «{t}» в {w}?",
        "Вакансия «{t}» в {w} ещё актуальна, люди нужны?",
    ]).format(t=first["title"], w=where)]
    lines.append(pick([
        "Мы vacante.kz — работа для рабочих профессий в Telegram и на сайте.",
        "Мы vacante.kz — сайт и Telegram-каналы с работой для рабочих профессий.",
    ]))
    n = sum(clicks(v) for v in vs)
    if n:
        lines.append(pick([
            "По {it} у нас уже нажали «Позвонить» и «WhatsApp» {n}.",
            "Люди уже {n} нажали «Позвонить» или «WhatsApp» по {it} у нас.",
        ]).format(it="вашей вакансии" if len(vs) == 1 else "вашим вакансиям", n=times(n)))
    lines.append(pick(PROOF))
    lines.append(pick(["Поднять вашу так же?", "Поднять вашу вакансию так же?"]))
    lines.append(pick(["Если неактуально, ответьте «нет».", "Неактуально — ответьте «нет», больше не напишем."]))
    return " ".join(lines) + "\n— ассистент vacante.kz"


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
    messages = [{"vacancy": c["vacancies"][0]["id"], "phone": c["phone"], "label": c["label"],
                 "text": compose(c, rng)} for c in chosen]
    a.queue.write_text(json.dumps({"messages": messages}, ensure_ascii=False), "utf-8")
    a.queue.chmod(0o600)
    print(f"кандидатов {len(found)}, в очереди {len(messages)}")
    for c in chosen:  # без номеров: название и вакансии
        mark = ", массовый набор" if c["mass"] else ""
        print(f"- {c['label']}: {', '.join(v['id'] for v in c['vacancies'])} (нажатий {c['score']}{mark})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
