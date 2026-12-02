// Опрос соискателей (server/src/survey.ts, волна 3–16 декабря 2026): после окна отклика, закрытого без отправки,
// под лентой один раз на устройстве карточка «Что помешало откликнуться?». Ответ одним касанием, без входа тоже;
// сервер считает только числа за день и человека не записывает.
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Icon } from './icons';
import { haptic } from './platform';
import { sendSurvey, type SheetCloseAnswer } from './server';
import type { Colors } from './theme';
import type { Lang } from './types';
import { Chip } from './ui';

/** Волна опроса: id как на сервере (WAVE в server/src/survey.ts), после until карточка не показывается. */
export const SURVEY_WAVE = { id: '2612', until: Date.parse('2026-12-17T00:00:00+05:00') };
export const surveyOn = (now = Date.now()) => now < SURVEY_WAVE.until;

const ANSWERS: SheetCloseAnswer[] = ['not_fit', 'no_answer', 'what_write', 'no_whatsapp', 'later'];

const T = {
  ru: {
    title: 'Что помешало откликнуться?',
    note: 'Анонимно, одно касание. Так мы поймём, что улучшить.',
    thanks: 'Спасибо! Это поможет сделать Vacante удобнее.',
    close: 'Закрыть опрос',
    answers: {
      not_fit: 'Вакансия не подошла',
      no_answer: 'Всё равно не ответят',
      what_write: 'Не знаю, что написать',
      no_whatsapp: 'Нет номера или WhatsApp',
      later: 'Откликнусь позже',
    },
  },
  kk: {
    title: 'Өтінім жіберуге не кедергі болды?',
    note: 'Анонимді, бір рет басу. Солай не жақсартуды түсінеміз.',
    thanks: 'Рахмет! Бұл Vacante-ті ыңғайлы етуге көмектеседі.',
    close: 'Сауалнаманы жабу',
    answers: {
      not_fit: 'Бос орын сәйкес келмеді',
      no_answer: 'Бәрібір жауап бермейді',
      what_write: 'Не жазарымды білмеймін',
      no_whatsapp: 'Нөмір не WhatsApp жоқ',
      later: 'Кейінірек жіберемін',
    },
  },
} satisfies Record<Lang, { answers: Record<SheetCloseAnswer, string> } & Record<string, unknown>>;

/** Карточка под лентой. onDone — ответили или закрыли: больше на этом устройстве не спрашиваем. */
export function SurveyCard({ c, lang, onDone }: { c: Colors; lang: Lang; onDone(): void }) {
  const t = T[lang];
  const [answered, setAnswered] = useState(false);
  // «Спасибо» видно пару секунд, потом карточка уходит сама
  useEffect(() => {
    if (!answered) return;
    const timer = setTimeout(onDone, 2500);
    return () => clearTimeout(timer);
  }, [answered, onDone]);

  return (
    <View style={[styles.card, { backgroundColor: c.card, borderColor: c.line }]} accessibilityLiveRegion="polite">
      {answered ? (
        <Text style={[styles.title, { color: c.ink }]}>{t.thanks}</Text>
      ) : (
        <>
          <View style={styles.head}>
            <Text style={[styles.title, { color: c.ink }]} accessibilityRole="header">
              {t.title}
            </Text>
            <Pressable onPress={onDone} hitSlop={8} accessibilityRole="button" accessibilityLabel={t.close} style={styles.close}>
              <Icon name="close" color={c.quiet} size={20} />
            </Pressable>
          </View>
          <Text style={[styles.note, { color: c.quiet }]}>{t.note}</Text>
          <View style={styles.chips}>
            {ANSWERS.map((a) => (
              <Chip
                key={a}
                c={c}
                active={false}
                toggle={false}
                label={t.answers[a]}
                onPress={() => {
                  haptic();
                  void sendSurvey('sheet_close', a);
                  setAnswered(true);
                }}
              />
            ))}
          </View>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  // В потоке под лентой, как подсказка про свайпы: поверх ленты карточка закрывала бы кнопки
  card: { marginHorizontal: 16, marginTop: 8, marginBottom: 12, borderRadius: 16, borderWidth: 1, padding: 14, gap: 8 },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  title: { flex: 1, fontSize: 15, fontWeight: '800', lineHeight: 20 },
  note: { fontSize: 13, lineHeight: 18 },
  close: { minHeight: 24, minWidth: 24, justifyContent: 'center', alignItems: 'center' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
