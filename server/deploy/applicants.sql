-- Кто откликнулся с профилем на вакансии работодателя: для писем работодателям «вот кто вам откликнулся»
-- (Мирас 07.12: «вставь списком с номерами телефонов, именем и ссылкой на профиль всех, кто откликался к каждому»).
-- Workflow «Отклики работодателям» печатает результат только запечатанным одноразовым ключом ассистента:
-- здесь имена и телефоны соискателей. В список попадает только тот, кто сам отправил отклик со ссылкой на
-- профиль на вакансию ЭТОГО работодателя (или работодатель уже открыл ссылку из отклика): этим соискатель
-- согласился показать ему профиль с телефоном. Кто только нажал «Позвонить» без профиля — не перечисляется.
-- Работодатели — из CRM, у кого с :since не меньше :min контактов через vacante (как emp_touch в stats.sql).
-- :since, :min, :employers (список id через запятую или пусто) и :mass (1 или 0) workflow подставляет после проверки.
-- Ключи кабинетов (p.vacante.kz/e/<ключ>, server/src/employer-cabinet.ts) workflow досчитывает сам из токена бота.
.mode list
.headers off
WITH testers AS (
  SELECT s.id FROM seekers s LEFT JOIN profiles p ON p.seeker_id = s.id
  WHERE s.id = 9007199254740991
     OR lower(s.first_name) LIKE '%test%' OR s.first_name LIKE '%тест%' OR s.first_name LIKE '%Тест%'
     OR lower(coalesce(p.name, '')) LIKE '%test%' OR coalesce(p.name, '') LIKE '%тест%' OR coalesce(p.name, '') LIKE '%Тест%'
), known AS (
  SELECT v.id AS vacancy_id, v.title, v.source, v.active, v.last_seen, v.posted_at,
    e.id AS employer_id, e.name AS employer, p.name AS venue, p.city
  FROM employer_vacancies v JOIN venues p ON p.id = v.venue_id JOIN employers e ON e.id = p.employer_id
), touches AS (
  SELECT day, vacancy_id, kind, n, 0 AS with_profile FROM vacancy_clicks WHERE kind NOT IN ('miss', 'ig', 'map')
  UNION ALL
  SELECT date(a.sent_at, '+5 hours'), a.vacancy_id,
    CASE a.method WHEN 'whatsapp' THEN 'wa' WHEN 'telegram' THEN 'tg' WHEN 'call' THEN 'call' WHEN 'hh' THEN 'hh' WHEN 'bot' THEN 'bot' ELSE 'orig' END,
    1, 1
  FROM applications a WHERE a.sent_at IS NOT NULL AND a.seeker_id NOT IN (SELECT id FROM testers)
), touched AS (
  SELECT k.employer_id, MAX(k.employer) AS employer, SUM(x.n) AS total,
    SUM(CASE WHEN x.kind IN ('wa', 'call', 'tg') THEN x.n ELSE 0 END) AS direct,
    SUM(CASE WHEN x.kind = 'wa' THEN x.n ELSE 0 END) AS wa,
    SUM(CASE WHEN x.kind = 'call' THEN x.n ELSE 0 END) AS call,
    SUM(CASE WHEN x.kind = 'tg' THEN x.n ELSE 0 END) AS tg,
    SUM(CASE WHEN x.kind IN ('hh', 'olx', 'orig', 'bot', 'take') THEN x.n ELSE 0 END) AS out,
    SUM(CASE WHEN x.kind IN ('app', 'pf') THEN x.n ELSE 0 END) AS to_app
  FROM touches x JOIN known k ON k.vacancy_id = x.vacancy_id
  WHERE x.day >= :since GROUP BY k.employer_id
  HAVING SUM(x.n) >= :min OR ',' || :employers || ',' LIKE '%,' || k.employer_id || ',%'
), mass AS (
  -- :mass = 1 — ещё работодатели с активной вакансией массового набора (грузчики, разнорабочие, склад), даже если
  -- по ней ещё не нажимали: Мирас 15.12 после двух оплат «Про» за грузчиков — «таких же ищи других».
  -- LIKE в SQLite не различает регистр только у латиницы, поэтому основы слов без первой буквы или в двух видах
  -- (vacante/wa_outreach.py MASS — то же самое для писем)
  SELECT employer_id, MAX(employer) AS employer FROM known
  WHERE :mass = 1 AND active = 1 AND (title LIKE '%рузчик%' OR title LIKE '%азнорабоч%' OR title LIKE '%одсобн%'
    OR title LIKE '%Сборщи%' OR title LIKE '%сборщи%' OR title LIKE '%омплектовщи%' OR title LIKE '%паковщи%'
    OR title LIKE '%асовщи%' OR title LIKE '%ортировщи%' OR title LIKE '%Склад%' OR title LIKE '%склад%'
    OR title LIKE '%ладовщ%')
  GROUP BY employer_id
), emp AS (
  SELECT * FROM touched
  UNION ALL
  SELECT employer_id, employer, 0, 0, 0, 0, 0, 0, 0 FROM mass WHERE employer_id NOT IN (SELECT employer_id FROM touched)
), apps AS (
  SELECT a.id, a.vacancy_id, k.employer_id, a.title, a.city, a.method, a.with_link, a.stage, a.sent_at, a.source_url,
    pr.name, pr.phone,
    (SELECT l.code FROM links l WHERE l.application_id = a.id AND l.active = 1
       AND (l.expires_at IS NULL OR l.expires_at > strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) ORDER BY l.created_at DESC LIMIT 1) AS code,
    (SELECT COUNT(*) FROM views w WHERE w.application_id = a.id) AS views,
    coalesce((SELECT MAX(w.phone_shown) FROM views w WHERE w.application_id = a.id), 0) AS phone_shown
  FROM applications a JOIN known k ON k.vacancy_id = a.vacancy_id JOIN profiles pr ON pr.seeker_id = a.seeker_id
  WHERE k.employer_id IN (SELECT employer_id FROM emp) AND a.seeker_id NOT IN (SELECT id FROM testers)
    AND ((a.sent_at IS NOT NULL AND a.with_link = 1) OR EXISTS (SELECT 1 FROM views w WHERE w.application_id = a.id))
)
SELECT json_object(
  'since', :since, 'min', :min, 'at', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'),
  'employers', json((SELECT json_group_array(json_object('id', employer_id, 'name', employer, 'total', total, 'direct', direct,
      'wa', wa, 'call', call, 'tg', tg, 'out', out, 'to_app', to_app,
      -- Чатов WhatsApp Мираса с этим работодателем (server/src/whatsapp.ts): кому уже писали, первое письмо не нужно
      'wa_chats', (SELECT COUNT(*) FROM wa_chats w WHERE w.employer_id = x.employer_id))) FROM (SELECT * FROM emp ORDER BY total DESC) AS x)),
  'vacancies', json((SELECT json_group_array(json_object('id', k.vacancy_id, 'employer_id', k.employer_id, 'title', k.title,
      'venue', k.venue, 'city', k.city, 'source', k.source, 'active', k.active, 'posted_at', k.posted_at, 'last_seen', k.last_seen,
      'touches', (SELECT coalesce(SUM(x.n), 0) FROM touches x WHERE x.vacancy_id = k.vacancy_id AND x.day >= :since),
      'by_kind', json((SELECT json_group_object(kind, n) FROM (SELECT kind, SUM(n) AS n FROM touches x
        WHERE x.vacancy_id = k.vacancy_id GROUP BY kind))),
      -- Контакт работодателя из его же поста в канале (go.ts собирает его для кнопок «WhatsApp» и «Позвонить»)
      'whatsapp', (SELECT c.whatsapp FROM vacancy_contacts c WHERE c.vacancy_id = k.vacancy_id),
      'phone', (SELECT c.phone FROM vacancy_contacts c WHERE c.vacancy_id = k.vacancy_id),
      'telegram', (SELECT c.telegram FROM vacancy_contacts c WHERE c.vacancy_id = k.vacancy_id),
      -- Есть ли уже чат WhatsApp с номером из этого поста (номер в чате — только цифры: 77011234567)
      'wa_chat', EXISTS (SELECT 1 FROM vacancy_contacts c JOIN wa_chats w
        ON w.phone IN (replace(c.whatsapp, '+', ''), replace(c.phone, '+', '')) WHERE c.vacancy_id = k.vacancy_id)))
    FROM known k WHERE k.employer_id IN (SELECT employer_id FROM emp)
      AND (k.active = 1 OR EXISTS (SELECT 1 FROM touches x WHERE x.vacancy_id = k.vacancy_id AND x.day >= :since)))),
  'applicants', json((SELECT json_group_array(json_object('app', id, 'vacancy_id', vacancy_id, 'employer_id', employer_id, 'title', title,
      'city', city, 'method', method, 'with_link', with_link, 'stage', stage, 'sent_at', sent_at, 'source_url', source_url,
      'name', name, 'phone', phone, 'code', code, 'views', views, 'phone_shown', phone_shown)) FROM apps))
);
