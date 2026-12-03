// Поиск с опечатками, по тем же правилам, что на сайте (vacante/site/static/typos.js): сравниваем «на слух»
// (о и а, ё и е, щ, зч и ш, казахские буквы как русские, без ь и ъ, двойные буквы как одна), с тем же первым
// звуком и с началом слов. Короткому слову (до 5 звуков) правок не допускаем, в 6–8 звуков одну, длиннее две.

const KK: Record<string, string> = { ә: 'а', ғ: 'г', қ: 'к', ң: 'н', ө: 'а', ұ: 'у', ү: 'у', һ: 'х', і: 'и' };
const WORDS = /[a-zа-яёәғқңөұүһі]+/g;

export const sound = (w: string) =>
  w
    .toLowerCase()
    .replace(/[әғқңөұүһі]/g, (ch) => KK[ch] ?? ch)
    .replace(/ё/g, 'е')
    .replace(/о/g, 'а')
    .replace(/э/g, 'е')
    .replace(/[зсж]ч|щ/g, 'ш')
    .replace(/[ъь]/g, '')
    .replace(/(.)\1+/g, '$1');

/** Сколько правок (вставка, удаление, замена, перестановка соседних букв) между a и b; больше max не считаем */
export function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let before: number[] | null = null;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let low = i;
    for (let j = 1; j <= b.length; j++) {
      let v = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (before && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, before[j - 2]! + 1);
      row.push(v);
      if (v < low) low = v;
    }
    if (low > max) return max + 1;
    before = prev;
    prev = row;
  }
  return prev[b.length]!;
}

/** Похоже ли слово на начало одного из слов текста: «афицант» → «Официант», «павар» → «Повар-универсал» */
export function near(word: string, text: string): boolean {
  const k = sound(word);
  if (k.length < 4) return false;
  const max = k.length <= 5 ? 0 : k.length <= 8 ? 1 : 2;
  return (text.toLowerCase().match(WORDS) ?? []).some((x) => {
    const s = sound(x);
    if (s[0] !== k[0]) return false;
    for (let n = k.length - 1; n <= Math.min(s.length, k.length + 1); n++) if (distance(k, s.slice(0, n), max) <= max) return true;
    return false;
  });
}
