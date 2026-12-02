// «Где вы работали раньше?» сразу после отклика (решение Мираса 2026-12-02). Отклик уже ушёл, поэтому вопрос
// его не тормозит, а работодатель, который откроет профиль по ссылке из отклика, увидит опыт.
// Спрашиваем, только если мест работы в профиле нет и человек не ответил «опыта пока нет».
// «Пропустить» — не спрашивать три дня. Всё остальное о работе — в профиле, «Опыт и навыки» (profile/Work.tsx).
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { haptic } from '../platform';
import { JOB_TERMS } from '../profile/skills';
import { P } from '../profile/texts';
import { ApiError, getProfile, saveProfile, type JobTerm, type Profile, type SheetStep } from '../server';
import { read, write } from '../storage';
import type { Colors } from '../theme';
import type { Index, Lang } from '../types';
import { Button, Chip, Field, styles as ui } from '../ui';
import { experienceFrom, needsJobs, skippedRecently } from './jobs';
import { A } from './texts';

const SKIP_KEY = 'askJobsSkippedAt';

type State = 'wait' | 'ask' | 'saved' | 'none' | 'hidden';

export function AskJobs(props: {
  c: Colors;
  lang: Lang;
  index?: Index | null;
  track(step: SheetStep): void;
  /** Вопрос на экране: кнопка «Хорошо» под ним становится второстепенной. */
  onAsking?(asking: boolean): void;
}) {
  const { c, lang, index } = props;
  const t = A[lang];
  const p = P[lang];
  const [state, setState] = useState<State>('wait');
  const [profile, setProfile] = useState<Profile | null>(null);
  const [place, setPlace] = useState('');
  const [role, setRole] = useState('');
  const [other, setOther] = useState(false);
  const [term, setTerm] = useState<JobTerm | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const asking = useRef(props.onAsking);
  asking.current = props.onAsking;
  const track = useRef(props.track);
  track.current = props.track;

  useEffect(() => {
    let alive = true;
    (async () => {
      const skipped = await read<number>(SKIP_KEY, 0);
      if (skippedRecently(skipped, Date.now())) return setState('hidden');
      const view = await getProfile().catch(() => null);
      if (!alive) return;
      if (!view?.profile || !needsJobs(view.profile)) return setState('hidden');
      setProfile(view.profile);
      setRole(view.profile.roles[0] ?? '');
      setState('ask');
      track.current('jobs_ask');
    })();
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => asking.current?.(state === 'ask'), [state]);

  if (state === 'wait' || state === 'hidden' || !profile) return null;

  const roleName = (title: string) => (lang === 'kk' ? index?.roles?.find((r) => r.title === title)?.title_kk ?? title : title);

  // Дом не отправляем: без поля сервер оставляет прежнюю точку и район как есть (server/src/me.ts)
  const store = async (patch: Partial<Profile>) => {
    const { home: _home, home_district: _district, looking_at: _looking, ...rest } = profile;
    return saveProfile({ ...rest, ...patch } as Profile, lang);
  };

  const save = async () => {
    if (!place.trim() || !role.trim() || !term) return setError(p.jobIncomplete);
    setBusy(true);
    setError('');
    try {
      await store({
        jobs: [{ place: place.trim(), role: role.trim(), term }],
        experience: experienceFrom(profile.experience, term),
      });
      haptic('medium');
      track.current('jobs_saved');
      setState('saved');
    } catch (err) {
      setError(err instanceof ApiError && err.status >= 400 && err.status < 500 ? err.message : p.saveError);
    } finally {
      setBusy(false);
    }
  };

  const noExperience = async () => {
    setBusy(true);
    setError('');
    try {
      await store({ experience: 'none' });
      track.current('jobs_none');
      setState('none');
    } catch {
      setError(p.saveError);
    } finally {
      setBusy(false);
    }
  };

  const skip = () => {
    track.current('jobs_skip');
    void write(SKIP_KEY, Date.now());
    setState('hidden');
  };

  if (state === 'saved' || state === 'none') {
    return (
      <View style={[s.card, { backgroundColor: c.pill }]} accessibilityLiveRegion="polite">
        <Text style={[s.title, { color: c.ink }]}>{state === 'saved' ? t.jobsSaved : t.jobsNoneSaved}</Text>
        <Text style={[s.text, { color: c.ink }]}>{t.jobsMore}</Text>
      </View>
    );
  }

  const ready = !!place.trim() && !!role.trim() && !!term;
  return (
    <View style={[s.card, { backgroundColor: c.pill }]}>
      <Text style={[s.title, { color: c.ink }]}>{t.jobsAsk}</Text>
      <Text style={[s.text, { color: c.ink }]}>{t.jobsWhy}</Text>
      <Field c={c} label={p.jobPlace} placeholder={p.jobPlaceHint} value={place} onChangeText={setPlace} maxLength={60} />
      <Text style={[s.label, { color: c.quiet }]}>{p.jobRole}</Text>
      <View style={ui.row}>
        {profile.roles.map((r) => (
          <Chip key={r} c={c} active={!other && role === r} label={roleName(r)} onPress={() => (setRole(r), setOther(false))} />
        ))}
        <Chip c={c} active={other} label={p.jobRoleOther} onPress={() => (setRole(other ? role : ''), setOther(true))} />
      </View>
      {other ? <Field c={c} placeholder={p.jobRoleOther} value={role} onChangeText={setRole} maxLength={60} /> : null}
      <Text style={[s.label, { color: c.quiet }]}>{p.jobTerm}</Text>
      <View style={ui.row}>
        {JOB_TERMS.map((o) => (
          <Chip key={o.value} c={c} active={term === o.value} label={o[lang]} onPress={() => setTerm(o.value)} />
        ))}
      </View>
      {error ? <Text style={[s.text, { color: c.skip }]}>{error}</Text> : null}
      <Button c={c} label={t.jobsSave} busy={busy} blocked={!ready} onPress={save} />
      <View style={[ui.row, s.center]}>
        {profile.experience ? null : <Button c={c} small ghost label={t.jobsNone} disabled={busy} onPress={noExperience} />}
        <Button c={c} small ghost label={t.jobsSkip} disabled={busy} onPress={skip} />
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  card: { alignSelf: 'stretch', borderRadius: 18, padding: 14, gap: 10 },
  title: { fontSize: 17, fontWeight: '700' },
  text: { fontSize: 14, lineHeight: 20 },
  label: { fontSize: 13 },
  center: { justifyContent: 'center' },
});
