"""Сводка по подписчикам бота для workflow «Статистика»: только числа, без chat_id и имён.
База бота (Cloudflare D1) читается только SELECT-запросами."""
import os
import sys

import httpx

sys.path.insert(0, os.getcwd())
from vacante.digest import D1  # noqa: E402

SINCE = os.environ.get("SINCE", "2026-11-01")
QUERIES = [
    ("подписчики: всего / активные (нажали «Готово» и не /stop)",
     "SELECT COUNT(*) AS total, SUM(active) AS active FROM subscribers"),
    ("по городам", "SELECT coalesce(city, 'весь КЗ') AS city, COUNT(*) AS total, SUM(active) AS active FROM subscribers GROUP BY 1 ORDER BY 2 DESC"),
    ("новые по дням с периода (UTC)",
     "SELECT date(created_at) AS day, COUNT(*) AS n, SUM(active) AS active FROM subscribers WHERE created_at >= ? GROUP BY 1 ORDER BY 1"),
    ("с фильтрами", "SELECT SUM(categories != '') AS with_categories, SUM(perks != '') AS with_perks, SUM(min_pay > 0) AS with_pay FROM subscribers WHERE active = 1"),
    ("воронка подписки с периода: до какого шага дошли (city — увидели вопрос о городе, cats — выбрали город, "
     "perks — открыли условия, done — нажали «Готово», stopped — остановили) / из них активны. «только /start» — ещё и все, "
     "кто пришёл до 2026-11-27: шаг тогда не записывался. Активные на city, cats, perks правят уже включённую подписку",
     "SELECT coalesce(setup, 'только /start') AS step, COUNT(*) AS total, SUM(active) AS active FROM subscribers "
     "WHERE created_at >= ? GROUP BY setup ORDER BY CASE coalesce(setup, '') WHEN '' THEN 0 WHEN 'city' THEN 1 "
     "WHEN 'cats' THEN 2 WHEN 'perks' THEN 3 WHEN 'done' THEN 4 ELSE 5 END"),
    ("напоминания о незаконченной подписке (подписчики с периода): отправлено / из них сейчас активны",
     "SELECT COUNT(*) AS nudged, SUM(active) AS active FROM subscribers WHERE nudged = 1 AND created_at >= ?"),
    ("модераторы (админы бота) и их подписка",
     "SELECT COUNT(*) AS admins, SUM(s.chat_id IS NOT NULL) AS subscribed, SUM(coalesce(s.active, 0)) AS active, "
     "group_concat(coalesce(s.city, 'весь КЗ') || ' / сферы: ' || coalesce(nullif(s.categories, ''), 'любые') || ' / от ' || coalesce(s.min_pay, 0), '; ') AS filters "
     "FROM admins a LEFT JOIN subscribers s ON s.chat_id = a.chat_id"),
    ("фильтры активных подписок (без chat_id; первая строка, если есть — модератор)",
     "SELECT (s.chat_id IN (SELECT chat_id FROM admins)) AS admin, coalesce(s.city, 'весь КЗ') AS city, s.categories, s.perks, s.min_pay "
     "FROM subscribers s WHERE s.active = 1 ORDER BY admin DESC"),
    ("работодатели: вакансии и смены по дням создания с периода (UTC+5, статус)",
     "SELECT date(created_at, '+5 hours') AS day, kind, status, COUNT(*) AS n, SUM(pro) AS pro, "
     "COUNT(DISTINCT employer_chat) AS employers FROM jobs WHERE created_at >= ? GROUP BY 1, 2, 3 ORDER BY 1, 2, 3"),
    ("работодатели: на каком вопросе бросили черновик (kind, step)",
     "SELECT kind, coalesce(step, '—') AS step, cancelled_at IS NOT NULL AS cancelled, COUNT(*) AS n FROM jobs "
     "WHERE status = 'draft' AND created_at >= ? GROUP BY 1, 2, 3 ORDER BY 4 DESC"),
    ("работодатели: как начали анкету с периода (filled: line — одним сообщением на первом экране, text — готовым "
     "текстом, link — ссылкой, file — файлом, ask — «по вопросам», — — ничего не прислали) → дошли до карточки, отправили",
     "SELECT kind, coalesce(filled, '—') AS filled, COUNT(*) AS jobs, SUM(step IS NULL) AS to_card, "
     "SUM(status != 'draft') AS sent FROM jobs WHERE created_at >= ? GROUP BY 1, 2 ORDER BY 3 DESC"),
    ("работодатели: брошенные черновики — подписан ли как соискатель, сек до последнего ответа, час (UTC+5)",
     "SELECT j.kind, coalesce(j.step, '—') AS step, (s.chat_id IS NOT NULL) AS seeker_sub, "
     "CAST(strftime('%s', j.updated_at) - strftime('%s', j.created_at) AS INTEGER) AS sec, "
     "strftime('%H', j.created_at, '+5 hours') AS hour, j.city IS NOT NULL AS has_city, "
     "(SELECT COUNT(*) FROM jobs o WHERE o.employer_chat = j.employer_chat AND o.status != 'draft') AS other_jobs "
     "FROM jobs j LEFT JOIN subscribers s ON s.chat_id = j.employer_chat "
     "WHERE j.status = 'draft' AND j.created_at >= ? ORDER BY j.created_at"),
    ("открыли анкету работодателя, но ищут работу (кнопка «Я ищу работу»), по дням и откуда",
     "SELECT day, came_from, n FROM role_switches WHERE day >= ? ORDER BY day"),
    ("напоминания о незаконченной вакансии: сколько напоминаний получила анкета / анкет / из них отправили на проверку",
     "SELECT nudged, COUNT(*) AS jobs, SUM(status NOT IN ('draft', 'payment')) AS finished FROM jobs "
     "WHERE nudged > 0 AND created_at >= ? GROUP BY 1 ORDER BY 1"),
    ("напоминания о незаконченной вакансии по дням: где остановились (empty, form, preview, payment), какое по счёту "
     "с нуля, что было (sent, blocked — бот заблокирован, go — «Продолжить» или «Оплатить», drop — «Не нужно»)",
     "SELECT day, stage, touch, action, n FROM nudges WHERE day >= ? ORDER BY day, stage, touch, action"),
    ("работодатели: откуда пришли (came_from) с периода",
     "SELECT coalesce(nullif(came_from, ''), '—') AS came_from, COUNT(*) AS jobs, COUNT(DISTINCT employer_chat) AS employers "
     "FROM jobs WHERE created_at >= ? GROUP BY 1 ORDER BY 2 DESC"),
    ("форма размещения на сайте: воронка по кнопке, с которой пришли (came_from), с периода: "
     "открыли / нажали «Я ищу работу» (seeker) / разобрали текст / проверили оформление / дошли до входа (login) / "
     "завели черновик / отправили",
     "SELECT came_from, SUM(n * (step = 'open')) AS open, SUM(n * (step = 'seeker')) AS seeker, SUM(n * (step = 'parse')) AS parse, "
     "SUM(n * (step = 'tidy')) AS tidy, SUM(n * (step = 'login')) AS login, "
     "SUM(n * (step = 'draft')) AS draft, SUM(n * (step = 'submit')) AS submit "
     "FROM form_events WHERE day >= ? GROUP BY 1 ORDER BY 2 DESC, 1"),
    ("форма размещения на сайте: та же воронка по источнику визита на сайт (via) с периода",
     "SELECT coalesce(nullif(via, ''), '—') AS via, SUM(n * (step = 'open')) AS open, SUM(n * (step = 'seeker')) AS seeker, "
     "SUM(n * (step = 'parse')) AS parse, SUM(n * (step = 'tidy')) AS tidy, SUM(n * (step = 'login')) AS login, "
     "SUM(n * (step = 'draft')) AS draft, SUM(n * (step = 'submit')) AS submit "
     "FROM form_events WHERE day >= ? GROUP BY 1 ORDER BY 2 DESC, 1"),
    ("работодатели: одобренные по дням одобрения с периода (UTC+5)",
     "SELECT date(approved_at, '+5 hours') AS day, kind, COUNT(*) AS n, SUM(pro) AS pro FROM jobs "
     "WHERE approved_at >= ? GROUP BY 1, 2 ORDER BY 1, 2"),
    ("отклики в боте по дням с периода (UTC+5, вид вакансии)",
     "SELECT date(a.created_at, '+5 hours') AS day, coalesce(j.kind, '?') AS kind, COUNT(*) AS n, "
     "COUNT(DISTINCT a.chat_id) AS people, SUM(a.attended = 1) AS attended, SUM(a.attended = 0) AS no_show "
     "FROM applications a LEFT JOIN jobs j ON j.id = a.job_id WHERE a.created_at >= ? GROUP BY 1, 2 ORDER BY 1, 2"),
    ("оплаты по дням с периода (UTC+5; invoice 1 — счёт на компанию вместо перевода на Kaspi)",
     "SELECT date(created_at, '+5 hours') AS day, kind, status, amount, invoice IS NOT NULL AS invoice, COUNT(*) AS n FROM payments "
     "WHERE created_at >= ? GROUP BY 1, 2, 3, 4, 5 ORDER BY 1"),
    ("оплаты за всё время по статусу",
     "SELECT status, COUNT(*) AS n, SUM(amount) AS tenge FROM payments GROUP BY 1"),
    ("путь оплаченных вакансий за всё время (время UTC, в Казахстане +5): откуда пришёл (came_from), когда начал анкету "
     "(created), последнее изменение (updated), напоминаний (nudged), «Я оплатил» (paid_pressed), деньги подтвердили "
     "(confirmed), опубликована (approved), агент оформил (reviewed), кто опубликовал (by), Про до (boost_until), "
     "карточек модераторам (cards), откликов в боте (apps), всего анкет у этого работодателя (employer_jobs). "
     "Без имён и Telegram id",
     "SELECT j.id, j.kind, coalesce(nullif(j.came_from, ''), '—') AS came_from, j.pro, p.kind AS pay, p.amount, "
     "p.invoice IS NOT NULL AS invoice, j.created_at AS created, j.updated_at AS updated, j.nudged, "
     "p.created_at AS paid_pressed, p.decided_at AS confirmed, j.approved_at AS approved, j.reviewed_at AS reviewed, "
     "CASE WHEN j.decided_by IS NULL THEN NULL WHEN j.decided_by = 'агент' THEN 'агент' ELSE 'модератор' END AS by, "
     "j.status, j.boost_until, (SELECT COUNT(*) FROM payment_notices n WHERE n.payment_id = p.id) AS cards, "
     "(SELECT COUNT(*) FROM applications a WHERE a.job_id = j.id) AS apps, "
     "(SELECT COUNT(*) FROM jobs o WHERE o.employer_chat = j.employer_chat) AS employer_jobs "
     "FROM payments p JOIN jobs j ON j.id = p.job_id WHERE p.status = 'confirmed' ORDER BY p.id"),
    ("пакеты Про: куплено / осталось",
     "SELECT COUNT(*) AS packs, SUM(total) AS total, SUM(left) AS left FROM credits"),
    ("входы на сайт через бота с периода (UTC+5): кодов / подтверждено",
     "SELECT date(created_at, '+5 hours') AS day, COUNT(*) AS codes, SUM(chat_id IS NOT NULL) AS confirmed "
     "FROM logins WHERE created_at >= ? GROUP BY 1 ORDER BY 1"),
    ("люди в боте за всё время по ролям (D1): нажали /start (подписчики) / работодатели (начали анкету) / "
     "откликались в боте / входили на сайт через бота / всего разных",
     "SELECT (SELECT COUNT(*) FROM subscribers) AS start, (SELECT COUNT(DISTINCT employer_chat) FROM jobs) AS employers, "
     "(SELECT COUNT(DISTINCT chat_id) FROM applications) AS applied, "
     "(SELECT COUNT(DISTINCT chat_id) FROM logins WHERE chat_id IS NOT NULL) AS site_logins, "
     "(SELECT COUNT(*) FROM (SELECT chat_id FROM subscribers UNION SELECT employer_chat FROM jobs "
     "UNION SELECT chat_id FROM applications UNION SELECT chat_id FROM logins WHERE chat_id IS NOT NULL)) AS distinct_people"),
    ("подписчики не активны: на каком шаге и неделя последнего изменения (UTC; done — подписка была включена: "
     "отключила подборка, когда бот оказался заблокирован; stopped — остановили сами; пусто — только /start или до 27.11)",
     "SELECT coalesce(setup, '—') AS step, date(updated_at, 'weekday 0', '-6 days') AS week, COUNT(*) AS n "
     "FROM subscribers WHERE active = 0 GROUP BY 1, 2 ORDER BY 2, 1"),
    ("подписчики по неделе /start (UTC): пришло / сейчас активны",
     "SELECT date(created_at, 'weekday 0', '-6 days') AS week, COUNT(*) AS n, SUM(active) AS active FROM subscribers "
     "GROUP BY 1 ORDER BY 1"),
    ("вакансии и смены работодателей, которые дошли до сайта, за всё время (время UTC): опубликована (approved), "
     "Про (pro), оплачено (paid), откликов в боте (apps) и разных людей (people), первый и последний отклик, "
     "отклики «пришёл/не пришёл» на смену, всего анкет у этого работодателя (employer_jobs). Без имён и Telegram id",
     "SELECT j.id, j.kind, j.status, j.city, j.approved_at AS approved, j.pro, coalesce(j.post_paid, 0) AS paid, "
     "(SELECT COUNT(*) FROM applications a WHERE a.job_id = j.id) AS apps, "
     "(SELECT COUNT(DISTINCT chat_id) FROM applications a WHERE a.job_id = j.id) AS people, "
     "(SELECT MIN(created_at) FROM applications a WHERE a.job_id = j.id) AS first_app, "
     "(SELECT MAX(created_at) FROM applications a WHERE a.job_id = j.id) AS last_app, "
     "(SELECT SUM(attended = 1) FROM applications a WHERE a.job_id = j.id) AS came, "
     "(SELECT SUM(attended = 0) FROM applications a WHERE a.job_id = j.id) AS no_show, "
     "(SELECT COUNT(*) FROM jobs o WHERE o.employer_chat = j.employer_chat) AS employer_jobs "
     "FROM jobs j WHERE j.approved_at IS NOT NULL ORDER BY j.id"),
    ("работодатели в боте за всё время: начали анкету / дошли до оплаты / опубликовали / получили отклик в боте / "
     "разместили не одну вакансию",
     "SELECT COUNT(DISTINCT employer_chat) AS started, "
     "COUNT(DISTINCT CASE WHEN status IN ('payment', 'pending', 'approved', 'closed') OR approved_at IS NOT NULL THEN employer_chat END) AS reached_pay, "
     "COUNT(DISTINCT CASE WHEN approved_at IS NOT NULL THEN employer_chat END) AS published, "
     "COUNT(DISTINCT CASE WHEN EXISTS (SELECT 1 FROM applications a WHERE a.job_id = jobs.id) THEN employer_chat END) AS got_apply, "
     "(SELECT COUNT(*) FROM (SELECT employer_chat FROM jobs WHERE approved_at IS NOT NULL GROUP BY 1 HAVING COUNT(*) > 1)) AS repeat "
     "FROM jobs"),
    ("заходы работодателей в кабинет по дням (UTC+5, с 07.12): людей / открытий / нажатий «Отклики»",
     "SELECT day, COUNT(*) AS people, SUM(opens) AS opens, SUM(apps) AS apps FROM cabinet_visits WHERE day >= ? "
     "GROUP BY 1 ORDER BY 1"),
    ("заходы в кабинет по вакансиям, которые дошли до сайта (с 07.12): последний заход работодателя, дней с заходом, "
     "нажатий «Отклики». Без имён и Telegram id",
     "SELECT j.id, j.kind, j.status, (SELECT MAX(day) FROM cabinet_visits c WHERE c.chat_id = j.employer_chat) AS last_visit, "
     "(SELECT COUNT(*) FROM cabinet_visits c WHERE c.chat_id = j.employer_chat) AS days, "
     "(SELECT coalesce(SUM(apps), 0) FROM cabinet_visits c WHERE c.chat_id = j.employer_chat) AS apps_pressed "
     "FROM jobs j WHERE j.approved_at IS NOT NULL ORDER BY j.id"),
    ("начатые диалоги сейчас", "SELECT mode, COUNT(*) AS n FROM dialogs GROUP BY mode"),
]

with httpx.Client(timeout=30) as client:
    d1 = D1(client, os.environ["CLOUDFLARE_ACCOUNT_ID"], os.environ["CLOUDFLARE_API_TOKEN"])
    for title, sql in QUERIES:
        try:
            rows = d1.query(sql, [SINCE] if "?" in sql else None)
        except (httpx.HTTPError, RuntimeError) as exc:
            print(f"--- {title}: ошибка {type(exc).__name__}")
            continue
        print(f"--- {title}")
        for row in rows:
            print("   ", row)

    # Все люди бота вместе: база бота (D1) и люди с профилем на сервере. Номера людей сервера workflow кладёт
    # во временный файл (SEEKER_IDS) и удаляет после шага; здесь сравниваются только множества, в лог идут числа
    seekers_file = os.environ.get("SEEKER_IDS", "")
    if seekers_file and os.path.exists(seekers_file):
        with open(seekers_file, encoding="utf-8") as f:
            seekers = {int(line) for line in f if line.strip().isdigit()}
        try:
            rows = d1.query("SELECT chat_id AS id FROM subscribers UNION SELECT employer_chat FROM jobs "
                            "UNION SELECT chat_id FROM applications UNION SELECT chat_id FROM logins WHERE chat_id IS NOT NULL")
        except (httpx.HTTPError, RuntimeError) as exc:
            print(f"--- люди бота и приложения вместе: ошибка {type(exc).__name__}")
        else:
            bot = {int(r["id"]) for r in rows if r.get("id") is not None}
            print("--- люди бота и приложения вместе: всего разных / только бот (/start, анкета, отклик, вход) / "
                  "только профиль в приложении / и то и другое")
            print("   ", {"all": len(bot | seekers), "bot_only": len(bot - seekers), "app_only": len(seekers - bot),
                         "both": len(bot & seekers)})
