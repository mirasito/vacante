"""Мультик дня: серия episodes/<ГГГГ-ММ-ДД>-<имя>.json → голос SpeechKit → таймлайн → кадры (render.mjs) → звук (sound.py).

python content/cartoon/cartoon.py today [--date ГГГГ-ММ-ДД]     имя серии на сегодня по Астане (пусто — серии нет)
python content/cartoon/cartoon.py next [--date ГГГГ-ММ-ДД]      ближайшая серия с сегодняшней (предпросмотр на ветке)
python content/cartoon/cartoon.py check [СЕРИЯ ...] [--data DIR]  проверить серии: сцены, тексты, цифры из данных, повторы
python content/cartoon/cartoon.py voice СЕРИЯ [--data DIR]        озвучить реплики (кэш voice-cache/<язык>/<хэш>.wav)
python content/cartoon/cartoon.py build СЕРИЯ ЯЗЫК OUT [--data DIR] [--stand-in DIR]
                                                                  OUT/timeline.json, voice.wav, caption.txt

Серия — список кадров-сцен {"scene", общие поля, "ru": {...}, "kk": {...}}: в языковой части реплика "say"
(или "lines": [{"who", "say"}] — диалог) и надписи сцены. Говорят hero (герой vacante), boss (работодатель:
"boss": "chef" — повар в колпаке) и friend (подруга); голоса — voice.json. Ударение — U+0301 после гласной.
Повторы: у серии "topic" — о чём она (никогда не повторяется) и "feature" — что из vacante показывает (одно и то же —
не чаще раза в FEATURE_GAP дней). Сверяем серии с сегодняшней со всеми остальными и с мультиками, которые уже вышли
вне серий (released.json); серии прошлых дней не сверяем между собой — они уже вышли.
Цифры из вакансий подставляются при сборке, чтобы не устаревали: {shift:повар} — медиана оплаты за смену,
{month:курьер} — медиана за месяц, {perk:Без опыта} — сколько вакансий с отметкой (вниз до сотен), {count:shift}
— сколько вакансий с оплатой за смену, {sched:2/2} — сколько вакансий с графиком 2/2 (5/2, 6/1, night — ночные).
Данные — vacancies.json из ветки data (папка --data).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import statistics
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "kit"))
import tts

FPS = 30
LEAD, LINE_GAP, GAP, TAIL, MIN_SHOT = 0.2, 0.22, 0.3, 1.6, 1.4  # секунды
TRANS_LEAD = {"rewind": 0.85, "whip": 0.2, "flash": 0.15, "cut": 0.08}  # до первой реплики сцены: переход (cartoon.js TRANS)
MOOD_KEYS = {"heroMood": "hero", "bossMood": "boss", "friendMood": "friend"}  # у реплики: настроение с её начала
VOICE_KEYS = ("role", "speed", "tone")  # у реплики: свой тон/скорость голоса поверх voice.json
MUSIC, MUSIC_TURN = "comical", "happy-times"  # музыка серии по умолчанию (sounds/manifest.json), после поворота — светлее
LANGS = ("ru", "kk")
WHO = ("hero", "boss", "friend")
ASTANA = timezone(timedelta(hours=5))
FORBIDDEN = ("11 000", "11000", "бесплатно", "тегін")  # Мирас: без «11 000» и «Бесплатно» в мультиках
PHONE_FIELDS = {"filter": ("chips", "cards"), "feed": ("cards",), "notify": ("items",), "chat": ("bubbles",),
                "apply": ("cards", "button", "done"), "map": ()}
REQUIRED = {"hook": ("title",), "street": (), "bus": (), "phone": ("screen",), "place": ("notice",), "dialog": (),
            "money": ("value", "label"), "bars": ("rows", "label"), "calendar": ("days",), "versus": ("left", "right"),
            "list": ("items",), "think": ("thought",), "win": ("badge",), "end": ("pill",)}
MIN_SAMPLE = 8  # медиана только если вакансий с зарплатой не меньше
FEATURE_GAP = 7  # дней: одна и та же функция vacante в мультике не чаще раза в неделю
# Охват (правила Instagram Agent Skill, .claude/skills/cartoon-reach): хук — до 3 секунд, надпись — до 6 слов,
# без приветствий и «в этом видео»; в конце одна просьба; подпись начинается с хука, хештеги — последним абзацем.
HOOK_MAX = 3.0  # секунд от начала ролика до конца первой реплики
CPS = {"ru": 19.0, "kk": 18.0}  # знаков в секунду: ermil и madi на скорости 1.1 (замер 12.12: 2026-12-12-grafik-2-2 — 3,1 и 3,6 с)
HOOK_WORDS = 6
CAPTION_PREVIEW = 125  # столько знаков подписи Instagram показывает до «… ещё»
HOOK_BANNED = re.compile(r"привет|здравствуй|в этом видео|до конца|досмотри|\bстоп\b|подпиш|сәлем|осы видео|соңына дейін|жазыл", re.I)
ASKS = {r"\bотправь\b|\bперешли\b|жібер\b": "отправить", r"\bсохрани\b|сақта(п қой|\b)": "сохранить",
        r"коммент|пікір": "комментарий", r"подпиш|жазыл": "подписаться"}  # жібер\b — не «жібердің»
SLUG = re.compile(r"[a-z0-9]+(-[a-z0-9]+)*")
SCHEDS = ("2/2", "5/2", "6/1")  # графики фильтра в приложении (app/src/feed.ts SCHEDS), плюс night — ночные
NIGHT = re.compile(r"ноч|түн", re.I)


def note(level: str, text: str) -> None:
    print(f"::{level} title=Мультик дня::" + text.replace("%", "%25").replace("\n", "%0A"))


def episode_path(ep: str) -> Path:
    p = HERE / "episodes" / f"{ep}.json"
    if not p.exists():
        raise SystemExit(f"нет серии {ep} (content/cartoon/episodes/{ep}.json)")
    return p


def load(ep: str) -> dict:
    return json.loads(episode_path(ep).read_text("utf-8"))


def all_episodes() -> list[str]:
    return sorted(p.stem for p in (HERE / "episodes").glob("*.json"))


def today(date: str | None = None) -> str:
    day = date or datetime.now(ASTANA).date().isoformat()
    return next((e for e in all_episodes() if e.startswith(day + "-")), "")


def upcoming(date: str | None = None) -> str:
    """Ближайшая серия начиная с сегодняшней (для предпросмотра на ветке); нет — последняя."""
    day = date or datetime.now(ASTANA).date().isoformat()
    eps = all_episodes()
    return next((e for e in eps if e[:10] >= day), eps[-1] if eps else "")


def cast(lang: str) -> dict:
    return json.loads((HERE / "voice.json").read_text("utf-8"))[lang]


def line_cfg(cfgs: dict, ln: dict) -> dict:
    """Голос реплики: персонаж из voice.json и, если задано у реплики, свой role/speed. tone (sad, stern, flat…) —
    тон по смыслу: роль голоса для него берётся из tones персонажа в voice.json (у разных голосов разные роли);
    нет такого тона у голоса — обычная роль персонажа."""
    cfg = {**cfgs[ln.get("who", "hero")], **{k: ln[k] for k in VOICE_KEYS if k in ln and k != "tone"}}
    tones = cfg.pop("tones", {})
    if ln.get("tone") in tones and "role" not in ln:
        cfg["role"] = tones[ln["tone"]]
    return cfg


def key(text: str, cfg: dict) -> str:
    return hashlib.sha1(json.dumps([text, cfg], ensure_ascii=False, sort_keys=True).encode()).hexdigest()[:12]


# ---------- цифры из вакансий ----------
def _mid(v: dict) -> float | None:
    a, b = v.get("salary_min"), v.get("salary_max")
    return (a + b) / 2 if a and b else (a or b)


def _title(v: dict) -> str:
    return (v.get("title") or "").split(",")[0].strip().lower()


def _num(n: float) -> str:
    """15500 → «15 500» с неразрывным узким пробелом: субтитры не рвут число."""
    return f"{int(n):,}".replace(",", "\u00a0")


def facts(data_dir: Path | None) -> dict[str, str]:
    """Подстановки {shift:повар}, {month:курьер}, {perk:Без опыта}, {count:shift}, {sched:2/2} по vacancies.json."""
    if not data_dir:
        return {}
    vacs = json.loads((data_dir / "vacancies.json").read_text("utf-8"))
    out: dict[str, str] = {}
    pay: dict[tuple[str, str], list[float]] = {}
    for v in vacs:
        m = _mid(v)
        if m and v.get("salary_period") in ("day", "month"):
            pay.setdefault((v["salary_period"], _title(v)), []).append(m)
    for (period, title), xs in pay.items():
        if len(xs) >= MIN_SAMPLE:
            step = 500 if period == "day" else 5000
            out[f"{'shift' if period == 'day' else 'month'}:{title}"] = _num(round(statistics.median(xs) / step) * step)
    def floor(n: int) -> int:  # «больше 400»: вниз до сотен, меньше сотни — до десятков
        return n // 100 * 100 if n >= 100 else n // 10 * 10

    perks: dict[str, int] = {}
    for v in vacs:
        for p in v.get("perks") or []:
            perks[p] = perks.get(p, 0) + 1
    for p, n in perks.items():
        out[f"perk:{p}"] = _num(floor(n))
    out["count:shift"] = _num(floor(sum(1 for v in vacs if v.get("salary_period") == "day")))
    for sc in SCHEDS:  # как фильтр «График» в приложении: график вакансии содержит «2/2»
        out[f"sched:{sc}"] = _num(floor(sum(1 for v in vacs if sc in (v.get("schedule") or ""))))
    out["sched:night"] = _num(floor(sum(1 for v in vacs if NIGHT.search(f"{v.get('schedule') or ''} {(v.get('text') or '')[:200]}"))))
    return out


PLACEHOLDER = re.compile(r"\{([a-z]+:[^{}]+)\}")


def fill(obj, values: dict[str, str], missing: set[str]):
    """Подставить цифры во все строки серии; неизвестные имена собираются в missing."""
    if isinstance(obj, str):
        def sub(m: re.Match) -> str:
            k = m.group(1)
            if k in values:
                return values[k]
            missing.add(k)
            return m.group(0)
        return PLACEHOLDER.sub(sub, obj)
    if isinstance(obj, list):
        return [fill(x, values, missing) for x in obj]
    if isinstance(obj, dict):
        return {k: fill(v, values, missing) for k, v in obj.items()}
    return obj


# 14.12 TikTok вынес аккаунту предупреждения «мошенничество / введение в заблуждение» по мультикам. Чего не должно быть
# в ролике и подписи: «ссылка в профиле» (призыв перейти по ссылке), «все вакансии (Казахстана)» (недоказуемое обещание),
# тревожный значок «!». Старые серии написаны с ними, поэтому при сборке это вырезается: оборот «, ссылка в профиле»
# убирается из фразы, предложение про ссылку целиком, «все вакансии» становится просто «вакансии».
LINK_CLAUSE = re.compile(r",\s*(?:ссылка в профиле|сілтеме профильде)", re.I)
LINK_SENTENCE = re.compile(r"[^.!?\n]*(?:ссылк\w* в профиле|сілтеме профильде|профильдегі сілтеме\w*)[^.!?\n]*[.!?]?", re.I)
ALL_VACANCIES = re.compile(r"\b(?:(в)се вакансии(?: казахстана)?|(?:қазақстанның )?(б)арлық (вакансия\w*))", re.I)
RISKY_FIELDS = ("tagline",)  # «Все вакансии Казахстана» под логотипом
RISKY_ICONS = ("alert",)


def tame(text: str) -> str:
    """Текст без «ссылки в профиле» и «всех вакансий Казахстана» (см. выше)."""
    def plain_vacancies(m: re.Match) -> str:
        word = "вакансии" if m.group(1) else m.group(3)
        first = m.group(1) or m.group(2)
        return word[0].upper() + word[1:] if first.isupper() else word
    text = ALL_VACANCIES.sub(plain_vacancies, LINK_SENTENCE.sub(" ", LINK_CLAUSE.sub("", text)))
    return re.sub(r"[ \t]+\n", "\n", re.sub(r"[ \t]{2,}", " ", text)).strip(" \t")


def _tame(obj):
    if isinstance(obj, str):
        return tame(obj)
    if isinstance(obj, list):
        return [_tame(x) for x in obj]
    if isinstance(obj, dict):
        return {k: _tame(v) for k, v in obj.items()}
    return obj


def shots(ep: dict, lang: str) -> list[dict]:
    """Сцены на языке lang: общие поля + языковые, реплики списком lines [{who, say}]."""
    res = []
    for sh in ep["shots"]:
        p = {k: v for k, v in sh.items() if k not in LANGS}
        p.update(sh.get(lang) or {})
        lines = p.pop("lines", None)
        if lines is None:
            one = {k: p.pop(k) for k in ("punch", "react", "pause", *VOICE_KEYS, *MOOD_KEYS) if k in p}
            lines = [{"who": p.pop("who", "hero"), "say": p.pop("say"), **one}] if p.get("say") else []
        p.pop("say", None)
        for f in RISKY_FIELDS:
            p.pop(f, None)
        if p.get("icon") in RISKY_ICONS:
            p.pop("icon")
        p = _tame(p)
        p["lines"] = [ln for ln in _tame(lines) if ln.get("say")]
        res.append(p)
    return res


def caption(ep: dict, lang: str, values: dict[str, str]) -> str:
    return tame(fill(ep["caption"][lang], values, set())).strip() + "\n"


def plain(say: str) -> str:
    """Текст субтитра: без знаков ударения."""
    return say.replace("́", "")


def spoken(say: str) -> str:
    """Текст для SpeechKit: число целиком («15 500» → «15500»), иначе синтез читает разряды отдельно."""
    return re.sub(r"(?<=\d)[\u00a0 ](?=\d{3}\b)", "", say)


def chunks(text: str, t0: float, t1: float, max_chars: int = 22) -> list[dict]:
    """Субтитры кусками по 2–4 слова, время куска пропорционально числу букв.
    Не рвём короткие «названия», число с разрядами («15 500») и не оставляем предлог в конце куска."""
    words: list[str] = []
    for w in text.split(" "):
        if not w:
            continue
        if words and ((words[-1].startswith("«") and "»" not in words[-1] and len(words[-1]) + len(w) < max_chars)
                      or (re.fullmatch(r"\d{3}\D*", w) and re.search(r"\d$", words[-1]))):
            words[-1] += " " + w
        else:
            words.append(w)
    out, cur = [], ""
    for w in words:
        if cur and len(cur) + 1 + len(w) > max_chars:
            head, _, last = cur.rpartition(" ")
            if head and (len(last) <= 2 or last == "—"):
                out.append(head)
                cur = f"{last} {w}"
            else:
                out.append(cur)
                cur = w
        else:
            cur = f"{cur} {w}".strip()
        if cur.endswith((".", "?", "!", "…")):  # конец фразы — новый кусок; короткий хвост фразы — к предыдущему
            if len(cur) < 8 and out and len(out[-1]) + len(cur) < max_chars + 8:
                out[-1] += " " + cur
            else:
                out.append(cur)
            cur = ""
    if cur:
        out.append(cur)
    if len(out) > 1 and len(out[-1]) <= 6:
        out[-2:] = [out[-2] + " " + out[-1]]
    total = sum(len(c) + 2 for c in out) or 1
    res, t = [], t0
    for c in out:
        d = (t1 - t0) * (len(c) + 2) / total
        res.append({"text": c, "t0": round(t, 3), "t1": round(t + d, 3)})
        t += d
    return res


# ---------- повторы ----------
def released() -> list[dict]:
    """Мультики, которые вышли вне серий episodes/: {date, name, topic, feature}."""
    p = HERE / "released.json"
    return json.loads(p.read_text("utf-8")) if p.exists() else []


def repeats(ep_id: str, day: str | None = None) -> list[str]:
    """Чем серия повторяет другие: та же тема, что у более ранней, — всегда ошибка, та же функция — если ближе
    FEATURE_GAP дней (в обе стороны). Серии раньше day (по умолчанию сегодня по Астане) уже вышли — их не проверяем."""
    day = day or datetime.now(ASTANA).date().isoformat()
    if ep_id[:10] < day:
        return []
    me, d0 = load(ep_id), datetime.fromisoformat(ep_id[:10])
    others = [(e[:10], f"серии {e}", load(e), e < ep_id) for e in all_episodes() if e != ep_id]
    others += [(r["date"], f"мультике «{r['name']}» ({r['date']})", r, True) for r in released()]
    errs: list[str] = []
    for date, name, other, before in others:
        gap = abs((datetime.fromisoformat(date) - d0).days)
        if before and me.get("topic") and me.get("topic") == other.get("topic"):
            errs.append(f"тема «{me['topic']}» уже была в {name}")
        elif me.get("feature") and me.get("feature") == other.get("feature") and gap < FEATURE_GAP:
            errs.append(f"«{me['feature']}» уже показываем в {name}: между ними {gap} дн., нужно не меньше {FEATURE_GAP}")
    return errs


# ---------- охват ----------
def hook_secs(say: str, lang: str) -> float:
    """Сколько секунд займёт хук: вступление + текст по скорости голоса; число читается словами (~10 знаков)."""
    text = re.sub(r"\{[^{}]+\}|\d+(?:[  ]\d{3})*", "x" * 10, plain(say))
    return LEAD + len(text) / CPS[lang]


def reach(ep_id: str, day: str | None = None) -> list[str]:
    """Замечания по охвату (не ошибки: ролик всё равно соберётся). Серии раньше day уже вышли — их не смотрим."""
    day = day or datetime.now(ASTANA).date().isoformat()
    if ep_id[:10] < day:
        return []
    ep, notes = load(ep_id), []
    for lang in LANGS:
        sh = shots(ep, lang)
        hook, end = sh[0], sh[-1]
        say = " ".join(ln["say"] for ln in hook["lines"])
        secs = hook_secs(say, lang)
        if secs > HOOK_MAX:
            notes.append(f"{lang}: хук «{plain(say)}» ~{secs:.1f} с — нужно до {HOOK_MAX:.0f} с, сократите")
        if HOOK_BANNED.search(say) or HOOK_BANNED.search(str(hook.get("title", ""))):
            notes.append(f"{lang}: в хуке приветствие или «досмотри/в этом видео» — начинайте сразу с сути")
        if len(str(hook.get("title", "")).split()) > HOOK_WORDS:
            notes.append(f"{lang}: надпись хука длиннее {HOOK_WORDS} слов")
        asks = {v for ln in end["lines"] for k, v in ASKS.items() if re.search(k, ln["say"].lower())}
        if len(asks) > 1:
            notes.append(f"{lang}: в конце просьб {len(asks)} ({', '.join(sorted(asks))}) — оставьте одну")
        body, _, tags = ep["caption"][lang].strip().rpartition("\n\n")
        if "#" in body or not body.strip():
            notes.append(f"{lang}: подпись начинается с хука (первые {CAPTION_PREVIEW} знаков видны до «… ещё»), хештеги — последним абзацем")
    return notes


# ---------- проверка ----------
def check(ep_id: str, values: dict[str, str] | None = None) -> list[str]:
    """Ошибки серии (пустой список — всё хорошо). values — цифры из данных; None — подстановки не проверять."""
    errs: list[str] = []
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}-[a-z0-9-]+", ep_id):
        errs.append("имя файла: ГГГГ-ММ-ДД-латиница-через-дефис")
    ep = load(ep_id)
    for k in ("title", "caption"):
        for lang in LANGS:
            if not (ep.get(k) or {}).get(lang):
                errs.append(f"нет {k}.{lang}")
    for k in ("topic", "feature"):
        if not SLUG.fullmatch(str(ep.get(k) or "")):
            errs.append(f"нет {k}: латиница через дефис (topic — о чём серия, feature — что из vacante показывает)")
    errs += repeats(ep_id)
    if not ep.get("shots"):
        return errs + ["нет сцен"]
    if ep["shots"][-1].get("scene") != "end":
        errs.append("последняя сцена должна быть end")
    for lang in LANGS:
        missing: set[str] = set()
        sh_list = fill(shots(ep, lang), values or {}, missing)
        if values is not None and missing:
            errs.append(f"{lang}: нет данных для {', '.join(sorted(missing))}")
        chars = 0
        for i, p in enumerate(sh_list, 1):
            sc = p.get("scene")
            if sc not in REQUIRED:
                errs.append(f"{lang} сцена {i}: неизвестная сцена {sc!r}")
                continue
            need = REQUIRED[sc] + (PHONE_FIELDS.get(p.get("screen"), ()) if sc == "phone" else ())
            if sc == "phone" and p.get("screen") not in PHONE_FIELDS:
                errs.append(f"{lang} сцена {i}: screen одно из {', '.join(PHONE_FIELDS)}")
            for f in need:
                if p.get(f) in (None, "", []):
                    errs.append(f"{lang} сцена {i} ({sc}): нет поля {f}")
            for ln in p["lines"]:
                if ln.get("who", "hero") not in WHO:
                    errs.append(f"{lang} сцена {i}: who одно из {', '.join(WHO)}")
                if len(ln.get("say", "")) > 240:
                    errs.append(f"{lang} сцена {i}: реплика длиннее 240 знаков")
                chars += len(plain(ln.get("say", "")))
        blob = json.dumps([sh_list, ep["caption"][lang], ep["title"][lang]], ensure_ascii=False).lower()
        errs += [f"{lang}: «{w}» в тексте нельзя" for w in FORBIDDEN if w in blob]
        if chars > 600:
            errs.append(f"{lang}: реплик {chars} знаков — ролик выйдет длиннее 45 секунд")
    return errs


# ---------- голос ----------
def cache_dir(lang: str) -> Path:
    return HERE / "voice-cache" / lang


def voice(ep_id: str, values: dict[str, str]) -> int:
    ep, todo = load(ep_id), []
    for lang in LANGS:
        cfgs = cast(lang)
        for p in fill(shots(ep, lang), values, set()):
            for ln in p["lines"]:
                cfg = line_cfg(cfgs, ln)
                path = cache_dir(lang) / f"{key(spoken(ln['say']), cfg)}.wav"
                if not path.exists():
                    todo.append((lang, cfg, spoken(ln["say"]), path))
    if not todo:
        print("новых реплик нет")
        return 0
    if not os.environ.get("YANDEX_TTS_API_KEY"):
        note("warning", f"{len(todo)} реплик ждут озвучки, а секрета YANDEX_TTS_API_KEY нет")
        return 1
    for lang, cfg, say, path in todo:
        x = np.frombuffer(tts.synth(say, cfg["voice"], cfg.get("role"), cfg.get("speed"), cfg.get("model")), dtype="<i2").astype(np.float32) / 32768
        x = tts.trim(x, tts.SR)
        tts.write_wav(path, x)
        print(f"{lang} {path.stem}: {len(x) / tts.SR:.2f} с — {say}")
    return 0


# ---------- время слов (субтитры по словам) ----------
VOWELS = set("аеёиоуыэюяәіөұүaeiouy")


def word_times(text: str, x: np.ndarray, sr: int, at: float) -> list[dict]:
    """Когда звучит каждое слово реплики: голос делится на куски по паузам ≥ 0,12 с; если кусков столько же, сколько
    фраз между знаками препинания, — фраза на кусок, внутри фразы (или по всему голосу) время делится по слогам."""
    words = [w for w in text.split(" ") if w]
    if not words:
        return []
    hop = max(1, sr // 100)
    n = max(1, len(x) // hop)
    e = np.sqrt(np.add.reduceat(x[:n * hop] ** 2, np.arange(0, n * hop, hop)) / hop)
    voiced = e > max(float(e.max()) * 0.08, 1e-4)
    segs, i = [], 0
    while i < n:
        if voiced[i]:
            j = i
            while j < n and (voiced[j] or (j + 12 < n and voiced[j:j + 12].any())):
                j += 1
            segs.append((i, j))
            i = j
        else:
            i += 1
    if not segs:
        segs = [(0, n)]
    phrases, cur = [], []
    for w in words:
        cur.append(w)
        if re.search(r"[.,!?…:;—]$", w):
            phrases.append(cur)
            cur = []
    if cur:
        phrases.append(cur)
    groups = list(zip(phrases, segs)) if len(phrases) == len(segs) else [(words, (segs[0][0], segs[-1][1]))]
    out = []
    for ws, (a, b) in groups:
        wt = [max(1, sum(ch in VOWELS for ch in w.lower())) for w in ws]
        total, acc = sum(wt), 0
        for w, k in zip(ws, wt):
            t0 = a + (b - a) * acc / total
            acc += k
            t1 = a + (b - a) * acc / total
            out.append({"w": w, "t0": round(at + t0 * hop / sr, 3), "t1": round(at + t1 * hop / sr, 3)})
    return out


def gap_after(ln: dict) -> float:
    """Пауза после реплики: pause, а если камера показывает реакцию (react) — не меньше неё."""
    return max(float(ln.get("pause", LINE_GAP)), float(ln.get("react", 0)))


def _sfx_list(v) -> list[dict]:
    if not v:
        return []
    return [{"name": e, "at": "end"} if isinstance(e, str) else e for e in (v if isinstance(v, list) else [v])]


# ---------- таймлайн ----------
def build(ep_id: str, lang: str, out: Path, values: dict[str, str], stand_in: Path | None = None) -> dict:
    ep, cfgs = load(ep_id), cast(lang)
    missing: set[str] = set()
    sh_list = fill(shots(ep, lang), values, missing)
    if missing:
        raise SystemExit(f"нет данных для {', '.join(sorted(missing))} — передайте --data")
    spare = sorted(stand_in.glob("*.wav")) if stand_in else []
    parts: list[tuple[float, np.ndarray, str]] = []
    res, t, k = [], 0.0, 0
    for i, p in enumerate(sh_list):
        t0, tl = t, t + (LEAD if i == 0 else TRANS_LEAD.get(p.get("trans", "whip"), 0.2))
        lines, sfx = [], []
        for ln in p["lines"]:
            who = ln.get("who", "hero")
            path = cache_dir(lang) / f"{key(spoken(ln['say']), line_cfg(cfgs, ln))}.wav"
            if not path.exists():
                if not spare:
                    raise SystemExit(f"нет озвучки «{ln['say']}» ({lang}) — сначала cartoon.py voice")
                path, k = spare[k % len(spare)], k + 1
            x, sr = tts.read_wav(path)
            if sr != tts.SR:
                x = np.interp(np.arange(0, len(x), sr / tts.SR), np.arange(len(x)), x).astype(np.float32)
            d = len(x) / tts.SR
            moods = {w: ln[k] for k, w in MOOD_KEYS.items() if k in ln}
            lines.append({"who": who, "t0": round(tl, 3), "t1": round(tl + d, 3), "chunks": chunks(plain(ln["say"]), tl, tl + d),
                          "words": word_times(plain(ln["say"]), x, tts.SR, tl), "clip": str(path),
                          **({"moods": moods} if moods else {}), **{k: ln[k] for k in ("punch", "react") if k in ln}})
            for e in _sfx_list(ln.get("sfx")):
                at = e.get("at", "end")
                sfx.append({"name": e["name"], "gain": e.get("gain", 1),
                            "t": round(tl + d if at == "end" else tl if at == "start" else tl + float(at), 3)})
            parts.append((tl, x, who))
            tl += d + gap_after(ln)
        last_gap = gap_after(p["lines"][-1]) if p["lines"] else 0
        end = max((tl - last_gap if lines else t0) + max(GAP, last_gap) + float(p.get("hold", 0)), t0 + float(p.get("min", MIN_SHOT)))
        if i == len(sh_list) - 1:
            end += TAIL
        for e in _sfx_list(p.get("sfx")):  # звуки сцены: at — секунды от начала сцены, start:N / end:N — начало/конец N-й реплики
            at = str(e.get("at", 0))
            if ":" in at or at == "end":
                kind, _, n = at.partition(":")
                ln = lines[int(n) - 1] if n else lines[-1]
                when = ln["t0"] if kind == "start" else ln["t1"]
            else:
                when = t0 + float(at)
            sfx.append({"name": e["name"], "gain": e.get("gain", 1), "t": round(when, 3)})
        res.append({**{k2: v for k2, v in p.items() if k2 not in ("lines", "sfx")}, "lines": lines, "sfx": sfx,
                    "t0": round(t0, 3), "t1": round(end, 3)})
        t = end
    n = int(t * tts.SR) + 1
    mix, tracks = np.zeros(n, np.float32), {}
    for at, x, who in parts:
        a = int(at * tts.SR)
        mix[a:a + len(x)] += x[:n - a]
        tracks.setdefault(who, np.zeros(n, np.float32))[a:a + len(x)] += x[:n - a]
    turn = next((s["t0"] for s in res if s.get("turn")), None)
    if turn is None:  # музыка светлеет с первой радостной сцены после грустных
        moods = [s.get("mood") == "happy" or s["scene"] in ("win", "end", "money") for s in res]
        turn = next((res[j]["t0"] for j in range(1, len(res)) if moods[j] and not all(moods[:j])), 0.0)
    out.mkdir(parents=True, exist_ok=True)
    tts.write_wav(out / "voice.wav", mix)
    timeline = {"id": ep_id, "lang": lang, "title": ep["title"][lang], "fps": FPS, "dur": round(t, 3), "shots": res,
                "mouth": {who: tts.mouth(x, tts.SR, FPS) for who, x in tracks.items()},
                "turn": round(turn, 3), "end": res[-1]["t0"], "cover": round(min(res[0]["t1"] - 0.2, 1.2), 3),
                "music": ep.get("music", MUSIC), "music_turn": ep.get("music_turn", MUSIC_TURN),
                "stand_in": bool(k)}
    (out / "timeline.json").write_text(json.dumps(timeline, ensure_ascii=False), "utf-8")
    if res[0]["lines"] and res[0]["lines"][-1]["t1"] > HOOK_MAX and not k:
        note("warning", f"{ep_id}-{lang}: хук звучит {res[0]['lines'][-1]['t1']:.1f} с — для охвата нужно до {HOOK_MAX:.0f} с")
    (out / "caption.txt").write_text(caption(ep, lang, values), "utf-8")
    return timeline


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    td = sub.add_parser("today")
    td.add_argument("--date")
    nx = sub.add_parser("next")
    nx.add_argument("--date")
    ck = sub.add_parser("check")
    ck.add_argument("eps", nargs="*")
    ck.add_argument("--data", type=Path)
    v = sub.add_parser("voice")
    v.add_argument("ep")
    v.add_argument("--data", type=Path)
    b = sub.add_parser("build")
    b.add_argument("ep")
    b.add_argument("lang", choices=LANGS)
    b.add_argument("out", type=Path)
    b.add_argument("--data", type=Path)
    b.add_argument("--stand-in", type=Path)
    args = ap.parse_args(argv)
    if args.cmd in ("today", "next"):
        print(today(args.date) if args.cmd == "today" else upcoming(args.date))
        return 0
    values = facts(args.data)
    if args.cmd == "check":
        bad = 0
        for ep in args.eps or all_episodes():
            errs = check(ep, values if args.data else None)
            for e in errs:
                note("error", f"{ep}: {e}")
            for w in reach(ep):
                note("warning", f"{ep}: {w}")
            bad += bool(errs)
            print(f"{ep}: {'ошибок ' + str(len(errs)) if errs else 'ок'}")
        return 1 if bad else 0
    if args.cmd == "voice":
        return voice(args.ep, values)
    tl = build(args.ep, args.lang, args.out, values, args.stand_in)
    print(f"{args.ep}-{args.lang}: {tl['dur']:.1f} с, сцен {len(tl['shots'])}" + (" (черновой голос)" if tl["stand_in"] else ""))
    return 0


if __name__ == "__main__":
    sys.exit(main())
