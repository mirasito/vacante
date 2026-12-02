// Отклик кандидата на вакансию в боте.
import { endDialog, getJob, setDialog } from "./db.js";
import * as job from "./employer.js";
import { applyCard } from "./server.js";
import * as shift from "./shift.js";
import { startTake } from "./taking.js";
import { answerCallback, edit, send } from "./telegram.js";
import { JOB_CLOSED, NO_KEYBOARD } from "./texts.js";

export async function startApply(env, m, id) {
  const chatId = m.chat.id;
  const found = id ? await getJob(env, id) : null;
  if (found && found.kind === "shift") return startTake(env, m, id);
  if (!found || found.status !== "approved") return send(env, chatId, JOB_CLOSED);
  const applied = await env.DB.prepare("SELECT id FROM applications WHERE job_id = ? AND chat_id = ?").bind(id, chatId).first();
  if (applied) return send(env, chatId, ALREADY);
  // Есть профиль Vacante — отклик одним касанием: профиль, ссылка и номер уходят работодателю сразу
  const preview = await applyCard(env, m.from, found, false);
  if (preview) return send(env, chatId, job.profileApplyIntro(found, preview), job.profileApplyKeyboard(id));
  return writeYourself(env, chatId, found);
}

const ALREADY = "Вы уже откликнулись на эту вакансию, работодатель получил отклик и свяжется с вами сам.";

// Отклик текстом: имя, опыт и номер одним сообщением или номер кнопкой
async function writeYourself(env, chatId, found) {
  await setDialog(env, chatId, "apply", found.id);
  return send(env, chatId, job.applyIntro(found), job.CONTACT_KEYBOARD);
}

/** Кнопки «👤 Отправить профиль» (ap:<id>) и «✍️ Написать о себе» (aw:<id>) под откликом. */
export async function applyButton(env, q) {
  const [kind, raw] = q.data.split(":");
  const id = Number(raw);
  const chatId = q.message.chat.id;
  const found = id ? await getJob(env, id) : null;
  if (!found || found.status !== "approved") {
    await answerCallback(env, q);
    return send(env, chatId, JOB_CLOSED);
  }
  if (kind === "aw") {
    await answerCallback(env, q);
    return writeYourself(env, chatId, found);
  }
  // Одна строка на отклик и при двойном нажатии: вставка только если отклика ещё нет
  const claimed = await env.DB.prepare(
    `INSERT INTO applications (job_id, chat_id) SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM applications WHERE job_id = ? AND chat_id = ?)`,
  ).bind(id, chatId, id, chatId).run();
  if (!claimed.meta?.changes) return answerCallback(env, q, ALREADY);
  const result = await applyCard(env, q.from, found, true);
  if (!result) {
    await env.DB.prepare("DELETE FROM applications WHERE job_id = ? AND chat_id = ? AND notice_id IS NULL").bind(id, chatId).run();
    await answerCallback(env, q, "Профиль сейчас не отправить. Напишите о себе сообщением.");
    return writeYourself(env, chatId, found);
  }
  // Работодателю не ушло (сеть или Telegram ответил ошибкой): строку отклика снимаем, чтобы можно было нажать ещё раз
  const sent = await send(env, found.employer_chat, job.applicationText(found, q.from, result.card, result.phone)).catch((err) => {
    console.warn(`отклик ${id}: ${err instanceof Error ? err.message : err}`);
    return null;
  });
  if (!sent?.ok) {
    await env.DB.prepare("DELETE FROM applications WHERE job_id = ? AND chat_id = ? AND notice_id IS NULL").bind(id, chatId).run();
    return answerCallback(env, q, NOT_DELIVERED);
  }
  await env.DB.prepare("UPDATE applications SET notice_id = ? WHERE job_id = ? AND chat_id = ?")
    .bind(sent.result?.message_id ?? null, id, chatId).run();
  // Сначала нажали «Написать о себе», потом передумали: следующее сообщение — уже не отклик
  await env.DB.prepare("DELETE FROM dialogs WHERE chat_id = ? AND mode = 'apply' AND job_id = ?").bind(chatId, id).run();
  await answerCallback(env, q);
  return edit(env, chatId, q.message.message_id, job.PROFILE_SENT);
}

const NOT_DELIVERED = "Не получилось отправить отклик работодателю. Нажмите ещё раз через минуту.";

export async function applyAnswer(env, m, d) {
  const chatId = m.chat.id;
  const phone = m.contact ? m.contact.phone_number : null;
  if (!m.text && !phone) return send(env, chatId, "Напишите о себе текстом или отправьте номер кнопкой внизу.");
  await endDialog(env, chatId);
  const found = await getJob(env, d.job_id);
  if (!found || found.status !== "approved") return send(env, chatId, JOB_CLOSED, NO_KEYBOARD);
  // Номер сообщения с откликом у работодателя: по кнопке «📩 Отклики» бот покажет его ещё раз (copyMessage).
  // Сам текст отклика и номер кандидата бот не хранит.
  const sent = await send(env, found.employer_chat, job.applicationText(found, m.from, m.text, phone));
  await env.DB.prepare("INSERT INTO applications (job_id, chat_id, notice_id) VALUES (?, ?, ?)")
    .bind(found.id, chatId, sent?.result?.message_id ?? null).run();
  return send(
    env,
    chatId,
    "✅ Отклик отправлен работодателю, он свяжется с вами сам.\n\nХотите получать новые вакансии по своему городу? /start",
    NO_KEYBOARD,
  );
}

// Смены (shift.js): «Беру смену» по ссылке t.me/vacantekz_bot?start=take_<id> с сайта, из приложения или канала
