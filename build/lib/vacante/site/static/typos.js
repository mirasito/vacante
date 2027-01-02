// Поиск с опечатками на страницах списков (templates/list.html).
// Слово, которого нет ни в одной вакансии страницы, заменяем похожим словом из самих вакансий:
// «афицант» → «официант», «грущик» → «грузчик», «касир» → «кассир». Набранное в английской раскладке
// сперва переводим в русскую: «jabwbfyn» → «официант».
// Похожесть: сравниваем «на слух» (о и а, ё и е, щ, зч и ш, казахские буквы как русские, без ь и ъ, двойные
// буквы как одна) и с тем же первым звуком. Короткому слову (до 5 звуков) правок не допускаем, только «на слух»
// («касир», «павар»): иначе «вахта» становится «восто…». Слову в 6–8 звуков одну правку, длиннее две.
// Похожие слова ищем только в должностях (data-search до « | »): в тексте объявлений слишком много
// посторонних слов («сделка», «существует»). Сравниваем с началом слов, чтобы исправлять и недопечатанное
// («афиц» → «офиц»). Из похожих берём ближайшее, а из одинаково близких самое частое. Слово, которое встречается меньше трёх раз, считаем на правку дальше:
// это часто опечатка в самом объявлении («офицант»), и она не должна перебить «официант».
(function () {
  const LAT = "qwertyuiop[]asdfghjkl;'zxcvbnm,.`";
  const CYR = 'йцукенгшщзхъфывапролджэячсмитьбюё';
  const WORDS = /[a-zа-яёәғқңөұүһі]+/g;
  const LATIN = /^[a-z[\];',.`]+$/;
  const CYRILLIC = /^[а-яёәғқңөұүһі]+$/;

  const layout = (w) => (LATIN.test(w) ? [...w].map((ch) => CYR[LAT.indexOf(ch)]).join('') : w);
  const KK = { 'ә': 'а', 'ғ': 'г', 'қ': 'к', 'ң': 'н', 'ө': 'а', 'ұ': 'у', 'ү': 'у', 'һ': 'х', 'і': 'и' };
  const sound = (w) => w.replace(/[әғқңөұүһі]/g, (ch) => KK[ch]).replace(/ё/g, 'е').replace(/о/g, 'а')
    .replace(/э/g, 'е').replace(/[зсж]ч|щ/g, 'ш').replace(/[ъь]/g, '').replace(/(.)\1+/g, '$1');
  const RARE = 3;

  // Сколько правок (вставка, удаление, замена, перестановка соседних букв) между a и b; больше max не считаем
  function distance(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    let before = null, prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const row = [i];
      let low = i;
      for (let j = 1; j <= b.length; j++) {
        let v = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (before && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, before[j - 2] + 1);
        row.push(v);
        if (v < low) low = v;
      }
      if (low > max) return max + 1;
      before = prev;
      prev = row;
    }
    return prev[b.length];
  }

  // Самое короткое начало слова, которое «на слух» не короче n букв
  function start(word, n) {
    for (let m = n; m <= word.length; m++) if (sound(word.slice(0, m)).length >= n) return word.slice(0, m);
    return word;
  }

  // texts: строки поиска карточек (data-search). Возвращает fix(слово) → исправленное слово или то же самое
  function typos(texts) {
    let vocab = null;  // первый звук → [[слово, звучание, сколько раз], …]
    const done = new Map();
    const has = (w) => texts.some((t) => t.includes(w));

    function nearest(w) {
      const k = sound(w);
      if (k.length < 4) return null;
      const max = k.length <= 5 ? 0 : k.length <= 8 ? 1 : 2;
      if (!vocab) {
        const n = new Map();
        for (const t of texts) {
          for (const x of t.split(' | ')[0].match(WORDS) || []) if (x.length >= 3) n.set(x, (n.get(x) || 0) + 1);
        }
        vocab = new Map();
        for (const [x, count] of n) {
          const s = sound(x);
          if (!vocab.has(s[0])) vocab.set(s[0], []);
          vocab.get(s[0]).push([x, s, count]);
        }
      }
      const found = new Map();  // замена → [сколько раз встречается, правок]
      for (const [x, s, count] of vocab.get(k[0]) || []) {
        if (s.length < k.length - 1) continue;
        let best = max + 1, at = 0;
        for (let n = k.length - 1; n <= Math.min(s.length, k.length + 1); n++) {
          const d = distance(k, s.slice(0, n), max);
          if (d < best) { best = d; at = n; }
        }
        if (best > max) continue;
        const to = at >= s.length ? x : start(x, at);
        const was = found.get(to);
        found.set(to, was ? [was[0] + count, Math.min(was[1], best)] : [count, best]);
      }
      let pick = null, far = Infinity, most = 0;
      for (const [to, [count, d]] of found) {
        const f = d + (count < RARE ? 1 : 0);
        if (f < far || (f === far && count > most)) { pick = to; far = f; most = count; }
      }
      return pick;
    }

    return function fix(w) {
      if (done.has(w)) return done.get(w);
      let out = w;
      if (w.length >= 4 && (LATIN.test(w) || CYRILLIC.test(w)) && !has(w)) {
        const c = layout(w);
        if (c !== w && has(c)) out = c;
        else if (CYRILLIC.test(c)) out = nearest(c) || w;
      }
      done.set(w, out);
      return out;
    };
  }

  window.vacanteTypos = typos;
})();
