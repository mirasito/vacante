// Фото в профиле: выбрать на телефоне, уменьшить, загрузить, заменить и удалить.
// Работодатель видит его на странице профиля вместо букв имени.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { confirm, haptic } from '../platform';
import { deletePhoto, mediaUrl, putPhoto, type ProfileView } from '../server';
import type { Colors } from '../theme';
import type { Lang } from '../types';
import { Button, styles as ui } from '../ui';
import { canPickPhoto, pickPhoto, shrinkPhoto } from './photo';
import { P } from './texts';

/** Своё фото как адрес blob:… (файл закрыт входом Telegram). null, пока фото нет или оно грузится. */
export function usePhotoUrl(view: ProfileView): string | null {
  const stamp = view.photo?.uploaded_at ?? null;
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    let made: string | null = null;
    setUrl(null);
    if (!stamp) return;
    mediaUrl('/me/photo').then((u) => {
      if (alive) setUrl((made = u));
      else if (u) URL.revokeObjectURL(u);
    });
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [stamp]);
  return url;
}

export interface PhotoUpload {
  busy: boolean;
  error: string;
  /** Окно выбора фото. Вызывать прямо в обработчике нажатия. */
  upload(): void;
  remove(): Promise<void>;
}

export function usePhotoUpload(lang: Lang, onChange: (v: ProfileView) => void): PhotoUpload {
  const t = P[lang];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const upload = useCallback(() => {
    if (!canPickPhoto()) return;
    haptic();
    setError('');
    pickPhoto().then(async (file) => {
      if (!file) return;
      setBusy(true);
      try {
        const small = await shrinkPhoto(file);
        if (!small) {
          setError(t.photoBad);
          return;
        }
        onChange(await putPhoto(small));
        haptic('medium');
      } catch {
        setError(t.photoError);
      } finally {
        setBusy(false);
      }
    });
  }, [onChange, t]);

  const remove = useCallback(async () => {
    if (!(await confirm(t.photoRemoveAsk, t.yes, t.no))) return;
    setBusy(true);
    try {
      onChange(await deletePhoto());
    } catch {
      // Не вышло: фото остаётся, можно нажать ещё раз
    } finally {
      setBusy(false);
    }
  }, [onChange, t]);

  return { busy, error, upload, remove };
}

/** Круг с фото или буквами имени, как на странице профиля для работодателя. */
export function Avatar({ c, name, url, size }: { c: Colors; name: string; url: string | null; size: number }) {
  const round = { width: size, height: size, borderRadius: size / 2 };
  return (
    <View style={[s.avatar, round, { backgroundColor: c.pill }]}>
      {url ? (
        <Image source={{ uri: url }} style={round} accessibilityLabel={name} />
      ) : (
        <Text style={[s.initials, { color: c.accent, fontSize: size * 0.38 }]}>{initials(name)}</Text>
      )}
    </View>
  );
}

/** Блок «Фото»: фото с кнопками «Заменить» и «Удалить» или приглашение загрузить. */
export function PhotoSection(props: { c: Colors; lang: Lang; view: ProfileView; photo: PhotoUpload }) {
  const { c, lang, view, photo } = props;
  const t = P[lang];
  const url = usePhotoUrl(view);
  if (!canPickPhoto()) return null;
  const has = !!view.photo;
  return (
    <View style={[s.box, { backgroundColor: c.card, borderColor: c.line }]}>
      <Text style={[s.title, { color: c.ink }]}>📷 {t.photoTitle}</Text>
      <View style={s.row}>
        <Avatar c={c} name={view.profile?.name ?? ''} url={url} size={88} />
        <Text style={[s.text, ui.flex, { color: c.quiet }]}>{photo.busy ? t.photoUploading : t.photoHint}</Text>
      </View>
      {photo.error ? <Text style={[s.text, { color: c.skip }]}>{photo.error}</Text> : null}
      <View style={ui.row}>
        <Button c={c} ghost={has} label={has ? t.photoReplace : t.photoUpload} busy={photo.busy} onPress={photo.upload} />
        {has ? <Button c={c} danger label={t.photoRemove} disabled={photo.busy} onPress={photo.remove} /> : null}
      </View>
    </View>
  );
}

/** «Зачем нужно фото» на экранах, где без фото дальше нельзя: в профиле и перед откликом. */
export function PhotoWhy({ c, lang }: { c: Colors; lang: Lang }) {
  const t = P[lang];
  return (
    <View style={[s.box, { backgroundColor: c.card, borderColor: c.line }]}>
      <Text style={[s.whyTitle, { color: c.ink }]}>{t.photoWhyTitle}</Text>
      {t.photoWhy.map((line) => (
        <Text key={line} style={[s.text, { color: c.ink }]}>
          {line}
        </Text>
      ))}
    </View>
  );
}

/**
 * Фото перед откликом: с 04.12 без фото окно отклика не открывается (решение Мираса). Как PhotoGate во вкладке
 * «Профиль», но с «Назад»: человек может передумать откликаться. Фото загрузилось — onPhoto, и если экран ещё
 * открыт — onDone, дальше окно отклика. Нажали «Назад», пока фото грузилось: фото сохраним, а отклик не откроем.
 */
export function ApplyPhotoGate(props: {
  c: Colors;
  lang: Lang;
  name: string;
  onPhoto(): void;
  onDone(): void;
  onCancel(): void;
}) {
  const { c, lang, name, onCancel } = props;
  const t = P[lang];
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );
  const cb = useRef(props);
  cb.current = props;
  const photo = usePhotoUpload(lang, (v) => {
    if (!v.photo) return;
    cb.current.onPhoto();
    if (live.current) cb.current.onDone();
  });
  return (
    <View style={ui.flex}>
      <View style={s.head}>
        <Pressable onPress={onCancel} hitSlop={12} accessibilityRole="button" accessibilityLabel={t.back}>
          <Text style={[s.backText, { color: c.accent }]}>← {t.back}</Text>
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={s.gate}>
        <Text style={[s.gateTitle, { color: c.ink }]}>{t.photoGateTitle}</Text>
        <PhotoWhy c={c} lang={lang} />
        <Text style={[s.text, { color: c.quiet }]}>{t.photoApplyText}</Text>
        <View style={s.center}>
          <Avatar c={c} name={name} url={null} size={140} />
        </View>
        {photo.error ? <Text style={[s.text, { color: c.skip }]}>{photo.error}</Text> : null}
      </ScrollView>
      <View style={s.foot}>
        <Button c={c} label={photo.busy ? t.photoUploading : t.photoGateButton} busy={photo.busy} onPress={photo.upload} />
      </View>
    </View>
  );
}

export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join('');

const s = StyleSheet.create({
  box: { borderWidth: 1, borderRadius: 18, padding: 16, gap: 10 },
  title: { fontSize: 17, fontWeight: '700' },
  whyTitle: { fontSize: 16, fontWeight: '700' },
  text: { fontSize: 15, lineHeight: 21 },
  row: { flexDirection: 'row', gap: 14, alignItems: 'center' },
  avatar: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  initials: { fontWeight: '800' },
  head: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 10 },
  backText: { fontSize: 16, fontWeight: '600' },
  gate: { padding: 16, gap: 14, paddingBottom: 32 },
  gateTitle: { fontSize: 24, fontWeight: '800' },
  center: { alignItems: 'center', paddingVertical: 12 },
  foot: { padding: 16, paddingTop: 8 },
});
