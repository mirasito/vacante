// «Про» из кабинета работодателя на сайте (Мирас 11.12: «подключение сразу в топ через предложение, которое
// рассылаешь, по входу с верным номером»). Кабинет p.vacante.kz/e/… живёт на сервере в Казахстане, а деньги — здесь:
// реквизиты Kaspi, цены из wrangler.toml, модераторы и их карточки «Деньги пришли / Не пришли». Сервер спрашивает
// цену и реквизиты (offer) и передаёт «Я оплатил» (claim); решение модератора бот возвращает серверу
// (payments.js, extDecided), а срок Про сбор берёт из ext_boosts. Вход — ключ из токена бота, как у /internal/report.
import * as job from "./employer.js";
import { notifyPayment } from "./payments.js";
import { serverKey } from "./server.js";

const VACANCY = /^[\w.-]{1,80}$/;
const text = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

export async function xproApi(request, env) {
  if (request.headers.get("authorization") !== `Bearer ${await serverKey(env.TELEGRAM_BOT_TOKEN)}`) {
    return new Response("forbidden", { status: 403 });
  }
  const body = await request.json().catch(() => ({}));
  const boost = job.boostOffer(env);
  const offer = boost ? { price: boost.price, days: boost.days, kaspi: boost.kaspi } : null;
  if (body.action === "offer") return Response.json({ offer });
  if (body.action !== "claim") return Response.json({ error: "action: offer или claim" }, { status: 400 });
  if (!offer) return Response.json({ error: "off" }, { status: 409 });
  const vacancy = String(body.vacancy ?? "");
  const order = Number(body.order);
  if (!VACANCY.test(vacancy) || !Number.isSafeInteger(order) || order <= 0) {
    return Response.json({ error: "нужны vacancy и order" }, { status: 400 });
  }
  const waiting = await env.DB.prepare("SELECT id FROM payments WHERE kind = 'ext' AND vacancy = ? AND status = 'pending'")
    .bind(vacancy).first();
  if (waiting) return Response.json({ error: "pending", payment: waiting.id }, { status: 409 });
  const ext = {
    order,
    title: text(body.title, 120),
    city: text(body.city, 40),
    employer: text(body.employer, 120),
    who: text(body.who, 120),
    comment: text(body.comment, 40),
  };
  const { meta } = await env.DB.prepare(
    `INSERT INTO payments (job_id, employer_chat, amount, days, kind, employer_name, vacancy, ext)
     VALUES (0, 0, ?, ?, 'ext', ?, ?, ?)`,
  ).bind(offer.price, offer.days, ext.employer || null, vacancy, JSON.stringify(ext)).run();
  const payment = await env.DB.prepare("SELECT * FROM payments WHERE id = ?").bind(meta.last_row_id).first();
  await notifyPayment(env, payment, null);
  return Response.json({ payment: payment.id, amount: offer.price, days: offer.days });
}
