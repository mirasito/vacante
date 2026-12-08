// Лента «Уведомления» под колокольчиком: всё, что было с откликами и что писал бот, одним списком, новое сверху.
// Просмотры профиля (в том числе повторные и по общей ссылке, о которых бот не пишет), «Показать телефон»,
// приглашения, отказы, ответы работодателя, подборки и напоминания. Нажатие ведёт туда, где с этим работать.
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { when } from '../profile/texts';
import type { Notice } from '../server';
import type { Colors } from '../theme';
import type { Lang } from '../types';
import { IconCircle, styles as ui } from '../ui';
import { R } from './texts';

const N = {
  ru: {
    empty: 'Пока тихо. Здесь будет всё: кто открыл ваш профиль, кто позвал на собеседование, ответы работодателей и подборки.',
    view: (who: string) => `👀 ${who} открыл ваш профиль`,
    viewLink: '👀 Ваш профиль открыли по ссылке',
    phone: (who: string) => `📞 ${who} открыл ваш номер: скоро может позвонить`,
    invited: (who: string) => `🎉 ${who} приглашает на собеседование`,
    interview: (who: string) => `📅 ${who} назначил собеседование`,
    offer: (who: string) => `🎉 ${who} предлагает работу`,
    hired: (who: string) => `💼 ${who}: вы приняты`,
    rejected: (who: string) => `${who}: пока не подходит`,
    message: (who: string) => `💬 Ответ от ${who}`,
    employer: 'Работодатель',
    digest: '📬 Подборка новых вакансий',
    hot: '🔥 Новая вакансия «Про» по вашей профессии',
    home: '🏠 Укажите, где живёте: покажем работу рядом',
    reminder: '🔔 Напоминание',
    missed: 'бот не смог написать: откройте @vacantekz_bot и нажмите «Старт»',
    isNew: 'новое',
  },
  kk: {
    empty: 'Әзірге тыныш. Мұнда бәрі болады: профиліңізді кім ашты, кім сұхбатқа шақырды, жұмыс берушілердің жауаптары және іріктемелер.',
    view: (who: string) => `👀 ${who} профиліңізді ашты`,
    viewLink: '👀 Профиліңізді сілтеме арқылы ашты',
    phone: (who: string) => `📞 ${who} нөміріңізді ашты: жақында қоңырау шалуы мүмкін`,
    invited: (who: string) => `🎉 ${who} сұхбатқа шақырады`,
    interview: (who: string) => `📅 ${who} сұхбат белгіледі`,
    offer: (who: string) => `🎉 ${who} жұмыс ұсынады`,
    hired: (who: string) => `💼 ${who}: сіз қабылдандыңыз`,
    rejected: (who: string) => `${who}: әзірге сәйкес келмейді`,
    message: (who: string) => `💬 ${who} жауап берді`,
    employer: 'Жұмыс беруші',
    digest: '📬 Жаңа бос орындар іріктемесі',
    hot: '🔥 Мамандығыңыз бойынша жаңа «Про» бос орын',
    home: '🏠 Қайда тұратыныңызды көрсетіңіз: жақын жұмысты көрсетеміз',
    reminder: '🔔 Еске салу',
    missed: 'бот жаза алмады: @vacantekz_bot ашып, «Бастау» басыңыз',
    isNew: 'жаңа',
  },
};

/** Заголовок уведомления на языке приложения. */
export function noticeTitle(n: Notice, lang: Lang): string {
  const t = N[lang];
  const who = n.viewer || n.application?.employer || t.employer;
  switch (n.kind) {
    case 'view':
      return n.application || n.viewer ? t.view(who) : t.viewLink;
    case 'phone':
      return t.phone(who);
    case 'invited':
    case 'interview':
    case 'offer':
    case 'hired':
    case 'rejected':
    case 'message':
      return t[n.kind](who);
    case 'reminder': {
      if (n.reminder === 'digest' || n.reminder === 'hot' || n.reminder === 'home') return t[n.reminder];
      if (n.reminder === 'custom') return `🔔 ${n.text ?? ''}`;
      const kinds = R[lang].kinds as Record<string, string>;
      return `🔔 ${(n.reminder && kinds[n.reminder]) || t.reminder}`;
    }
  }
}

/** Куда ведёт нажатие: отклик, переписка, лента или напоминания. */
export type NoticeTarget = { application: number } | { chat: number } | 'feed' | 'reminders' | 'profile';

export function noticeTarget(n: Notice): NoticeTarget {
  if (n.kind === 'message' && n.application) return { chat: n.application.id };
  if (n.kind === 'reminder') {
    if (n.reminder === 'digest' || n.reminder === 'hot') return 'feed';
    if (n.reminder === 'home') return 'profile';
    return n.application ? { application: n.application.id } : 'reminders';
  }
  if (n.application) return { application: n.application.id };
  return 'profile';
}

export function NoticesList({ c, lang, items, onOpen }: { c: Colors; lang: Lang; items: Notice[]; onOpen(target: NoticeTarget): void }) {
  const t = N[lang];
  if (!items.length) {
    return (
      <View style={s.empty}>
        <IconCircle c={c} icon="bell" />
        <Text style={[ui.note, { color: c.quiet }]}>{t.empty}</Text>
      </View>
    );
  }
  return (
    <View style={s.list}>
      {items.map((n) => {
        const title = n.application ? (lang === 'kk' && n.application.title_kk) || n.application.title : null;
        return (
          <Pressable
            key={n.id}
            onPress={() => onOpen(noticeTarget(n))}
            style={[s.item, { borderColor: n.unread ? c.accent : c.line, backgroundColor: c.card }]}
            accessibilityRole="button"
          >
            <Text style={[s.title, { color: c.ink }]} numberOfLines={2}>
              {noticeTitle(n, lang)}
            </Text>
            {title ? (
              <Text style={[s.small, { color: c.quiet }]} numberOfLines={1}>
                «{title}»
              </Text>
            ) : null}
            {n.kind === 'message' && n.text ? (
              <Text style={[s.small, { color: c.ink }]} numberOfLines={3}>
                {n.text}
              </Text>
            ) : null}
            <Text style={[s.small, { color: c.quiet }]}>
              {n.unread ? `${t.isNew} · ` : ''}
              {when(n.at, lang)}
              {n.delivered === false ? ` · ${t.missed}` : ''}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const s = StyleSheet.create({
  list: { gap: 10 },
  empty: { alignItems: 'center', gap: 12, paddingVertical: 24 },
  item: { borderWidth: 1, borderRadius: 14, padding: 12, gap: 4 },
  title: { fontSize: 15, fontWeight: '700' },
  small: { fontSize: 13 },
});
