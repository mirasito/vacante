/**
 * Что копирует «Скопировать» у реквизитов Kaspi (PayBox): только номер. В реквизитах ещё «(Kaspi Gold)» и имя
 * получателя, а в поле перевода по номеру в Kaspi вставляют один номер. Номера нет — копируем строку целиком.
 */
export const kaspiNumber = (details: string) => details.match(/\+?\d[\d\s()-]{8,}\d/)?.[0].replace(/[\s()-]/g, '') ?? details;
