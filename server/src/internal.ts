// Обновления Telegram, которые бот на Cloudflare передаёт серверу: всё, что касается профиля.
// Бот сам ничего о людях не хранит, он только пересылает обновление на /internal/telegram
// с общим ключом (internalKey: считается из токена бота, отдельный секрет не нужен).
// Сейчас это номер из окна «Поделиться номером», кружок для профиля, /start video, кнопки «v:…»
// под кружком, кнопки «r:…» под напоминаниями и команды /otkliki и /napominaniya (reminder-bot.ts).
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import type { Ctx } from "./app.ts";
import { internalGuard } from "./auth.ts";
import { applicationText, ensureLink, parseVacancy, patchApplication, upsertApplication } from "./applications.ts";
import { isBusinessUpdate, type BizUpdate } from "./business.ts";
import { CABINET_BUTTON, CABINET_START, confirmTelegramLogin, startTelegramLogin } from "./cabinet-auth.ts";
import { cabinetsOfChat, DIGEST_BUTTON, digestButton, OTK_START, subscribe } from "./employer-cabinet.ts";
import { HttpError, route, type Route } from "./http.ts";
import { DAY_MS, localDay } from "./time.ts";
import { videoScript } from "./labels.ts";
import { normalizePhone } from "./profile.ts";
import { applicationsMessage, pressReminder, remindersMessage, surveyReply } from "./reminder-bot.ts";
import { isSurveyReply } from "./survey.ts";
import {
  dropVideo,
  getProfile,
  getSeeker,
  getVideo,
  iso,
  phoneAsked,
  phoneAskedNew,
  putVideo,
  randomCode,
  removeFiles,
  setPhone,
  setPhoneNew,
} from "./seekers.ts";
import { MAX_DURATION, MAX_POSTER_BYTES, MAX_VIDEO_BYTES, writeAtomic } from "./video.ts";

export interface TgMessage {
  message_id: number;
  /** Когда сообщение отправлено, секунды Unix. */
  date?: number;
  from?: { id: number; first_name: string; language_code?: string };
  chat: { id: number; type: string };
  text?: string;
  /**
   * Ответ на наше сообщение с принудительным ответом (CRM: «🏠 Новое заведение», «🔎 Поиск компании»; опрос)
   * или ответ @manager_vacante на пересланное сообщение работодателя (botchats.ts).
   */
  reply_to_message?: { message_id?: number; text?: string };
  contact?: { phone_number: string; user_id?: number; first_name?: string };
  video_note?: {
    file_id: string;
    file_unique_id: string;
    duration: number;
    length?: number;
    file_size?: number;
    thumbnail?: { file_id: string; file_unique_id: string; width: number; height: number; file_size?: number };
  };
  /** Обычное видео вместо кружка: подсказываем, как записать кружок. */
  video?: { file_id: string; duration: number };
}

export interface TgCallback {
  id: string;
  from: { id: number; first_name: string; username?: string; language_code?: string };
  data?: string;
  message?: TgMessage;
}

export interface TgUpdate {
  update_id?: number;
  message?: TgMessage;
  callback_query?: TgCallback;
}

const TEXT = {
  ru: {
    phoneSaved: "✅ Номер добавлен в профиль. Работодатель увидит его, когда откроет ваш профиль.",
    phoneForForm: "✅ Номер получен. Вернитесь в приложение и закончите анкету.",
    noProfile: "Сначала создайте профиль в приложении, это 2 минуты.",
    foreign: "Отправьте свой номер: чужие контакты в профиль не добавляю.",
    notKz: "Пока принимаю только номера Казахстана, +7 7…",
    videoPrompt:
      "🎥 Запишите кружок для профиля: хватит 20–40 секунд, не дольше минуты.\n\n" +
      "Как записать: нажмите на значок микрофона внизу справа, он сменится камерой, и удерживайте его, пока говорите.\n\n" +
      "Что сказать, по порядку:\n1. Имя и кем работаете\n2. Где работали и сколько\n3. Что умеете лучше всего\n" +
      "4. Когда можете выйти и какой график удобен",
    videoExample: "Можно своими словами. Например, так:",
    videoAdvice:
      "Встаньте лицом к окну, держите телефон на уровне глаз и улыбнитесь в начале.\n\n" +
      "Кружок увидит только работодатель, которому вы отправите ссылку на профиль.",
    videoNoProfile: "Кружок добавляется в профиль. Сначала создайте профиль в приложении, это 2 минуты.",
    videoNeedNote:
      "Нужен именно кружок: нажмите на значок микрофона внизу справа, он сменится камерой, и удерживайте его, пока говорите.",
    videoTooLong: "Кружок должен быть не длиннее минуты. Запишите покороче, пожалуйста.",
    videoSaved: "✅ Кружок в профиле. Хотите другой — запишите новый, он заменит этот.",
    videoFailed: "Не получилось сохранить кружок. Отправьте его ещё раз, пожалуйста.",
    videoRemove: "🗑 Убрать из профиля",
    videoRemoved: "Кружок убран из профиля.",
    videoReplaced: "Этот кружок уже заменён новым.",
    openApp: "👤 Открыть профиль",
  },
  kk: {
    phoneSaved: "✅ Нөмір профильге қосылды. Жұмыс беруші оны профиліңізді ашқанда көреді.",
    phoneForForm: "✅ Нөмір алынды. Қосымшаға оралып, сауалнаманы аяқтаңыз.",
    noProfile: "Алдымен қосымшада профиль жасаңыз, бұл 2 минут.",
    foreign: "Өз нөміріңізді жіберіңіз: басқа адамның контактісін профильге қоспаймын.",
    notKz: "Әзірге тек Қазақстан нөмірлерін қабылдаймын, +7 7…",
    videoPrompt:
      "🎥 Профильге бейнехабар жазыңыз: 20–40 секунд жеткілікті, бір минуттан аспасын.\n\n" +
      "Қалай жазу керек: төменгі оң жақтағы микрофон белгісін басыңыз, ол камераға ауысады, сөйлеп тұрғанда оны басып тұрыңыз.\n\n" +
      "Не айту керек, ретімен:\n1. Атыңыз және кім болып жұмыс істейсіз\n2. Қайда және қанша уақыт жұмыс істедіңіз\n" +
      "3. Ең жақсы не істей аласыз\n4. Жұмысқа қашан шыға аласыз және қандай кесте ыңғайлы",
    videoExample: "Өз сөзіңізбен айтуға болады. Мысалы, былай:",
    videoAdvice:
      "Терезеге қарап тұрыңыз, телефонды көз деңгейінде ұстаңыз және басында жымиыңыз.\n\n" +
      "Бейнехабарды тек сіз профиль сілтемесін жіберген жұмыс беруші көреді.",
    videoNoProfile: "Бейнехабар профильге қосылады. Алдымен қосымшада профиль жасаңыз, бұл 2 минут.",
    videoNeedNote:
      "Дөңгелек бейнехабар керек: төменгі оң жақтағы микрофон белгісін басыңыз, ол камераға ауысады, сөйлеп тұрғанда оны басып тұрыңыз.",
    videoTooLong: "Бейнехабар бір минуттан аспауы керек. Қысқарақ жазыңызшы.",
    videoSaved: "✅ Бейнехабар профильде. Басқасын қаласаңыз, жаңасын жазыңыз, ол осының орнына қойылады.",
    videoFailed: "Бейнехабарды сақтау мүмкін болмады. Оны қайта жіберіңізші.",
    videoRemove: "🗑 Профильден алып тастау",
    videoRemoved: "Бейнехабар профильден алынды.",
    videoReplaced: "Бұл бейнехабардың орнына жаңасы қойылған.",
    openApp: "👤 Профильді ашу",
  },
};
type Texts = (typeof TEXT)["ru"];

/** /start video: кнопка «Записать кружок» в приложении открывает чат бота с этой командой. */
const VIDEO_START = /^\/start(@\w+)?\s+video$/;
/** Отклики и напоминания списком, для тех, кто не открывает приложение. */
const APPLICATIONS = /^\/otkliki(@\w+)?$/;
const REMINDERS = /^\/napominaniya(@\w+)?$/;

export function internalRoutes(ctx: Ctx): Route[] {
  const check = internalGuard(ctx);

  const langFor = (from: { id: number; language_code?: string }): "ru" | "kk" =>
    getSeeker(ctx.db, from.id)?.lang ?? (from.language_code === "kk" ? "kk" : "ru");
  const textsFor = (from: { id: number; language_code?: string }): Texts => TEXT[langFor(from)];

  // Ответ не дошёл до Telegram: данные всё равно сохранены, а бот не должен разбирать сообщение заново
  const call = async (method: string, body: Record<string, unknown>) => {
    try {
      await ctx.bot.call(method, body);
    } catch (err) {
      console.warn(`${method}: ${err instanceof Error ? err.message : err}`);
    }
  };
  const reply = (chatId: number, text: string, keyboard?: unknown[][]) =>
    call("sendMessage", { chat_id: chatId, text, ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}) });
  /** Город профиля или null, если профиля ещё нет. */
  const profileCity = (id: number) =>
    (ctx.db.prepare("SELECT city FROM profiles WHERE seeker_id = ?").get(id) as { city: string } | undefined)?.city ?? null;
  const hasProfile = (id: number) => profileCity(id) !== null;
  // «Открыть профиль»: сразу вкладка профиля; город нужен приложению, если на этом устройстве его ещё не выбрали
  const appButton = (t: Texts, city?: string | null) => {
    const query = new URLSearchParams({ tab: "profile", ...(city ? { city } : {}) });
    return { text: t.openApp, web_app: { url: `${ctx.config.siteUrl}/app/?${query}` } };
  };

  async function onContact(m: TgMessage) {
    const from = m.from;
    if (!from || !m.contact) return false;
    // Номер идёт в профиль, только если приложение только что попросило его кнопкой Telegram.
    // Иначе контакт отвечает на вопрос бота (отклик на вакансию), и его обрабатывает сам бот.
    const forNew = !phoneAsked(ctx.db, from.id, ctx.now()) && phoneAskedNew(from.id, ctx.now());
    if (!forNew && !phoneAsked(ctx.db, from.id, ctx.now())) return false;
    const t = textsFor(from);
    // Telegram подтверждает, что номер свой, только когда user_id контакта совпадает с отправителем
    if (m.contact.user_id !== from.id) {
      await reply(m.chat.id, t.foreign);
      return true;
    }
    const phone = normalizePhone(m.contact.phone_number);
    if (!phone) {
      await reply(m.chat.id, t.notKz);
      return true;
    }
    if (forNew) {
      // Анкеты ещё нет: номер ждёт в памяти, приложение подставит его на шаге «Телефон»
      setPhoneNew(from.id, phone);
      await reply(m.chat.id, t.phoneForForm);
      return true;
    }
    await reply(m.chat.id, setPhone(ctx.db, from.id, phone, ctx.now()) ? t.phoneSaved : t.noProfile);
    return true;
  }

  async function onVideoNote(m: TgMessage & { from: NonNullable<TgMessage["from"]> }) {
    const t = textsFor(m.from);
    if (!hasProfile(m.from.id)) return reply(m.chat.id, t.videoNoProfile, [[appButton(t)]]);
    const note = m.video_note!;
    if (note.duration > MAX_DURATION || (note.file_size ?? 0) > MAX_VIDEO_BYTES) return reply(m.chat.id, t.videoTooLong);
    // Telegram отдаёт файл несколько секунд, а бот ждёт ответа сервера недолго: качаем после ответа
    ctx.background(saveVideoNote(m, t));
  }

  async function saveVideoNote(m: TgMessage & { from: NonNullable<TgMessage["from"]> }, t: Texts) {
    const note = m.video_note!;
    const dir = ctx.config.videosDir;
    const name = `${m.from.id}-${randomCode()}`;
    const files = [`${name}.mp4`, `${name}.jpg`];
    try {
      const video = await ctx.bot.download(note.file_id, MAX_VIDEO_BYTES);
      // Без обложки кружок всё равно сохраняем: страница покажет просто тёмный круг
      const poster = note.thumbnail
        ? await ctx.bot.download(note.thumbnail.file_id, MAX_POSTER_BYTES).catch(() => null)
        : null;
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeAtomic(join(dir, files[0]!), video);
      if (poster) writeAtomic(join(dir, files[1]!), poster);
      const old = putVideo(ctx.db, m.from.id, {
        file_id: note.file_id,
        file_unique_id: note.file_unique_id,
        file: files[0]!,
        poster: poster ? files[1]! : null,
        duration: note.duration,
        size: video.length,
        recorded_at: iso(m.date ? m.date * 1000 : ctx.now()),
      });
      if (old === null) {
        // Профиль удалили, пока кружок качался, или уже пришёл кружок новее
        removeFiles(dir, files);
        return;
      }
      removeFiles(dir, old);
      await reply(m.chat.id, t.videoSaved, [
        [{ text: t.videoRemove, callback_data: `v:del:${note.file_unique_id}`.slice(0, 64) }],
        [appButton(t, profileCity(m.from.id))],
      ]);
    } catch (err) {
      removeFiles(dir, files);
      console.warn(`кружок ${m.from.id}: ${err instanceof Error ? err.message : err}`);
      await reply(m.chat.id, t.videoFailed);
    }
  }

  /** Подсказка перед записью кружка: порядок рассказа и готовый пример из анкеты этого человека. */
  function videoPrompt(seekerId: number, lang: "ru" | "kk"): string {
    const t = TEXT[lang];
    const profile = getProfile(ctx.db, seekerId);
    const example = profile ? `${t.videoExample}\n«${videoScript(profile, lang).join(" ")}»\n\n` : "";
    return `${t.videoPrompt}\n\n${example}${t.videoAdvice}`;
  }

  const digestDeps = () => ({
    db: ctx.db,
    bot: ctx.bot,
    botToken: ctx.config.botToken,
    profileOrigin: ctx.config.profileOrigin,
    botUsername: ctx.config.botUsername,
    now: ctx.now,
  });

  async function onCallback(q: TgCallback) {
    const data = q.data ?? "";
    if (data.startsWith("r:")) {
      // Кнопка под напоминанием. «Опаздываю» ищет номер в посте, а бот ждёт ответа сервера
      // всего 4 секунды, поэтому отвечаем сразу, а нажатие разбираем после ответа
      ctx.background(pressReminder(ctx, q, { videoPrompt: (chatId, lang) => reply(chatId, videoPrompt(chatId, lang)) }));
      return true;
    }
    if (!data.startsWith("v:")) return false;
    const t = textsFor(q.from);
    const [, action, unique] = data.split(":");
    if (action === "del") {
      const video = getVideo(ctx.db, q.from.id);
      // Кнопка под старым сообщением не должна стирать кружок, записанный после него
      if (video && unique && !video.file_unique_id.startsWith(unique)) {
        await call("answerCallbackQuery", { callback_query_id: q.id, text: t.videoReplaced });
        return true;
      }
      dropVideo(ctx.db, q.from.id, ctx.config.videosDir);
      await call("answerCallbackQuery", { callback_query_id: q.id, text: t.videoRemoved });
      if (q.message) {
        await call("editMessageText", { chat_id: q.message.chat.id, message_id: q.message.message_id, text: `🗑 ${t.videoRemoved}` });
      }
      return true;
    }
    await call("answerCallbackQuery", { callback_query_id: q.id });
    return true;
  }

  return [
    route("POST", "api", "/internal/telegram", async (req) => {
      check(req);
      const update = (await req.json<TgUpdate>()) ?? {};
      // Чаты @manager_vacante через Telegram Business: их целиком ведёт server/src/business.ts
      if (isBusinessUpdate(update)) {
        return { json: { ok: true, handled: ctx.business ? await ctx.business.handle(update as BizUpdate) : false } };
      }
      const m = update.message;
      let handled = false;
      if (m && m.chat.type === "private" && m.from) {
        const msg = m as TgMessage & { from: NonNullable<TgMessage["from"]> };
        // Ответ менеджера работодателю на пересланное сообщение (botchats.ts)
        if (ctx.botChats && (await ctx.botChats.onManagerReply(msg))) handled = true;
        else if (ctx.crmBot && (await ctx.crmBot.onMessage(msg))) handled = true;
        else if (m.contact) handled = await onContact(m);
        else if (m.video_note) {
          await onVideoNote(msg);
          handled = true;
        } else if (OTK_START.test(m.text?.trim() ?? "")) {
          // Работодатель из канала нажал ссылку из нашего письма: сводка по его вакансиям (employer-cabinet.ts)
          await subscribe(digestDeps(), m.chat.id, OTK_START.exec(m.text!.trim())![1]!);
          handled = true;
        } else if (CABINET_START.test(m.text?.trim() ?? "")) {
          // «Войти через Telegram» на странице кабинета работодателя (cabinet-auth.ts)
          await startTelegramLogin(digestDeps(), m.chat.id, CABINET_START.exec(m.text!.trim())![1]!);
          handled = true;
        } else if (VIDEO_START.test(m.text?.trim() ?? "")) {
          const t = textsFor(m.from);
          if (!hasProfile(m.from.id)) await reply(m.chat.id, t.videoNoProfile, [[appButton(t)]]);
          else await reply(m.chat.id, videoPrompt(m.from.id, langFor(m.from)));
          handled = true;
        } else if (m.text?.trim() && isSurveyReply(m.reply_to_message?.text)) {
          // Ответ своими словами на вопрос опроса (survey.ts): виден только в админке
          await reply(m.chat.id, surveyReply(ctx, m.from.id, m.text, m.from.language_code === "kk" ? "kk" : "ru"));
          handled = true;
        } else if (APPLICATIONS.test(m.text?.trim() ?? "") || REMINDERS.test(m.text?.trim() ?? "")) {
          const lang = m.from.language_code === "kk" ? "kk" : "ru";
          const message = APPLICATIONS.test(m.text!.trim())
            ? applicationsMessage(ctx, m.from.id, lang)
            : remindersMessage(ctx, m.from.id, lang);
          await reply(m.chat.id, message.text, message.keyboard);
          handled = true;
        } else if (m.video && hasProfile(m.from.id)) {
          // Обычное видео от человека с профилем — почти наверняка попытка добавить кружок.
          // Без профиля видео остаётся боту: оно может быть ответом в его диалоге
          await reply(m.chat.id, textsFor(m.from).videoNeedNote);
          handled = true;
        }
      } else if (update.callback_query) {
        const q = update.callback_query;
        handled = DIGEST_BUTTON.test(q.data ?? "")
          ? await digestButton(digestDeps(), q)
          : CABINET_BUTTON.test(q.data ?? "")
            ? await confirmTelegramLogin(digestDeps(), q)
            : q.data?.startsWith("c:") && ctx.crmBot
            ? await ctx.crmBot.onCallback(q)
            : await onCallback(q);
      }
      return { json: { ok: true, handled } };
    }),

    // Отклик профилем на вакансию от работодателя в боте (bot/src/applying.js). Сначала бот спрашивает, есть ли
    // у человека профиль и что увидит работодатель (commit: false), после «Отправить профиль» (commit: true) сервер
    // записывает отклик в «Мои» отправленным через бота и отдаёт текст со ссылкой на профиль. Кому отправить,
    // знает только бот: сервер чат работодателя не видит, бот профиль не хранит.
    route("POST", "api", "/internal/apply-card", async (req) => {
      check(req);
      const body = (await req.json<{ user_id?: unknown; commit?: unknown; job?: Record<string, unknown> }>()) ?? {};
      const job = body.job ?? {};
      const userId = Number(body.user_id);
      const jobId = Number(job.id);
      if (!Number.isSafeInteger(userId) || !Number.isSafeInteger(jobId) || jobId <= 0 || typeof job.title !== "string") {
        throw new HttpError(400, "Нужны user_id и job {id, title}");
      }
      const seeker = getSeeker(ctx.db, userId);
      const profile = seeker && getProfile(ctx.db, userId);
      if (!seeker || !profile) return { json: { card: null } };
      const optional = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);
      const vacancy = parseVacancy({
        id: `bot-${jobId}`,
        title: job.title,
        employer: optional(job.employer),
        city: optional(job.city),
        address: optional(job.address),
        map: null,
        url: `${ctx.config.siteUrl}/v/bot-${jobId}/`,
        source_url: `https://t.me/${ctx.config.botUsername}?start=apply_${jobId}`,
        contact: [],
      });
      const lang = seeker.lang;
      const video = !!getVideo(ctx.db, userId)?.file;
      const now = ctx.now();
      if (body.commit !== true) {
        const preview = applicationText(profile, vacancy.title, "", video, lang, { ask: false });
        return { json: { card: preview.text, phone: profile.phone, video } };
      }
      const { id } = upsertApplication(ctx.db, userId, vacancy, now);
      patchApplication(ctx.db, userId, id, { stage: "sent", method: "bot", link: true }, "seeker", now);
      const code = ensureLink(ctx.db, userId, id, now);
      const message = applicationText(profile, vacancy.title, `${ctx.config.profileOrigin}/${code}`, video, lang, { ask: false });
      return { json: { card: `${message.text}\n${message.link_text}`, phone: profile.phone, video, application_id: id } };
    }),

    // Итог «Про» работодателю из бота (bot/src/payments.js, proEnding): сколько раз на сайте и в приложении нажали
    // «Позвонить», WhatsApp, Telegram, «Откликнуться в боте» или «Беру смену» на его вакансии bot-<id> с даты since
    // (день по Казахстану). Только одно число: кто нажимал, сервер и так не знает
    // Живые цифры для страницы «Работодателям» на сайте (разбор UX 14.12): сбор раз в час берёт их вместе со снимком
    // CRM (vacante/crm_sync.py → data/numbers.json). Только суммы за 7 полных дней по Казахстану, без имён и вакансий
    route("GET", "api", "/internal/numbers", (req) => {
      check(req);
      return { json: publicNumbers(ctx.db, ctx.now()) };
    }),

    // Отвечающие работодатели для порядка в списках сайта и приложения: сбор раз в час кладёт их в data/responsive.json
    route("GET", "api", "/internal/responsive", (req) => {
      check(req);
      return { json: responsiveVacancies(ctx.db, ctx.now()) };
    }),

    route("POST", "api", "/internal/job-clicks", async (req) => {
      check(req);
      const body = (await req.json<{ job_id?: unknown; since?: unknown }>()) ?? {};
      const jobId = Number(body.job_id);
      const since = typeof body.since === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.since) ? body.since : null;
      if (!Number.isSafeInteger(jobId) || jobId <= 0 || !since) throw new HttpError(400, "Нужны job_id и since (ГГГГ-ММ-ДД)");
      const row = ctx.db
        .prepare(
          `SELECT coalesce(SUM(n), 0) AS n FROM vacancy_clicks
           WHERE vacancy_id = ? AND day >= ? AND kind IN ('wa', 'call', 'tg', 'bot', 'take')`,
        )
        .get(`bot-${jobId}`, since) as { n: number };
      return { json: { contacts: Number(row.n) } };
    }),

    // Кабинеты p.vacante.kz/e/ человека из бота: компании, где он подтверждённый участник (members). Бот показывает
    // ссылку в «Мои вакансии» и в кабинете Mini App — один кабинет для работодателей из каналов и из бота
    route("POST", "api", "/internal/cabinets", async (req) => {
      check(req);
      const body = (await req.json<{ chat?: unknown }>()) ?? {};
      const chat = Number(body.chat);
      if (!Number.isSafeInteger(chat) || chat <= 0) throw new HttpError(400, "Нужен chat");
      return { json: { cabinets: cabinetsOfChat(digestDeps(), chat) } };
    }),
  ];
}

/** Сколько дней работодатель считается отвечающим после того, как открыл профиль из отклика или пригласил. */
export const RESPONSIVE_DAYS = 60;
/** Не считаются: проверка выкладки и тестовые имена, как в отчёте и publicNumbers. */
const REAL_SEEKER = `s.id != 9007199254740991 AND lower(s.first_name) NOT LIKE '%test%' AND s.first_name NOT LIKE '%тест%'
  AND s.first_name NOT LIKE '%Тест%'`;

/**
 * Вакансии работодателей, которые отвечают (пункт 4 от 21.12): за RESPONSIVE_DAYS дней открыли ссылку на профиль
 * из отклика или человек отметил приглашение, собеседование, оффер или выход. Работодатель — по CRM (вакансия →
 * заведение → работодатель), так в список попадают и его новые вакансии. Сайт и приложение ставят их выше в списках
 * (vacante/site/build.py rank_key). Только id открытых вакансий и число работодателей, без людей.
 */
export function responsiveVacancies(db: Ctx["db"], now: number): { vacancies: string[]; employers: number } {
  const since = new Date(now - RESPONSIVE_DAYS * DAY_MS).toISOString().replace(/\.\d{3}Z$/, "Z");
  const answered = (
    db
      .prepare(
        `SELECT DISTINCT a.vacancy_id AS id FROM applications a JOIN seekers s ON s.id = a.seeker_id
         WHERE (EXISTS (SELECT 1 FROM views v WHERE v.application_id = a.id AND v.at >= ?)
             OR (a.stage IN ('invited', 'interview', 'offer', 'hired') AND a.updated_at >= ?))
           AND ${REAL_SEEKER}`,
      )
      .all(since, since) as { id: string }[]
  ).map((r) => r.id);
  const list = JSON.stringify(answered);
  const employers = (
    db
      .prepare(
        `SELECT DISTINCT ve.employer_id AS id FROM employer_vacancies ev JOIN venues ve ON ve.id = ev.venue_id
         WHERE ev.id IN (SELECT value FROM json_each(?))`,
      )
      .all(list) as { id: number }[]
  ).map((r) => r.id);
  const theirs = (
    db
      .prepare(
        `SELECT ev.id FROM employer_vacancies ev JOIN venues ve ON ve.id = ev.venue_id
         WHERE ev.active = 1 AND ve.employer_id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(employers)) as { id: string }[]
  ).map((r) => r.id);
  return { vacancies: [...new Set([...answered, ...theirs])].sort(), employers: employers.length };
}

/** Числа для страницы «Работодателям»: переходы к работодателям, прямые контакты, сколько вакансий их получили, анкеты. */
export function publicNumbers(db: Ctx["db"], now: number) {
  const to = localDay(now - DAY_MS);
  const from = localDay(now - 7 * DAY_MS);
  const sum = (kinds: string) =>
    Number((db.prepare(`SELECT coalesce(SUM(n), 0) AS n FROM vacancy_clicks WHERE day BETWEEN ? AND ? AND kind IN (${kinds})`).get(from, to) as { n: number }).n);
  const direct = sum("'wa', 'call', 'tg'");
  const reached = Number(
    (db.prepare("SELECT COUNT(DISTINCT vacancy_id) AS n FROM vacancy_clicks WHERE day BETWEEN ? AND ? AND kind IN ('wa', 'call', 'tg')").get(from, to) as { n: number }).n,
  );
  // Анкеты без тестовых (проверка выкладки и имена «тест/test»), как в отчёте
  const profiles = Number(
    (db
      .prepare(
        `SELECT COUNT(*) AS n FROM profiles pr JOIN seekers s ON s.id = pr.seeker_id
         WHERE s.id != 9007199254740991 AND lower(s.first_name) NOT LIKE '%test%' AND s.first_name NOT LIKE '%тест%'
           AND s.first_name NOT LIKE '%Тест%' AND lower(pr.name) NOT LIKE '%test%' AND pr.name NOT LIKE '%тест%' AND pr.name NOT LIKE '%Тест%'`,
      )
      .get() as { n: number }).n,
  );
  return { from, to, clicks: direct + sum("'hh', 'olx', 'orig', 'bot', 'take'"), direct, reached, profiles };
}
