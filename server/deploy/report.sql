-- Числа сервера для отчёта Мирасу в бот (vacante/report.py, workflow «Отчёт»): день, неделя, месяц.
-- Только числа, без имён, телефонов и id. База открывается на чтение (sqlite3 -readonly).
-- :from и :to — первый и последний день периода (ГГГГ-ММ-ДД, время Казахстана): report.py подставляет их
-- строками в кавычках. Вывод — строки «ключ|число», их разбирает report.py.
.mode list
.separator |
DROP TABLE IF EXISTS temp.p;
DROP VIEW IF EXISTS temp.testers;
DROP VIEW IF EXISTS temp.prof;
DROP VIEW IF EXISTS temp.sent;
CREATE TEMP TABLE p AS SELECT
  :from AS d1, :to AS d2,
  strftime('%Y-%m-%dT%H:%M:%SZ', :from || 'T00:00:00', '-5 hours') AS t1,
  strftime('%Y-%m-%dT%H:%M:%SZ', date(:to, '+1 day') || 'T00:00:00', '-5 hours') AS t2;
-- Похожие на тестовые: проверка выкладки (smoke.py) и имена «тест/test», как в stats.sql
CREATE TEMP VIEW testers AS
  SELECT s.id FROM seekers s LEFT JOIN profiles pr ON pr.seeker_id = s.id
  WHERE s.id = 9007199254740991
     OR lower(s.first_name) LIKE '%test%' OR s.first_name LIKE '%тест%' OR s.first_name LIKE '%Тест%'
     OR lower(coalesce(pr.name, '')) LIKE '%test%' OR coalesce(pr.name, '') LIKE '%тест%' OR coalesce(pr.name, '') LIKE '%Тест%';
CREATE TEMP VIEW prof AS
  SELECT s.id, s.created_at FROM seekers s
  WHERE EXISTS (SELECT 1 FROM profiles pr WHERE pr.seeker_id = s.id) AND s.id NOT IN (SELECT id FROM testers);
CREATE TEMP VIEW sent AS
  SELECT a.* FROM applications a, p
  WHERE a.sent_at >= p.t1 AND a.sent_at < p.t2 AND a.seeker_id NOT IN (SELECT id FROM testers);

-- Приложение в Telegram: люди за период (открытия по дням минус повторные в том же периоде, funnel.ts)
SELECT 'app_people', (SELECT coalesce(SUM(n), 0) FROM funnel_counts, p WHERE step = 'open' AND day BETWEEN d1 AND d2)
  - (SELECT coalesce(SUM(n), 0) FROM funnel_returns, p
     WHERE day BETWEEN d1 AND d2 AND gap <= CAST(julianday(day) - julianday(d1) AS INTEGER));
SELECT 'app_opens_daily', (SELECT coalesce(SUM(n), 0) FROM funnel_counts, p WHERE step = 'open' AND day BETWEEN d1 AND d2);
SELECT 'profile_start', (SELECT coalesce(SUM(n), 0) FROM funnel_counts, p WHERE step = 'profile_start' AND day BETWEEN d1 AND d2);
SELECT 'sent_plain', (SELECT coalesce(SUM(n), 0) FROM funnel_counts, p WHERE step = 'sent_plain' AND day BETWEEN d1 AND d2);
SELECT 'sheet_open', (SELECT coalesce(SUM(n), 0) FROM apply_steps, p WHERE step = 'open' AND day BETWEEN d1 AND d2);

-- Чем пользуются в приложении (server/src/usage.ts): люди за период и действия, по функциям; platform all/tg/web
SELECT 'u_' || f.feature || '_people',
  (SELECT coalesce(SUM(people), 0) FROM app_usage, p WHERE feature = f.feature AND day BETWEEN d1 AND d2)
  - (SELECT coalesce(SUM(n), 0) FROM app_usage_returns, p
     WHERE feature = f.feature AND day BETWEEN d1 AND d2 AND gap <= CAST(julianday(day) - julianday(d1) AS INTEGER))
FROM (SELECT DISTINCT feature FROM app_usage) f;
SELECT 'u_' || feature || '_actions', SUM(actions) FROM app_usage, p WHERE day BETWEEN d1 AND d2 GROUP BY feature;
SELECT 'u_app_' || pl.platform || '_people',
  (SELECT coalesce(SUM(people), 0) FROM app_usage, p WHERE feature = 'app' AND platform = pl.platform AND day BETWEEN d1 AND d2)
  - (SELECT coalesce(SUM(n), 0) FROM app_usage_returns, p
     WHERE feature = 'app' AND platform = pl.platform AND day BETWEEN d1 AND d2
       AND gap <= CAST(julianday(day) - julianday(d1) AS INTEGER))
FROM (SELECT DISTINCT platform FROM app_usage) pl;
SELECT 'usage_since', coalesce((SELECT MIN(day) FROM app_usage), '');

-- Профили и отклики
SELECT 'profiles_new', (SELECT COUNT(*) FROM prof, p WHERE created_at >= t1 AND created_at < t2);
SELECT 'profiles_total', (SELECT COUNT(*) FROM prof, p WHERE created_at < t2);
SELECT 'photos_new', (SELECT COUNT(*) FROM photos ph, p WHERE ph.uploaded_at >= t1 AND ph.uploaded_at < t2);
SELECT 'applied', (SELECT COUNT(*) FROM sent);
SELECT 'applied_people', (SELECT COUNT(DISTINCT seeker_id) FROM sent);
SELECT 'applied_link', (SELECT COUNT(*) FROM sent WHERE with_link = 1);
-- По городам (картинка «По городам»): отклики — город вакансии, новые соискатели — город из профиля.
-- В ключе только [a-z0-9_]: «ust-kamenogorsk» → «ust_kamenogorsk»
SELECT 'city_applied_' || replace(coalesce(city, 'none'), '-', '_'), COUNT(*) FROM sent GROUP BY city;
SELECT 'city_profiles_' || replace(pr.city, '-', '_'), COUNT(*) FROM prof JOIN profiles pr ON pr.seeker_id = prof.id, p
  WHERE prof.created_at >= p.t1 AND prof.created_at < p.t2 GROUP BY pr.city;

-- Работодатели и профили: открыли профиль (первый раз по отклику), «Показать телефон», ответ, сообщения
SELECT 'emp_opened', (SELECT COUNT(*) FROM
  (SELECT application_id, MIN(at) AS at FROM views WHERE application_id IS NOT NULL GROUP BY application_id) v, p
  WHERE v.at >= t1 AND v.at < t2);
SELECT 'emp_views', (SELECT COUNT(*) FROM views, p WHERE at >= t1 AND at < t2);
SELECT 'emp_phone', (SELECT COUNT(*) FROM views, p WHERE phone_shown = 1 AND at >= t1 AND at < t2);
SELECT 'emp_invited', (SELECT COUNT(DISTINCT application_id) FROM application_events, p
  WHERE by = 'employer' AND stage IN ('invited', 'interview', 'offer', 'hired') AND at >= t1 AND at < t2);
SELECT 'emp_rejected', (SELECT COUNT(DISTINCT application_id) FROM application_events, p
  WHERE by = 'employer' AND stage = 'rejected' AND at >= t1 AND at < t2);
SELECT 'emp_messages', (SELECT COUNT(*) FROM messages, p WHERE by = 'employer' AND at >= t1 AND at < t2);
SELECT 'hired', (SELECT COUNT(DISTINCT application_id) FROM application_events, p WHERE stage = 'hired' AND at >= t1 AND at < t2);

-- Переходы к работодателям по вакансиям (human_clicks: vacancy_clicks без обхода программами, миграция 0046): прямые кнопки, hh.kz и другие сайты, в приложение
SELECT 'clicks_direct', (SELECT coalesce(SUM(n), 0) FROM human_clicks, p WHERE kind IN ('wa', 'call', 'tg') AND day BETWEEN d1 AND d2);
SELECT 'clicks_hh', (SELECT coalesce(SUM(n), 0) FROM human_clicks, p WHERE kind = 'hh' AND day BETWEEN d1 AND d2);
SELECT 'clicks_other', (SELECT coalesce(SUM(n), 0) FROM human_clicks, p WHERE kind IN ('olx', 'orig', 'bot', 'take') AND day BETWEEN d1 AND d2);
SELECT 'clicks_app', (SELECT coalesce(SUM(n), 0) FROM human_clicks, p WHERE kind IN ('app', 'pf') AND day BETWEEN d1 AND d2);
SELECT 'clicks_venue', (SELECT coalesce(SUM(n), 0) FROM human_clicks, p WHERE kind IN ('ig', 'map') AND day BETWEEN d1 AND d2);
SELECT 'clicks_vacancies', (SELECT COUNT(DISTINCT vacancy_id) FROM human_clicks, p
  WHERE kind IN ('wa', 'call', 'tg', 'hh', 'olx', 'orig', 'bot', 'take') AND day BETWEEN d1 AND d2);

-- Бот соискателям: сколько сообщений ушло (подборки, напоминания) и скольким людям не дошло (403/400 — заблокировали)
SELECT 'bot_sent', (SELECT COUNT(*) FROM reminders, p WHERE sent_at >= t1 AND sent_at < t2 AND message_id IS NOT NULL);
SELECT 'bot_digests', (SELECT COUNT(*) FROM reminders, p WHERE kind = 'digest' AND sent_at >= t1 AND sent_at < t2 AND message_id IS NOT NULL);
SELECT 'bot_undelivered_people', (SELECT COUNT(DISTINCT seeker_id) FROM reminders, p
  WHERE sent_at >= t1 AND sent_at < t2 AND message_id IS NULL);
-- Заблокировали в периоде: последнее доставленное сообщение раньше конца периода, а первое недоставленное после него — в периоде
SELECT 'bot_blocked_people', (SELECT COUNT(*) FROM (
  SELECT r.seeker_id, MIN(r.sent_at) AS fail FROM reminders r
  JOIN (SELECT seeker_id, MAX(sent_at) AS ok FROM reminders WHERE message_id IS NOT NULL GROUP BY seeker_id) d
    ON d.seeker_id = r.seeker_id AND r.sent_at > d.ok
  WHERE r.message_id IS NULL AND r.sent_at IS NOT NULL GROUP BY r.seeker_id) b, p
  WHERE b.fail >= t1 AND b.fail < t2);

-- Письма работодателям в WhatsApp (server/src/whatsapp.ts, vacante/wa_outreach.py) и что было дальше: ответили,
-- «нет», открыли кабинет из письма, вошли, включили сводку в Telegram, открыли «Поднять в топ», «Я оплатил»,
-- оплата подтверждена. Числа работодателей за период, не накопительно
SELECT 'wa_letters', (SELECT COUNT(*) FROM wa_outbox, p WHERE status = 'sent' AND sent_at >= t1 AND sent_at < t2);
SELECT 'wa_replied', (SELECT COUNT(DISTINCT m.chat_ref) FROM wa_messages m, p WHERE m.author = 'client' AND m.at >= t1 AND m.at < t2
  AND EXISTS (SELECT 1 FROM wa_messages o WHERE o.chat_ref = m.chat_ref AND o.author IN ('outreach', 'note')));
SELECT 'wa_stopped', (SELECT COUNT(*) FROM wa_chats, p WHERE stopped_at >= t1 AND stopped_at < t2);
SELECT 'cab_open', (SELECT COUNT(DISTINCT employer_id) FROM cabinet_hits, p WHERE page = 'cabinet' AND day BETWEEN d1 AND d2);
SELECT 'cab_login', (SELECT COUNT(DISTINCT employer_id) FROM cabinet_access, p WHERE created_at >= t1 AND created_at < t2);
SELECT 'cab_digest', (SELECT COUNT(DISTINCT employer_id) FROM employer_digests, p WHERE created_at >= t1 AND created_at < t2);
SELECT 'cab_pro_open', (SELECT COUNT(DISTINCT employer_id) FROM cabinet_hits, p WHERE page = 'pro' AND day BETWEEN d1 AND d2);
SELECT 'cab_pro_claimed', (SELECT COUNT(*) FROM cabinet_pro, p WHERE created_at >= t1 AND created_at < t2);
SELECT 'cab_pro_paid', (SELECT COUNT(*) FROM cabinet_pro, p WHERE status = 'confirmed' AND decided_at >= t1 AND decided_at < t2);

-- Показатели доработок 14.12 (отчёт UX): экран согласия (полная и короткая анкета) и «когда выйти» в новых анкетах
SELECT 'kpi_consent_reached', (SELECT coalesce(SUM(reached), 0) FROM funnel_form, p WHERE screen IN ('consent', 'q_consent') AND day BETWEEN d1 AND d2);
SELECT 'kpi_consent_passed', (SELECT coalesce(SUM(passed), 0) FROM funnel_form, p WHERE screen IN ('consent', 'q_consent') AND day BETWEEN d1 AND d2);
SELECT 'kpi_start_filled', (SELECT COUNT(*) FROM prof JOIN profiles pr ON pr.seeker_id = prof.id, p
  WHERE prof.created_at >= p.t1 AND prof.created_at < p.t2 AND coalesce(pr.start, '') != '');
-- «Работодатель молчит» (server/src/reminder-bot.ts silentMessage): в reminders.text «similar:<id>,<id>,<id>» —
-- какие вакансии ушли. Отклик из него — отправленный после сообщения отклик на одну из них
-- «Позвонить» и «WhatsApp» на странице профиля (server/src/page.ts, profile_clicks): с приглашениями это действия
-- работодателя после просмотра профиля, база 7 из 116 (6%) за 07–13.12
SELECT 'kpi_pf_clicks', (SELECT coalesce(SUM(n), 0) FROM profile_clicks, p WHERE day BETWEEN d1 AND d2);
-- «Отправить такое же сообщение ещё в похожие» после отклика (23.12): нажатия WhatsApp из этого блока на сайте (more)
-- и в приложении (appmore), переходы /go/ считает сервер
SELECT 'kpi_more_clicks', (SELECT coalesce(SUM(n), 0) FROM human_clicks, p WHERE source IN ('more', 'appmore') AND kind = 'wa' AND day BETWEEN d1 AND d2);
-- Недельная подборка тем, кто перестал открывать ежедневную (23.12, reminder-bot.ts weeklyMessage): сколько ушло
-- и сколько из получивших потом открыли приложение (seen_at позже подборки)
SELECT 'kpi_weekly_sent', (SELECT COUNT(*) FROM reminders, p WHERE kind = 'digest' AND text = 'weekly' AND message_id IS NOT NULL AND sent_at >= t1 AND sent_at < t2);
SELECT 'kpi_weekly_back', (SELECT COUNT(DISTINCT r.seeker_id) FROM reminders r JOIN seekers s ON s.id = r.seeker_id, p
  WHERE r.kind = 'digest' AND r.text = 'weekly' AND r.message_id IS NOT NULL AND r.sent_at >= p.t1 AND r.sent_at < p.t2 AND s.seen_at > r.sent_at);
SELECT 'kpi_sim_sent', (SELECT COUNT(*) FROM reminders r, p
  WHERE r.kind = 'status_check' AND r.text LIKE 'similar:%' AND r.message_id IS NOT NULL AND r.sent_at >= p.t1 AND r.sent_at < p.t2);
SELECT 'kpi_sim_applied', (SELECT COUNT(DISTINCT a.id) FROM applications a
  JOIN reminders r ON r.seeker_id = a.seeker_id AND r.kind = 'status_check' AND r.text LIKE 'similar:%' AND r.sent_at IS NOT NULL
    AND instr(',' || substr(r.text, 9) || ',', ',' || a.vacancy_id || ',') > 0, p
  WHERE a.sent_at >= r.sent_at AND a.sent_at >= p.t1 AND a.sent_at < p.t2 AND a.seeker_id NOT IN (SELECT id FROM testers));
