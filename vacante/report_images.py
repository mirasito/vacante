"""Отчёт Мирасу картинками (Мирас 08.12: «все картинками делай ежедневный дайджест»): те же числа, что
vacante/report.py собирает за день, неделю или месяц, на шести карточках для альбома в Telegram.

1. Главное — плитки с числом и стрелкой к прошлому такому же периоду.
2. Откуда вакансии — новые вакансии и посты в наших каналах по источникам (Telegram-каналы, hh.kz, работодатели, OLX).
3. По городам — вакансии, посты, отклики, новые соискатели.
4. Telegram-каналы — подписчики, пришли и ушли, посты, просмотры.
5. Соискатели и работодатели — профили, отклики, ответы работодателей, бот, деньги.
6. Сайт, приложение, поиск — откуда люди, карта, лента, свайпы, Google и Bing.

Рисует Pillow шрифтом Inter (как карточки постов, vacante/card.py). Цвета источников — постоянные, по порядку
проверенной палитры: Telegram синий, hh.kz оранжевый, работодатели бирюзовый, OLX жёлтый. Подписи и числа —
тёмным и серым текстом, цвет только у меток.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from io import BytesIO
from pathlib import Path
from typing import TYPE_CHECKING

from PIL import Image, ImageDraw, ImageFont

from vacante.parse import CITIES
from vacante.site.build import city_name

if TYPE_CHECKING:
    from vacante.report import Numbers, Period

FONTS = Path(__file__).parent / "fonts"
W, PAD = 1280, 64
BG, INK, QUIET, RULE, TILE, ZEBRA = "#ffffff", "#191919", "#666666", "#e6e6e6", "#f3f5f8", "#f7f8fa"
UP, DOWN = "#006c10", "#dc3c3d"  # стрелка вверх и вниз у числа (всегда со знаком и стрелкой, не только цветом)
ACCENT = "#257de0"
TRACK = "#e3eefb"
# Источники вакансий: порядок и цвета постоянные, не зависят от того, кто больше
SOURCES = [("telegram", "Telegram-каналы", "#257de0"), ("hh", "hh.kz", "#f47230"),
           ("bot", "Работодатели (бот и сайт)", "#00b894"), ("olx", "OLX", "#f2a600")]
DIGEST = ("digest", "Подборки списком", "#ee7fac")  # только у постов: пятый цвет палитры
ROW_H, TILE_H = 64, 196


def font(weight: str, size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(str(FONTS / f"Inter-{weight}.otf"), size)


F = {
    "title": font("Bold", 52), "sub": font("Regular", 28), "h": font("SemiBold", 36), "label": font("Regular", 26),
    "value": font("Bold", 56), "delta": font("SemiBold", 26), "small": font("Regular", 24), "cell": font("Regular", 28),
    "cellb": font("SemiBold", 28), "head": font("SemiBold", 24), "seg": font("SemiBold", 24),
}


def num(x: float) -> str:
    from vacante.report import num as fmt

    return fmt(x)


def share(part: float, whole: float) -> str:
    from vacante.report import pct

    return pct(part, whole)


Delta = tuple[str, str, int]  # «+12%», цвет, направление (1 вверх, -1 вниз, 0 без изменений)


def change(now: float, before: float | None) -> Delta | None:
    """«+12%» с цветом и направлением; None — сравнивать не с чем (раньше было пусто). В шрифте нет стрелок и
    знака минуса: стрелку рисуем треугольником (arrow), минус — короткое тире."""
    if before is None or before <= 0:
        return None
    c = round(100 * (now - before) / before)
    if c == 0:
        return "0%", QUIET, 0
    return (f"+{c}%", UP, 1) if c > 0 else (f"–{-c}%", DOWN, -1)


def arrow(d: ImageDraw.ImageDraw, x: float, y: float, delta: Delta, f: ImageFont.FreeTypeFont) -> float:
    """Треугольник вверх или вниз и «+12%» от точки (x, y) — верх строки; возвращает ширину."""
    text, color, way = delta
    size = 16
    top = y + 9
    if way > 0:
        d.polygon([(x, top + size), (x + size, top + size), (x + size / 2, top)], fill=color)
    elif way < 0:
        d.polygon([(x, top), (x + size, top), (x + size / 2, top + size)], fill=color)
    shift = size + 8 if way else 0
    d.text((x + shift, y), text, font=f, fill=color)
    return shift + d.textlength(text, font=f)


def arrow_width(d: ImageDraw.ImageDraw, delta: Delta, f: ImageFont.FreeTypeFont) -> float:
    return (24 if delta[2] else 0) + d.textlength(delta[0], font=f)


@dataclass
class Tile:
    label: str
    value: str
    delta: Delta | None = None
    sub: str = ""


class Page:
    """Карточка: заголовок и блоки сверху вниз; высота по содержимому."""

    def __init__(self, title: str, subtitle: str) -> None:
        self.img = Image.new("RGB", (W, 5000), BG)
        self.d = ImageDraw.Draw(self.img)
        self.y = PAD
        self.d.text((PAD, self.y), title, font=F["title"], fill=INK)
        self.y += 68
        self.d.text((PAD, self.y), subtitle, font=F["sub"], fill=QUIET)
        self.y += 56

    def fit(self, text: str, f: ImageFont.FreeTypeFont, width: float) -> str:
        if self.d.textlength(text, font=f) <= width:
            return text
        while text and self.d.textlength(text + "…", font=f) > width:
            text = text[:-1]
        return text.rstrip(" ,·") + "…"

    def section(self, name: str) -> None:
        self.y += 24
        self.d.text((PAD, self.y), name, font=F["h"], fill=INK)
        self.y += 60

    def note(self, text: str) -> None:
        for line in wrap(self.d, text, F["small"], W - 2 * PAD):
            self.d.text((PAD, self.y), line, font=F["small"], fill=QUIET)
            self.y += 34
        self.y += 8

    def tiles(self, items: list[Tile]) -> None:
        gap = 24
        w = (W - 2 * PAD - gap) // 2
        for i, t in enumerate(items):
            x = PAD + (i % 2) * (w + gap)
            y = self.y + (i // 2) * (TILE_H + gap)
            self.d.rounded_rectangle((x, y, x + w, y + TILE_H), radius=24, fill=TILE)
            self.d.text((x + 28, y + 24), self.fit(t.label, F["label"], w - 56), font=F["label"], fill=QUIET)
            self.d.text((x + 28, y + 62), t.value, font=F["value"], fill=INK)
            if t.delta:
                vx = x + 28 + self.d.textlength(t.value, font=F["value"]) + 20
                arrow(self.d, vx, y + 86, t.delta, F["delta"])
            if t.sub:
                self.d.text((x + 28, y + 142), self.fit(t.sub, F["small"], w - 56), font=F["small"], fill=QUIET)
        self.y += ((len(items) + 1) // 2) * (TILE_H + gap)

    def segments(self, parts: list[tuple[str, float, str, Delta | None]]) -> None:
        """Одно целое по частям: высокая полоса (доля внутри части) и легенда с числом, долей и стрелкой."""
        total = sum(v for _, v, _, _ in parts)
        x0, x1, h = PAD, W - PAD, 56
        if total > 0:
            x = float(x0)
            shown = [p for p in parts if p[1] > 0]
            for i, (_, v, color, _) in enumerate(shown):
                w = (x1 - x0 - 4 * (len(shown) - 1)) * v / total
                self.d.rounded_rectangle((x, self.y, x + w, self.y + h), radius=8, fill=color)
                label = share(v, total)
                if self.d.textlength(label, font=F["seg"]) + 24 < w:
                    ink = INK if color in ("#f2a600", "#00b894", "#ee7fac") else BG
                    self.d.text((x + 12, self.y + 13), label, font=F["seg"], fill=ink)
                x += w + 4
        else:
            self.d.rounded_rectangle((x0, self.y, x1, self.y + h), radius=8, fill=TRACK)
        self.y += h + 24
        # Колонка стрелок одной ширины, чтобы числа стояли ровно
        col = max((arrow_width(self.d, d, F["delta"]) for _, _, _, d in parts if d), default=0)
        for name, v, color, delta in parts:
            self.d.rounded_rectangle((PAD, self.y + 10, PAD + 22, self.y + 32), radius=4, fill=color)
            self.d.text((PAD + 40, self.y + 2), name, font=F["cell"], fill=INK)
            right = f"{num(v)}  ·  {share(v, total)}" if total else num(v)
            dx = W - PAD - (col + 28 if col else 0)
            if delta:
                arrow(self.d, W - PAD - col, self.y + 3, delta, F["delta"])
            self.d.text((dx - self.d.textlength(right, font=F["cellb"]), self.y + 2), right, font=F["cellb"], fill=INK)
            self.y += 48
        self.y += 24

    def table(self, head: list[str], rows: list[list[str]], total: list[str] | None = None,
              widths: list[int] | None = None) -> None:
        """Первая колонка — название слева, остальные — числа справа."""
        n = len(head)
        widths = widths or [W - 2 * PAD - 150 * (n - 1)] + [150] * (n - 1)
        xs = [PAD]
        for w in widths[:-1]:
            xs.append(xs[-1] + w)
        self.d.line((PAD, self.y + 52, W - PAD, self.y + 52), fill=RULE, width=2)
        for i, h in enumerate(head):
            if i == 0:
                self.d.text((xs[0] + 12, self.y + 10), h, font=F["head"], fill=QUIET)
            else:
                right = xs[i] + widths[i] - 12
                self.d.text((right - self.d.textlength(h, font=F["head"]), self.y + 10), h, font=F["head"], fill=QUIET)
        self.y += 60
        for r, row in enumerate(rows + ([total] if total else [])):
            bold = total is not None and r == len(rows)
            if bold:
                self.d.line((PAD, self.y, W - PAD, self.y), fill=RULE, width=2)
            elif r % 2 == 1:
                self.d.rectangle((PAD, self.y, W - PAD, self.y + ROW_H), fill=ZEBRA)
            for i, cell in enumerate(row):
                f = F["cellb"] if bold or i == 0 else F["cell"]
                fill = QUIET if cell == "—" else INK
                if i == 0:
                    self.d.text((xs[0] + 12, self.y + 15), self.fit(cell, f, widths[0] - 24), font=f, fill=fill)
                else:
                    right = xs[i] + widths[i] - 12
                    self.d.text((right - self.d.textlength(cell, font=f), self.y + 15), cell, font=f, fill=fill)
            self.y += ROW_H
        self.y += 16

    def rows(self, items: list[tuple[str, str, str]]) -> None:
        """Строки «подпись … число», под подписью серым — пояснение."""
        for label, value, sub in items:
            self.d.text((PAD, self.y), label, font=F["cell"], fill=INK)
            vw = self.d.textlength(value, font=F["cellb"])
            self.d.text((W - PAD - vw, self.y), value, font=F["cellb"], fill=INK)
            self.y += 42
            if sub:
                for line in wrap(self.d, sub, F["small"], W - 2 * PAD):
                    self.d.text((PAD, self.y), line, font=F["small"], fill=QUIET)
                    self.y += 34
            self.y += 14

    def bars(self, items: list[tuple[str, float, float]], base: float) -> None:
        """Сколько из base сделали каждое действие: подпись, «N чел. · доля», тонкая полоса доли."""
        for label, people, extra in items:
            self.d.text((PAD, self.y), label, font=F["cell"], fill=INK)
            right = f"{num(people)} чел.  ·  {share(people, base)}"
            if extra:
                right = f"{right}  ·  {num(extra)} раз"
            self.d.text((W - PAD - self.d.textlength(right, font=F["cellb"]), self.y), right, font=F["cellb"], fill=INK)
            self.y += 44
            self.d.rounded_rectangle((PAD, self.y, W - PAD, self.y + 12), radius=6, fill=TRACK)
            if base and people:
                w = max(12, (W - 2 * PAD) * min(1.0, people / base))
                self.d.rounded_rectangle((PAD, self.y, PAD + w, self.y + 12), radius=6, fill=ACCENT)
            self.y += 36

    def png(self) -> bytes:
        out = BytesIO()
        self.img.crop((0, 0, W, self.y + PAD - 16)).save(out, "PNG", optimize=True)
        return out.getvalue()


def wrap(d: ImageDraw.ImageDraw, text: str, f: ImageFont.FreeTypeFont, width: int) -> list[str]:
    lines: list[str] = []
    for words in [text.split()]:
        line = ""
        for w in words:
            if line and d.textlength(f"{line} {w}", font=f) > width:
                lines.append(line)
                line = w
            else:
                line = f"{line} {w}".strip()
        if line:
            lines.append(line)
    return lines


# ---------- карточки ----------

def heading(period: Period) -> tuple[str, str]:
    from vacante.report import MONTHS, WEEKDAYS_FULL, short

    if period.kind == "day":
        when = f"{WEEKDAYS_FULL[period.start.weekday()]}, {period.start.day} {MONTHS[period.start.month - 1]}"
    elif period.kind == "week":
        when = f"неделя {short(period.start)} – {short(period.end)}"
    else:
        when = period.title().removeprefix("за ")
    return when, f"стрелки — {period.versus()}"


def contacts(n: Numbers) -> float:
    return sum(n.get(k, 0) for k in ("clicks_direct", "clicks_hh", "clicks_other"))


def page_main(period: Period, cur: Numbers, prev: Numbers, missing: list[str]) -> bytes:
    from vacante.report import app_people

    when, versus = heading(period)
    p = Page(f"Vacante · {when}", versus)
    g = cur.get
    tiles: list[Tile] = []
    if "site_users" in cur:
        users = g("site_users", 0)
        gpt = share(g("src_chatgpt", 0), users) if users else "—"
        tiles.append(Tile("Сайт: людей", num(users), change(users, prev.get("site_users")),
                          f"визитов {num(g('site_visits', 0))} · из ChatGPT {gpt}"))
    if "app_people" in cur:
        people, how = app_people(cur, period)
        before, how_before = app_people(prev, period.previous())
        split = ", ".join(f"{name} {num(g(f'u_app_{k}_people', 0))}"
                          for k, name in (("tg", "Telegram"), ("web", "браузер"), ("native", "Android"))
                          if how == "usage" and g(f"u_app_{k}_people"))
        tiles.append(Tile("Приложение: людей", num(people),
                          change(people, before) if how == how_before else None, split))
    if "profiles_new" in cur:
        tiles.append(Tile("Новые соискатели с профилем", num(g("profiles_new", 0)),
                          change(g("profiles_new", 0), prev.get("profiles_new")),
                          f"всего {num(g('profiles_total', 0))} · фото +{num(g('photos_new', 0))}"))
        tiles.append(Tile("Отклики с профилем", num(g("applied", 0)), change(g("applied", 0), prev.get("applied")),
                          f"от {num(g('applied_people', 0))} чел. · без профиля {num(g('sent_plain', 0))}"
                          + (f" · в боте {num(g('bot_apps', 0))}" if g("bot_apps") else "")))
    if "vac_new" in cur:
        tiles.append(Tile("Новые вакансии", num(g("vac_new", 0)), change(g("vac_new", 0), prev.get("vac_new")),
                          f"Telegram {num(g('vac_src_telegram', 0))} · hh.kz {num(g('vac_src_hh', 0))}"
                          + (f" · работодатели {num(g('vac_src_bot', 0))}" if g("vac_src_bot") else "")))
        channels = sum(1 for k, v in cur.items() if k.startswith("posts_city_") and v)
        tiles.append(Tile("Постов в наших каналах", num(g("posts", 0)), change(g("posts", 0), prev.get("posts")),
                          f"в {num(channels)} каналах"))
    if "clicks_direct" in cur:
        tiles.append(Tile("Переходы к работодателям", num(contacts(cur)), change(contacts(cur), contacts(prev) or None),
                          f"WhatsApp и звонок {num(g('clicks_direct', 0))} · hh.kz {num(g('clicks_hh', 0))}"))
    subs = [k for k in cur if k.startswith("ch_") and k.endswith("_subs")]
    if subs:
        total = sum(cur[k] for k in subs)
        nets = [cur[k.replace("_subs", "_net")] for k in subs if k.replace("_subs", "_net") in cur]
        net = sum(nets)
        tiles.append(Tile("Подписчиков в каналах", num(total), None,
                          (f"{'+' if net > 0 else ''}{num(net)} {noun(period)}" if nets else "")))
    if "subs_active" in cur:
        tiles.append(Tile("Подписка на вакансии в боте", num(g("subs_active", 0)), None,
                          f"новых {num(g('subs_new', 0))} · выключили {num(g('subs_lost', 0))}"))
    if "paid" in cur:
        tiles.append(Tile("Оплаты", f"{num(g('paid_sum', 0))} ₸", None,
                          f"оплат {num(g('paid', 0))} · опубликовано вакансий {num(g('jobs_approved', 0))}"))
    p.tiles(tiles)
    if missing:
        p.note(f"Нет данных: {', '.join(missing)}")
    return p.png()


def noun(period: Period) -> str:
    return {"day": "за день", "week": "за неделю", "month": "за месяц"}[period.kind]


def page_sources(period: Period, cur: Numbers, prev: Numbers) -> bytes:
    when, versus = heading(period)
    p = Page("Откуда вакансии", f"{when} · {versus}")
    g = cur.get
    p.section(f"Новые вакансии на сайте: {num(g('vac_new', 0))}")
    p.segments([(name, g(f"vac_src_{k}", 0), color, change(g(f"vac_src_{k}", 0), prev.get(f"vac_src_{k}")))
                for k, name, color in SOURCES])
    p.section(f"Посты в наших каналах: {num(g('posts', 0))}")
    p.segments([(name, g(f"posts_src_{k}", 0), color, change(g(f"posts_src_{k}", 0), prev.get(f"posts_src_{k}")))
                for k, name, color in [*SOURCES, DIGEST]])
    p.note("Новые — каких не было на сайте в начале периода (повторы из разных каналов склеены). "
           "Работодатели — вакансии из бота и формы на сайте. Посты — сколько вышло в наших каналах по "
           "городам; подборка — один пост со списком вакансий.")
    return p.png()


def page_cities(period: Period, cur: Numbers) -> bytes:
    from vacante.report_data import key

    when, _ = heading(period)
    p = Page("По городам", when)
    g = cur.get
    rows = []
    for city in CITIES:
        k = key(city)
        vals = [g(f"vac_city_{k}", 0), g(f"posts_city_{k}", 0), g(f"city_applied_{k}", 0), g(f"city_profiles_{k}", 0)]
        rows.append((vals, city))
    rows.sort(key=lambda r: (-r[0][0], -r[0][2], city_name(r[1])))
    cells = [[city_name(c)] + [num(v) if v else "—" for v in vals] for vals, c in rows if any(vals)]
    totals = [sum(vals[i] for vals, _ in rows) for i in range(4)]
    # Отклики и соискатели без города (вакансия без города, старые профили) — только в «Итого»
    totals[2] = max(totals[2], g("applied", 0))
    totals[3] = max(totals[3], g("profiles_new", 0))
    p.table(["Город", "Вакансий", "Постов", "Откликов", "Соискат."], cells,
            ["Итого"] + [num(v) for v in totals], widths=[432, 180, 180, 180, 180])
    p.note("Вакансий — новых на сайте; постов — в нашем канале города; откликов — с профилем, по городу "
           "вакансии; соискатели — новые профили, по городу из профиля.")
    return p.png()


def page_channels(period: Period, cur: Numbers) -> bytes:
    from vacante.report import short
    from vacante.report_data import key

    when, _ = heading(period)
    p = Page("Telegram-каналы", when)
    g = cur.get
    counted = bool(g("ch_counted"))
    rows = []
    for city in CITIES:
        k = key(city)
        if f"ch_{k}_subs" not in cur:
            continue
        net = cur.get(f"ch_{k}_net")
        views = cur.get(f"ch_{k}_views")
        rows.append((g(f"ch_{k}_subs", 0), [
            city_name(city), num(g(f"ch_{k}_subs", 0)),
            "—" if net is None else (f"+{num(net)}" if net > 0 else num(net)),
            num(g(f"ch_{k}_joined", 0)) if counted else "—", num(g(f"ch_{k}_gone", 0)) if counted else "—",
            num(g(f"posts_city_{k}", 0)), "—" if views is None else num(round(views))]))
    rows.sort(key=lambda r: -r[0])
    nets = [cur[k] for k in cur if k.startswith("ch_") and k.endswith("_net")]
    net = sum(nets)
    total = ["Итого", num(sum(r[0] for r in rows)), "—" if not nets else (f"+{num(net)}" if net > 0 else num(net)),
             num(sum(g(k, 0) for k in cur if k.endswith("_joined"))) if counted else "—",
             num(sum(g(k, 0) for k in cur if k.endswith("_gone"))) if counted else "—",
             num(sum(g(f"posts_city_{key(c)}", 0) for c in CITIES)), ""]
    head = {"day": "За день", "week": "За нед.", "month": "За мес."}[period.kind]
    p.table(["Канал", "Подписч.", head, "Пришли", "Ушли", "Постов", "Просм."], [r[1] for r in rows], total,
            widths=[312, 150, 130, 140, 120, 130, 170])
    views = "Просм. — сколько в среднем набирает пост за сутки."
    if counted:
        p.note(f"Пришли и ушли — по уведомлениям Telegram боту, он админ каналов. {views}")
    else:
        since = g("ch_since")
        when = f"с {short(date.fromordinal(int(since)))}" if since else "после обновления бота"
        p.note(f"{head} — подписчиков сейчас минус утренний замер в начале периода. Кто пришёл и кто ушёл по "
               f"отдельности, бот считает {when}: в сводке — с первого полного дня. {views}")
    return p.png()


def page_people(period: Period, cur: Numbers, prev: Numbers) -> bytes | None:
    if "profiles_new" not in cur and "jobs_started" not in cur:
        return None
    when, versus = heading(period)
    p = Page("Соискатели и работодатели", f"{when} · {versus}")
    g = cur.get

    def d(k: str) -> str:
        c = change(g(k, 0), prev.get(k))
        return f" ({c[0]})" if c else ""

    if "profiles_new" in cur:
        p.section("Соискатели")
        p.rows([
            ("Новые профили", f"+{num(g('profiles_new', 0))}{d('profiles_new')}",
             f"всего с профилем {num(g('profiles_total', 0))}, фото добавили {num(g('photos_new', 0))}"),
            ("Отклики с профилем", f"{num(g('applied', 0))}{d('applied')}",
             f"от {num(g('applied_people', 0))} чел.; без профиля (просто перешли) {num(g('sent_plain', 0))}"
             + (f"; в боте {num(g('bot_apps', 0))}" if g("bot_apps") else "")),
            ("Переходы к работодателям", num(contacts(cur)),
             (f"WhatsApp и звонок {num(g('clicks_direct', 0))}, hh.kz {num(g('clicks_hh', 0))}, другое "
              f"{num(g('clicks_other', 0))}; по {num(g('clicks_vacancies', 0))} вакансиям")),
        ])
        p.section("Что сделали работодатели с откликами")
        p.rows([
            ("Открыли профиль", num(g("emp_opened", 0)), f"всего просмотров профилей {num(g('emp_views', 0))}"),
            ("Открыли телефон", num(g("emp_phone", 0)), ""),
            ("Пригласили / отказали", f"{num(g('emp_invited', 0))} / {num(g('emp_rejected', 0))}",
             f"написали соискателю {num(g('emp_messages', 0))} раз" + (f"; наняли {num(g('hired', 0))}" if g("hired") else "")),
        ])
        p.section("Бот соискателям")
        p.rows([
            ("Сообщений ушло", num(g("bot_sent", 0)), f"из них подборок вакансий {num(g('bot_digests', 0))}"),
            ("Не дошло", f"{num(g('bot_undelivered_people', 0))} чел.",
             f"заблокировали бота {noun(period)}: {num(g('bot_blocked_people', 0))}"),
        ])
    if "jobs_started" in cur:
        p.section("Работодатели и деньги")
        p.rows([
            ("Начали вакансию", num(g("jobs_started", 0)),
             f"от {num(g('emp_started', 0))} чел.; форму на сайте открыли {num(g('form_open', 0))} раз"),
            ("Опубликовано", num(g("jobs_approved", 0)), ""),
            ("Оплаты", f"{num(g('paid', 0))} на {num(g('paid_sum', 0))} ₸", ""),
        ])
    return p.png()


def page_site(period: Period, cur: Numbers, prev: Numbers) -> bytes | None:
    from vacante.report import SITE_MAP_SINCE, short

    g = cur.get
    if "site_users" not in cur and not g("u_app_people") and "google_impressions" not in cur:
        return None
    when, versus = heading(period)
    p = Page("Сайт, приложение, поиск", f"{when} · {versus}")
    if "site_users" in cur:
        users = g("site_users", 0)
        p.section(f"Сайт: {num(users)} чел.")
        direct = max(0.0, g("src_direct", 0) - g("src_chatgpt", 0))
        known = g("src_chatgpt", 0) + g("src_google", 0) + direct
        p.segments([("ChatGPT", g("src_chatgpt", 0), "#257de0", None), ("Google", g("src_google", 0), "#f47230", None),
                    ("Прямые и Telegram", direct, "#00b894", None),
                    ("Другие", max(0.0, users - known), "#f2a600", None)])
        rows = []
        if g("site_vacancy_users"):
            rows.append(("Вакансий открыли", num(g("site_vacancy_views", 0)),
                         f"в среднем {num(g('site_vacancy_views', 0) / g('site_vacancy_users', 1))} на человека"))
        if g("site_contact_users"):
            rows.append(("Нажали контакт работодателя", f"{num(g('site_contact_users', 0))} чел.",
                         f"{share(g('site_contact_users', 0), users)} от людей на сайте"))
        if period.end >= SITE_MAP_SINCE:
            since = f", считается с {short(SITE_MAP_SINCE)}" if period.start < SITE_MAP_SINCE else ""
            rows.append(("Открыли карту", f"{num(g('site_map_users', 0))} чел.",
                         f"{share(g('site_map_users', 0), users)} от людей на сайте{since}"))
        p.rows(rows)
    if g("u_app_people"):
        base = g("u_app_people", 0)
        p.section(f"Как пользуются приложением ({num(base)} чел.)")
        p.bars([
            ("Лента вакансий", g("u_feed_people", 0), 0),
            ("Листали дальше 5 карточек", g("u_scroll_people", 0), 0),
            ("Свайпом («тиндер»)", g("u_swipe_people", 0), g("u_swipe_actions", 0)),
            ("Открыли вакансию целиком", g("u_details_people", 0), g("u_details_actions", 0)),
            ("Карта", g("u_map_people", 0), 0),
            ("Фильтры", g("u_filters_people", 0), 0),
            ("«Рядом с домом»", g("u_near_people", 0), 0),
            ("Сохранили сердечком", g("u_save_people", 0), g("u_save_actions", 0)),
            ("Окно отклика", g("u_apply_people", 0), 0),
        ], base)
        avg = g("u_feed_actions", 0) / g("u_feed_people", 1) if g("u_feed_people") else 0
        since = g("usage_since")
        p.note(f"В среднем {num(avg)} карточек в ленте на человека."
               + (f" Считается с {short(date.fromordinal(int(since)))}." if since and since > period.start.toordinal() else ""))
    search = []
    for k, name in (("google", "Google"), ("bing", "Bing")):
        if f"{k}_impressions" not in cur:
            continue
        c = change(g(f"{k}_impressions", 0), prev.get(f"{k}_impressions"))
        when_k = f" за {short(date.fromordinal(int(g(f'{k}_date', 0))))}" if period.kind == "day" and g(f"{k}_date") else ""
        search.append((f"{name}{when_k}: показы", f"{num(g(f'{k}_impressions', 0))}" + (f" ({c[0]})" if c else ""),
                       f"кликов {num(g(f'{k}_clicks', 0))}"))
    if search:
        p.section("Поиск")
        p.rows(search)
    return p.png()


def render(period: Period, cur: Numbers, prev: Numbers, missing: list[str]) -> list[bytes]:
    """PNG-карточки отчёта по порядку; пустые (источник не ответил) пропускаются."""
    pages: list[bytes | None] = [page_main(period, cur, prev, missing)]
    if "vac_new" in cur:
        pages.append(page_sources(period, cur, prev))
        pages.append(page_cities(period, cur))
    if any(k.startswith("ch_") and k.endswith("_subs") for k in cur):
        pages.append(page_channels(period, cur))
    pages.append(page_people(period, cur, prev))
    pages.append(page_site(period, cur, prev))
    return [x for x in pages if x]
