// Лента «Рядом» из макета vacante 2.0: список карточек. Карточку можно смахнуть:
// вправо — сохранить в «Мои», влево — скрыть. Те же действия есть кнопками.
import { useMemo, useRef, type ReactElement } from 'react';
import { Animated, FlatList, PanResponder, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View, type ListViewToken } from 'react-native';

import type { Point } from './geo';
import * as i18n from './i18n';
import type { Colors } from './theme';
import type { Lang, Vacancy } from './types';
import { track } from './usage';
import { VacancyCard } from './VacancyCard';

export type Dir = 'left' | 'right';

type Props = {
  items: Vacancy[];
  lang: Lang;
  c: Colors;
  /** Дом из профиля: на карточках видно, далеко ли работа. */
  home?: Point | null;
  /** Строка над карточками: сколько вакансий, «Вернуть». */
  header?: ReactElement;
  /** Подсказка про свайпы строкой под первой карточкой, пока её не закрыли «Понятно». */
  tip?: boolean;
  onTipDone?(): void;
  /** «Почему вам: …» под карточкой. */
  reason?(v: Vacancy): string | null;
  onSwipe(v: Vacancy, dir: Dir): void;
  onOpen(v: Vacancy): void;
  onApply(v: Vacancy): void;
  /** Конец ленты близко: догрузить следующую страницу города. */
  onEnd?(): void;
};

// Какие карточки ленты человек уже видел за этот запуск: для счёта «сколько вакансий смотрят» (src/usage.ts).
// Общий на запуск: лента пересоздаётся при смене фильтров, а одна и та же карточка — одна
const shown = new Set<string>();
/** С этой карточки считаем, что ленту листают, а не только смотрят первый экран. */
const SCROLLED = 5;
const VIEWABLE = { itemVisiblePercentThreshold: 60, minimumViewTime: 300 };
function onViewable({ viewableItems }: { viewableItems: ListViewToken[] }) {
  let fresh = 0;
  for (const t of viewableItems) {
    const id = (t.item as Vacancy | undefined)?.id;
    if (!t.isViewable || !id || shown.has(id)) continue;
    shown.add(id);
    fresh++;
  }
  if (!fresh) return;
  track('feed', fresh);
  if (shown.size >= SCROLLED && shown.size - fresh < SCROLLED) track('scroll');
}

export function FeedList({ items, lang, c, home, header, tip, onTipDone, reason, onSwipe, onOpen, onApply, onEnd }: Props) {
  return (
    <FlatList
      data={items}
      keyExtractor={(v) => v.id}
      viewabilityConfig={VIEWABLE}
      onViewableItemsChanged={onViewable}
      ListHeaderComponent={header}
      contentContainerStyle={styles.list}
      initialNumToRender={6}
      onEndReached={onEnd}
      onEndReachedThreshold={3}
      windowSize={7}
      renderItem={({ item: v, index }) => (
        <>
          <SwipeRow c={c} lang={lang} onSwipe={(dir) => onSwipe(v, dir)}>
            <VacancyCard
              v={v}
              lang={lang}
              c={c}
              home={home}
              reason={reason?.(v)}
              onOpen={() => onOpen(v)}
              onSave={() => {
                track('save');
                onSwipe(v, 'right');
              }}
              onApply={() => onApply(v)}
            />
          </SwipeRow>
          {/* Внутри ленты, а не плашкой над нижним меню: та закрывала вторую карточку (дизайн-отчёт 07.12) */}
          {tip && index === 0 ? (
            <View style={[styles.tip, { backgroundColor: c.pill }]}>
              <Text style={[styles.tipText, { color: c.quiet }]}>{i18n.t(lang, 'hint')}</Text>
              {onTipDone ? (
                <Pressable onPress={onTipDone} accessibilityRole="button" style={styles.tipOk}>
                  <Text style={[styles.tipOkText, { color: c.ink }]}>{i18n.t(lang, 'hintOk')}</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </>
      )}
    />
  );
}

/** Строка, которую тянут пальцем в сторону; за краем порога улетает и сообщает направление. */
function SwipeRow({ c, lang, children, onSwipe }: { c: Colors; lang: Lang; children: ReactElement; onSwipe(dir: Dir): void }) {
  const { width } = useWindowDimensions();
  const span = Math.min(width, 520);
  const x = useRef(new Animated.Value(0)).current;
  const latest = useRef(onSwipe);
  latest.current = onSwipe;

  const pan = useMemo(() => {
    let busy = false;
    const back = () => Animated.spring(x, { toValue: 0, friction: 6, useNativeDriver: false }).start();
    const fling = (dir: Dir) => {
      busy = true;
      Animated.timing(x, { toValue: (dir === 'right' ? 1 : -1) * span * 1.2, duration: 200, useNativeDriver: false }).start(
        () => {
          // Смахнули пальцем (тот самый «тиндер»), а не кнопкой
          track('swipe');
          latest.current(dir);
          // Строку могут и не убрать (например, окно отклика закрыли): возвращаем на место
          x.setValue(0);
          busy = false;
        },
      );
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (_, g) => !busy && Math.abs(g.dx) > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
      onPanResponderTerminationRequest: () => false,
      onPanResponderMove: (_, g) => x.setValue(g.dx),
      onPanResponderRelease: (_, g) => {
        if (g.dx > span * 0.3 || g.vx > 0.9) fling('right');
        else if (g.dx < -span * 0.3 || g.vx < -0.9) fling('left');
        else back();
      },
      onPanResponderTerminate: back,
    });
  }, [x, span]);

  const rotate = x.interpolate({ inputRange: [-span, 0, span], outputRange: ['-4deg', '0deg', '4deg'] });
  const save = x.interpolate({ inputRange: [0, span * 0.3], outputRange: [0, 1], extrapolate: 'clamp' });
  const hide = x.interpolate({ inputRange: [-span * 0.3, 0], outputRange: [1, 0], extrapolate: 'clamp' });
  return (
    <View>
      <Animated.View style={[styles.under, styles.underLeft, { backgroundColor: c.okBg, opacity: save }]}>
        <Text style={[styles.underText, { color: c.okInk }]}>{i18n.t(lang, 'like')}</Text>
      </Animated.View>
      <Animated.View style={[styles.under, styles.underRight, { backgroundColor: c.pill, opacity: hide }]}>
        <Text style={[styles.underText, { color: c.quiet }]}>{i18n.t(lang, 'skip')}</Text>
      </Animated.View>
      <Animated.View
        style={[noSelect, { transform: [{ translateX: x }, { rotate }] }]}
        accessibilityActions={[
          { name: 'save', label: i18n.t(lang, 'like') },
          { name: 'hide', label: i18n.t(lang, 'skip') },
        ]}
        onAccessibilityAction={(e) => {
          const save = e.nativeEvent.actionName === 'save';
          track(save ? 'save' : 'hide');
          onSwipe(save ? 'right' : 'left');
        }}
        {...pan.panHandlers}
      >
        {children}
      </Animated.View>
    </View>
  );
}

// В браузере и Telegram без этого при перетаскивании выделяется текст
const noSelect = Platform.OS === 'web' ? ({ userSelect: 'none' } as object) : {};

const styles = StyleSheet.create({
  list: { paddingHorizontal: 20, paddingBottom: 24, gap: 12 },
  tip: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10, paddingLeft: 14, paddingRight: 4, borderRadius: 12 },
  tipText: { flex: 1, fontSize: 13, lineHeight: 18, paddingVertical: 10 },
  tipOk: { minHeight: 44, paddingHorizontal: 12, justifyContent: 'center' },
  tipOkText: { fontSize: 14, fontWeight: '800', textDecorationLine: 'underline' },
  under: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, borderRadius: 16, justifyContent: 'center', paddingHorizontal: 20 },
  underLeft: { alignItems: 'flex-start' },
  underRight: { alignItems: 'flex-end' },
  underText: { fontSize: 15, fontWeight: '800' },
});
