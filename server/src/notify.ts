// Сообщения соискателю в чате бота о его откликах: работодатель открыл профиль по ссылке отклика, открыл
// его номер («Показать телефон») или ответил кнопкой на странице профиля. С 21:00 до 9:00 они приходят без звука.
// Каждое — не больше раза на отклик; повторные просмотры бот не шлёт, они только в ленте уведомлений (notices.ts).
import type { Ctx } from "./app.ts";
import type { ApplicationRow } from "./applications.ts";
import type { Lang } from "./labels.ts";
import { getSeeker } from "./seekers.ts";
import { dateTimeLabel, quietHours } from "./time.ts";

const T = {
  ru: {
    seen: (title: string, who: string) =>
      `👀 Ваш профиль открыли по отклику «${title}»${who}. Самое время позвонить или написать, пока вас помнят.`,
    phone: (title: string, who: string) =>
      `📞 Работодатель открыл ваш номер телефона по отклику «${title}»${who}. Скорее всего, скоро позвонит: держите телефон рядом.`,
    invite: (title: string, who: string) => `🎉 Вас приглашают на собеседование по отклику «${title}»${who}.`,
    when: (date: string) => `Когда: ${date}.`,
    where: (address: string) => `Адрес: ${address}.`,
    agree: "Договоритесь о времени и укажите его в «Откликах».",
    reject: (title: string, who: string) =>
      `Ответ по отклику «${title}»${who}: пока не подходит. Так бывает, в ленте есть и другие вакансии.`,
    open: "📋 Мои отклики",
    message: (title: string, who: string, text: string) => `💬 Ответ по отклику «${title}»${who}:\n\n${text}`,
    reply: "💬 Ответить",
  },
  kk: {
    seen: (title: string, who: string) =>
      `👀 «${title}» өтінімі бойынша профиліңізді ашты${who}. Сізді есінде сақтап тұрғанда қоңырау шалыңыз немесе жазыңыз.`,
    phone: (title: string, who: string) =>
      `📞 «${title}» өтінімі бойынша жұмыс беруші телефон нөміріңізді ашты${who}. Жақында қоңырау шалуы мүмкін: телефонды жаныңызда ұстаңыз.`,
    invite: (title: string, who: string) => `🎉 «${title}» өтінімі бойынша сұхбатқа шақырады${who}.`,
    when: (date: string) => `Қашан: ${date}.`,
    where: (address: string) => `Мекенжайы: ${address}.`,
    agree: "Уақытын келісіп, оны «Өтінімдер» бөлімінде көрсетіңіз.",
    reject: (title: string, who: string) =>
      `«${title}» өтінімі бойынша жауап${who}: әзірге сәйкес келмейді. Бұлай болады, лентада басқа бос орындар да бар.`,
    open: "📋 Менің өтінімдерім",
    message: (title: string, who: string, text: string) => `💬 «${title}» өтінімі бойынша жауап${who}:\n\n${text}`,
    reply: "💬 Жауап беру",
  },
};

export type ApplicationNews = "seen" | "phone" | "invite" | "reject" | "message";

export function newsText(kind: ApplicationNews, app: ApplicationRow, lang: Lang, text = ""): string {
  const t = T[lang];
  const title = lang === "kk" && app.title_kk ? app.title_kk : app.title;
  const who = app.employer ? ` (${app.employer})` : "";
  if (kind === "message") return t.message(title, who, text);
  if (kind === "seen") return t.seen(title, who);
  if (kind === "phone") return t.phone(title, who);
  if (kind === "reject") return t.reject(title, who);
  const lines = [t.invite(title, who)];
  if (app.interview_at) {
    lines.push(t.when(dateTimeLabel(Date.parse(app.interview_at), lang)));
    if (app.address) lines.push(t.where(app.address));
  } else {
    lines.push(t.agree);
  }
  return lines.join("\n");
}

/** Пишет соискателю в чат бота. Не дошло (человек не запускал бота или заблокировал его) — не беда. */
export async function sendNews(ctx: Ctx, kind: ApplicationNews, app: ApplicationRow, text = ""): Promise<void> {
  const seeker = getSeeker(ctx.db, app.seeker_id);
  if (!seeker) return;
  const lang = seeker.lang;
  // Сообщение работодателя открывает переписку по этому отклику, остальное — «Мои»
  const query = new URLSearchParams({
    tab: kind === "message" ? "chats" : "applications",
    ...(kind === "message" ? { chat: String(app.id) } : {}),
    ...(app.city ? { city: app.city } : {}),
  });
  try {
    await ctx.bot.call("sendMessage", {
      chat_id: seeker.id,
      text: newsText(kind, app, lang, text),
      disable_notification: quietHours(ctx.now()),
      reply_markup: { inline_keyboard: [[{ text: kind === "message" ? T[lang].reply : T[lang].open, web_app: { url: `${ctx.config.siteUrl}/app/?${query}` } }]] },
    });
  } catch (err) {
    console.warn(`отклик ${app.id}: сообщение не ушло: ${err instanceof Error ? err.message : err}`);
  }
}
