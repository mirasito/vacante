// Окно «Как откликнуться?»: готовый текст, ссылка на профиль и способы отклика по виду вакансии.
// Отправляет всегда сам человек, со своего WhatsApp или Telegram. Номер из поста сервер отдаёт
// только в момент отклика и не хранит, поэтому сначала его ищем, а открываем WhatsApp вторым нажатием:
// Telegram открывает ссылки только в ответ на нажатие.
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import * as i18n from '../i18n';
import { Login } from '../Login';
import { copyText, haptic, openUrl, openWhatsapp } from '../platform';
import { phoneLabel } from '../profile/texts';
import {
  API_URL,
  ApiError,
  lookupContact,
  sendSheetStep,
  startApplication,
  type Application,
  type Message,
  type Method,
  type PostContact,
  type SheetKind,
  type SheetStep,
  type VacancyCopy,
} from '../server';
import type { Colors } from '../theme';
import type { Index, Lang, Vacancy } from '../types';
import { Button, Check, styles as ui } from '../ui';
import { AskJobs } from './AskJobs';
import { offerOnReturn } from './gate';
import { copyOf, methodsFor, needsContact, sourceOf, swapTitle } from './model';
import { A } from './texts';

/** Длиннее текст отклика не пишется; столько же принимает /go/ (server/src/go.ts, параметр m). */
const MESSAGE_MAX = 1000;

type Step = 'choose' | 'contact' | 'confirm' | 'done';

/**
 * Готовый текст вместо отклика: «Написать ещё раз» или «Опаздываю» из напоминания.
 * Отклик уже есть, поэтому после того, как человек открыл чат, окно просто закрывается.
 */
export interface Preset {
  kicker: string;
  text: string;
  /** Добавить строку со ссылкой на профиль. */
  link: boolean;
  /** Только способы, которыми уходит текст (WhatsApp, Telegram): ссылку на профиль голосом не передать. */
  textOnly?: boolean;
}

export function ApplySheet(props: {
  c: Colors;
  lang: Lang;
  vacancy: VacancyCopy;
  /** Есть профиль: отклик живёт на сервере, у него своя ссылка и готовый текст. */
  server: boolean;
  /** Имя из Telegram для короткого текста без профиля. */
  name: string;
  onStarted(app: Application): void;
  /** «Да, отправлено». app — отклик на сервере, null — отклик только на телефоне. */
  /** link — текст ушёл со ссылкой на профиль. */
  onSent(method: Method, app: Application | null, link: boolean): Promise<void>;
  onClose(): void;
  /**
   * Отклик ушёл без профиля: «Сделать профиль за минуту» на последнем экране. Потом приложение откроет
   * окно со ссылкой на профиль для этой же вакансии. Нет — профиль сделать нельзя или он уже есть.
   */
  onMakeProfile?(): void;
  onOpenTracker(): void;
  preset?: Preset;
  /** С готовым текстом: человек открыл чат с работодателем. */
  onDone?(): void;
  /**
   * Человек открыл WhatsApp, звонок, Telegram или пост (попытка отклика, null — сказал «Ещё нет»).
   * Приложение её запоминает: бот через час спросит «Удалось связаться?», а при следующем запуске спросит само.
   */
  onTried?(method: Method | null, app: Application | null): void;
  /** Второй шанс: в прошлый раз человек открыл этот способ и не ответил, ушло ли сообщение. Окно сразу с вопросом. */
  resume?: Method;
  /** Метка источника для обезличенного счётчика шагов окна. */
  source?: string;
  /**
   * Сайт без входа через Telegram: номер из поста сервер отдаёт только по ссылке /go/ (как кнопки сайта),
   * а после отклика окно предлагает войти через Telegram, чтобы следить за ответом. onSignedIn — вход прошёл.
   */
  anonymous?: boolean;
  onSignedIn?(): void;
  /** Казахские названия профессий для вопроса «Где вы работали раньше?». */
  index?: Index | null;
  /** Вакансия с hh.kz: похожие с номером прямо в объявлении для тех, у кого нет аккаунта hh (model.directAlternatives). */
  alternatives?: Vacancy[];
  onAlternative?(v: Vacancy): void;
  /**
   * «Отправить этот же текст ещё в похожие» на последнем экране (model.moreLike): вакансии с WhatsApp в посте.
   * onMore — человек открыл WhatsApp по одной из них (sent false) или сказал «Да, отправил» (sent true).
   * app — её отклик на сервере (с профилем), null — отклик на телефоне.
   */
  more?: Vacancy[];
  onMore?(v: Vacancy, app: Application | null, sent: boolean): void;
}) {
  const { c, lang, vacancy, server, preset, resume } = props;
  const t = A[lang];
  const title = (lang === 'kk' && vacancy.title_kk) || vacancy.title;
  const short = preset?.text ?? t.shortText(title, props.name);
  const [app, setApp] = useState<Application | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [loading, setLoading] = useState(server);
  const [text, setText] = useState(server ? '' : short);
  const [withLink, setWithLink] = useState(preset?.link ?? true);
  const [step, setStep] = useState<Step>(resume ? 'confirm' : 'choose');
  const [method, setMethod] = useState<Method | null>(resume ?? null);
  const [contact, setContact] = useState<PostContact | null>(null);
  const [searching, setSearching] = useState(false);
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const [askingJobs, setAskingJobs] = useState(false);
  // «Ещё в похожие»: с профилем у каждой вакансии свой отклик и своя ссылка на профиль, их заводим по нажатию
  // «Отправить ещё», чтобы потом WhatsApp открылся сразу (Telegram открывает ссылки только в ответ на нажатие)
  const [moreOpen, setMoreOpen] = useState(false);
  const [moreApps, setMoreApps] = useState<Record<string, { app: Application; message: Message | null } | null>>({});
  const [moreOpened, setMoreOpened] = useState<string[]>([]);
  const [moreDone, setMoreDone] = useState(false);
  const started = useRef(props.onStarted);

  // Шаги окна обезличенным числом: где окно бросают. Готовые тексты из напоминаний не считаем
  const olx = /^https:\/\/(www\.)?olx\.kz\//.test(vacancy.source_url ?? '');
  const vkind: SheetKind = olx ? 'olx' : sourceOf(vacancy.source_url);
  const track = (at: SheetStep, m?: Method | null) => {
    if (!preset) void sendSheetStep(at, vkind, server ? 'profile' : 'plain', m, props.source);
  };
  const stepNow = useRef(step);
  stepNow.current = step;
  const trackRef = useRef(track);
  trackRef.current = track;
  useEffect(() => {
    trackRef.current(resume ? 'resume' : 'open', resume);
    // Закрыли окно любым способом (крестик, «Позже», «Готово», кнопка «Назад» телефона): на каком шаге
    return () => trackRef.current(`close_${stepNow.current}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // С профилем: отклик со стадией «Нравится», его ссылка и готовый текст с сервера
  useEffect(() => {
    if (!server) return;
    let alive = true;
    startApplication(vacancy, lang).then(
      (r) => {
        if (!alive) return;
        setApp(r.application);
        setMessage(r.message);
        setText(preset?.text ?? r.message?.text ?? short);
        setLoading(false);
        started.current(r.application);
      },
      () => {
        if (!alive) return;
        setText(short);
        setLoading(false);
      },
    );
    return () => {
      alive = false;
    };
    // Отклик заводим один раз на открытие окна
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const full = () => (message && withLink ? `${text.trim()}\n${message.link_text}` : text.trim());
  const postUrl = vacancy.source_url ?? vacancy.url ?? '';
  const methods = methodsFor(vacancy).filter((m) => !preset?.textOnly || m === 'whatsapp' || m === 'telegram');
  const other = sourceOf(vacancy.source_url) === 'other';
  // hh.kz: текст работодателю из окна туда не уходит, поле не показываем, честно пишем про аккаунт hh
  const hhOnly = !preset && methods.length === 1 && methods[0] === 'hh';
  const alternatives = hhOnly ? (props.alternatives ?? []) : [];

  const opened = (m: Method) => {
    if (preset) {
      props.onDone?.();
      props.onClose();
      return;
    }
    // Попытка отклика: человек ушёл в WhatsApp или звонить и может не вернуться сказать «Да»
    track('opened', m);
    props.onTried?.(m, app);
    setMethod(m);
    setStep('confirm');
  };

  const choose = (m: Method) => {
    haptic();
    setNotice('');
    track('choose', m);
    // Сайт без входа: сразу к работодателю через сервер — WhatsApp с готовым текстом, звонок или Telegram.
    // Номер из поста приложение так и не видит; не нашёлся — сервер откроет сам пост
    if (needsContact(m) && props.anonymous && sourceOf(vacancy.source_url) === 'channel') {
      const kind = m === 'whatsapp' ? 'wa' : m === 'call' ? 'call' : 'tg';
      const query = new URLSearchParams({ s: 'app', t: title.slice(0, 80) });
      // Свой текст человека: в WhatsApp сервер подставит его вместо готового приветствия,
      // для Telegram кладём в буфер, как toTelegram
      const own = full();
      if (kind === 'wa' && own) query.set('m', own.slice(0, MESSAGE_MAX));
      if (kind === 'tg' && own) setNotice(copyText(own) ? t.copied : '');
      openUrl(`${API_URL}/go/${encodeURIComponent(vacancy.id)}/${kind}?${query}`);
      opened(m);
      return;
    }
    if (needsContact(m)) {
      setMethod(m);
      setStep('contact');
      if (contact || searching) return;
      setSearching(true);
      lookupContact(vacancy.id, vacancy.source_url ?? '').then(
        (found) => {
          setContact(found);
          setSearching(false);
          const none = !found.whatsapp && !found.phone && !found.telegram;
          track(none ? 'nocontact' : 'found', m);
          if (none) setNotice(t.noContact);
        },
        (err) => {
          setSearching(false);
          track('nocontact', m);
          setNotice(err instanceof ApiError && err.status === 429 ? t.limit : t.failed);
        },
      );
      return;
    }
    // hh.kz: ссылку на профиль кладём в буфер, чтобы вставить в сопроводительное письмо
    if (m === 'hh' && message && withLink && app?.link && copyText(app.link.url)) setNotice(t.linkCopied);
    openUrl(postUrl);
    opened(m);
  };

  const toWhatsapp = () => {
    if (!contact?.whatsapp) return;
    haptic();
    openWhatsapp(full(), contact.whatsapp);
    opened('whatsapp');
  };

  const toPhone = () => {
    if (!contact?.phone) return;
    haptic();
    openUrl(`tel:${contact.phone}`);
    opened('call');
  };

  const toTelegram = () => {
    if (!contact?.telegram) return;
    haptic();
    setNotice(copyText(full()) ? t.copied : '');
    openUrl(`https://t.me/${contact.telegram}`);
    opened('telegram');
  };

  // Найденные контакты: первым тот способ, который человек выбрал. Номер без пометки WhatsApp в посте
  // идёт под «Позвонить» первым (model.methodsFor), и звонок тогда тоже первый
  const reach: { m: Method; label: string; go(): void }[] = contact
    ? [
        contact.whatsapp ? { m: 'whatsapp' as const, label: t.openWhatsapp, go: toWhatsapp } : null,
        contact.phone && !preset?.textOnly ? { m: 'call' as const, label: t.callNow, go: toPhone } : null,
        contact.telegram ? { m: 'telegram' as const, label: t.openChat(contact.telegram), go: toTelegram } : null,
      ]
        .filter((r) => r !== null)
        .sort((a, b) => Number(b.m === method) - Number(a.m === method))
    : [];

  const confirmSent = async () => {
    if (!method) return;
    setSaving(true);
    setNotice('');
    track('yes', method);
    try {
      // Второй шанс: ушла ли ссылка на профиль, мы не знаем, поэтому не отмечаем
      await props.onSent(method, app, !resume && withLink && !!message);
      setStep('done');
    } catch {
      setNotice(t.saveError);
    } finally {
      setSaving(false);
    }
  };

  const back = () => {
    setNotice('');
    track('no', method);
    // «Ещё нет» на вопросе при запуске: попытку снимаем, чтобы не спрашивать снова
    if (resume) props.onTried?.(null, app);
    setStep(contact && method && needsContact(method) ? 'contact' : 'choose');
  };

  const more = !preset ? (props.more ?? []) : [];
  useEffect(() => {
    if (step === 'done' && more.length) track('more_show');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step === 'done' && more.length > 0]);

  const showMore = () => {
    haptic();
    track('more_tap');
    setMoreOpen(true);
    if (!server) return;
    for (const v of more) {
      startApplication(copyOf(v, vacancy.city), lang).then(
        (r) => setMoreApps((m) => ({ ...m, [v.id]: { app: r.application, message: r.message } })),
        () => setMoreApps((m) => ({ ...m, [v.id]: null })),
      );
    }
  };

  // Тот же текст, что ушёл первым, с названием этой вакансии и её ссылкой на профиль. WhatsApp открывает сервер:
  // номер из поста приложение не видит (как кнопки сайта), метка appmore считает такие отправки отдельно
  const sendMore = (v: Vacancy) => {
    haptic();
    const own = moreApps[v.id];
    const to = (lang === 'kk' && v.title_kk) || v.title;
    const body = swapTitle(text.trim(), title, to);
    const m = own?.message && withLink && message ? `${body}\n${own.message.link_text}` : body;
    const query = new URLSearchParams({ s: 'appmore', t: v.title.slice(0, 80), m: m.slice(0, MESSAGE_MAX) });
    openUrl(`${API_URL}/go/${encodeURIComponent(v.id)}/wa?${query}`);
    track('more_open', 'whatsapp');
    setMoreOpened((x) => (x.includes(v.id) ? x : [...x, v.id]));
    props.onMore?.(v, own?.app ?? null, false);
  };

  const moreSent = () => {
    haptic();
    track('more_yes', 'whatsapp');
    for (const v of more) if (moreOpened.includes(v.id)) props.onMore?.(v, moreApps[v.id]?.app ?? null, true);
    setMoreDone(true);
  };
  // С профилем строка готова, когда отклик заведён (или не завёлся: тогда текст уходит без ссылки)
  const moreReady = (v: Vacancy) => !server || v.id in moreApps;

  // Вернулся из WhatsApp или звонка без профиля: вход или профиль предлагаем прямо на вопросе «Удалось отправить?»
  const onReturn =
    step === 'confirm'
      ? offerOnReturn({
          hasApp: !!app,
          repeat: !!preset || !!resume,
          anonymous: !!props.anonymous,
          canLogin: !!props.onSignedIn,
          canProfile: !!props.onMakeProfile,
        })
      : null;
  // Предложение профиля после отклика или на вопросе: сколько раз показали (нажатие считает кнопка)
  const offer = (step === 'done' && !app && !!props.onMakeProfile) || onReturn === 'profile';
  useEffect(() => {
    if (offer) track('offer');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offer]);
  const makeProfile = () => {
    track('offer_tap');
    props.onMakeProfile?.();
  };
  // Карточка на вопросе «Удалось отправить?»: сначала отмечаем отправку, потом профиль или вход. Иначе после
  // анкеты отклик остался бы «Нравится» без попытки и без вопроса о ней (ревью #254)
  const sentThen = async (next: () => void) => {
    if (!method) return;
    setSaving(true);
    setNotice('');
    track('yes', method);
    try {
      await props.onSent(method, app, false);
    } catch {
      setNotice(t.saveError);
      setSaving(false);
      return;
    }
    setSaving(false);
    next();
  };

  return (
    <View style={s.backdrop}>
      <SafeAreaView style={[s.sheet, { backgroundColor: c.card }]} edges={['bottom']}>
        <Pressable
          onPress={props.onClose}
          style={s.close}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel={i18n.t(lang, 'close')}
        >
          <Text style={[s.closeText, { color: c.quiet }]}>✕</Text>
        </Pressable>
        <ScrollView style={s.scroll} contentContainerStyle={s.body} keyboardShouldPersistTaps="handled">
          <Text style={[s.kicker, { color: c.quiet }]}>{preset?.kicker ?? (resume ? t.resumeKicker : t.sheetTitle)}</Text>
          <Text style={[s.title, { color: c.ink }]}>{title}</Text>
          {vacancy.employer ? <Text style={[s.employer, { color: c.quiet }]}>{vacancy.employer}</Text> : null}

          {step === 'choose' ? (
            <>
              {hhOnly ? (
                <View style={[s.card, { backgroundColor: c.pill }]}>
                  <Text style={[s.cardTitle, { color: c.ink }]}>{t.hhTitle}</Text>
                  <Text style={[s.small, { color: c.ink }]}>{t.hhText}</Text>
                </View>
              ) : (
                <>
                  <Text style={[s.label, { color: c.ink }]}>{t.message}</Text>
                  {loading ? (
                    <View style={[s.input, s.loading, { borderColor: c.line }]}>
                      <ActivityIndicator color={c.accent} />
                      <Text style={{ color: c.quiet }}>{t.preparing}</Text>
                    </View>
                  ) : (
                    <TextInput
                      value={text}
                      onChangeText={setText}
                      multiline
                      maxLength={MESSAGE_MAX}
                      style={[s.input, { color: c.ink, borderColor: c.line, backgroundColor: c.bg }]}
                      accessibilityLabel={t.message}
                    />
                  )}
                  <Text style={[s.hint, { color: c.quiet }]}>{t.messageHint}</Text>
                </>
              )}
              {message && app?.link ? (
                <Check
                  c={c}
                  checked={withLink}
                  label={hhOnly ? t.hhLink : t.withLink}
                  hint={`${t.withLinkHint}\n${app.link.url}`}
                  onPress={() => setWithLink((v) => !v)}
                />
              ) : null}
              <View style={s.buttons}>
                {methods.map((m, i) => (
                  <Button
                    key={m}
                    c={c}
                    ghost={i > 0}
                    label={m === 'post' && other ? t.site : t.methods[m]}
                    disabled={loading || (needsContact(m) && !vacancy.source_url)}
                    onPress={() => choose(m)}
                  />
                ))}
                <Button c={c} ghost small label={t.later} onPress={props.onClose} />
              </View>
              {alternatives.length && props.onAlternative ? (
                <View style={s.alts}>
                  <Text style={[s.small, { color: c.ink }]}>{t.hhSimilar}</Text>
                  {alternatives.map((v) => {
                    const pay = i18n.pay(v, lang);
                    return (
                      <Pressable
                        key={v.id}
                        onPress={() => props.onAlternative?.(v)}
                        accessibilityRole="button"
                        style={[s.alt, { borderColor: c.line, backgroundColor: c.bg }]}
                      >
                        <Text style={[s.altTitle, { color: c.ink }]} numberOfLines={1}>
                          {i18n.title(v, lang)}
                        </Text>
                        <Text style={[s.hint, { color: c.quiet }]} numberOfLines={1}>
                          {[v.employer, pay].filter(Boolean).join(' · ')}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              ) : null}
            </>
          ) : step === 'contact' ? (
            <>
              {searching ? (
                <View style={s.searching}>
                  <ActivityIndicator color={c.accent} />
                  <Text style={{ color: c.quiet }}>{t.searching}</Text>
                </View>
              ) : contact && (contact.whatsapp || contact.phone || contact.telegram) ? (
                <>
                  <Text style={[s.label, { color: c.ink }]}>{t.foundTitle}</Text>
                  {contact.phone ? (
                    <Text selectable style={[s.phone, { color: c.ink }]}>
                      {phoneLabel(contact.phone)}
                    </Text>
                  ) : null}
                  {contact.telegram ? (
                    <Text selectable style={[s.handle, { color: c.ink }]}>
                      @{contact.telegram}
                    </Text>
                  ) : null}
                  <View style={s.buttons}>
                    {reach.map((r, i) => (
                      <Button key={r.m} c={c} ghost={i > 0} label={r.label} onPress={r.go} />
                    ))}
                    {contact.phone ? (
                      <Button
                        c={c}
                        ghost
                        small
                        label={t.copyNumber}
                        onPress={() => setNotice(copyText(contact.phone!) ? t.numberCopied : '')}
                      />
                    ) : null}
                  </View>
                  <Text style={[s.hint, { color: c.quiet }]}>{t.foundNote}</Text>
                </>
              ) : (
                <View style={s.buttons}>
                  <Button c={c} label={t.methods.post} onPress={() => choose('post')} />
                </View>
              )}
              <View style={ui.row}>
                <Button c={c} ghost small label={t.back} onPress={() => (setNotice(''), setStep('choose'))} />
              </View>
            </>
          ) : step === 'confirm' && method ? (
            <>
              {resume ? <Text style={[s.small, { color: c.ink }]}>{t.resumeNote[resume]}</Text> : null}
              <Text style={[s.question, { color: c.ink }]}>{t.confirm[method]}</Text>
              <Text style={[s.small, { color: c.quiet }]}>{t.confirmText}</Text>
              {method === 'call' && contact?.phone ? (
                <Text selectable style={[s.phone, { color: c.ink }]}>
                  {phoneLabel(contact.phone)}
                </Text>
              ) : null}
              <View style={s.buttons}>
                <Button c={c} label={t.yes} busy={saving} disabled={loading} onPress={confirmSent} />
                {/* «Ещё нет» на вопросе при запуске снимает попытку на сервере: ждём, пока отклик загрузится */}
                <Button c={c} ghost label={t.no} disabled={loading && !!resume} onPress={back} />
              </View>
              {onReturn === 'login' && props.onSignedIn ? (
                <View style={[s.card, s.wide, { backgroundColor: c.pill }]}>
                  <Text style={[s.cardTitle, { color: c.ink }]}>{t.sentFollowTitle}</Text>
                  <Login c={c} lang={lang} intro={t.followText} onDone={() => void sentThen(props.onSignedIn!)} />
                </View>
              ) : onReturn === 'profile' ? (
                <View style={[s.card, s.wide, { backgroundColor: c.pill }]}>
                  <Text style={[s.cardTitle, { color: c.ink }]}>{t.afterTitle}</Text>
                  <Text style={[s.small, { color: c.ink }]}>{t.afterText}</Text>
                  <Button
                    c={c}
                    ghost
                    label={t.sentMakeProfile}
                    busy={saving}
                    disabled={loading}
                    onPress={() => void sentThen(makeProfile)}
                  />
                </View>
              ) : null}
            </>
          ) : (
            <View style={s.done}>
              <Text style={ui.big}>✅</Text>
              <Text style={[s.question, { color: c.ink, textAlign: 'center' }]}>{t.doneTitle}</Text>
              <Text style={[s.small, { color: c.quiet, textAlign: 'center' }]}>
                {!app ? t.doneLocal : withLink && message ? t.doneLink : t.doneNoLink}
              </Text>
              {/* Отклик ушёл без профиля: теперь, когда главное сделано, профиль за минуту и ссылка на него */}
              {/* Сайт без входа: следить за ответом можно в Telegram, вход в одно нажатие у бота */}
              {!app && props.anonymous && props.onSignedIn ? (
                <View style={[s.card, s.wide, { backgroundColor: c.pill }]}>
                  <Text style={[s.cardTitle, { color: c.ink }]}>{t.followTitle}</Text>
                  <Login c={c} lang={lang} intro={t.followText} onDone={props.onSignedIn} />
                </View>
              ) : null}
              {/* Ещё в похожие одним нажатием: тот же текст, WhatsApp работодателя (пункт 3 от 21.12) */}
              {more.length ? (
                <View style={[s.card, s.wide, { backgroundColor: c.pill }]}>
                  <Text style={[s.cardTitle, { color: c.ink }]}>{t.moreTitle(more.length)}</Text>
                  {!moreOpen ? (
                    <>
                      <Text style={[s.small, { color: c.ink }]}>
                        {more.map((v) => i18n.title(v, lang)).join(', ')}
                      </Text>
                      <Button c={c} label={t.moreButton} onPress={showMore} />
                    </>
                  ) : moreDone ? (
                    <Text style={[s.small, { color: c.ink }]}>{t.moreThanks}</Text>
                  ) : (
                    <>
                      <Text style={[s.small, { color: c.ink }]}>{t.moreText}</Text>
                      {more.map((v) => {
                        const pay = i18n.pay(v, lang);
                        const opened = moreOpened.includes(v.id);
                        const ready = moreReady(v);
                        return (
                          <Pressable
                            key={v.id}
                            onPress={() => sendMore(v)}
                            disabled={!ready}
                            accessibilityRole="button"
                            accessibilityState={{ disabled: !ready }}
                            style={[s.alt, { borderColor: c.line, backgroundColor: c.bg }]}
                          >
                            <Text style={[s.altTitle, { color: c.ink }]} numberOfLines={1}>
                              {opened ? '✓ ' : '💬 '}
                              {i18n.title(v, lang)}
                            </Text>
                            <Text style={[s.hint, { color: c.quiet }]} numberOfLines={1}>
                              {ready ? [v.employer, pay].filter(Boolean).join(' · ') || t.openWhatsapp : t.preparing}
                            </Text>
                          </Pressable>
                        );
                      })}
                      {moreOpened.length ? <Button c={c} ghost label={t.moreSent} onPress={moreSent} /> : null}
                    </>
                  )}
                </View>
              ) : null}
              {/* Отклик с профилем ушёл: теперь спрашиваем, где человек работал (на 02.12 указали 0 из 199) */}
              {app && !preset ? <AskJobs c={c} lang={lang} index={props.index} track={track} onAsking={setAskingJobs} /> : null}
              {offer ? (
                <View style={[s.card, s.wide, { backgroundColor: c.pill }]}>
                  <Text style={[s.cardTitle, { color: c.ink }]}>{t.afterTitle}</Text>
                  <Text style={[s.small, { color: c.ink }]}>{t.afterText}</Text>
                  <Button c={c} label={t.makeProfile} onPress={makeProfile} />
                </View>
              ) : null}
              <View style={[s.buttons, s.wide]}>
                <Button c={c} ghost={offer || askingJobs} label={t.ok} onPress={props.onClose} />
                <Button c={c} ghost label={t.openTracker} onPress={props.onOpenTracker} />
              </View>
            </View>
          )}

          {notice ? <Text style={[s.notice, { color: c.ink, backgroundColor: c.pill }]}>{notice}</Text> : null}
        </ScrollView>
      </SafeAreaView>
    </View>
  );
}

const s = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  // Окно по высоте содержимого, длинное прокручивается
  sheet: {
    maxHeight: '92%',
    width: '100%',
    maxWidth: 520,
    alignSelf: 'center',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    overflow: 'hidden',
  },
  scroll: { flexGrow: 0 },
  close: { position: 'absolute', top: 14, right: 18, zIndex: 2 },
  closeText: { fontSize: 22 },
  body: { padding: 20, paddingTop: 18, gap: 10 },
  kicker: { fontSize: 13, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.4 },
  title: { fontSize: 22, fontWeight: '800', paddingRight: 28 },
  employer: { fontSize: 15, marginTop: -6 },
  card: { borderRadius: 16, padding: 14, gap: 8 },
  cardTitle: { fontSize: 16, fontWeight: '700' },
  label: { fontSize: 15, fontWeight: '700', marginTop: 6 },
  input: { borderWidth: 1, borderRadius: 14, padding: 12, fontSize: 16, lineHeight: 22, minHeight: 130, textAlignVertical: 'top' },
  loading: { alignItems: 'center', justifyContent: 'center', gap: 8 },
  hint: { fontSize: 13, lineHeight: 18 },
  small: { fontSize: 14, lineHeight: 20 },
  buttons: { gap: 8, marginTop: 6 },
  searching: { alignItems: 'center', gap: 10, paddingVertical: 24 },
  phone: { fontSize: 26, fontWeight: '800', letterSpacing: 0.3 },
  handle: { fontSize: 20, fontWeight: '700' },
  question: { fontSize: 20, fontWeight: '800', marginTop: 8 },
  done: { alignItems: 'center', gap: 10, paddingVertical: 12 },
  wide: { alignSelf: 'stretch' },
  notice: { borderRadius: 12, padding: 12, fontSize: 14, lineHeight: 20, overflow: 'hidden' },
  alts: { gap: 8, marginTop: 10 },
  alt: { borderWidth: 1, borderRadius: 14, paddingVertical: 10, paddingHorizontal: 12, gap: 2, minHeight: 44 },
  altTitle: { fontSize: 16, fontWeight: '700' },
});
