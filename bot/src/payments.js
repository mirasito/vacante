// Оплаты на Kaspi: «🔥 Срочно» и платное размещение, подтверждение модератором.
import { creditsLeft, endDialog, getJob, getPayment, setDialog, useCredit } from "./db.js";
import * as job from "./employer.js";
import { refreshNotices, sendNotice, wakeSite } from "./notices.js";
import { jobClicks, serverKey } from "./server.js";
import { siteChannels } from "./site.js";
import { answerCallback, edit, screen, send } from "./telegram.js";

async function ownApproved(env, q) {
  const found = await getJob(env, Number(q.data.split(":")[1]));
  return found && found.employer_chat === q.message.chat.id && found.status === "approved" ? found : null;
}

export async function boostJob(env, q) {
  const boost = job.boostOffer(env);
  const found = boost && (await ownApproved(env, q));
  if (!found) return answerCallback(env, q, boost ? "Поднять можно только опубликованную вакансию" : "Услуга пока недоступна");
  await answerCallback(env, q);
  const credits = await creditsLeft(env, q.message.chat.id);
  return send(env, q.message.chat.id, ...screen(job.boostScreen(found, boost, new Date(), await siteChannels(env), credits)));
}

// Пакеты Про: экран с пакетами, оплата на Kaspi, «Я оплатил», модератор подтверждает
export async function showPacks(env, q) {
  const boost = job.boostOffer(env);
  await answerCallback(env, q, boost?.packs?.length ? undefined : "Пакеты пока недоступны");
  if (!boost?.packs?.length) return;
  return send(env, q.message.chat.id, ...screen(job.packsScreen(boost, await creditsLeft(env, q.message.chat.id))));
}

const packOf = (boost, data) => boost?.packs?.find((p) => p.count === Number(data.split(":")[1]));

export async function packPay(env, q) {
  const boost = job.boostOffer(env);
  const pack = packOf(boost, q.data);
  if (!pack) return answerCallback(env, q, "Такого пакета уже нет: /employer");
  await answerCallback(env, q);
  return edit(env, q.message.chat.id, q.message.message_id, ...screen(job.packPayScreen(pack, boost)));
}

// Действия с оплатой без кнопок Telegram: их вызывают и кнопки бота, и кабинет работодателя в приложении
// (cabinet.js). Каждое возвращает { error } с текстом для человека или результат.

/** «Я оплатил» за Про опубликованной вакансии. */
export async function requestBoost(env, chatId, jobId) {
  const boost = job.boostOffer(env);
  const found = boost && (await getJob(env, jobId));
  if (!boost) return { error: "Услуга пока недоступна" };
  if (!found || found.employer_chat !== chatId || found.status !== "approved") return { error: "Вакансия уже закрыта" };
  const waiting = await env.DB.prepare("SELECT id FROM payments WHERE job_id = ? AND status = 'pending'").bind(found.id).first();
  if (waiting) return { error: "Уже сверяем ваш перевод, напишу, как только поднимем" };
  const offer = job.offerFor(boost, found);
  const { meta } = await env.DB.prepare("INSERT INTO payments (job_id, employer_chat, amount, days) VALUES (?, ?, ?, ?)")
    .bind(found.id, found.employer_chat, offer.price, offer.days)
    .run();
  await notifyPayment(env, await getPayment(env, meta.last_row_id), found);
  return { job: found };
}

/**
 * Базовый без ожидания сверки (14.12.2026): днём по Астане вакансия уходит на проверку сразу после «Я оплатил»,
 * перевод модератор сверяет позже. Не нашёл — вакансия возвращается в «ждёт оплаты» и уходит с сайта.
 * EARLY_POST — часы по Астане «9-21» (с 9:00 до 21:00), пусто — выключено: тогда ждём сверки, как раньше.
 */
export function earlyHours(env, now = new Date()) {
  const m = /^(\d{1,2})-(\d{1,2})$/.exec(env.EARLY_POST || "");
  if (!m) return false;
  const hour = (now.getUTCHours() + 5) % 24;
  return hour >= Number(m[1]) && hour < Number(m[2]);
}

// Только Базовый (Про — первое место и закреп в канале — ждёт сверки), только перевод (не счёт), и только если у
// работодателя ни разу не было «Не пришли» и нет другой такой же ещё не сверенной оплаты
async function canPostEarly(env, found, invoice, now) {
  if (invoice != null || found.pro || !earlyHours(env, now)) return false;
  const doubt = await env.DB.prepare(
    "SELECT 1 FROM payments WHERE employer_chat = ? AND (status = 'rejected' OR (early = 1 AND status = 'pending')) LIMIT 1",
  ).bind(found.employer_chat).first();
  return !doubt;
}

/**
 * «Я оплатил» за размещение (Базовый или Про) вакансии, которая ждёт оплаты. invoice — реквизиты компании
 * (job.invoiceText): вместо перевода просят счёт, модератор его выставит. → { job, amount, early } или { error }.
 * early: вакансия уже ушла на проверку, не дожидаясь сверки перевода (canPostEarly).
 */
export async function requestPost(env, chatId, jobId, invoice = null, ctx = null, now = new Date()) {
  const boost = job.boostOffer(env);
  const found = job.postPrice(boost) && (await getJob(env, jobId));
  if (!found || found.employer_chat !== chatId || found.status !== "payment") return { error: "Эта вакансия уже не ждёт оплаты: /myjobs" };
  const waiting = await env.DB.prepare("SELECT invoice FROM payments WHERE job_id = ? AND kind = 'post' AND status = 'pending'")
    .bind(found.id).first();
  if (waiting) return { error: waiting.invoice == null ? "Уже сверяем ваш перевод, напишу, как только придёт" : "Счёт уже готовим, напишу, как только оплата придёт" };
  const days = found.pro ? job.offerFor(boost, found).days : 0;
  const amount = job.postPriceFor(found, boost);
  const early = await canPostEarly(env, found, invoice, now);
  const { meta } = await env.DB.prepare(
    "INSERT INTO payments (job_id, employer_chat, amount, days, kind, invoice, early) VALUES (?, ?, ?, ?, 'post', ?, ?)",
  ).bind(found.id, found.employer_chat, amount, days, invoice, early ? 1 : 0).run();
  if (early) {
    // reviewed_at сбрасываем, как после оплаты: пока ждали, агент мог только оформить текст, теперь он решает
    await env.DB.prepare(
      "UPDATE jobs SET status = 'pending', reviewed_at = NULL, updated_at = datetime('now') WHERE id = ? AND status = 'payment'",
    ).bind(found.id).run();
  }
  await notifyPayment(env, await getPayment(env, meta.last_row_id), found);
  if (!early) return { job: found, amount, early };
  const sent = await getJob(env, found.id);
  const { results: admins } = await env.DB.prepare("SELECT chat_id FROM admins").all();
  for (const a of admins) await sendNotice(env, a.chat_id, { ...sent, early: true });
  wakeSite(env, ctx);  // очередь на проверку (moderation.json) для агента
  return { job: sent, amount, early };
}

/** «Я оплатил» за пакет Про, или счёт на компанию за него (invoice, как в requestPost). */
export async function requestPack(env, chatId, count, from, invoice = null) {
  const boost = job.boostOffer(env);
  const pack = boost?.packs?.find((p) => p.count === Number(count));
  if (!pack) return { error: "Такого пакета уже нет: /employer" };
  const waiting = await env.DB.prepare("SELECT invoice FROM payments WHERE employer_chat = ? AND kind = 'pack' AND status = 'pending'")
    .bind(chatId).first();
  if (waiting) return { error: waiting.invoice == null ? "Уже сверяем ваш перевод за пакет, напишу, как только включим" : "Счёт за пакет уже готовим" };
  const name = job.employerName(from);
  const { meta } = await env.DB.prepare(
    "INSERT INTO payments (job_id, employer_chat, amount, days, kind, pack, employer_name, invoice) VALUES (0, ?, ?, ?, 'pack', ?, ?, ?)",
  ).bind(chatId, pack.price, pack.days, pack.count, name, invoice).run();
  await notifyPayment(env, await getPayment(env, meta.last_row_id), { employer_name: name });
  return { pack };
}

export const invoiceAfter = { post: "вакансия уйдёт на проверку", pack: "включим пакет" };

/**
 * Счёт на компанию из кабинета или из чата: what — post (id вакансии) или pack (сколько Про в пакете).
 * → { message } для кабинета или { error }. В чат бот пишет то же, чтобы осталась история.
 */
export async function requestInvoice(env, user, what, id, raw) {
  const invoice = job.invoiceText(raw);
  if (!invoice) return { error: "Напишите БИН или ИИН (12 цифр), название компании и почту или WhatsApp для счёта" };
  const r = what === "pack" ? await requestPack(env, user.id, id, user, invoice) : await requestPost(env, user.id, id, invoice);
  if (r.error) return r;
  const text = job.invoiceWaitText(r.pack ? r.pack.price : r.amount, invoiceAfter[what === "pack" ? "pack" : "post"]);
  await send(env, user.id, text);
  return { message: text.replace(/^🧾 /, "").replace(/ Напишу сюда\.$/, " Напишем в чат с ботом.") };
}

/** Про из пакета для опубликованной вакансии: без оплаты, срок продлевается от текущего конца. */
export async function boostWithCredit(env, chatId, jobId, ctx) {
  const boost = job.boostOffer(env);
  const found = boost && (await getJob(env, jobId));
  if (!found || found.employer_chat !== chatId || found.status !== "approved" || found.kind === "shift") {
    return { error: "Поднять из пакета можно только опубликованную вакансию" };
  }
  if (!(await useCredit(env, chatId))) return { error: "В пакетах не осталось Про: /employer" };
  await env.DB.prepare(
    `UPDATE jobs SET boost_until = datetime(MAX(COALESCE(boost_until, datetime('now')), datetime('now')), '+' || ? || ' days'),
       updated_at = datetime('now') WHERE id = ?`,
  ).bind(boost.days, found.id).run();
  wakeSite(env, ctx);
  return { job: await getJob(env, found.id), left: await creditsLeft(env, chatId) };
}

// Кнопки бота поверх этих действий
const idOf = (q) => Number(q.data.split(":")[1]);

export async function paid(env, q) {
  const r = await requestBoost(env, q.message.chat.id, idOf(q));
  if (r.error) return answerCallback(env, q, r.error);
  await answerCallback(env, q);
  return edit(env, q.message.chat.id, q.message.message_id, job.paymentWaitText(r.job));
}

export async function postPaid(env, q, ctx) {
  const r = await requestPost(env, q.message.chat.id, idOf(q), null, ctx);
  if (r.error) return answerCallback(env, q, r.error);
  await answerCallback(env, q);
  return edit(env, q.message.chat.id, q.message.message_id, r.early ? job.postEarlyText(r.job) : job.postWaitText(r.job));
}

// «🧾 Нужен счёт на ТОО или ИП» под реквизитами: бот ждёт реквизиты следующим сообщением (dialogs.mode = invoice,
// job_id — вакансия или минус размер пакета)
export async function askInvoice(env, q) {
  const [kind, raw] = q.data.split(":");
  const pack = kind === "packinv";
  const boost = job.boostOffer(env);
  if (pack ? !packOf(boost, q.data) : !(job.postPrice(boost) && (await ownUnpaid(env, q)))) {
    return answerCallback(env, q, pack ? "Такого пакета уже нет: /employer" : "Эта вакансия уже не ждёт оплаты: /myjobs");
  }
  await answerCallback(env, q);
  await setDialog(env, q.message.chat.id, "invoice", pack ? -Number(raw) : Number(raw));
  return send(env, q.message.chat.id, job.invoiceAskText(pack ? `пакет «${raw} Про»` : `вакансию №${raw}`));
}

export async function invoiceAnswer(env, m, d) {
  if (!job.invoiceText(m.text)) return send(env, m.chat.id, job.INVOICE_AGAIN);
  await endDialog(env, m.chat.id);
  const r = await requestInvoice(env, m.from, d.job_id < 0 ? "pack" : "post", Math.abs(d.job_id), m.text);
  if (r.error) return send(env, m.chat.id, r.error);
}

export async function packPaid(env, q) {
  const r = await requestPack(env, q.message.chat.id, idOf(q), q.from);
  if (r.error) return answerCallback(env, q, r.error);
  await answerCallback(env, q);
  return edit(env, q.message.chat.id, q.message.message_id, job.packWaitText(r.pack));
}

export async function boostFromCredit(env, q, ctx) {
  const r = await boostWithCredit(env, q.message.chat.id, idOf(q), ctx);
  if (r.error) return answerCallback(env, q, r.error);
  await answerCallback(env, q);
  return edit(env, q.message.chat.id, q.message.message_id,
    `${job.boostedText(r.job, await siteChannels(env))}\n\nОсталось Про в пакетах: ${r.left}.`);
}

/**
 * Другие «Я оплатил» того же работодателя в пределах суток от этого: модератор видит их в карточке и не подтверждает
 * две вакансии по одному переводу (№84 и №85 11.12.2026 подтвердили за 10 секунд). Про из кабинета (ext) не считаем.
 */
export async function samePayer(env, p) {
  if (!p.employer_chat || p.kind === "ext") return [];
  const { results } = await env.DB.prepare(
    `SELECT id, job_id, kind, pack, amount, status FROM payments WHERE employer_chat = ? AND id != ? AND kind != 'ext'
       AND created_at BETWEEN datetime(?, '-1 day') AND datetime(?, '+1 day') ORDER BY id`,
  ).bind(p.employer_chat, p.id, p.created_at, p.created_at).all();
  return results;
}

// Обновить карточки модераторов по оплатам этого работодателя, которые ещё ждут решения: в них строка о других оплатах
async function refreshPending(env, p) {
  for (const other of await samePayer(env, p)) {
    if (other.status !== "pending") continue;
    const payment = await getPayment(env, other.id);
    const found = payment.kind === "pack" ? { employer_name: payment.employer_name } : await getJob(env, payment.job_id);
    const card = job.paymentScreen(payment, found, await samePayer(env, payment));
    const { results } = await env.DB.prepare("SELECT chat_id, message_id FROM payment_notices WHERE payment_id = ?").bind(payment.id).all();
    for (const n of results) await edit(env, n.chat_id, n.message_id, card.text, card.keyboard);
  }
}

// Карточка оплаты всем модераторам; запоминаем сообщения, чтобы обновить их после решения
export async function notifyPayment(env, payment, found) {
  const others = await samePayer(env, payment);
  const { results } = await env.DB.prepare("SELECT chat_id FROM admins").all();
  for (const admin of results) {
    const r = await send(env, admin.chat_id, ...screen(job.paymentScreen(payment, found, others)));
    if (r && r.result && r.result.message_id) {
      await env.DB.prepare("INSERT INTO payment_notices (payment_id, chat_id, message_id) VALUES (?, ?, ?)")
        .bind(payment.id, admin.chat_id, r.result.message_id)
        .run();
    }
  }
  if (others.some((o) => o.status === "pending")) await refreshPending(env, payment);
}

export async function confirmPayment(env, q, ctx) {
  const [, verdict, id] = q.data.split(":");
  const admin = await env.DB.prepare("SELECT chat_id FROM admins WHERE chat_id = ?").bind(q.from.id).first();
  const payment = admin && (await getPayment(env, Number(id)));
  if (!payment) return answerCallback(env, q, admin ? "Оплата не найдена" : "Только для модераторов");
  await answerCallback(env, q);
  const ok = verdict === "ok";
  // Реквизиты компании нужны только до решения: в базе стираем, в карточке модератора они остаются
  const { meta } = await env.DB.prepare(
    `UPDATE payments SET status = ?, decided_by = ?, decided_at = datetime('now'),
       invoice = CASE WHEN invoice IS NULL THEN NULL ELSE '' END WHERE id = ? AND status = 'pending'`,
  )
    .bind(ok ? "confirmed" : "rejected", job.employerName(q.from), payment.id)
    .run();
  let pulled = false;  // «Не пришли» у вакансии, ушедшей на проверку до сверки: сняли с проверки или с сайта
  if (meta.changes && payment.kind === "post" && payment.early) {
    const { meta: back } = ok
      ? await env.DB.prepare("UPDATE jobs SET post_paid = ?, updated_at = datetime('now') WHERE id = ?").bind(payment.amount, payment.job_id).run()
      : await env.DB.prepare(
        "UPDATE jobs SET status = 'payment', updated_at = datetime('now') WHERE id = ? AND status IN ('pending', 'approved')",
      ).bind(payment.job_id).run();
    pulled = !ok && back.changes > 0;
  } else if (meta.changes && ok && payment.kind === "post") {
    // Размещение оплачено: вакансия уходит на проверку (даже если её успели закрыть, за неё заплатили).
    // Тариф Про (payment.days > 0): срок Про считаем с этой минуты, проверка обычно до часа.
    // reviewed_at сбрасываем: пока ждали оплату, агент мог только оформить текст, теперь он решает, публиковать ли.
    await env.DB.prepare(
      `UPDATE jobs SET status = 'pending', post_paid = ?, updated_at = datetime('now'), reviewed_at = NULL,
         boost_until = CASE WHEN ? > 0 THEN datetime('now', '+' || ? || ' days') ELSE boost_until END
       WHERE id = ? AND status IN ('payment', 'closed')`,
    )
      .bind(payment.amount, payment.days, payment.days, payment.job_id)
      .run();
  } else if (meta.changes && ok && payment.kind === "ext") {
    // Про из кабинета на сайте: срок держит сбор (ext_boosts), продление — от конца текущего
    await env.DB.prepare(
      `INSERT INTO ext_boosts (vacancy_id, until, payment_id) VALUES (?, datetime('now', '+' || ? || ' days'), ?)
       ON CONFLICT (vacancy_id) DO UPDATE SET until = datetime(MAX(ext_boosts.until, datetime('now')), '+' || ? || ' days'),
         payment_id = excluded.payment_id, updated_at = datetime('now')`,
    )
      .bind(payment.vacancy, payment.days, payment.id, payment.days)
      .run();
  } else if (meta.changes && ok && payment.kind !== "pack") {
    // Продление считаем от конца текущего «Срочно», если оно ещё идёт
    await env.DB.prepare(
      `UPDATE jobs SET boost_until = datetime(MAX(COALESCE(boost_until, datetime('now')), datetime('now')), '+' || ? || ' days'),
         updated_at = datetime('now') WHERE id = ?`,
    )
      .bind(payment.days, payment.job_id)
      .run();
  }
  const decided = await getPayment(env, payment.id);
  const now = decided.invoice === "" && payment.invoice ? { ...decided, invoice: payment.invoice } : decided;
  if (meta.changes) await refreshPending(env, decided);
  if (payment.kind === "pack") return packDecided(env, now, meta.changes > 0, ok);
  if (payment.kind === "ext") return extDecided(env, now, meta.changes > 0, ok, ctx);
  const found = await getJob(env, payment.job_id);
  const { results } = await env.DB.prepare("SELECT chat_id, message_id FROM payment_notices WHERE payment_id = ?").bind(now.id).all();
  const card = job.paymentScreen(now, found);
  for (const n of results) await edit(env, n.chat_id, n.message_id, card.text, card.keyboard);
  if (!meta.changes) return;
  if (payment.kind === "post" && payment.early) return earlyDecided(env, found, ok, pulled, ctx);
  if (payment.kind === "post") {
    await send(env, found.employer_chat, ok ? job.postPaidText(found) : job.paymentRejectedText(found, "post", payment.invoice != null));
    if (!ok || found.status !== "pending") return;
    const { results: admins } = await env.DB.prepare("SELECT chat_id FROM admins").all();
    for (const a of admins) await sendNotice(env, a.chat_id, found);
    return wakeSite(env, ctx);  // очередь на проверку (moderation.json) для агента
  }
  await send(env, found.employer_chat, ok ? job.boostedText(found, await siteChannels(env)) : job.paymentRejectedText(found));
  if (ok) wakeSite(env, ctx);
}

// Решение по переводу за вакансию, которая ушла на проверку до сверки (requestPost early)
async function earlyDecided(env, found, ok, pulled, ctx) {
  if (ok) {
    await send(env, found.employer_chat, job.earlyPaidText(found));
    // Модератор успел отклонить вакансию: в его карточке появится «верните перевод» (decisionLine, post_paid)
    if (found.status === "rejected") await refreshNotices(env, found);
    return;
  }
  await send(env, found.employer_chat, job.paymentRejectedText(found, "post") + (pulled ? job.EARLY_PULLED : ""));
  if (!pulled) return;
  await refreshNotices(env, found);
  wakeSite(env, ctx);
}

// Платное размещение: вакансия в статусе «ждёт оплаты», работодатель переводит на Kaspi и жмёт «Я оплатил»

async function ownUnpaid(env, q) {
  const found = await getJob(env, Number(q.data.split(":")[1]));
  return found && found.employer_chat === q.message.chat.id && found.status === "payment" ? found : null;
}

export async function postPay(env, q) {
  const boost = job.boostOffer(env);
  const found = job.postPrice(boost) && (await ownUnpaid(env, q));
  if (!found) return answerCallback(env, q, "Эта вакансия уже не ждёт оплаты: /myjobs");
  await answerCallback(env, q);
  return send(env, q.message.chat.id, ...screen(job.postPayScreen(found, boost)));
}

export async function postLater(env, q) {
  const found = await ownUnpaid(env, q);
  await answerCallback(env, q);
  if (found) return edit(env, q.message.chat.id, q.message.message_id, job.postLaterText(found));
}

// Решение по оплате пакета: обновляем карточки модераторов, включаем пакет и пишем работодателю
async function packDecided(env, payment, changed, ok) {
  const { results } = await env.DB.prepare("SELECT chat_id, message_id FROM payment_notices WHERE payment_id = ?").bind(payment.id).all();
  const card = job.paymentScreen(payment, { employer_name: payment.employer_name });
  for (const n of results) await edit(env, n.chat_id, n.message_id, card.text, card.keyboard);
  if (!changed) return;
  if (!ok && payment.invoice != null) {
    return send(env, payment.employer_chat,
      `Оплата по счёту за пакет «${payment.pack} Про» к нам не поступила. Если уже оплатили, ответьте на письмо со счётом, разберёмся.`);
  }
  if (!ok) {
    return send(env, payment.employer_chat,
      `Мы не нашли перевод за пакет «${payment.pack} Про». Если вы уже переводили, проверьте сумму и комментарий «Пакет ${payment.pack}» ` +
      "и нажмите «Я оплатил» ещё раз: /employer");
  }
  await env.DB.prepare(
    "INSERT INTO credits (employer_chat, total, left, expires_at, payment_id) VALUES (?, ?, ?, datetime('now', '+' || ? || ' days'), ?)",
  ).bind(payment.employer_chat, payment.pack, payment.pack, payment.days, payment.id).run();
  const credit = await env.DB.prepare("SELECT expires_at FROM credits WHERE payment_id = ?").bind(payment.id).first();
  return send(env, payment.employer_chat, job.packReadyText(payment.pack, credit.expires_at));
}

// Решение по Про из кабинета на сайте: обновляем карточки модераторов, сайт пересобирается, а работодателю
// пишет сервер (чат бота с ним есть не всегда: он вошёл по номеру из WhatsApp)
async function extDecided(env, payment, changed, ok, ctx) {
  const { results } = await env.DB.prepare("SELECT chat_id, message_id FROM payment_notices WHERE payment_id = ?").bind(payment.id).all();
  const card = job.paymentScreen(payment, null);
  for (const n of results) await edit(env, n.chat_id, n.message_id, card.text, card.keyboard);
  if (!changed) return;
  const boost = ok ? await env.DB.prepare("SELECT until FROM ext_boosts WHERE vacancy_id = ?").bind(payment.vacancy).first() : null;
  if (ok) wakeSite(env, ctx);
  await tellServer(env, {
    order: Number(job.extOrder(payment).order) || 0,
    payment: payment.id,
    vacancy: payment.vacancy,
    ok,
    until: boost ? `${boost.until.replace(" ", "T")}Z` : null,
  });
}

async function tellServer(env, decision) {
  if (!env.SERVER_URL) return;
  try {
    const res = await fetch(`${env.SERVER_URL}/internal/xpro`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${await serverKey(env.TELEGRAM_BOT_TOKEN)}` },
      body: JSON.stringify(decision),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) console.warn(`server /internal/xpro: ${res.status}`);
  } catch (err) {
    console.warn(`server /internal/xpro: ${err}`);
  }
}

// «Про» заканчивается: за сутки (от 30 до 6 часов до конца срока) работодатель получает итог — отклики в боте и
// нажатия на сайте и в приложении — и кнопку «Продлить». Днём, с 10 до 20 по Казахстану; по каждому сроку один раз.
// Смены не в счёт: у них «Про» до начала смены. Раз в час из scheduled (index.js)
export async function proEnding(env, now = new Date()) {
  const hour = (now.getUTCHours() + 5) % 24;
  if (hour < 10 || hour >= 20) return 0;
  const boost = job.boostOffer(env);
  if (!boost) return 0;
  const { results } = await env.DB.prepare(
    `SELECT j.*, (SELECT COUNT(*) FROM applications a WHERE a.job_id = j.id) AS applications FROM jobs j
     WHERE j.status = 'approved' AND j.kind != 'shift' AND j.boost_until > datetime('now', '+6 hours')
       AND j.boost_until <= datetime('now', '+30 hours') AND (j.pro_warned IS NULL OR j.pro_warned != j.boost_until)`,
  ).all();
  for (const j of results) {
    await env.DB.prepare("UPDATE jobs SET pro_warned = boost_until WHERE id = ?").bind(j.id).run();
    // Начало срока: конец минус дни тарифа, день по Казахстану
    const start = new Date(Date.parse(`${j.boost_until.replace(" ", "T")}Z`) - boost.days * 86400e3 + 5 * 3600e3);
    const clicks = await jobClicks(env, j.id, start.toISOString().slice(0, 10));
    await send(env, j.employer_chat, ...screen(job.proEndingScreen(j, j.applications, clicks, boost)));
  }
  return results.length;
}

// Итог Про: когда срок кончился, работодатель получает число откликов и кнопку продлить.
// Раз в час из scheduled (index.js); по каждому сроку (boost_until) один раз, старше двух суток не шлём.
export async function proReports(env) {
  const { results } = await env.DB.prepare(
    `SELECT j.*, (SELECT COUNT(*) FROM applications a WHERE a.job_id = j.id) AS applications FROM jobs j
     WHERE j.boost_until IS NOT NULL AND j.boost_until <= datetime('now') AND j.boost_until > datetime('now', '-2 days')
       AND (j.pro_reported IS NULL OR j.pro_reported != j.boost_until) AND j.status IN ('approved', 'closed')`,
  ).all();
  const boost = job.boostOffer(env);
  for (const j of results) {
    await env.DB.prepare("UPDATE jobs SET pro_reported = boost_until WHERE id = ?").bind(j.id).run();
    await send(env, j.employer_chat, ...screen(job.proReportScreen(j, j.applications, boost)));
  }
  return results.length;
}
