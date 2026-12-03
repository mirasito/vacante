// Реквизиты Kaspi с комментарием к переводу и кнопкой «Я оплатил»: кабинет и форма размещения.
// Компании (ТОО, ИП) платят с расчётного счёта и на личный Kaspi перевести не могут: им «🧾 Нужен счёт» —
// реквизиты одной строкой, модератор выставит счёт (bot/src/payments.js requestInvoice).
import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { copyText, openUrl } from '../platform';
import type { Colors } from '../theme';
import type { Lang } from '../types';
import { Button } from '../ui';
import { kaspiNumber } from './kaspi';

const T = {
  ru: {
    invoice: '🧾 Нужен счёт на ТОО или ИП',
    invoiceLead: 'Выставим счёт, оплатите его с расчётного счёта. Напишите БИН компании или ИИН ИП, название и куда прислать счёт.',
    invoiceHint: 'БИН 123456789012, ТОО «Арман», buh@arman.kz',
    invoiceSend: 'Запросить счёт',
    invoiceNeed: 'Нужен БИН или ИИН: 12 цифр',
    offerLead: 'Оплачивая, вы принимаете условия ',
    offer: 'публичной оферты',
  },
  kk: {
    invoice: '🧾 ЖШС немесе ЖК үшін шот керек',
    invoiceLead: 'Шот жібереміз, оны есеп шотынан төлейсіз. Компанияның БСН немесе ЖК ЖСН, атауын және шотты қайда жіберу керегін жазыңыз.',
    invoiceHint: 'БСН 123456789012, «Арман» ЖШС, buh@arman.kz',
    invoiceSend: 'Шот сұрау',
    invoiceNeed: 'БСН немесе ЖСН керек: 12 сан',
    offerLead: 'Төлей отырып, сіз ',
    offer: 'жария оферта шарттарын қабылдайсыз',
  },
};

/** Публичная оферта на сайте (vacante/site/templates/oferta.html): оплата — её акцепт */
export const offerUrl = (lang: Lang = 'ru') => `https://vacante.kz/${lang === 'kk' ? 'kk/' : ''}oferta/`;

/** В строке есть БИН или ИИН: 12 цифр подряд (пробелы и дефисы между цифрами не мешают), как проверяет бот. */
export const hasBin = (text: string) => /(^|\D)\d{12}(\D|$)/.test(text.replace(/(\d)[\s-](?=\d)/g, '$1'));

/** Реквизиты Kaspi с комментарием и кнопкой «Я оплатил»; с onInvoice ещё счёт на компанию. */
export function PayBox(props: {
  c: Colors;
  t: { copy: string; copied: string; payHow: string; paid: string };
  kaspi: string;
  comment: string;
  busy: boolean;
  onPaid(): void;
  lang?: Lang;
  /** Запросить счёт на компанию: реквизиты одной строкой. Без него кнопки счёта нет. */
  onInvoice?(text: string): void;
  invoiceBusy?: boolean;
}) {
  const { c, t } = props;
  const it = T[props.lang ?? 'ru'];
  const [copied, setCopied] = useState('');
  const [invoiceOpen, setInvoiceOpen] = useState(false);
  const [requisites, setRequisites] = useState('');
  const [tried, setTried] = useState(false);
  const copy = (text: string) => {
    if (copyText(text)) setCopied(text);
  };
  const okBin = hasBin(requisites);
  const askInvoice = () => {
    setTried(true);
    if (okBin) props.onInvoice?.(requisites.trim());
  };
  return (
    <View style={[styles.pay, { backgroundColor: c.soft, borderColor: c.line }]}>
      <Text style={[styles.small, { color: c.quiet }]}>Kaspi</Text>
      <Pressable onPress={() => copy(kaspiNumber(props.kaspi))} accessibilityRole="button" style={styles.copyRow}>
        <Text style={[styles.strong, { color: c.ink }]} selectable>
          {props.kaspi}
        </Text>
        <Text style={[styles.link, { color: c.brand }]}>{copied === kaspiNumber(props.kaspi) ? t.copied : t.copy}</Text>
      </Pressable>
      <Text style={[styles.small, { color: c.quiet }]}>{t.payHow}</Text>
      <Pressable onPress={() => copy(props.comment)} accessibilityRole="button" style={styles.copyRow}>
        <Text style={[styles.strong, { color: c.ink }]} selectable>
          {props.comment}
        </Text>
        <Text style={[styles.link, { color: c.brand }]}>{copied === props.comment ? t.copied : t.copy}</Text>
      </Pressable>
      <Button c={c} small label={t.paid} busy={props.busy} onPress={props.onPaid} />
      {props.onInvoice ? (
        invoiceOpen ? (
          <View style={[styles.invoice, { borderTopColor: c.line }]}>
            <Text style={[styles.strong, { color: c.ink }]}>{it.invoice}</Text>
            <Text style={[styles.small, { color: c.quiet }]}>{it.invoiceLead}</Text>
            <TextInput
              value={requisites}
              onChangeText={setRequisites}
              placeholder={it.invoiceHint}
              placeholderTextColor={c.quiet}
              multiline
              maxLength={300}
              accessibilityLabel={it.invoice}
              {...({ 'aria-invalid': (tried && !okBin) || undefined } as object)}
              style={[styles.input, { color: c.ink, borderColor: c.control, backgroundColor: c.card }]}
            />
            {tried && !okBin ? <Text style={[styles.small, { color: c.skip }]}>{it.invoiceNeed}</Text> : null}
            <Button c={c} small ghost label={it.invoiceSend} busy={props.invoiceBusy} blocked={!okBin} onPress={askInvoice} />
          </View>
        ) : (
          <Pressable onPress={() => setInvoiceOpen(true)} accessibilityRole="button" style={styles.center}>
            <Text style={[styles.link, { color: c.brand }]}>{it.invoice}</Text>
          </Pressable>
        )
      ) : null}
      <Text style={[styles.small, styles.offer, { color: c.quiet }]}>
        {it.offerLead}
        <Text
          accessibilityRole="link"
          onPress={() => openUrl(offerUrl(props.lang))}
          style={[styles.offerLink, { color: c.brand }]}
        >
          {it.offer}
        </Text>
        .
      </Text>
    </View>
  );
}


const styles = StyleSheet.create({
  pay: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 6 },
  copyRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  small: { fontSize: 13, lineHeight: 18 },
  strong: { fontSize: 15, fontWeight: '700', flexShrink: 1 },
  link: { fontSize: 14, fontWeight: '600' },
  center: { alignSelf: 'center', paddingVertical: 8, paddingHorizontal: 4 },
  invoice: { borderTopWidth: 1, marginTop: 6, paddingTop: 10, gap: 8 },
  offer: { marginTop: 4, textAlign: 'center' },
  offerLink: { textDecorationLine: 'underline' },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, lineHeight: 21, minHeight: 64, textAlignVertical: 'top' },
});
