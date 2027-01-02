-- Сводка по соискателям для workflow «Статистика»: только числа, без имён, телефонов и id.
-- В конце — нажатия по вакансиям: там есть названия работодателей и вакансий, как в открытых объявлениях.
-- База открывается только на чтение (sqlite3 -readonly). Дни — по времени Казахстана (UTC+5).
-- Начало периода — :since (ГГГГ-ММ-ДД): workflow заменяет его на дату в кавычках.
.headers on
.mode column
CREATE TEMP TABLE t AS SELECT strftime('%Y-%m-%dT%H:%M:%SZ', :since || 'T00:00:00', '-5 hours') AS cut;
-- Похожие на тестовые: проверка выкладки (smoke.py) и имена «тест/test»
CREATE TEMP VIEW testers AS
  SELECT s.id FROM seekers s LEFT JOIN profiles p ON p.seeker_id = s.id
  WHERE s.id = 9007199254740991
     OR lower(s.first_name) LIKE '%test%' OR s.first_name LIKE '%тест%' OR s.first_name LIKE '%Тест%'
     OR lower(coalesce(p.name, '')) LIKE '%test%' OR coalesce(p.name, '') LIKE '%тест%' OR coalesce(p.name, '') LIKE '%Тест%';
CREATE TEMP VIEW prof AS
  SELECT s.id, date(s.created_at, '+5 hours') AS day, s.created_at FROM seekers s
  WHERE EXISTS (SELECT 1 FROM profiles p WHERE p.seeker_id = s.id) AND s.id NOT IN (SELECT id FROM testers);
CREATE TEMP VIEW sent AS
  SELECT a.seeker_id, date(a.sent_at, '+5 hours') AS day, a.sent_at, a.method, a.with_link FROM applications a
  WHERE a.sent_at IS NOT NULL AND a.sent_at >= (SELECT cut FROM t) AND a.seeker_id NOT IN (SELECT id FROM testers);

SELECT 'период с' AS what, :since AS n
UNION ALL SELECT 'тестовых аккаунтов исключено', (SELECT COUNT(*) FROM testers)
UNION ALL SELECT 'профилей всего (без тестовых)', (SELECT COUNT(*) FROM prof)
UNION ALL SELECT 'профилей создано за период', (SELECT COUNT(*) FROM prof WHERE created_at >= (SELECT cut FROM t))
UNION ALL SELECT 'откликов за период', (SELECT COUNT(*) FROM sent)
UNION ALL SELECT 'откликов со ссылкой на профиль', (SELECT COUNT(*) FROM sent WHERE with_link = 1)
UNION ALL SELECT 'людей с откликами за период', (SELECT COUNT(DISTINCT seeker_id) FROM sent)
UNION ALL SELECT 'из них с профилем', (SELECT COUNT(DISTINCT seeker_id) FROM sent WHERE seeker_id IN (SELECT id FROM prof))
UNION ALL SELECT 'из них профиль создан за период', (SELECT COUNT(DISTINCT seeker_id) FROM sent WHERE seeker_id IN (SELECT id FROM prof WHERE created_at >= (SELECT cut FROM t)))
UNION ALL SELECT 'новых профилей без откликов', (SELECT COUNT(*) FROM prof WHERE created_at >= (SELECT cut FROM t) AND id NOT IN (SELECT seeker_id FROM sent))
UNION ALL SELECT 'откликов без профиля (обезличенно, sent_plain)', (SELECT coalesce(SUM(n), 0) FROM funnel_counts WHERE step = 'sent_plain' AND day >= :since)
UNION ALL SELECT 'открытий приложения (сумма по дням)', (SELECT coalesce(SUM(n), 0) FROM funnel_counts WHERE step = 'open' AND day >= :since)
UNION ALL SELECT 'начали анкету (сумма по дням)', (SELECT coalesce(SUM(n), 0) FROM funnel_counts WHERE step = 'profile_start' AND day >= :since);

SELECT '--- по дням ---' AS '';
WITH days(day) AS (SELECT :since UNION ALL SELECT date(day, '+1 day') FROM days WHERE day < date('now', '+5 hours') AND day < date(:since, '+400 days'))
SELECT d.day,
  (SELECT COUNT(*) FROM prof WHERE prof.day = d.day) AS profiles,
  (SELECT COUNT(*) FROM sent WHERE sent.day = d.day) AS applications,
  (SELECT COUNT(DISTINCT seeker_id) FROM sent WHERE sent.day = d.day) AS people_applied,
  (SELECT coalesce(SUM(n), 0) FROM funnel_counts f WHERE f.step = 'sent_plain' AND f.day = d.day) AS plain,
  (SELECT coalesce(SUM(n), 0) FROM funnel_counts f WHERE f.step = 'open' AND f.day = d.day) AS opened
FROM days d;

-- Сегодняшний день ещё не закончился: чтобы сравнить его с прошлыми, у каждого дня берём только время до текущей минуты
SELECT '--- по дням до текущего времени дня (UTC+5): профили и отклики с 00:00 до ' || strftime('%H:%M', 'now', '+5 hours') || ' ---' AS '';
WITH days(day) AS (SELECT :since UNION ALL SELECT date(day, '+1 day') FROM days WHERE day < date('now', '+5 hours') AND day < date(:since, '+400 days')),
  now_t(t) AS (SELECT strftime('%H:%M:%S', 'now', '+5 hours'))
SELECT d.day,
  (SELECT COUNT(*) FROM prof WHERE prof.day = d.day AND strftime('%H:%M:%S', prof.created_at, '+5 hours') < (SELECT t FROM now_t)) AS profiles,
  (SELECT COUNT(*) FROM sent WHERE sent.day = d.day AND strftime('%H:%M:%S', sent.sent_at, '+5 hours') < (SELECT t FROM now_t)) AS applications
FROM days d;

SELECT '--- откликов на человека ---' AS '';
SELECT n AS applications_per_person, COUNT(*) AS people FROM (SELECT seeker_id, COUNT(*) AS n FROM sent GROUP BY seeker_id) GROUP BY n ORDER BY n;

SELECT '--- способ отклика ---' AS '';
SELECT coalesce(method, '—') AS method, COUNT(*) AS n FROM sent GROUP BY 1 ORDER BY 2 DESC;

SELECT '--- профили: что заполнено (без тестовых, все) ---' AS '';
SELECT 'всего' AS what, COUNT(*) AS n FROM prof
-- Короткая анкета сохраняет опыт пустой строкой (server/src/seekers.ts), поэтому не IS NULL
UNION ALL SELECT 'короткая анкета (опыт не указан)', (SELECT COUNT(*) FROM profiles p WHERE p.seeker_id IN (SELECT id FROM prof) AND coalesce(p.experience, '') = '')
UNION ALL SELECT 'с местами работы', (SELECT COUNT(*) FROM profiles p WHERE p.seeker_id IN (SELECT id FROM prof) AND p.jobs NOT IN ('', '[]'))
UNION ALL SELECT 'с навыками', (SELECT COUNT(*) FROM profiles p WHERE p.seeker_id IN (SELECT id FROM prof) AND p.skills NOT IN ('', '[]'))
UNION ALL SELECT 'с телефоном', (SELECT COUNT(*) FROM profiles p WHERE p.seeker_id IN (SELECT id FROM prof) AND p.phone IS NOT NULL)
UNION ALL SELECT 'с фото', (SELECT COUNT(*) FROM photos f WHERE f.seeker_id IN (SELECT id FROM prof))
UNION ALL SELECT 'с кружком', (SELECT COUNT(*) FROM videos v WHERE v.seeker_id IN (SELECT id FROM prof))
UNION ALL SELECT 'с домом', (SELECT COUNT(*) FROM profiles p WHERE p.seeker_id IN (SELECT id FROM prof) AND p.home_lat IS NOT NULL)
UNION ALL SELECT 'с «о себе»', (SELECT COUNT(*) FROM profiles p WHERE p.seeker_id IN (SELECT id FROM prof) AND p.about IS NOT NULL)
UNION ALL SELECT 'в базе для работодателей', (SELECT COUNT(*) FROM seekers s WHERE s.id IN (SELECT id FROM prof) AND s.base_consent_at IS NOT NULL)
UNION ALL SELECT 'разрешили боту писать', (SELECT COUNT(*) FROM seekers s WHERE s.id IN (SELECT id FROM prof) AND s.write_access = 1)
UNION ALL SELECT 'язык kk', (SELECT COUNT(*) FROM seekers s WHERE s.id IN (SELECT id FROM prof) AND s.lang = 'kk')
UNION ALL SELECT 'заходили после дня создания', (SELECT COUNT(*) FROM seekers s WHERE s.id IN (SELECT id FROM prof) AND date(s.seen_at, '+5 hours') > date(s.created_at, '+5 hours'))
UNION ALL SELECT 'делились общей ссылкой на профиль', (SELECT COUNT(DISTINCT seeker_id) FROM links WHERE application_id IS NULL AND seeker_id IN (SELECT id FROM prof));

SELECT '--- источник профилей ---' AS '';
SELECT coalesce(source, '—') AS source, COUNT(*) AS n FROM seekers WHERE id IN (SELECT id FROM prof) GROUP BY 1 ORDER BY 2 DESC;

SELECT '--- работодатели и профили ---' AS '';
SELECT 'просмотров профилей всего' AS what, (SELECT COUNT(*) FROM views WHERE seeker_id IN (SELECT id FROM prof)) AS n
UNION ALL SELECT 'из них по ссылке отклика', (SELECT COUNT(*) FROM views WHERE application_id IS NOT NULL AND seeker_id IN (SELECT id FROM prof))
UNION ALL SELECT 'из них по общей ссылке', (SELECT COUNT(*) FROM views WHERE application_id IS NULL AND seeker_id IN (SELECT id FROM prof))
UNION ALL SELECT 'чьи профили открывали (людей)', (SELECT COUNT(DISTINCT seeker_id) FROM views WHERE seeker_id IN (SELECT id FROM prof))
UNION ALL SELECT 'откликов, чью ссылку открыли', (SELECT COUNT(DISTINCT application_id) FROM views WHERE application_id IS NOT NULL)
UNION ALL SELECT 'нажали «Показать телефон»', (SELECT COUNT(*) FROM views WHERE phone_shown = 1)
UNION ALL SELECT 'ответов работодателя (приглашение/отказ)', (SELECT COUNT(*) FROM application_events WHERE by = 'employer' AND stage != 'seen')
UNION ALL SELECT 'нажатий «разместить вакансию» со страницы профиля', (SELECT coalesce(SUM(n), 0) FROM post_clicks);

SELECT '--- отклики по этапам и со ссылкой (все, без тестовых) ---' AS '';
SELECT a.stage, a.with_link, coalesce(a.method, '—') AS method, COUNT(*) AS n FROM applications a
WHERE a.sent_at IS NOT NULL AND a.seeker_id NOT IN (SELECT id FROM testers) GROUP BY 1, 2, 3 ORDER BY 4 DESC;

SELECT '--- шаги полной анкеты с периода ---' AS '';
SELECT screen, SUM(reached) AS reached, SUM(passed) AS passed FROM funnel_form WHERE day >= :since GROUP BY screen;

SELECT '--- окно отклика по шагам с периода (who: profile — с профилем, plain — без; method пусто — без способа) ---' AS '';
SELECT vkind, who, step, method, SUM(n) AS n FROM apply_steps WHERE day >= :since GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 5 DESC;

SELECT '--- попытки отклика без «Да» (открыл WhatsApp, звонок, пост) и что с ними стало ---' AS '';
SELECT tried_method, stage, COUNT(*) AS n FROM applications WHERE tried_at >= :since GROUP BY 1, 2 ORDER BY 3 DESC;

SELECT '--- прямые кнопки связи с периода ---' AS '';
-- 18.11 и 23.11 — обход роботом под видом браузера до RobotGuard (записан как люди): в суммы не берём
SELECT source, kind, SUM(n) AS n FROM contact_clicks WHERE day >= :since AND day NOT IN ('2026-11-18', '2026-11-23')
GROUP BY 1, 2 ORDER BY 3 DESC;

SELECT '--- воронка по источникам с периода (метка из ссылки запуска; пусто — без метки) ---' AS '';
SELECT coalesce(nullif(source, ''), '—') AS source,
  SUM(CASE WHEN step = 'open' THEN n ELSE 0 END) AS opened,
  SUM(CASE WHEN step = 'profile_start' THEN n ELSE 0 END) AS profile_start,
  SUM(CASE WHEN step = 'sent_plain' THEN n ELSE 0 END) AS sent_plain
FROM funnel_counts WHERE day >= :since GROUP BY 1 ORDER BY 2 DESC;

SELECT '--- открытия по дням и источникам ---' AS '';
SELECT day, coalesce(nullif(source, ''), '—') AS source, n FROM funnel_counts
WHERE step = 'open' AND day >= :since ORDER BY day, n DESC;

SELECT '--- повторные открытия по источникам (сколько открытий от уже открывавших) ---' AS '';
SELECT coalesce(nullif(source, ''), '—') AS source, SUM(n) AS returns FROM funnel_returns WHERE day >= :since GROUP BY 1 ORDER BY 2 DESC;

SELECT '--- профили и отклики за период по источнику человека ---' AS '';
SELECT coalesce(s.source, '—') AS source,
  (SELECT COUNT(*) FROM prof p JOIN seekers x ON x.id = p.id WHERE coalesce(x.source, '—') = coalesce(s.source, '—') AND p.created_at >= (SELECT cut FROM t)) AS profiles,
  COUNT(a.seeker_id) AS applications, COUNT(DISTINCT a.seeker_id) AS people
FROM seekers s LEFT JOIN sent a ON a.seeker_id = s.id
WHERE s.id IN (SELECT id FROM prof) GROUP BY 1 ORDER BY 3 DESC, 2 DESC;

SELECT '--- прямые кнопки связи по дням (people — люди, robot — обход роботом под видом браузера) ---' AS '';
SELECT day, SUM(CASE WHEN kind = 'robot' THEN 0 ELSE n END) AS people, SUM(CASE WHEN kind = 'robot' THEN n ELSE 0 END) AS robot
FROM contact_clicks WHERE day >= :since GROUP BY 1 ORDER BY 1;

SELECT '--- входы в админку по дням (без адресов) ---' AS '';
SELECT date(at, '+5 hours') AS day, result, COUNT(*) AS n, COUNT(DISTINCT ip) AS addresses FROM admin_logins
WHERE at >= (SELECT cut FROM t) GROUP BY 1, 2 ORDER BY 1, 2;

SELECT '--- жалобы соискателей на вакансии по дням (UTC+5; delivered — скольким модераторам ушло в бот, done — разобрано) ---' AS '';
SELECT date(at, '+5 hours') AS day, reason, COUNT(*) AS n, SUM(status = 'done') AS done, SUM(delivered) AS delivered,
  SUM(delivered IS NULL) AS bot_silent FROM reports
WHERE at >= (SELECT cut FROM t) GROUP BY 1, 2 ORDER BY 1, 2;

SELECT '--- возвраты в приложение с периода: сколько дней прошло с прошлого открытия (давнее 90 дней не хранится) ---' AS '';
WITH buckets(ord, gap, lo, hi) AS (VALUES (1, '1 день', 1, 1), (2, '2–3 дня', 2, 3), (3, '4–7 дней', 4, 7), (4, '8–30 дней', 8, 30), (5, '31–90 дней', 31, 90))
SELECT b.gap, coalesce(SUM(r.n), 0) AS returns
FROM buckets b LEFT JOIN funnel_returns r ON r.gap BETWEEN b.lo AND b.hi AND r.day >= :since
GROUP BY b.ord ORDER BY b.ord;

-- Путь отклика в приложении: где люди с профилем останавливаются до отклика. Только числа, без имён и id.
-- Вид вакансии — по её id: hh-…, olx-…, bot-… (от работодателя), остальное — пост из канала.
CREATE TEMP VIEW app_rows AS
  SELECT a.*, CASE WHEN a.vacancy_id LIKE 'hh-%' THEN 'hh' WHEN a.vacancy_id LIKE 'olx-%' THEN 'olx'
    WHEN a.vacancy_id LIKE 'bot-%' THEN 'bot' ELSE 'канал' END AS vkind
  FROM applications a WHERE a.seeker_id NOT IN (SELECT id FROM testers);

SELECT '--- путь отклика: новые профили за период и что было дальше ---' AS '';
SELECT 'новых профилей' AS what, (SELECT COUNT(*) FROM prof WHERE created_at >= (SELECT cut FROM t)) AS n
UNION ALL SELECT 'из них есть вакансия в «Моих» (сохранили или открыли отклик)', (SELECT COUNT(*) FROM prof p WHERE p.created_at >= (SELECT cut FROM t) AND EXISTS (SELECT 1 FROM app_rows a WHERE a.seeker_id = p.id))
UNION ALL SELECT 'из них вакансия в «Моих» в первые 30 минут после профиля', (SELECT COUNT(*) FROM prof p WHERE p.created_at >= (SELECT cut FROM t) AND EXISTS (SELECT 1 FROM app_rows a WHERE a.seeker_id = p.id AND a.created_at <= strftime('%Y-%m-%dT%H:%M:%SZ', p.created_at, '+30 minutes')))
UNION ALL SELECT 'из них отправили хоть один отклик', (SELECT COUNT(*) FROM prof p WHERE p.created_at >= (SELECT cut FROM t) AND EXISTS (SELECT 1 FROM app_rows a WHERE a.seeker_id = p.id AND a.sent_at IS NOT NULL))
UNION ALL SELECT 'из них первый отклик в первые 30 минут после профиля', (SELECT COUNT(*) FROM prof p WHERE p.created_at >= (SELECT cut FROM t) AND EXISTS (SELECT 1 FROM app_rows a WHERE a.seeker_id = p.id AND a.sent_at <= strftime('%Y-%m-%dT%H:%M:%SZ', p.created_at, '+30 minutes')))
UNION ALL SELECT 'вакансия в «Моих» есть, а отклика нет ни одного', (SELECT COUNT(*) FROM prof p WHERE p.created_at >= (SELECT cut FROM t) AND EXISTS (SELECT 1 FROM app_rows a WHERE a.seeker_id = p.id) AND NOT EXISTS (SELECT 1 FROM app_rows a WHERE a.seeker_id = p.id AND a.sent_at IS NOT NULL))
UNION ALL SELECT 'в «Моих» пусто совсем', (SELECT COUNT(*) FROM prof p WHERE p.created_at >= (SELECT cut FROM t) AND NOT EXISTS (SELECT 1 FROM app_rows a WHERE a.seeker_id = p.id));

SELECT '--- путь отклика: вакансии в «Моих», заведённые за период, по виду вакансии и контактам в посте ---' AS '';
SELECT vkind, CASE WHEN contact = '[]' THEN 'нет' ELSE contact END AS contacts, COUNT(*) AS rows,
  SUM(sent_at IS NOT NULL) AS sent, SUM(stage = 'liked') AS still_liked
FROM app_rows WHERE created_at >= (SELECT cut FROM t) GROUP BY 1, 2 ORDER BY 3 DESC;

SELECT '--- путь отклика: отправленные за период по виду вакансии — что ответил работодатель ---' AS '';
SELECT vkind, COUNT(*) AS sent, SUM(with_link) AS with_link,
  SUM(EXISTS (SELECT 1 FROM views w WHERE w.application_id = a.id)) AS link_opened,
  SUM(EXISTS (SELECT 1 FROM application_events e WHERE e.application_id = a.id AND e.by = 'employer' AND e.stage != 'seen')) AS employer_answered,
  SUM(stage IN ('invited', 'interview', 'offer', 'hired')) AS invited_or_further,
  SUM(stage = 'hired') AS hired, SUM(stage IN ('rejected', 'no_answer', 'not_interested')) AS closed
FROM app_rows a WHERE sent_at >= (SELECT cut FROM t) GROUP BY 1 ORDER BY 2 DESC;

SELECT '--- путь отклика: стадии, которые соискатель отметил сам после отклика (за период) ---' AS '';
SELECT e.stage, COUNT(*) AS n, COUNT(DISTINCT e.application_id) AS applications FROM application_events e
JOIN app_rows a ON a.id = e.application_id
WHERE e.by = 'seeker' AND e.at >= (SELECT cut FROM t) GROUP BY 1 ORDER BY 2 DESC;

-- Ответы работодателей на отклики в каналы (разбор 03.12): что работодатель сделал со ссылкой на профиль.
-- На странице профиля видно только «Пригласить» / «Не подходит» и переписку там же; ответ в WhatsApp или звонок
-- сюда не попадают, поэтому рядом — «Показать телефон» и стадии, которые отметил сам соискатель.
-- Анкета, фото и кружок — какие сейчас, а не в момент отклика
CREATE TEMP VIEW emp AS
  SELECT a.id, a.method, a.contact, a.with_link, a.stage, a.sent_at,
    substr(a.vacancy_id, 1, instr(a.vacancy_id, '-') - 1) AS src,
    (SELECT MIN(w.at) FROM views w WHERE w.application_id = a.id) AS first_view,
    (SELECT COUNT(*) FROM views w WHERE w.application_id = a.id) AS views,
    coalesce((SELECT MAX(w.phone_shown) FROM views w WHERE w.application_id = a.id), 0) AS phone,
    EXISTS (SELECT 1 FROM application_events e WHERE e.application_id = a.id AND e.by = 'employer' AND e.stage != 'seen') AS answered,
    EXISTS (SELECT 1 FROM messages m WHERE m.application_id = a.id AND m.by = 'employer') AS wrote,
    a.stage IN ('invited', 'interview', 'offer', 'hired') AS invited,
    a.stage IN ('rejected', 'no_answer', 'not_interested') AS closed,
    coalesce(pr.experience, '') = '' AS short,
    EXISTS (SELECT 1 FROM photos f WHERE f.seeker_id = a.seeker_id) OR EXISTS (SELECT 1 FROM videos v WHERE v.seeker_id = a.seeker_id) AS face,
    CAST(strftime('%H', a.sent_at, '+5 hours') AS INTEGER) AS hour
  FROM app_rows a LEFT JOIN profiles pr ON pr.seeker_id = a.seeker_id
  WHERE a.vkind = 'канал' AND a.sent_at >= (SELECT cut FROM t);

SELECT '--- ответы работодателей: отклики в каналы со ссылкой — когда открыли профиль и что дальше (phone — «Показать телефон», page — ответ на странице, wrote — написал там, invited/closed — стадия сейчас, reopened — открывал не раз) ---' AS '';
SELECT CASE WHEN first_view IS NULL THEN '7 не открыли'
  WHEN first_view < sent_at THEN '0 до «Да, отправил»'
  WHEN first_view <= strftime('%Y-%m-%dT%H:%M:%SZ', sent_at, '+15 minutes') THEN '1 до 15 минут'
  WHEN first_view <= strftime('%Y-%m-%dT%H:%M:%SZ', sent_at, '+1 hour') THEN '2 15–60 минут'
  WHEN first_view <= strftime('%Y-%m-%dT%H:%M:%SZ', sent_at, '+6 hours') THEN '3 1–6 часов'
  WHEN first_view <= strftime('%Y-%m-%dT%H:%M:%SZ', sent_at, '+1 day') THEN '4 6–24 часа'
  ELSE '5 позже суток' END AS opened,
  COUNT(*) AS n, SUM(phone) AS phone, SUM(answered) AS page, SUM(wrote) AS wrote, SUM(invited) AS invited, SUM(closed) AS closed,
  SUM(views > 1) AS reopened
FROM emp WHERE with_link = 1 GROUP BY 1 ORDER BY 1;

SELECT '--- ответы работодателей: до и после нового текста отклика 03.12 («по вашему объявлению в Telegram», «Вакансия ещё актуальна?») ---' AS '';
SELECT CASE WHEN sent_at < '2026-12-03T06:00:00Z' THEN '1 до 03.12' ELSE '2 с 03.12' END AS text,
  COUNT(*) AS sent, SUM(with_link) AS with_link, SUM(first_view IS NOT NULL) AS opened, SUM(phone) AS phone, SUM(answered) AS page,
  SUM(invited) AS invited, SUM(closed) AS closed
FROM emp GROUP BY 1 ORDER BY 1;

SELECT '--- ответы работодателей: по анкете соискателя (короткая — без опыта; лицо — фото или кружок) ---' AS '';
SELECT CASE WHEN short THEN 'короткая' ELSE 'полная' END || CASE WHEN face THEN ' + лицо' ELSE '' END AS profile,
  COUNT(*) AS sent, SUM(with_link) AS with_link, SUM(first_view IS NOT NULL) AS opened, SUM(phone) AS phone, SUM(answered) AS page,
  SUM(invited) AS invited, SUM(closed) AS closed
FROM emp GROUP BY 1 ORDER BY 2 DESC;

SELECT '--- ответы работодателей: по контактам в посте и способу отклика ---' AS '';
SELECT CASE WHEN contact = '[]' THEN 'нет' ELSE contact END AS contacts, coalesce(method, '—') AS method,
  COUNT(*) AS sent, SUM(with_link) AS with_link, SUM(first_view IS NOT NULL) AS opened, SUM(phone) AS phone, SUM(answered) AS page,
  SUM(invited) AS invited, SUM(closed) AS closed
FROM emp GROUP BY 1, 2 ORDER BY 3 DESC;

SELECT '--- ответы работодателей: по каналу-источнику вакансии (топ-15) ---' AS '';
SELECT src, COUNT(*) AS sent, SUM(with_link) AS with_link, SUM(first_view IS NOT NULL) AS opened, SUM(phone) AS phone,
  SUM(answered) AS page, SUM(invited) AS invited, SUM(closed) AS closed
FROM emp GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 15;

SELECT '--- ответы работодателей: по часу отклика (UTC+5) ---' AS '';
SELECT CASE WHEN hour < 9 THEN '1 0–9' WHEN hour < 13 THEN '2 9–13' WHEN hour < 18 THEN '3 13–18' WHEN hour < 21 THEN '4 18–21' ELSE '5 21–24' END AS hours,
  COUNT(*) AS sent, SUM(with_link) AS with_link, SUM(first_view IS NOT NULL) AS opened, SUM(phone) AS phone, SUM(invited) AS invited
FROM emp GROUP BY 1 ORDER BY 1;

SELECT '--- ответы работодателей: вопрос в боте «Что с откликом?» (через сутки — «Работодатель ответил?», с 02.12) — что ответил соискатель (стадия сейчас) ---' AS '';
SELECT CASE WHEN r.key LIKE 'answer_day1:%' THEN 'через сутки' ELSE 'через неделю' END AS ask, r.status, coalesce(r.closed_by, '—') AS closed_by,
  a.stage, COUNT(*) AS n
FROM reminders r JOIN app_rows a ON a.id = r.application_id
WHERE r.kind = 'status_check' AND r.sent_at IS NOT NULL AND r.sent_at >= (SELECT cut FROM t)
GROUP BY 1, 2, 3, 4 ORDER BY 1, 5 DESC;

SELECT '--- ответы работодателей: переписка на странице профиля за период (сообщений / откликов) ---' AS '';
SELECT m.by, COUNT(*) AS messages, COUNT(DISTINCT m.application_id) AS applications FROM messages m
JOIN app_rows a ON a.id = m.application_id WHERE m.at >= (SELECT cut FROM t) GROUP BY 1;

SELECT '--- путь отклика: время от профиля до первого отклика (профили за период) ---' AS '';
WITH firsts AS (
  SELECT p.id, (SELECT MIN(a.sent_at) FROM app_rows a WHERE a.seeker_id = p.id AND a.sent_at IS NOT NULL) AS first_sent, p.created_at
  FROM prof p WHERE p.created_at >= (SELECT cut FROM t))
SELECT CASE WHEN first_sent IS NULL THEN '6 никогда'
  WHEN first_sent <= strftime('%Y-%m-%dT%H:%M:%SZ', created_at, '+10 minutes') THEN '1 до 10 минут'
  WHEN first_sent <= strftime('%Y-%m-%dT%H:%M:%SZ', created_at, '+1 hour') THEN '2 10–60 минут'
  WHEN first_sent <= strftime('%Y-%m-%dT%H:%M:%SZ', created_at, '+1 day') THEN '3 в первые сутки'
  WHEN first_sent <= strftime('%Y-%m-%dT%H:%M:%SZ', created_at, '+7 days') THEN '4 за неделю'
  ELSE '5 позже' END AS gap, COUNT(*) AS people
FROM firsts GROUP BY 1 ORDER BY 1;

SELECT '--- путь отклика: профили за период по городу профиля (откликнулись — людей) ---' AS '';
SELECT pr.city, COUNT(*) AS profiles,
  SUM(EXISTS (SELECT 1 FROM app_rows a WHERE a.seeker_id = pr.seeker_id AND a.sent_at IS NOT NULL)) AS applied
FROM profiles pr JOIN prof p ON p.id = pr.seeker_id WHERE p.created_at >= (SELECT cut FROM t)
GROUP BY 1 ORDER BY 2 DESC LIMIT 15;

SELECT '--- путь отклика: опыт и график в профилях за период ---' AS '';
SELECT 'опыт ' || coalesce(nullif(pr.experience, ''), 'не указан') AS what, COUNT(*) AS n FROM profiles pr JOIN prof p ON p.id = pr.seeker_id
WHERE p.created_at >= (SELECT cut FROM t) GROUP BY 1
UNION ALL SELECT 'выйти ' || coalesce(nullif(pr.start, ''), 'не указано'), COUNT(*) FROM profiles pr JOIN prof p ON p.id = pr.seeker_id
WHERE p.created_at >= (SELECT cut FROM t) GROUP BY 1;

SELECT '--- путь отклика: напоминания соискателям за период (вид, статус, кто закрыл) ---' AS '';
SELECT r.kind, r.status, coalesce(r.closed_by, '—') AS closed_by, COUNT(*) AS n FROM reminders r
WHERE r.seeker_id NOT IN (SELECT id FROM testers) AND r.due_at >= (SELECT cut FROM t)
GROUP BY 1, 2, 3 ORDER BY 1, 4 DESC;

-- Не доставлено: Telegram ответил 403/400 (бот заблокирован или не запущен), reminder-bot.ts отмечает отправленным без message_id.
-- 07–13.12 подборка шла до четырёх раз в день и «Где вы живёте?» раз в день, с 14.12 подборка раз в день, а дом бот не спрашивает:
-- по этой таблице видно, стали ли реже блокировать бота
SELECT '--- напоминания соискателям по дням (время Казахстана, 14 дней): ушло в бот / не доставлено / людей, кому не доставлено ---' AS '';
SELECT date(r.sent_at, '+5 hours') AS day, r.kind, COUNT(*) AS sent, SUM(r.message_id IS NULL) AS undelivered,
  COUNT(DISTINCT CASE WHEN r.message_id IS NULL THEN r.seeker_id END) AS people_undelivered
FROM reminders r
WHERE r.seeker_id NOT IN (SELECT id FROM testers) AND r.sent_at >= (SELECT cut FROM t)
  AND r.sent_at >= strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-14 days')
GROUP BY 1, 2 ORDER BY 1, 2;

-- С 14.12 подборка раз в день, «🔔 Присылать чаще» — 4 раза, после пяти неоткрытых — вопрос «Присылать дальше?»
-- (reminders.text = 'pause'). Сколько людей выбрали «чаще», сколько вопросов ушло и сколько ответили «Да»
SELECT '--- подборка: «чаще», вопрос после 5 неоткрытых, «Да, присылать» ---' AS '';
SELECT 'получают 4 раза в день' AS what, COUNT(*) AS n FROM seekers WHERE digest_often = 1 AND id NOT IN (SELECT id FROM testers)
UNION ALL SELECT 'вопрос «Присылать дальше?» ушёл', COUNT(*) FROM reminders
  WHERE kind = 'digest' AND text = 'pause' AND message_id IS NOT NULL AND sent_at >= (SELECT cut FROM t) AND seeker_id NOT IN (SELECT id FROM testers)
UNION ALL SELECT 'ответили «Да, присылать»', COUNT(*) FROM seekers
  WHERE digest_ack_at >= (SELECT cut FROM t) AND id NOT IN (SELECT id FROM testers);

-- Блокировки бота людьми с профилем, за всё время (разбор 07.12). По каждому человеку: доставлялось ли ему
-- хоть что-то и когда бот впервые не смог написать после последней доставки. Только числа, без id.
-- «Заблокировали» — раньше доставлялось, потом Telegram ответил 403/400; «ни разу» — бот не запущен или
-- заблокирован ещё до первого сообщения.
CREATE TEMP TABLE bot_reach AS
  SELECT seeker_id,
    MIN(CASE WHEN message_id IS NOT NULL THEN sent_at END) AS first_ok,
    MAX(CASE WHEN message_id IS NOT NULL THEN sent_at END) AS last_ok,
    MIN(CASE WHEN message_id IS NULL THEN sent_at END) AS first_fail,
    MAX(CASE WHEN message_id IS NULL THEN sent_at END) AS last_fail,
    COUNT(*) AS msgs
  FROM reminders WHERE sent_at IS NOT NULL AND seeker_id NOT IN (SELECT id FROM testers) GROUP BY seeker_id;
CREATE TEMP TABLE bot_blocks AS
  SELECT b.seeker_id, b.last_ok,
    (SELECT MIN(x.sent_at) FROM reminders x WHERE x.seeker_id = b.seeker_id AND x.message_id IS NULL AND x.sent_at > b.last_ok) AS blocked_at,
    (SELECT y.kind FROM reminders y WHERE y.seeker_id = b.seeker_id AND y.message_id IS NOT NULL AND y.sent_at = b.last_ok LIMIT 1) AS last_kind,
    (SELECT COUNT(*) FROM reminders z WHERE z.seeker_id = b.seeker_id AND z.message_id IS NOT NULL) AS delivered
  FROM bot_reach b WHERE b.first_ok IS NOT NULL AND b.last_fail > b.last_ok;

SELECT '--- бот и люди с профилем за всё время: доставляется ли бот (людей) ---' AS '';
SELECT 'профилей (без тестовых)' AS what, (SELECT COUNT(*) FROM prof) AS n
UNION ALL SELECT 'бот писал хоть раз', (SELECT COUNT(*) FROM bot_reach)
UNION ALL SELECT 'доставляется сейчас (последнее сообщение дошло)', (SELECT COUNT(*) FROM bot_reach WHERE last_ok IS NOT NULL AND (last_fail IS NULL OR last_ok > last_fail))
UNION ALL SELECT 'раньше доходило, потом перестало (заблокировали)', (SELECT COUNT(*) FROM bot_blocks)
UNION ALL SELECT 'не дошло ни разу (бот не запущен или заблокирован до первого сообщения)', (SELECT COUNT(*) FROM bot_reach WHERE first_ok IS NULL)
UNION ALL SELECT 'сообщений бота всего / не доставлено', (SELECT SUM(msgs) || ' / ' || (SELECT COUNT(*) FROM reminders WHERE sent_at IS NOT NULL AND message_id IS NULL AND seeker_id NOT IN (SELECT id FROM testers)) FROM bot_reach);

SELECT '--- когда заблокировали бота: по неделям (понедельник; время Казахстана) ---' AS '';
SELECT date(blocked_at, '+5 hours', 'weekday 0', '-6 days') AS week, COUNT(*) AS people FROM bot_blocks GROUP BY 1 ORDER BY 1;

SELECT '--- когда заблокировали бота: по дням и что бот прислал последним перед блокировкой (last_kind), сколько сообщений успело дойти ---' AS '';
SELECT date(blocked_at, '+5 hours') AS day, coalesce(last_kind, '—') AS last_kind, COUNT(*) AS people,
  ROUND(AVG(delivered), 1) AS avg_delivered FROM bot_blocks GROUP BY 1, 2 ORDER BY 1, 2;

SELECT '--- люди с профилем по неделе создания профиля: бот писал / дошло хоть раз / не дошло ни разу / заблокировали потом ---' AS '';
SELECT date(p.created_at, '+5 hours', 'weekday 0', '-6 days') AS week, COUNT(*) AS profiles,
  SUM(b.seeker_id IS NOT NULL) AS bot_wrote, SUM(b.first_ok IS NOT NULL) AS delivered,
  SUM(b.seeker_id IS NOT NULL AND b.first_ok IS NULL) AS never_delivered,
  SUM(k.seeker_id IS NOT NULL) AS blocked_later
FROM prof p LEFT JOIN bot_reach b ON b.seeker_id = p.id LEFT JOIN bot_blocks k ON k.seeker_id = p.id
GROUP BY 1 ORDER BY 1;

SELECT '--- приложение по неделям: открытий (людей в день, сумма) / из них повторных (открывали раньше) / первых (оценка новых людей) ---' AS '';
SELECT date(o.day, 'weekday 0', '-6 days') AS week, SUM(o.n) AS opened,
  coalesce((SELECT SUM(r.n) FROM funnel_returns r WHERE date(r.day, 'weekday 0', '-6 days') = date(o.day, 'weekday 0', '-6 days')), 0) AS returns,
  SUM(o.n) - coalesce((SELECT SUM(r.n) FROM funnel_returns r WHERE date(r.day, 'weekday 0', '-6 days') = date(o.day, 'weekday 0', '-6 days')), 0) AS first_opens
FROM funnel_counts o WHERE o.step = 'open' GROUP BY 1 ORDER BY 1;
SELECT 'повторные открытия считаются с' AS what, (SELECT MIN(day) FROM funnel_returns) AS day;

SELECT '--- прямые кнопки связи по неделям и месту кнопки (без обхода роботом 17–18.11 и 23.11) ---' AS '';
SELECT date(day, 'weekday 0', '-6 days') AS week, source, kind, SUM(n) AS n FROM contact_clicks
WHERE day NOT IN ('2026-11-17', '2026-11-18', '2026-11-23') AND kind <> 'robot'
GROUP BY 1, 2, 3 ORDER BY 1, 2, 4 DESC;

SELECT '--- путь отклика: прямые кнопки связи по дням и месту кнопки, 05.11–25.11 (до и после одной кнопки в каналах 16.11) ---' AS '';
SELECT day, source, SUM(CASE WHEN kind IN ('wa', 'call', 'tg') THEN n ELSE 0 END) AS direct, SUM(CASE WHEN kind = 'miss' THEN n ELSE 0 END) AS miss
FROM contact_clicks WHERE day BETWEEN '2026-11-05' AND '2026-11-25' AND source <> 'web'
  -- 18.11 и 23.11 — обход роботом под видом браузера (до RobotGuard): в сравнении «до и после» эти дни не считаем
  AND day NOT IN ('2026-11-18', '2026-11-23') GROUP BY 1, 2 ORDER BY 1, 2;

SELECT '--- прямые кнопки под постами 03.12–23.12 по неделям (1 — 03–09, 2 — 10–16, 3 — 17–23; 10.12 до вливания продления кнопок не было): Алматы tgt (WhatsApp/звонок + «С профилем») против Астаны tgc (одна кнопка в приложение) ---' AS '';
SELECT 'кнопки связи' AS what, source, kind AS step,
  CASE WHEN day <= '2026-12-09' THEN '1' WHEN day <= '2026-12-16' THEN '2' ELSE '3' END AS week, SUM(n) AS n FROM contact_clicks
WHERE source IN ('tgt', 'tgc') AND day BETWEEN '2026-12-03' AND '2026-12-23' GROUP BY 1, 2, 3, 4
UNION ALL
SELECT 'приложение', source, step, CASE WHEN day <= '2026-12-09' THEN '1' WHEN day <= '2026-12-16' THEN '2' ELSE '3' END, SUM(n)
FROM funnel_counts WHERE source IN ('tgt', 'tgc', 'tgtpf', 'tgcpf') AND day BETWEEN '2026-12-03' AND '2026-12-23' GROUP BY 1, 2, 3, 4
UNION ALL
SELECT 'окно отклика', source, step, CASE WHEN day <= '2026-12-09' THEN '1' WHEN day <= '2026-12-16' THEN '2' ELSE '3' END, SUM(n)
FROM apply_steps WHERE source IN ('tgt', 'tgc', 'tgtpf', 'tgcpf') AND day BETWEEN '2026-12-03' AND '2026-12-23'
  AND step IN ('open', 'opened', 'yes') GROUP BY 1, 2, 3, 4
ORDER BY 1, 2, 3, 4;

SELECT '--- опрос соискателей, волна 03.12–16.12 (server/src/survey.ts): ответы числами, тексты — только в админке ---' AS '';
-- bot: один вопрос на человека по его этапу, answer пусто — ответил только словами (words — сколько написали словами).
-- app: карточка «Что помешало откликнуться?» после окна отклика, закрытого без отправки
SELECT 'бот: вопрос ушёл' AS what, '' AS segment, '' AS answer, COUNT(*) AS n, 0 AS words FROM reminders
WHERE kind = 'survey' AND key = 'survey:2612' AND sent_at IS NOT NULL AND seeker_id NOT IN (SELECT id FROM testers)
UNION ALL
SELECT 'бот', segment, coalesce(answer, ''), COUNT(*), SUM(text IS NOT NULL) FROM survey_answers
WHERE wave = '2612' AND seeker_id NOT IN (SELECT id FROM testers) GROUP BY 2, 3
UNION ALL
SELECT 'приложение', segment, answer, SUM(n), 0 FROM survey_counts WHERE wave = '2612' GROUP BY 2, 3
ORDER BY 1, 2, 4 DESC;

-- Дальше — нажатия по вакансиям (vacancy_clicks, миграция 0024). Пока сервер с этой миграцией не выложен,
-- workflow «Статистика» отрезает файл по строке ниже и пишет об этом в лог: не меняйте её текст.
-- ==== нужна таблица vacancy_clicks ====

SELECT '--- North Star по неделям (week — понедельник недели; days — сколько её дней попало в период) ---' AS '';
-- North Star: сколько раз за неделю человек через vacante дошёл до работодателя или до его объявления.
--   site_direct — прямые кнопки связи «WhatsApp», «Позвонить», «Telegram» (contact_clicks: wa + call + tg),
--                 без 18.11 и 23.11: в эти дни робот под видом браузера нажал 3 609 и 4 157 раз (до RobotGuard);
--   site_out    — переходы с сайта на hh.kz, OLX и исходный пост, «Откликнуться в Telegram» и «Беру смену»
--                 (vacancy_clicks: hh, olx, orig, bot, take; до миграции 0024 они не считались);
--   app_sent    — отклики из приложения: с профилем (applications, без тестовых) и без профиля
--                 (funnel_counts, шаг sent_plain: один на человека в день);
--   north_star  = site_direct + site_out + app_sent.
-- Не входят: to_app — переходы с сайта в приложение (app, pf): показаны рядом, но не прибавлены, потому что
-- отклик, сделанный в приложении, уже есть в app_sent; miss (контакта в посте не нашлось) и robot; отклики
-- в боте на вакансии самих работодателей — они лежат в базе бота (D1), их показывает bot_stats.py.
WITH days(day) AS (SELECT :since UNION ALL SELECT date(day, '+1 day') FROM days WHERE day < date('now', '+5 hours') AND day < date(:since, '+400 days')),
weeks AS (SELECT date(day, 'weekday 0', '-6 days') AS week, MIN(day) AS first_day, MAX(day) AS last_day, COUNT(*) AS days FROM days GROUP BY 1)
SELECT week, days, site_direct, site_out, app_sent, site_direct + site_out + app_sent AS north_star, to_app FROM (
  SELECT w.week, w.days,
    (SELECT coalesce(SUM(n), 0) FROM contact_clicks c WHERE c.day BETWEEN w.first_day AND w.last_day AND c.kind IN ('wa', 'call', 'tg')
       AND c.day NOT IN ('2026-11-18', '2026-11-23')) AS site_direct,
    (SELECT coalesce(SUM(n), 0) FROM human_clicks c WHERE c.day BETWEEN w.first_day AND w.last_day
       AND c.kind IN ('hh', 'olx', 'orig', 'bot', 'take') AND c.source <> 'app') AS site_out,
    (SELECT COUNT(*) FROM sent s WHERE s.day BETWEEN w.first_day AND w.last_day)
      + (SELECT coalesce(SUM(n), 0) FROM funnel_counts f WHERE f.day BETWEEN w.first_day AND w.last_day AND f.step = 'sent_plain') AS app_sent,
    (SELECT coalesce(SUM(n), 0) FROM human_clicks c WHERE c.day BETWEEN w.first_day AND w.last_day AND c.kind IN ('app', 'pf')) AS to_app
  FROM weeks w
) ORDER BY week;

SELECT '--- нажатия по источнику визита с периода (кнопки сайта; via — откуда человек пришёл на сайт; total — без miss; ig и map — ссылки заведения «Instagram» и «в 2ГИС», в total не входят) ---' AS '';
SELECT coalesce(nullif(via, ''), '—') AS via,
  SUM(CASE WHEN kind NOT IN ('miss', 'ig', 'map') THEN n ELSE 0 END) AS total,
  SUM(CASE WHEN kind = 'wa' THEN n ELSE 0 END) AS wa,
  SUM(CASE WHEN kind = 'call' THEN n ELSE 0 END) AS call,
  SUM(CASE WHEN kind = 'tg' THEN n ELSE 0 END) AS tg,
  SUM(CASE WHEN kind = 'hh' THEN n ELSE 0 END) AS hh,
  SUM(CASE WHEN kind = 'olx' THEN n ELSE 0 END) AS olx,
  SUM(CASE WHEN kind = 'orig' THEN n ELSE 0 END) AS orig,
  SUM(CASE WHEN kind = 'bot' THEN n ELSE 0 END) AS bot,
  SUM(CASE WHEN kind = 'take' THEN n ELSE 0 END) AS take,
  SUM(CASE WHEN kind = 'app' THEN n ELSE 0 END) AS app,
  SUM(CASE WHEN kind = 'pf' THEN n ELSE 0 END) AS pf,
  SUM(CASE WHEN kind = 'miss' THEN n ELSE 0 END) AS miss,
  SUM(CASE WHEN kind = 'ig' THEN n ELSE 0 END) AS ig,
  SUM(CASE WHEN kind = 'map' THEN n ELSE 0 END) AS map
FROM vacancy_clicks WHERE day >= :since AND source = 'web' GROUP BY 1 ORDER BY 2 DESC, 1;

-- Метку via дописывает к ссылке static/via.js при нажатии. WhatsApp и звонок с сайта без метки — переход
-- по ссылке из HTML без скрипта страницы: так ходят программы, а не люди
SELECT '--- WhatsApp и звонок с сайта по дням (web — кнопки вакансии, more — «Ещё в похожие»): с меткой via (люди) и без неё (без скрипта сайта); vacancies — разных вакансий без метки ---' AS '';
SELECT day, source,
  SUM(CASE WHEN coalesce(via, '') <> '' THEN n ELSE 0 END) AS with_via,
  SUM(CASE WHEN coalesce(via, '') = '' THEN n ELSE 0 END) AS no_via,
  COUNT(DISTINCT CASE WHEN coalesce(via, '') = '' THEN vacancy_id END) AS vacancies
FROM vacancy_clicks WHERE day >= :since AND source IN ('web', 'more') AND kind IN ('wa', 'call') GROUP BY 1, 2 ORDER BY 1, 2;

-- Контакты по вакансиям из трёх мест в одном виде: нажатия на сайте и отклики без профиля из приложения
-- (vacancy_clicks; miss не берём: контакта не нашлось) и отклики с профилем (applications, без тестовых:
-- способ отклика переведён в тот же вид, with_profile = 1). Отклики с профилем добавлены, чтобы в списки
-- попадали и вакансии, на которые откликаются из каналов: там кнопка ведёт сразу в приложение, мимо сайта.
CREATE TEMP VIEW touches AS
  SELECT day, vacancy_id, kind, n, 0 AS with_profile FROM human_clicks WHERE kind NOT IN ('miss', 'ig', 'map')
  UNION ALL
  SELECT date(a.sent_at, '+5 hours'), a.vacancy_id,
    CASE a.method WHEN 'whatsapp' THEN 'wa' WHEN 'telegram' THEN 'tg' WHEN 'call' THEN 'call' WHEN 'hh' THEN 'hh' WHEN 'bot' THEN 'bot' ELSE 'orig' END,
    1, 1
  FROM applications a WHERE a.sent_at IS NOT NULL AND a.seeker_id NOT IN (SELECT id FROM testers);
-- Вакансия → заведение и работодатель из CRM. Лог workflow открытый (репозиторий публичный), поэтому здесь только
-- названия из самих объявлений: ручные правки из админки (edits) и статус работодателя в CRM сюда не попадают.
-- Полный список с правками и статусом — в админке.
CREATE TEMP VIEW known AS
  SELECT v.id AS vacancy_id, v.title, e.id AS employer_id, e.name AS employer, p.name AS venue
  FROM employer_vacancies v JOIN venues p ON p.id = v.venue_id JOIN employers e ON e.id = p.employer_id;

SELECT '--- топ-100 вакансий по контактам за 7 дней (total = direct + out + to_app; with_profile — из них отклики с профилем) ---' AS '';
-- direct — написали или позвонили работодателю напрямую (wa, call, tg); out — ушли к его объявлению на hh.kz,
-- OLX, в исходный пост или в бота (hh, olx, orig, bot, take); to_app — перешли с сайта в приложение (app, pf).
-- «—» вместо названий — вакансии нет в CRM.
SELECT x.vacancy_id,
  SUM(x.n) AS total,
  SUM(CASE WHEN x.kind IN ('wa', 'call', 'tg') THEN x.n ELSE 0 END) AS direct,
  SUM(CASE WHEN x.kind IN ('hh', 'olx', 'orig', 'bot', 'take') THEN x.n ELSE 0 END) AS out,
  SUM(CASE WHEN x.kind IN ('app', 'pf') THEN x.n ELSE 0 END) AS to_app,
  SUM(x.n * x.with_profile) AS with_profile,
  coalesce(substr(k.title, 1, 40), '—') AS title,
  coalesce(substr(k.employer, 1, 40), '—') AS employer,
  coalesce(substr(k.venue, 1, 40), '—') AS venue
FROM touches x LEFT JOIN known k ON k.vacancy_id = x.vacancy_id
WHERE x.day >= date('now', '+5 hours', '-6 days')
GROUP BY x.vacancy_id ORDER BY total DESC, x.vacancy_id LIMIT 100;

SELECT '--- топ-30 работодателей по контактам за 14 дней (те же столбцы; только вакансии, которые есть в CRM) ---' AS '';
-- Кому из работодателей звонить первым: direct — число для разговора «через vacante вам написали или
-- позвонили N раз». vacancies — у скольких его вакансий были контакты.
SELECT substr(k.employer, 1, 40) AS employer,
  COUNT(DISTINCT x.vacancy_id) AS vacancies,
  SUM(x.n) AS total,
  SUM(CASE WHEN x.kind IN ('wa', 'call', 'tg') THEN x.n ELSE 0 END) AS direct,
  SUM(CASE WHEN x.kind IN ('hh', 'olx', 'orig', 'bot', 'take') THEN x.n ELSE 0 END) AS out,
  SUM(CASE WHEN x.kind IN ('app', 'pf') THEN x.n ELSE 0 END) AS to_app,
  SUM(x.n * x.with_profile) AS with_profile
FROM touches x JOIN known k ON k.vacancy_id = x.vacancy_id
WHERE x.day >= date('now', '+5 hours', '-13 days')
GROUP BY k.employer_id ORDER BY total DESC, k.employer_id LIMIT 30;

SELECT '--- все нажатия по неделям: где кнопка (source: web — сайт, tg/tgt/tgc — каналы, bot — бот, app — приложение) и вид ---' AS '';
SELECT date(day, 'weekday 0', '-6 days') AS week, source, kind, SUM(n) AS n FROM vacancy_clicks
GROUP BY 1, 2, 3 ORDER BY 1, 2, 4 DESC;

SELECT '--- ссылки заведения «Instagram» (ig) и «в 2ГИС» (map) на странице вакансии и в карточке заведения в приложении, по дням и месту (с 07.12) ---' AS '';
SELECT day, source, kind, SUM(n) AS n, COUNT(DISTINCT vacancy_id) AS vacancies FROM vacancy_clicks
WHERE kind IN ('ig', 'map') AND day >= date('now', '+5 hours', '-30 days') GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;

SELECT '--- нажатия людей, пришедших на сайт из Instagram (ig) и 2ГИС (2gis), по дням ---' AS '';
SELECT day, via, kind, SUM(n) AS n FROM vacancy_clicks WHERE via IN ('ig', '2gis') GROUP BY 1, 2, 3 ORDER BY 1;

-- Польза для работодателей (Мирас 07.12: «оценку, насколько им полезно было, и из тех, кому отклик присылали,
-- кто заходил»). Отклик «ушёл»: соискатель нажал «Да, отправил» или работодатель открыл ссылку из отклика.
-- Работодатель — из CRM по вакансии, иначе название из самого отклика (как в объявлении). «Заходил» — открыл
-- профиль кандидата по ссылке (views), «Показать телефон», ответил на странице (Пригласить / Не подходит, переписка).
-- Звонки и ответы в WhatsApp сюда не попадают: про них знает только соискатель (stage — что он отметил сам).
CREATE TEMP TABLE emp_apps AS
  SELECT a.id, a.vacancy_id, a.vkind, a.method, a.with_link, a.stage, a.city,
    coalesce(a.sent_at, (SELECT MIN(w.at) FROM views w WHERE w.application_id = a.id)) AS at,
    coalesce('crm' || k.employer_id, 'ad:' || lower(trim(nullif(a.employer, ''))), 'vac:' || a.vacancy_id) AS ekey,
    coalesce(k.employer, nullif(trim(a.employer), ''), '—') AS employer,
    (SELECT COUNT(*) FROM views w WHERE w.application_id = a.id) AS views,
    coalesce((SELECT MAX(w.phone_shown) FROM views w WHERE w.application_id = a.id), 0) AS phone,
    EXISTS (SELECT 1 FROM application_events e WHERE e.application_id = a.id AND e.by = 'employer' AND e.stage != 'seen')
      OR EXISTS (SELECT 1 FROM messages m WHERE m.application_id = a.id AND m.by = 'employer') AS answered,
    a.stage IN ('invited', 'interview', 'offer', 'hired') AS invited,
    a.stage = 'hired' AS hired,
    a.stage IN ('rejected', 'no_answer', 'not_interested') AS closed
  FROM app_rows a LEFT JOIN known k ON k.vacancy_id = a.vacancy_id
  WHERE a.sent_at IS NOT NULL OR EXISTS (SELECT 1 FROM views w WHERE w.application_id = a.id);
CREATE TEMP TABLE emp_sum AS
  SELECT ekey, MAX(employer) AS employer, MAX(vkind) AS vkind, COUNT(DISTINCT vacancy_id) AS vacancies, COUNT(*) AS applies,
    SUM(with_link) AS with_link, SUM(views > 0) AS opened, SUM(views) AS views, SUM(phone) AS phone, SUM(answered) AS answered,
    SUM(invited) AS invited, SUM(hired) AS hired, SUM(closed) AS closed,
    date(MIN(at), '+5 hours') AS first, date(MAX(at), '+5 hours') AS last
  FROM emp_apps GROUP BY ekey;

SELECT '--- работодатели, которым ушли отклики с профилем, за всё время: сколько их и кто заходил (по виду вакансии; employers_* — сколько работодателей) ---' AS '';
SELECT vkind, COUNT(*) AS employers, SUM(applies) AS applies, SUM(with_link) AS with_link,
  SUM(with_link > 0) AS employers_with_link, SUM(opened > 0) AS employers_opened, SUM(phone > 0) AS employers_phone,
  SUM(answered > 0) AS employers_answered, SUM(invited > 0) AS employers_invited_by_seeker, SUM(hired > 0) AS employers_hired
FROM emp_sum GROUP BY vkind ORDER BY 2 DESC;

SELECT '--- работодатели, которым ушёл отклик со ссылкой на профиль, каждый: сначала кто открывал (opened — сколько откликов открыл, views — открытий всего, phone — «Показать телефон», page — ответил на странице, invited/closed — что отметил соискатель; vacancy — одна из его вакансий, vacante.kz/v/<id>/) ---' AS '';
SELECT substr(employer, 1, 36) AS employer, vkind, vacancies, applies, with_link, opened, views, phone, answered AS page, invited, closed, first, last,
  (SELECT MIN(a.vacancy_id) FROM emp_apps a WHERE a.ekey = emp_sum.ekey) AS vacancy
FROM emp_sum WHERE with_link > 0 OR opened > 0 ORDER BY opened > 0 DESC, opened DESC, applies DESC, employer LIMIT 250;

SELECT '--- работодатели: отклики без ссылки (hh.kz, звонок, пост) — сколько работодателей и откликов ---' AS '';
SELECT vkind, coalesce(method, '—') AS method, COUNT(DISTINCT ekey) AS employers, COUNT(*) AS applies, SUM(invited) AS invited, SUM(closed) AS closed
FROM emp_apps WHERE with_link = 0 GROUP BY 1, 2 ORDER BY 4 DESC;

-- Все контакты через vacante по работодателю из CRM: нажатия на сайте, в каналах, боте и приложении (vacancy_clicks,
-- с 27.11) и отклики с профилем. Распределение — сколько работодателей получили столько-то контактов.
CREATE TEMP TABLE emp_touch AS
  SELECT k.employer_id, MAX(k.employer) AS employer, COUNT(DISTINCT x.vacancy_id) AS vacancies, SUM(x.n) AS total,
    SUM(CASE WHEN x.kind IN ('wa', 'call', 'tg') THEN x.n ELSE 0 END) AS direct,
    SUM(CASE WHEN x.kind IN ('hh', 'olx', 'orig', 'bot', 'take') THEN x.n ELSE 0 END) AS out,
    SUM(CASE WHEN x.kind IN ('app', 'pf') THEN x.n ELSE 0 END) AS to_app,
    SUM(x.n * x.with_profile) AS with_profile
  FROM touches x JOIN known k ON k.vacancy_id = x.vacancy_id WHERE x.day >= '2026-11-27' GROUP BY k.employer_id;

SELECT '--- работодатели из CRM с 27.11: сколько контактов через vacante получил каждый (direct — WhatsApp, звонок, Telegram; total — все переходы к нему) ---' AS '';
WITH b(ord, label, lo, hi) AS (VALUES (1, '1', 1, 1), (2, '2–4', 2, 4), (3, '5–9', 5, 9), (4, '10–19', 10, 19), (5, '20–49', 20, 49), (6, '50+', 50, 1000000))
SELECT b.label AS contacts,
  (SELECT COUNT(*) FROM emp_touch e WHERE e.total BETWEEN b.lo AND b.hi) AS by_total,
  (SELECT COUNT(*) FROM emp_touch e WHERE e.direct BETWEEN b.lo AND b.hi) AS by_direct
FROM b ORDER BY b.ord;
SELECT 'работодателей в CRM с вакансией на сайте с 27.11' AS what,
  (SELECT COUNT(DISTINCT k.employer_id) FROM known k JOIN employer_vacancies v ON v.id = k.vacancy_id WHERE v.last_seen >= '2026-11-27') AS n
UNION ALL SELECT 'из них получили хоть один контакт', (SELECT COUNT(*) FROM emp_touch WHERE total > 0)
UNION ALL SELECT 'из них хоть один прямой (WhatsApp, звонок, Telegram)', (SELECT COUNT(*) FROM emp_touch WHERE direct > 0)
UNION ALL SELECT 'контактов всего', (SELECT SUM(total) FROM emp_touch)
UNION ALL SELECT 'прямых всего', (SELECT SUM(direct) FROM emp_touch);

SELECT '--- работодатели из CRM с 27.11: топ-60 по прямым контактам (WhatsApp, звонок, Telegram) ---' AS '';
SELECT substr(employer, 1, 36) AS employer, vacancies, total, direct, out, to_app, with_profile
FROM emp_touch WHERE direct > 0 ORDER BY direct DESC, total DESC, employer_id LIMIT 60;

-- Вакансии, которые работодатели разместили сами через бота или сайт (id bot-…): что они получили и заходил ли
-- работодатель. Переписка с ботом сохраняется с 02.12 (bot_chats): нажатия кнопок и сообщения работодателя после
-- этого дня. Имя и Telegram работодателя не выводим, только номер вакансии и название, как на сайте.
SELECT '--- вакансии работодателей из бота: контакты на сайте и в приложении (с 27.11), отклики с профилем, открытия профилей ---' AS '';
SELECT v.id AS vacancy, substr(v.title, 1, 30) AS title, date(v.posted_at, '+5 hours') AS posted, v.active,
  (SELECT coalesce(SUM(n), 0) FROM human_clicks c WHERE c.vacancy_id = v.id AND c.kind IN ('wa', 'call', 'tg')) AS direct,
  (SELECT coalesce(SUM(n), 0) FROM human_clicks c WHERE c.vacancy_id = v.id AND c.kind IN ('bot', 'take')) AS to_bot,
  (SELECT coalesce(SUM(n), 0) FROM human_clicks c WHERE c.vacancy_id = v.id AND c.kind IN ('app', 'pf')) AS to_app,
  (SELECT COUNT(*) FROM emp_apps a WHERE a.vacancy_id = v.id) AS applies,
  (SELECT coalesce(SUM(views > 0), 0) FROM emp_apps a WHERE a.vacancy_id = v.id) AS opened
FROM employer_vacancies v WHERE v.source = 'bot' ORDER BY v.posted_at;

SELECT '--- работодатели из бота: что делали в чате с ботом с 02.12 (по вакансиям в чате; buttons — нажатий кнопок, apps_button — «Отклики», own_words — написали сами) ---' AS '';
SELECT json_extract(j.value, '$.id') AS job, json_extract(j.value, '$.kind') AS kind, json_extract(j.value, '$.status') AS status,
  json_extract(j.value, '$.pro') AS pro, substr(json_extract(j.value, '$.title'), 1, 30) AS title,
  date(c.created_at, '+5 hours') AS chat_from, date(c.last_in_at, '+5 hours') AS last_in,
  (SELECT COUNT(*) FROM bot_messages m WHERE m.chat_ref = c.id AND m.author = 'employer' AND m.kind = 'button') AS buttons,
  (SELECT COUNT(*) FROM bot_messages m WHERE m.chat_ref = c.id AND m.author = 'employer' AND m.kind = 'button' AND m.text LIKE '%тклик%') AS apps_button,
  (SELECT COUNT(*) FROM bot_messages m WHERE m.chat_ref = c.id AND m.author = 'employer' AND m.kind = 'text') AS own_words
FROM bot_chats c, json_each(c.jobs) j
WHERE json_extract(j.value, '$.status') IN ('approved', 'closed', 'pending', 'payment')
ORDER BY job;
