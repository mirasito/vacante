// Подписки и отписки своих каналов (миграция 0023): Telegram шлёт chat_member, когда человек вступил в канал или
// вышел из него. Считаем только числа по каналу и дню, без того, кто это был. Повышение в админы и другие смены
// статуса внутри канала не считаются. Сбой записи ничему не мешает.

const INSIDE = new Set(["member", "administrator", "creator"]);

function inside(member) {
  if (!member) return false;
  return INSIDE.has(member.status) || (member.status === "restricted" && member.is_member === true);
}

/** Ключ канала: @имя маленькими буквами, у частного канала — id, как в channels.json на ветке data. */
export function channelKey(chat) {
  return chat.username ? `@${chat.username.toLowerCase()}` : String(chat.id);
}

export async function countMember(env, update) {
  const chat = update?.chat;
  if (!chat || chat.type !== "channel") return;
  const was = inside(update.old_chat_member);
  const now = inside(update.new_chat_member);
  if (was === now) return;
  const what = now ? "joined" : "gone";
  // День — по времени самого события (Telegram может доставить его позже, уже после полуночи), по Казахстану
  const at = Number.isFinite(update.date) && update.date > 0 ? update.date * 1000 : Date.now();
  const day = new Date(at + 5 * 3600 * 1000).toISOString().slice(0, 10);
  try {
    await env.DB.prepare(
      `INSERT INTO channel_members (chat, day, ${what}) VALUES (?, ?, 1)
         ON CONFLICT (chat, day) DO UPDATE SET ${what} = ${what} + 1`,
    ).bind(channelKey(chat), day).run();
  } catch (e) {
    console.log(`подписка на канал не записана: ${e?.message ?? e}`);
  }
}
