'use strict';
// «Рядом с домом» — мультик vacante.kz для Instagram Reels, серия 2. 1080×1920, кадр = чистая функция времени t.
// window.seek(t) рисует кадр, window.SFX — список звуков для audio.py, window.DURATION — длина ролика.
// Сюжет: работа на другом конце города → −35 и два автобуса → герой превращается в сугроб → точка vacante
// растапливает снег → в приложении «Рядом с домом» → «Где вы живёте?» → «Я дома» → дом и вакансии рядом на карте,
// «Меньше 1 км от дома» → 10 минут пешком до кафе → концовка. Экран приложения повторяет настоящий путь
// в мини-приложении (app/src/App.tsx toggleNear, profile/Home.tsx, MapView.tsx, geo.ts distanceLabel).

const W = 1080, H = 1920;
const LOGO = '../../app/assets/logo-light.png'; // белый логотип «.вакантэ»
const C = {
  ink: '#1B2023', paper: '#F4EFE6', cyan: '#8AF0FF', teal: '#0B7A90', tealD: '#095E6F', tealR: '#074B59',
  orange: '#FF7A3D', orangeD: '#E2601F', skin: '#E9B487', cold: '#BFD6E6', hair: '#2E2420', yellow: '#FFD43B',
  white: '#FFFFFF', grey: '#A3ADB3', card: '#252C30', card2: '#323B40', screen: '#1B2023', red: '#FA5252',
  green: '#3DDC84', mouth: '#7A2730', tongue: '#FF7B8A', ice: '#CFE3EE', snow: '#FFFFFF', snowS: '#D6E8F2',
  pin: '#08758C', pinHot: '#C2410C', land: '#F2EFE9', block: '#E4DDD2', road: '#FFFFFF', roadE: '#D9D0C3',
  major: '#FCD6A4', majorE: '#E2B377', water: '#AAD3DF', park: '#CDEBB0', pants: '#33405C',
};
const QS = new URLSearchParams(location.search);
const LANG = QS.get('lang') || 'ru';
const COVER = QS.get('cover') === '1'; // обложка: кадр сугроба с подписью-хуком

// ---------- тексты ----------
const TXT = {
  ru: {
    capA: ['POV: нашёл работу', 'на другом конце города'],
    capB: ['−35°', 'и два автобуса'],
    capC: ['1,5 часа', 'в одну сторону'],
    capD: ['Через неделю…'],
    capE: ['А если работа', 'рядом с домом?'],
    plus: ['Отметь свой дом', 'Вакансии рядом — на карте', 'Сразу видно, сколько км'],
    capI: ['10 минут', 'пешком!'],
    cover: ['Работа на другом', 'конце города?'],
    route: { home: 'Дом', work: 'Работа', km: n => `${n} км`, time: '1 ч 30 мин' },
    clock: '1,5 ч',
    city: 'Астана', near: 'Рядом с домом', mapChip: 'На карте', nearOn: 'до 5 км',
    count: n => `${fmt(n)} вакансий`,
    feed: [
      ['Повар', 'Кафе · ул. Кенесары', '280 000 ₸/мес', '5 мин назад', 'К'],
      ['Продавец-консультант', 'ТРЦ · пр. Туран', '250 000 ₸/мес', '1 ч назад', 'Т'],
      ['Кассир', 'Супермаркет · ул. Сыганак', '230 000 ₸/мес', '2 ч назад', 'С'],
    ],
    sheet: { title: 'Где вы живёте?', hint: 'Посчитаем, далеко ли ехать до работы', btn: 'Я дома — определить по телефону', done: 'Дом указан', or: 'или вставьте ссылку из 2ГИС' },
    mapTitle: 'Вакансии на карте',
    job: ['Повар', 'Кафе · ул. Кенесары', '280 000 ₸/мес', 'Меньше 1 км от дома', 'К'],
    apply: 'Откликнуться', sent: 'Отклик отправлен',
    cafe: 'КАФЕ', wanted: ['Требуется', 'повар'],
    endLine: 'Работа рядом с домом', endPill: 'Найди работу рядом',
    cities: ['Алматы', 'Астана', 'Шымкент', 'Караганда', 'Актау', 'Атырау', 'Павлодар', 'Усть-Каменогорск', 'Семей', 'Костанай', 'Актобе', 'Уральск', 'Тараз', 'Кызылорда'],
  },
  kk: {
    capA: ['POV: жұмыс таптың —', 'қаланың арғы шетінде'],
    capB: ['−35°', 'және екі автобус'],
    capC: ['Бір жаққа', '1,5 сағат'],
    capD: ['Бір аптадан кейін…'],
    capE: ['Ал жұмыс', 'үйге жақын болса?'],
    plus: ['Үйіңді белгіле', 'Жақын вакансиялар картада', 'Үйден қанша км — бірден'],
    capI: ['Жаяу', '10 минут!'],
    cover: ['Жұмыс қаланың', 'арғы шетінде ме?'],
    route: { home: 'Үй', work: 'Жұмыс', km: n => `${n} км`, time: '1 сағ 30 мин' },
    clock: '1,5 сағ',
    city: 'Астана', near: 'Үйге жақын', mapChip: 'Картада', nearOn: '5 км-ге дейін',
    count: n => `${fmt(n)} бос орын`,
    feed: [
      ['Аспаз', 'Кафе · Кенесары к-сі', '280 000 ₸/ай', '5 мин бұрын', 'К'],
      ['Сатушы-кеңесші', 'СОО · Тұран д-лы', '250 000 ₸/ай', '1 сағ бұрын', 'С'],
      ['Кассир', 'Супермаркет · Сығанақ к-сі', '230 000 ₸/ай', '2 сағ бұрын', 'С'],
    ],
    sheet: { title: 'Қай жерде тұрасыз?', hint: 'Жұмысқа жол алыс па — есептейміз', btn: 'Үйдемін — телефон арқылы анықтау', done: 'Үй көрсетілді', or: 'немесе 2ГИС сілтемесін қойыңыз' },
    mapTitle: 'Картадағы вакансиялар',
    job: ['Аспаз', 'Кафе · Кенесары к-сі', '280 000 ₸/ай', 'Үйден 1 км-ден жақын', 'К'],
    apply: 'Өтінім жіберу', sent: 'Өтінім жіберілді',
    cafe: 'КАФЕ', wanted: ['Аспаз', 'керек'],
    endLine: 'Үйге жақын жұмыс', endPill: 'Жақыннан жұмыс тап',
    cities: ['Алматы', 'Астана', 'Шымкент', 'Қарағанды', 'Ақтау', 'Атырау', 'Павлодар', 'Өскемен', 'Семей', 'Қостанай', 'Ақтөбе', 'Орал', 'Тараз', 'Қызылорда'],
  },
};
const L = TXT[LANG];

// ---------- тайминг ----------
// Сцены подстраиваются под длину реплик озвучки (window.VOICE = {id: секунды}, его подставляет render.mjs);
// без озвучки остаются базовые длины.
const VOICE = window.VOICE || {};
const vd = id => VOICE[id] || 0;
const T = (() => {
  const T = { vo: {} };
  // 1. хук: маршрут через весь город
  const hookLen = Math.max(3.4, 0.15 + vd('v1') + 0.3);
  T.vo.v1 = 0.15;
  T.capA = [0.05, hookLen - 0.08];
  T.route = [0.3, hookLen - 0.35]; T.routeOut = [hookLen - 0.3, hookLen + 0.1];
  // 2. мороз, два автобуса, полтора часа
  const P = hookLen, coldLen = Math.max(4.4, 0.1 + vd('v2') + 0.4);
  T.vo.v2 = P + 0.1;
  T.thermo = [P + 0.05, P + 1.2]; T.shiver = P + 0.45;
  const mid = P + coldLen * 0.48;
  T.capB = [P + 0.1, mid - 0.06]; T.capC = [mid, P + coldLen - 0.05];
  T.bus1 = [P + 0.75, P + 1.85]; T.bus2 = [mid + 0.35, mid + 1.45];
  T.clock = [mid + 0.02, P + coldLen + 0.1];
  // 3. сугроб
  const S = P + coldLen;
  T.vo.v3 = S + 0.15;
  const snowLen = Math.max(2.4, 0.15 + vd('v3') + 0.3);
  T.snow = [S, S + snowLen - 0.35]; T.carrot = S + snowLen - 0.5;
  T.seen = S + snowLen; // обрыв музыки, скретч и грустный тромбон
  T.capD = [S + 0.12, T.seen + 0.3];
  T.cover = T.seen + 0.4;
  // 4. точка vacante падает на сугроб и растапливает снег
  const D = T.seen + 0.75;
  T.dot = [D, D + 0.4]; T.dotUp = [D + 0.45, D + 0.87]; T.vo.v4 = D + 0.5;
  const dotLen = Math.max(1.6, 0.5 + vd('v4') + 0.05);
  T.capE = [D + 0.45, D + dotLen + 0.28]; T.expand = [D + dotLen - 0.4, D + dotLen];
  // 5. приложение: «Рядом с домом» → «Где вы живёте?» → «Я дома» → карта
  const A = D + dotLen;
  T.phoneIn = [A - 0.04, A + 0.4]; T.count = [A + 0.4, A + 1.2]; T.cards = [A + 0.45, A + 0.62, A + 0.79];
  T.vo.v5 = A + 0.45;
  T.tapHome = A + 1.05; T.sheet = [T.tapHome + 0.08, T.tapHome + 0.45];
  T.tapLocate = Math.max(T.sheet[1] + 0.5, A + 0.45 + vd('v5') * 0.8);
  T.located = T.tapLocate + 0.12;
  T.toMap = [T.located + 0.5, T.located + 0.85];
  T.homeDrop = [T.toMap[1] + 0.05, T.toMap[1] + 0.5];
  const p1 = T.homeDrop[0];
  const p2 = Math.max(T.homeDrop[1] + 0.25, A + 0.45 + vd('v5') + 0.2);
  T.vo.v6 = p2;
  T.pins = Array.from({ length: 10 }, (_, i) => p2 + 0.12 + i * 0.09);
  const p3 = Math.max(p2 + 1.6, p2 + vd('v6') + 0.15);
  T.vo.v7 = p3;
  T.tapPin = p3 - 0.3; T.card = [T.tapPin + 0.08, T.tapPin + 0.48]; T.mark = T.card[1] + 0.12;
  T.tapApply = Math.max(T.mark + 0.9, p3 + vd('v7') * 0.85); T.sent = T.tapApply + 0.1;
  T.plus = [p1, p2, p3];
  const appEnd = Math.max(T.sent + 0.75, p3 + vd('v7') + 0.25);
  T.phoneOut = [appEnd, appEnd + 0.33];
  // 6. десять минут пешком
  const J = appEnd + 0.2;
  T.street = J; T.vo.v8 = J + 0.15;
  const walkLen = Math.max(2.3, vd('v8') - 0.2);
  T.walk = [J + 0.1, J + 0.1 + walkLen];
  T.capI = [J + 0.2, T.walk[1] + 0.9];
  T.heroJump = [T.walk[1], T.walk[1] + 0.35]; T.confetti = T.walk[1] + 0.13; T.bell = T.walk[1] - 0.05;
  const joyEnd = Math.max(T.walk[1] + 1.15, T.vo.v8 + vd('v8') + 0.3);
  // 7. концовка
  T.wipe = [joyEnd, joyEnd + 0.42]; T.end = T.wipe[1] + 0.04; T.vo.v9 = T.end + 0.3;
  T.dur = Math.round((T.end + Math.max(2.88, 0.3 + vd('v9') + 1.3)) * 30) / 30;
  return T;
})();
window.DURATION = T.dur;

// ---------- утилиты ----------
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const lerp = (a, b, u) => a + (b - a) * u;
const prog = (t, a, b) => clamp((t - a) / (b - a));
const E = {
  lin: u => u,
  outCubic: u => 1 - Math.pow(1 - u, 3),
  inCubic: u => u * u * u,
  inOutCubic: u => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2),
  outBack: u => { const c1 = 1.9, c3 = c1 + 1; return 1 + c3 * Math.pow(u - 1, 3) + c1 * Math.pow(u - 1, 2); },
  inBack: u => { const c1 = 1.7, c3 = c1 + 1; return c3 * u * u * u - c1 * u * u; },
  outBounce: u => { const n = 7.5625, d = 2.75; if (u < 1 / d) return n * u * u; if (u < 2 / d) return n * (u -= 1.5 / d) * u + 0.75; if (u < 2.5 / d) return n * (u -= 2.25 / d) * u + 0.9375; return n * (u -= 2.625 / d) * u + 0.984375; },
};
const tw = (t, a, b, from, to, e = E.outCubic) => lerp(from, to, e(prog(t, a, b)));
const pop = (t, t0, d = 0.32) => (t < t0 ? 0 : E.outBack(prog(t, t0, t0 + d)));
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const f2 = n => Math.round(n * 100) / 100;
function fmt(n) { return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' '); }
function rng(seed) { return function () { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const wob = (t, f, a, ph = 0) => Math.sin(t * f * 2 * Math.PI + ph) * a;
function mix(c1, c2, u) {
  const p = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
  const a = p(c1), b = p(c2);
  return '#' + a.map((x, i) => Math.round(lerp(x, b[i], clamp(u))).toString(16).padStart(2, '0')).join('');
}

const mctx = document.createElement('canvas').getContext('2d');
function tw_(s, size, weight = 800, fam = 'VD') { mctx.font = `${weight} ${size}px ${fam}`; return mctx.measureText(s).width; }
function wrap(s, size, weight, fam, maxW) {
  const words = s.split(' '); const lines = []; let cur = '';
  for (const w of words) { const n = cur ? cur + ' ' + w : w; if (tw_(n, size, weight, fam) <= maxW || !cur) cur = n; else { lines.push(cur); cur = w; } }
  if (cur) lines.push(cur); return lines;
}
function text(x, y, s, size, { w = 700, fam = 'VU', fill = C.ink, anchor = 'start', extra = '' } = {}) {
  return `<text x="${f2(x)}" y="${f2(y)}" font-family="${fam}" font-weight="${w}" font-size="${f2(size)}" fill="${fill}" text-anchor="${anchor}" ${extra}>${esc(s)}</text>`;
}
/** Размер шрифта, при котором строка влезает в ширину. */
function fit(s, size, weight, fam, maxW, min = 18) { let z = size; while (tw_(s, z, weight, fam) > maxW && z > min) z -= 1; return z; }

// ---------- подписи ----------
function caption(lines, t, [t0, t1], { y = 410, size = 76, rot = -2, bg = C.ink, fg = C.white, accentLine = -1 } = {}) {
  if (t < t0 || t > t1 + 0.25) return '';
  let sz = size;
  while (Math.max(...lines.map(l => tw_(l, sz, 900))) > 880 && sz > 40) sz -= 2;
  const lh = sz * 1.3, total = lines.length * lh; let out = '';
  lines.forEach((l, i) => {
    const st = t0 + i * 0.08;
    const sc = pop(t, st, 0.34) * (1 - E.inCubic(prog(t, t1, t1 + 0.2)));
    if (sc <= 0.001) return;
    const w = tw_(l, sz, 900) + sz * 0.72, h = sz * 1.24;
    const cy = y - total / 2 + i * lh + lh / 2;
    const r = rot * (i % 2 ? -0.6 : 1);
    const fill = i === accentLine ? C.yellow : fg;
    out += `<g transform="translate(540 ${f2(cy)}) rotate(${r}) scale(${f2(sc)})">` +
      `<rect x="${f2(-w / 2)}" y="${f2(-h / 2)}" width="${f2(w)}" height="${f2(h)}" rx="${f2(sz * 0.28)}" fill="${bg}"/>` +
      text(0, sz * 0.36, l, sz, { w: 900, fam: 'VD', fill, anchor: 'middle' }) + '</g>';
  });
  return out;
}

// ---------- три плюса над телефоном ----------
function pluses(t) {
  if (t < T.plus[0] || t > T.phoneOut[0] + 0.3) return '';
  let sz = 60; while (Math.max(...L.plus.map(l => tw_(l, sz, 900))) > 780 && sz > 40) sz -= 2;
  const h = sz * 1.42, gap = sz * 1.62;
  const widths = L.plus.map(l => tw_(l, sz, 900) + sz * 0.7);
  const x0 = 540 - (Math.max(...widths) + 96) / 2;
  const out1 = E.inCubic(prog(t, T.phoneOut[0], T.phoneOut[0] + 0.25));
  let s = '';
  L.plus.forEach((l, i) => {
    const sc = pop(t, T.plus[i], 0.36) * (1 - out1);
    if (sc <= 0.001) return;
    const cy = 300 + i * gap, w = widths[i];
    const now = t < (T.plus[i + 1] || T.phoneOut[0]);
    s += `<g transform="translate(${f2(x0 + 40)} ${f2(cy)}) scale(${f2(sc)}) translate(${f2(-x0 - 40)} ${f2(-cy)})">`;
    s += `<circle cx="${f2(x0 + 44)}" cy="${f2(cy + 4)}" r="38" fill="${C.ink}"/><circle cx="${f2(x0 + 40)}" cy="${f2(cy)}" r="38" fill="${now ? C.yellow : C.green}" stroke="${C.ink}" stroke-width="6"/>`;
    s += `<path d="M${f2(x0 + 40)},${f2(cy - 18)} v36 M${f2(x0 + 22)},${f2(cy)} h36" stroke="${C.ink}" stroke-width="10" stroke-linecap="round"/>`;
    s += `<rect x="${f2(x0 + 96)}" y="${f2(cy - h / 2)}" width="${f2(w)}" height="${f2(h)}" rx="18" fill="${C.ink}"/>`;
    s += text(x0 + 96 + w / 2, cy + sz * 0.36, l, sz, { w: 900, fam: 'VD', fill: now ? C.yellow : '#fff', anchor: 'middle' });
    s += '</g>';
  });
  return s;
}

// ---------- персонаж ----------
let uid = 0;
function hero(o) {
  const p = Object.assign({
    x: 540, y: 1900, s: 1.3, sq: 0, rot: 0, lx: 0, ly: 0.7, open: 1, eye: 1, brow: 0, browY: 0,
    mouth: 'smile', mo: 1, cheeks: 0, arms: 'phone', wave: 0, shake: 0, hat: 0, hatRot: 0,
    happy: false, t: 0, skin: C.skin, legs: null, carrot: 0, snowcap: 0, frost: 0, chatter: 0,
  }, o);
  const id = 'h' + (uid++);
  const sx = p.s * (1 + p.sq), sy = p.s * (1 - p.sq);
  const k = C.ink, sk = p.skin;
  let g = `<g transform="translate(${f2(p.x)} ${f2(p.y)}) rotate(${f2(p.rot)}) scale(${f2(sx)} ${f2(sy)})">`;
  // ноги (только когда герой виден целиком)
  if (p.legs !== null) {
    for (const side of [-1, 1]) {
      const ph = p.legs + (side > 0 ? Math.PI : 0);
      const fx = side * 62 + Math.sin(ph) * 46, fy = 168 - Math.max(0, Math.cos(ph)) * 26;
      const d = `M${side * 70},20 Q${f2(side * 68 + Math.sin(ph) * 20)},${f2(110)} ${f2(fx)},${f2(fy)}`;
      g += `<path d="${d}" fill="none" stroke="${k}" stroke-width="66" stroke-linecap="round"/><path d="${d}" fill="none" stroke="${C.pants}" stroke-width="46" stroke-linecap="round"/>`;
      g += `<ellipse cx="${f2(fx + 14)}" cy="${f2(fy + 18)}" rx="50" ry="27" fill="${C.ink}"/><ellipse cx="${f2(fx + 6)}" cy="${f2(fy + 10)}" rx="22" ry="8" fill="#fff" opacity=".18"/>`;
    }
  }
  // уши, туловище (куртка)
  g += `<circle cx="-150" cy="-392" r="30" fill="${sk}" stroke="${k}" stroke-width="9"/><circle cx="150" cy="-392" r="30" fill="${sk}" stroke="${k}" stroke-width="9"/>`;
  g += `<path d="M-178,60 C-184,-110 -168,-228 -112,-264 L112,-264 C168,-228 184,-110 178,60 Z" fill="${C.orange}" stroke="${k}" stroke-width="10" stroke-linejoin="round"/>`;
  g += `<path d="M0,-226 L0,56" stroke="${C.orangeD}" stroke-width="8" opacity=".7"/><path d="M-112,-150 C-120,-60 -116,0 -110,60 M112,-150 C120,-60 116,0 110,60" stroke="${C.orangeD}" stroke-width="8" fill="none" opacity=".5"/>`;
  // меховой воротник пуховика
  g += `<path d="M-132,-258 C-90,-206 90,-206 132,-258 C110,-282 -110,-282 -132,-258 Z" fill="#F1E6D6" stroke="${k}" stroke-width="9" stroke-linejoin="round"/>`;
  // голова
  g += `<ellipse cx="0" cy="-400" rx="152" ry="144" fill="${sk}" stroke="${k}" stroke-width="10"/>`;
  g += `<path d="M-128,-452 q6,34 34,30 q-2,-20 10,-32 Z M128,-452 q-6,34 -34,30 q2,-20 -10,-32 Z" fill="${C.hair}"/>`;
  if (p.cheeks > 0) g += `<ellipse cx="-96" cy="-318" rx="25" ry="14" fill="#FF7E7E" opacity="${f2(0.6 * p.cheeks)}"/><ellipse cx="96" cy="-318" rx="25" ry="14" fill="#FF7E7E" opacity="${f2(0.6 * p.cheeks)}"/>`;
  // глаза
  for (const side of [-1, 1]) {
    const cx = side * 56, cy = -364;
    if (p.happy) {
      g += `<path d="M${cx - 30},${cy + 8} Q${cx},${cy - 34} ${cx + 30},${cy + 8}" fill="none" stroke="${k}" stroke-width="11" stroke-linecap="round"/>`;
      continue;
    }
    const rx = 36 * p.eye, ry = 41 * p.eye;
    if (p.open < 0.12) {
      g += `<path d="M${cx - 30},${cy} Q${cx},${cy + 10} ${cx + 30},${cy}" fill="none" stroke="${k}" stroke-width="10" stroke-linecap="round"/>`;
      continue;
    }
    g += `<clipPath id="${id}e${side}"><ellipse cx="${cx}" cy="${cy}" rx="${f2(rx)}" ry="${f2(ry)}"/></clipPath>`;
    g += `<ellipse cx="${cx}" cy="${cy}" rx="${f2(rx)}" ry="${f2(ry)}" fill="#fff"/>`;
    g += `<g clip-path="url(#${id}e${side})">`;
    const pr = 17 * Math.min(1.15, p.eye);
    const px = cx + p.lx * 14, py = cy + p.ly * 16;
    g += `<circle cx="${f2(px)}" cy="${f2(py)}" r="${f2(pr)}" fill="${k}"/><circle cx="${f2(px - 6)}" cy="${f2(py - 7)}" r="5.5" fill="#fff"/>`;
    const lid = (1 - p.open) * 2 * ry;
    if (lid > 0.5) g += `<rect x="${cx - 45}" y="${f2(cy - ry - 2)}" width="90" height="${f2(lid + 2)}" fill="${sk}"/><line x1="${cx - 45}" y1="${f2(cy - ry + lid)}" x2="${cx + 45}" y2="${f2(cy - ry + lid)}" stroke="${k}" stroke-width="8"/>`;
    g += `</g><ellipse cx="${cx}" cy="${cy}" rx="${f2(rx)}" ry="${f2(ry)}" fill="none" stroke="${k}" stroke-width="8"/>`;
  }
  // брови (в мороз — с инеем)
  for (const side of [-1, 1]) {
    const a = p.brow * 20 * -side;
    g += `<g transform="translate(${side * 58} ${f2(-428 + p.browY - (p.eye - 1) * 30)}) rotate(${f2(a)})"><path d="M-27,4 Q0,-8 27,4" fill="none" stroke="${k}" stroke-width="12" stroke-linecap="round"/>`;
    if (p.frost > 0) g += `<path d="M-24,-2 Q0,-12 24,-2" fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round" opacity="${f2(p.frost)}"/>`;
    g += '</g>';
  }
  // нос: обычный или морковка снеговика
  if (p.carrot > 0.02) {
    const c = p.carrot;
    g += `<g transform="translate(-4 -328) scale(${f2(c)})"><path d="M0,-14 L92,4 L0,14 Z" fill="${C.orange}" stroke="${k}" stroke-width="7" stroke-linejoin="round"/><path d="M26,-6 l6,10 M50,-2 l5,8" stroke="${C.orangeD}" stroke-width="5" stroke-linecap="round"/></g>`;
  } else {
    g += `<path d="M-11,-330 Q0,-318 11,-330" fill="none" stroke="${k}" stroke-width="8" stroke-linecap="round"/>`;
    if (p.frost > 0) g += `<ellipse cx="0" cy="-326" rx="16" ry="11" fill="#FF8C8C" opacity="${f2(0.7 * p.frost)}"/>`;
  }
  // рот
  const mo = p.mo;
  switch (p.mouth) {
    case 'smile': g += `<path d="M-44,-300 Q0,-262 44,-300" fill="none" stroke="${k}" stroke-width="10" stroke-linecap="round"/>`; break;
    case 'flat': g += `<path d="M-30,-292 L30,-292" fill="none" stroke="${k}" stroke-width="10" stroke-linecap="round"/>`; break;
    case 'sad': g += `<path d="M-38,-280 Q0,-308 38,-280" fill="none" stroke="${k}" stroke-width="10" stroke-linecap="round"/>`; break;
    case 'o': g += `<ellipse cx="0" cy="-288" rx="${f2(20 * mo)}" ry="${f2(27 * mo)}" fill="${C.mouth}" stroke="${k}" stroke-width="8"/>`; break;
    case 'teeth': { // стучит зубами
      const j = p.chatter ? Math.abs(Math.sin(p.t * 38)) * 7 : 0;
      g += `<rect x="-42" y="${f2(-312 - j / 2)}" width="84" height="${f2(36 + j)}" rx="13" fill="${C.mouth}" stroke="${k}" stroke-width="8"/>`;
      g += `<rect x="-38" y="${f2(-308 - j / 2)}" width="76" height="13" rx="4" fill="#fff"/><rect x="-38" y="${f2(-285 + j / 2)}" width="76" height="11" rx="4" fill="#fff"/>`;
      g += `<path d="M-13,${f2(-308 - j / 2)} v13 M13,${f2(-308 - j / 2)} v13 M-13,${f2(-285 + j / 2)} v11 M13,${f2(-285 + j / 2)} v11" stroke="${k}" stroke-width="4"/>`;
      break;
    }
    case 'grin':
      g += `<path d="M-60,-312 Q0,-318 60,-312 Q54,-232 0,-230 Q-54,-232 -60,-312 Z" fill="${C.mouth}" stroke="${k}" stroke-width="9" stroke-linejoin="round"/>`;
      g += `<path d="M-30,-252 Q0,-280 30,-252 Q0,-236 -30,-252 Z" fill="${C.tongue}"/>`;
      g += `<path d="M-50,-310 L50,-310 L46,-292 L-46,-292 Z" fill="#fff"/>`;
      break;
  }
  // шапка (и снег на ней)
  g += `<g transform="translate(0 ${f2(-p.hat * 90)}) rotate(${f2(p.hatRot)} 0 -470)">`;
  g += `<path d="M-156,-474 C-162,-574 -90,-626 0,-626 C90,-626 162,-574 156,-474 Z" fill="${C.teal}" stroke="${k}" stroke-width="10" stroke-linejoin="round"/>`;
  g += `<path d="M-70,-600 C-40,-614 10,-616 40,-606" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round" opacity=".25"/>`;
  g += `<rect x="-170" y="-504" width="340" height="62" rx="28" fill="${C.tealD}" stroke="${k}" stroke-width="10"/>`;
  for (let x = -138; x <= 138; x += 23) g += `<line x1="${x}" y1="-494" x2="${x}" y2="-452" stroke="${C.tealR}" stroke-width="5" stroke-linecap="round"/>`;
  g += `<circle cx="0" cy="-640" r="38" fill="${C.cyan}" stroke="${k}" stroke-width="9"/><circle cx="-12" cy="-652" r="9" fill="#fff" opacity=".8"/>`;
  if (p.snowcap > 0.01) {
    const h = 70 * p.snowcap;
    g += `<path d="M-150,-560 C-150,${f2(-600 - h)} -60,${f2(-640 - h * 1.2)} 0,${f2(-650 - h * 1.3)} C60,${f2(-640 - h * 1.2)} 150,${f2(-600 - h)} 150,-560 C110,-540 60,-556 20,-546 C-30,-560 -100,-540 -150,-560 Z" fill="${C.snow}" stroke="${k}" stroke-width="8" stroke-linejoin="round"/>`;
  }
  g += `</g>`;
  // руки
  const arm = (d) => `<path d="${d}" fill="none" stroke="${k}" stroke-width="62" stroke-linecap="round"/><path d="${d}" fill="none" stroke="${C.orange}" stroke-width="43" stroke-linecap="round"/>`;
  const hand = (x, y) => `<circle cx="${f2(x)}" cy="${f2(y)}" r="31" fill="${C.teal}" stroke="${k}" stroke-width="9"/>`; // варежки
  if (p.arms === 'phone') {
    const jx = p.shake ? wob(p.t, 31, 6 * p.shake) : 0, jy = p.shake ? wob(p.t, 27, 4 * p.shake, 1) : 0;
    g += arm('M-120,-236 Q-205,-120 -64,-140') + arm('M120,-236 Q205,-120 64,-140');
    g += `<g transform="translate(${f2(jx)} ${f2(jy)})">`;
    g += `<rect x="-60" y="-262" width="120" height="204" rx="22" fill="${k}"/><rect x="-60" y="-262" width="120" height="204" rx="22" fill="none" stroke="#3A454B" stroke-width="5"/>`;
    g += `<circle cx="-30" cy="-234" r="10" fill="#39444A"/><circle cx="0" cy="-150" r="12" fill="${C.cyan}"/>`;
    g += `</g>`;
    g += hand(-64 + jx, -140 + jy) + hand(64 + jx, -140 + jy);
  } else if (p.arms === 'hug') { // обнимает себя от холода
    const jx = p.shake ? wob(p.t, 31, 6 * p.shake) : 0;
    g += arm(`M-120,-236 Q-190,-110 ${f2(70 + jx)},-170`) + arm(`M120,-236 Q190,-110 ${f2(-70 + jx)},-150`);
    g += hand(70 + jx, -170) + hand(-70 + jx, -150);
  } else if (p.arms === 'up') {
    const w1 = wob(p.t, 2.2, 14), w2 = wob(p.t, 2.2, 14, 1.4);
    g += arm(`M-120,-236 Q-232,-318 ${f2(-236 + w1)},-482`) + arm(`M120,-236 Q232,-318 ${f2(236 + w2)},-482`);
    g += hand(-236 + w1, -482) + hand(236 + w2, -482);
  } else if (p.arms === 'wave') {
    const wv = Math.sin(p.wave) * 28;
    g += arm('M-120,-236 Q-200,-140 -150,-50') + hand(-150, -50);
    g += arm(`M120,-236 Q236,-300 ${f2(240 + wv)},-460`) + hand(240 + wv, -460);
  } else if (p.arms === 'swing') { // идёт: руки в такт шагам
    const sw = p.legs !== null ? Math.sin(p.legs) * 50 : 0;
    g += arm(`M-120,-236 Q-200,-130 ${f2(-176 - sw)},-36`) + hand(-176 - sw, -36);
    g += arm(`M120,-236 Q200,-130 ${f2(176 - sw)},-36`) + hand(176 - sw, -36);
  }
  return g + '</g>';
}

// ---------- зимние предметы ----------
const FLAKES = (() => { const r = rng(5); return Array.from({ length: 90 }, () => ({ x: r() * 1200 - 60, y: r() * 2100, v: 90 + r() * 140, s: 5 + r() * 11, ph: r() * 6, k: r() })); })();
/** Снег: amount 0..1 — какая часть снежинок видна, wind — снос вбок. */
function snowfall(t, amount, wind = 0, { tint = '#fff', stroke = true } = {}) {
  if (amount <= 0) return '';
  let s = '';
  for (const f of FLAKES) {
    if (f.k > amount) continue;
    const sp = f.v * (1 + wind * 2.2);
    const y = ((f.y + t * sp) % 2100) - 90;
    const x = ((f.x + wob(t, 0.35, 26, f.ph) + wind * (t * sp * 0.9) + 120000) % 1240) - 80;
    s += `<circle cx="${f2(x)}" cy="${f2(y)}" r="${f2(f.s)}" fill="${tint}"${stroke ? ` stroke="${C.ink}" stroke-width="3" stroke-opacity=".35"` : ''}/>`;
  }
  return s;
}

function busStop() {
  let s = `<rect x="128" y="760" width="22" height="900" rx="8" fill="${C.ink}"/>`;
  s += `<rect x="62" y="700" width="154" height="120" rx="22" fill="#fff" stroke="${C.ink}" stroke-width="7"/>`;
  // автобус на табличке
  s += `<g transform="translate(139 748)"><rect x="-44" y="-26" width="88" height="50" rx="12" fill="${C.teal}" stroke="${C.ink}" stroke-width="5"/><rect x="-34" y="-17" width="68" height="18" rx="4" fill="#fff"/><circle cx="-24" cy="26" r="8" fill="${C.ink}"/><circle cx="24" cy="26" r="8" fill="${C.ink}"/></g>`;
  s += text(139, 806, '12 · 37', 24, { w: 800, anchor: 'middle' });
  s += `<path d="M62,712 q40,-26 78,-8 q40,-18 76,6" fill="#fff" stroke="${C.ink}" stroke-width="6" stroke-linejoin="round"/>`;
  return s;
}

function ground(y, t, col = C.snow) {
  let d = `M-80,${H + 80} L-80,${y}`;
  for (let x = -80; x <= W + 80; x += 60) d += ` L${x},${f2(y + Math.sin(x * 0.013 + 1.3) * 14)}`;
  d += ` L${W + 80},${H + 80} Z`;
  return `<path d="${d}" fill="${col}" stroke="${C.ink}" stroke-width="8" stroke-linejoin="round"/>`;
}

function routeCard(t) {
  if (t < T.route[0] || t > T.routeOut[1]) return '';
  const sc = pop(t, T.route[0], 0.4);
  const out = E.inBack(prog(t, T.routeOut[0], T.routeOut[1]));
  const cx = 540, cy = 800 - out * 900;
  let s = `<g transform="translate(${cx} ${f2(cy)}) rotate(${f2(-2 + out * 25)}) scale(${f2(sc)})">`;
  s += `<rect x="-442" y="-150" width="900" height="320" rx="42" fill="${C.ink}"/><rect x="-450" y="-160" width="900" height="320" rx="42" fill="#fff" stroke="${C.ink}" stroke-width="7"/>`;
  // путь змейкой через весь город
  const pts = [[-360, 60], [-250, 60], [-250, -10], [-120, -10], [-120, 90], [40, 90], [40, -40], [170, -40], [170, 70], [280, 70], [280, -20], [360, -20]];
  let len = 0; const segs = [];
  for (let i = 1; i < pts.length; i++) { const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); segs.push(l); len += l; }
  const u = E.inOutCubic(prog(t, T.route[0] + 0.25, T.route[1]));
  const d = 'M' + pts.map(p => p.join(',')).join(' L');
  s += `<path d="${d}" fill="none" stroke="#E5E9EC" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"/>`;
  s += `<path d="${d}" fill="none" stroke="${C.red}" stroke-width="16" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="${f2(len * u)} ${f2(len + 10)}"/>`;
  // дом и работа
  s += `<g transform="translate(-370 30)"><circle r="44" fill="${C.paper}" stroke="${C.ink}" stroke-width="6"/>${houseIcon(0, 2, 1.0)}</g>`;
  s += `<g transform="translate(370 -40)"><circle r="44" fill="${C.paper}" stroke="${C.ink}" stroke-width="6"/>${officeIcon(0, 0, 1.0)}</g>`;
  s += text(-370, 112, L.route.home, 30, { w: 800, anchor: 'middle' }) + text(370, 40, L.route.work, 30, { w: 800, anchor: 'middle' });
  // счётчик
  const km = Math.round(18 * u);
  s += text(-410, -92, L.route.km(km), 46, { w: 900, fam: 'VD', fill: C.red });
  if (u > 0.95) s += `<g opacity="${f2(prog(t, T.route[1] - 0.1, T.route[1] + 0.15))}">` + text(-410 + tw_(L.route.km(18), 46, 900) + 24, -92, '· ' + L.route.time, 40, { w: 800, fill: C.ink }) + '</g>';
  return s + '</g>';
}

function houseIcon(x, y, s) {
  return `<g transform="translate(${x} ${y}) scale(${s})"><path d="M-26,-2 L0,-24 L26,-2" fill="none" stroke="${C.ink}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<path d="M-19,-6 V20 H19 V-6" fill="${C.orange}" stroke="${C.ink}" stroke-width="6" stroke-linejoin="round"/><rect x="-6" y="4" width="12" height="16" fill="${C.ink}"/></g>`;
}
function officeIcon(x, y, s) {
  return `<g transform="translate(${x} ${y}) scale(${s})"><rect x="-18" y="-26" width="36" height="50" rx="3" fill="${C.teal}" stroke="${C.ink}" stroke-width="6"/>` +
    `<path d="M-8,-14 h4 M4,-14 h4 M-8,-2 h4 M4,-2 h4 M-8,10 h4 M4,10 h4" stroke="#fff" stroke-width="5" stroke-linecap="round"/></g>`;
}

function thermometer(t) {
  if (t < T.thermo[0] || t > T.snow[0] + 0.3) return '';
  const sc = pop(t, T.thermo[0], 0.4) * (1 - E.inCubic(prog(t, T.snow[0], T.snow[0] + 0.3)));
  const lvl = tw(t, T.thermo[0] + 0.2, T.thermo[1], 0.85, 0.12, E.outBounce); // доля ртути
  const x = 930, top = 660, bot = 1010;
  let s = `<g transform="translate(${x} ${bot}) scale(${f2(sc)}) translate(${-x} ${-bot})">`;
  s += `<rect x="${x - 30}" y="${top}" width="60" height="${bot - top + 10}" rx="30" fill="#fff" stroke="${C.ink}" stroke-width="7"/>`;
  const my = top + 26 + (bot - top - 26) * (1 - lvl);
  s += `<rect x="${x - 13}" y="${f2(my)}" width="26" height="${f2(bot - my + 10)}" rx="13" fill="#4DABF7"/>`;
  for (let i = 0; i < 6; i++) s += `<line x1="${x + 30}" y1="${top + 40 + i * 55}" x2="${x + 48}" y2="${top + 40 + i * 55}" stroke="${C.ink}" stroke-width="5" stroke-linecap="round"/>`;
  s += `<circle cx="${x}" cy="${bot + 34}" r="52" fill="#4DABF7" stroke="${C.ink}" stroke-width="7"/><circle cx="${x - 16}" cy="${bot + 18}" r="10" fill="#fff" opacity=".7"/>`;
  // табличка «−35°»
  const lu = pop(t, T.thermo[1] - 0.3, 0.35);
  if (lu > 0) s += `<g transform="translate(${x - 4} ${top - 70}) rotate(6) scale(${f2(lu)})"><rect x="-110" y="-52" width="220" height="104" rx="28" fill="${C.ink}"/>` + text(0, 24, '−35°', 66, { w: 900, fam: 'VD', fill: C.cyan, anchor: 'middle' }) + '</g>';
  return s + '</g>';
}

function bus(t, [t0, t1], num, dir = 1) {
  if (t < t0 || t > t1) return '';
  const u = prog(t, t0, t1);
  const x = dir > 0 ? lerp(-1000, 1980, u) : lerp(1980, -1000, u); // левый край автобуса
  const y = 1440, w = 900, h = 330;
  let s = `<g transform="translate(${f2(x)} ${f2(y + wob(t, 8, 4))})">`;
  // линии скорости
  for (let i = 0; i < 4; i++) { const ly = 60 + i * 70; s += `<line x1="${dir > 0 ? -60 - i * 30 : w + 60 + i * 30}" y1="${ly}" x2="${dir > 0 ? -260 - i * 40 : w + 260 + i * 40}" y2="${ly}" stroke="${C.ink}" stroke-width="10" stroke-linecap="round" opacity=".5"/>`; }
  s += `<rect x="8" y="12" width="${w}" height="${h}" rx="46" fill="${C.ink}"/>`;
  s += `<rect x="0" y="0" width="${w}" height="${h}" rx="46" fill="${C.yellow}" stroke="${C.ink}" stroke-width="9"/>`;
  s += `<rect x="0" y="${h - 90}" width="${w}" height="40" fill="${C.orange}" opacity=".9"/>`;
  for (let i = 0; i < 5; i++) s += `<rect x="${40 + i * 150}" y="40" width="120" height="110" rx="18" fill="#5C8DB8" stroke="${C.ink}" stroke-width="7"/><path d="M${60 + i * 150},60 l40,0" stroke="#fff" stroke-width="8" stroke-linecap="round" opacity=".4"/>`;
  const nx = dir > 0 ? w - 120 : 30;
  s += `<rect x="${nx}" y="34" width="90" height="70" rx="12" fill="#fff" stroke="${C.ink}" stroke-width="7"/>` + text(nx + 45, 86, num, 46, { w: 900, fam: 'VD', anchor: 'middle' });
  // снег на крыше
  s += `<path d="M30,4 C120,-34 260,-30 360,-6 C480,-38 640,-30 780,-8 C820,-20 860,-10 880,6 Z" fill="#fff" stroke="${C.ink}" stroke-width="7" stroke-linejoin="round"/>`;
  for (const wx of [170, w - 170]) {
    const a = t * 900 * dir;
    s += `<g transform="translate(${wx} ${h + 10}) rotate(${f2(a)})"><circle r="62" fill="${C.ink}"/><circle r="26" fill="#9AA6AE"/><path d="M-26,0 h52" stroke="${C.ink}" stroke-width="7"/></g>`;
  }
  // выхлоп пара
  for (let i = 0; i < 3; i++) { const ph = (t * 2.4 + i / 3) % 1; const ex = dir > 0 ? -30 - ph * 160 : w + 30 + ph * 160; s += `<circle cx="${f2(ex)}" cy="${f2(h - 30 - ph * 60)}" r="${f2(20 + ph * 36)}" fill="#fff" stroke="${C.ink}" stroke-width="5" opacity="${f2(0.9 * (1 - ph))}"/>`; }
  return s + '</g>';
}

function clock(t) {
  if (t < T.clock[0] || t > T.clock[1] + 0.3) return '';
  const sc = pop(t, T.clock[0], 0.4) * (1 - E.inCubic(prog(t, T.clock[1], T.clock[1] + 0.3)));
  const x = 205, y = 1040, r = 104;
  let s = `<g transform="translate(${x} ${y}) rotate(-5) scale(${f2(sc)})">`;
  s += `<circle cx="7" cy="9" r="${r}" fill="${C.ink}"/><circle r="${r}" fill="#fff" stroke="${C.ink}" stroke-width="8"/>`;
  for (let i = 0; i < 12; i++) { const a = i / 12 * Math.PI * 2; s += `<line x1="${f2(Math.cos(a) * 82)}" y1="${f2(Math.sin(a) * 82)}" x2="${f2(Math.cos(a) * 96)}" y2="${f2(Math.sin(a) * 96)}" stroke="${C.ink}" stroke-width="${i % 3 ? 4 : 8}" stroke-linecap="round"/>`; }
  const dt = Math.max(0, t - T.clock[0]);
  const am = dt * 1500, ah = dt * 125;
  s += `<line x1="0" y1="0" x2="0" y2="-52" stroke="${C.ink}" stroke-width="12" stroke-linecap="round" transform="rotate(${f2(ah)})"/>`;
  s += `<line x1="0" y1="0" x2="0" y2="-80" stroke="${C.red}" stroke-width="8" stroke-linecap="round" transform="rotate(${f2(am)})"/>`;
  s += `<circle r="12" fill="${C.ink}"/>`;
  const bw = tw_(L.clock, 44, 900) + 50;
  s += `<g transform="translate(0 ${r + 46}) rotate(4)"><rect x="${f2(-bw / 2)}" y="-38" width="${f2(bw)}" height="76" rx="24" fill="${C.red}" stroke="${C.ink}" stroke-width="6"/>` + text(0, 15, L.clock, 44, { w: 900, fam: 'VD', fill: '#fff', anchor: 'middle' }) + '</g>';
  return s + '</g>';
}

/** Сугроб, который растёт на герое. level — верх сугроба по y; burst 0..1 — снег разлетается. */
function snowMound(t, level, burst) {
  if (level >= H + 60) return '';
  let s = '';
  if (burst > 0) {
    const r = rng(9);
    for (let i = 0; i < 34; i++) {
      const a = -Math.PI * (0.08 + 0.84 * r()), sp = 700 + r() * 1300;
      const x0 = 200 + r() * 680, y0 = level + 40 + r() * 200;
      const x = x0 + Math.cos(a) * sp * burst, y = y0 + Math.sin(a) * sp * burst + 1600 * burst * burst;
      const rr = (18 + r() * 34) * (1 - burst * 0.5);
      s += `<circle cx="${f2(x)}" cy="${f2(y)}" r="${f2(rr)}" fill="#fff" stroke="${C.ink}" stroke-width="5"/>`;
    }
    level = lerp(level, H + 100, E.inCubic(burst));
  }
  let d = `M-80,${H + 80} L-80,${f2(level + 40)}`;
  for (let x = -80; x <= W + 80; x += 40) {
    const hump = Math.exp(-Math.pow((x - 540) / 330, 2)) * 90; // горкой над героем
    d += ` L${x},${f2(level + 70 - hump + Math.sin(x * 0.045 + 0.7) * 10)}`;
  }
  d += ` L${W + 80},${H + 80} Z`;
  s += `<path d="${d}" fill="#fff" stroke="${C.ink}" stroke-width="9" stroke-linejoin="round"/>`;
  s += `<path d="M300,${f2(level + 110)} q120,-40 240,-30" fill="none" stroke="${C.snowS}" stroke-width="14" stroke-linecap="round"/>`;
  return s;
}

function breath(t, t0, t1) {
  if (t < t0 || t > t1) return '';
  let s = '';
  for (let i = 0; i < 3; i++) {
    const ph = ((t - t0) * 0.9 + i / 3) % 1;
    const x = 540 + 70 + ph * 160, y = 1900 - 290 * 1.3 - ph * 120;
    s += `<circle cx="${f2(x)}" cy="${f2(y)}" r="${f2(14 + ph * 40)}" fill="#fff" stroke="${C.ink}" stroke-width="4" stroke-opacity=".4" opacity="${f2(0.85 * (1 - ph))}"/>`;
  }
  return s;
}

function dot(x, y, r, sqx = 1, sqy = 1) {
  return `<g transform="translate(${f2(x)} ${f2(y)}) scale(${f2(sqx)} ${f2(sqy)})"><circle r="${f2(r)}" fill="${C.cyan}" stroke="${C.ink}" stroke-width="6"/><ellipse cx="${f2(-r * 0.32)}" cy="${f2(-r * 0.36)}" rx="${f2(r * 0.22)}" ry="${f2(r * 0.15)}" fill="#fff" opacity=".85"/></g>`;
}

function icon(name, x, y, s, color, sw = 2.2) {
  const st = `fill="none" stroke="${color}" stroke-width="${f2(sw)}" stroke-linecap="round" stroke-linejoin="round"`;
  const paths = {
    pin: `<path d="M12 21s-6-5.4-6-10.5A6 6 0 0 1 18 10.5C18 15.6 12 21 12 21z" ${st}/><circle cx="12" cy="10.5" r="2.2" ${st}/>`,
    chev: `<path d="M7 10l5 5 5-5" ${st}/>`,
    back: `<path d="M15 5l-7 7 7 7" ${st}/>`,
    sliders: `<path d="M4 7h10M18 7h2M4 17h4M12 17h8" ${st}/><circle cx="16" cy="7" r="2" ${st}/><circle cx="10" cy="17" r="2" ${st}/>`,
    home: `<path d="M4 11l8-6 8 6v8a1 1 0 0 1-1 1h-4v-5h-6v5H5a1 1 0 0 1-1-1z" ${st}/>`,
    map: `<path d="M9 4L3 6.5v13L9 17l6 2.5 6-2.5v-13L15 6.5 9 4zM9 4v13M15 6.5v13" ${st}/>`,
    heart: `<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" ${st}/>`,
    check: `<path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="${color}" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>`,
    target: `<circle cx="12" cy="12" r="7" ${st}/><circle cx="12" cy="12" r="2.5" fill="${color}"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3" ${st}/>`,
  };
  return `<g transform="translate(${f2(x)} ${f2(y)}) scale(${f2(s)})">${paths[name]}</g>`;
}

// ---------- карта города в телефоне ----------
const MAP = (() => {
  const r = rng(21); const blocks = [];
  for (let gx = -6; gx <= 6; gx++) for (let gy = -7; gy <= 7; gy++) {
    if (r() < 0.12) continue;
    blocks.push([gx * 118 + 10 + r() * 8, gy * 104 + 10 + r() * 8, 92 + r() * 6, 78 + r() * 8]);
  }
  return { blocks };
})();
const HOME = { x: 500, y: 1240 };
// метки вакансий вокруг дома: смещение, число, вид (pin — одно место, group — кружок с суммой, hot — «Срочно»)
const PINS = [
  [118, -96, '1', 'pin'], [-160, -150, '3', 'pin'], [210, 92, '2', 'pin'], [-112, 150, '5', 'pin'], [282, -230, '4', 'hot'],
  [-270, 34, '2', 'pin'], [40, -262, '12', 'group'], [-262, -300, '7', 'pin'], [320, -18, '3', 'pin'], [92, 236, '9', 'group'],
];
function cityMap(t, X0, Y0, Wd, Ht) {
  let s = `<clipPath id="mapclip"><rect x="${X0}" y="${Y0}" width="${Wd}" height="${Ht}"/></clipPath><g clip-path="url(#mapclip)">`;
  s += `<rect x="${X0}" y="${Y0}" width="${Wd}" height="${Ht}" fill="${C.land}"/>`;
  // карта плавно приближается к дому
  const z = tw(t, T.toMap[0], T.homeDrop[1] + 0.6, 0.82, 1.0, E.outCubic);
  s += `<g transform="translate(${HOME.x} ${HOME.y}) scale(${f2(z)}) rotate(-8)">`;
  s += `<path d="M-700,330 C-420,250 -300,420 -60,380 S300,250 420,330 S700,520 800,470" fill="none" stroke="${C.water}" stroke-width="110" stroke-linecap="round"/>`;
  s += `<path d="M150,-520 C260,-560 420,-500 460,-400 C500,-300 360,-250 250,-290 C140,-330 60,-460 150,-520 Z" fill="${C.park}"/>`;
  for (const [x, y, w, h] of MAP.blocks) {
    if (y > 250 && y < 470) continue; // река
    s += `<rect x="${f2(x - 59)}" y="${f2(y - 52)}" width="${f2(w)}" height="${f2(h)}" rx="8" fill="${C.block}"/>`;
  }
  for (const yy of [-300, -90, 120]) s += `<line x1="-800" y1="${yy}" x2="800" y2="${yy}" stroke="${C.roadE}" stroke-width="24"/><line x1="-800" y1="${yy}" x2="800" y2="${yy}" stroke="${C.road}" stroke-width="16"/>`;
  for (const xx of [-360, -110, 140, 380]) s += `<line x1="${xx}" y1="-900" x2="${xx}" y2="900" stroke="${C.roadE}" stroke-width="24"/><line x1="${xx}" y1="-900" x2="${xx}" y2="900" stroke="${C.road}" stroke-width="16"/>`;
  s += `<path d="M-800,-190 L800,10" stroke="${C.majorE}" stroke-width="40"/><path d="M-800,-190 L800,10" stroke="${C.major}" stroke-width="30"/>`;
  s += `<path d="M10,-900 L-40,900" stroke="${C.majorE}" stroke-width="40"/><path d="M10,-900 L-40,900" stroke="${C.major}" stroke-width="30"/>`;
  s += '</g>';
  // радар от дома
  if (t > T.homeDrop[1] - 0.1) {
    for (let i = 0; i < 3; i++) {
      const ph = ((t - T.homeDrop[1] + 0.1) * 0.75 + i / 3) % 1;
      const fade = clamp(1 - prog(t, T.card[0], T.card[1]));
      s += `<circle cx="${HOME.x}" cy="${HOME.y}" r="${f2(40 + ph * 360)}" fill="${C.cyan}" fill-opacity="${f2(0.16 * (1 - ph) * fade)}" stroke="${C.pin}" stroke-width="5" stroke-opacity="${f2(0.6 * (1 - ph) * fade)}"/>`;
    }
  }
  // метки вакансий
  PINS.forEach(([dx, dy, n, kind], i) => {
    const t0 = T.pins[i];
    if (t < t0) return;
    const tapped = i === 0 && t > T.tapPin;
    const sc = pop(t, t0, 0.3) * (tapped ? 1 + 0.25 * Math.sin(Math.PI * clamp(prog(t, T.tapPin, T.tapPin + 0.3))) : 1);
    const x = HOME.x + dx * z, y = HOME.y + dy * z;
    const rr = kind === 'group' ? 40 : 33;
    const fill = kind === 'group' ? C.ink : kind === 'hot' ? C.pinHot : C.pin;
    s += `<g transform="translate(${f2(x)} ${f2(y)}) scale(${f2(sc)})"><circle cx="3" cy="5" r="${rr + 4}" fill="#000" opacity=".25"/><circle r="${rr}" fill="${fill}" stroke="#fff" stroke-width="6"/>` +
      (tapped ? `<circle r="${rr + 10}" fill="none" stroke="${C.yellow}" stroke-width="7"/>` : '') +
      text(0, rr * 0.38, n, rr * 0.95, { w: 800, fill: '#fff', anchor: 'middle' }) + '</g>';
    if (i === 0) PH.pin = { x, y };
  });
  // дом падает на карту
  if (t >= T.homeDrop[0]) {
    const u = prog(t, T.homeDrop[0], T.homeDrop[1]);
    const y = lerp(HOME.y - 420, HOME.y, E.outBounce(u));
    const sh = clamp(u * 1.4);
    s += `<ellipse cx="${HOME.x}" cy="${HOME.y + 40}" rx="${f2(34 * sh)}" ry="${f2(10 * sh)}" fill="#000" opacity=".25"/>`;
    s += `<g transform="translate(${HOME.x} ${f2(y)})"><circle r="50" fill="#fff" stroke="${C.ink}" stroke-width="7"/>${houseIcon(0, 2, 1.25)}</g>`;
  }
  return s + '</g>';
}

// ---------- телефон с приложением ----------
const PH = { x: 130, y: 560, w: 820, h: 1460, r: 84, bez: 18 };
function chipRow(x, y, items) {
  // items: [label|null, icon|null, on]; возвращает svg и координаты чипов
  let cx = x, s = ''; const boxes = [];
  for (const [label, ic, on] of items) {
    const w = label ? tw_(label, 29, 600, 'VU') + (ic ? 100 : 56) : 78;
    s += `<rect x="${f2(cx)}" y="${y}" width="${f2(w)}" height="74" rx="37" fill="${on ? '#fff' : 'none'}" stroke="${on ? '#fff' : C.card2}" stroke-width="3"/>`;
    if (ic) s += icon(ic, label ? cx + 26 : cx + 18, y + 16, 1.75, on ? C.ink : '#fff');
    if (label) s += text(cx + (ic ? 74 : 28), y + 47, label, 29, { w: 600, fill: on ? C.ink : '#fff' });
    boxes.push({ x: cx, y, w, h: 74 });
    cx += w + 14;
  }
  return { s, boxes };
}
function feedCard(t, cd, x0, x1, y, t0, { dist = null } = {}) {
  if (t < t0) return '';
  const u = E.outBack(prog(t, t0, t0 + 0.42));
  const op = clamp(prog(t, t0, t0 + 0.18));
  const yy = y + (1 - u) * 240, h = 270;
  let s = `<g opacity="${f2(op)}"><rect x="${x0}" y="${f2(yy)}" width="${x1 - x0}" height="${h}" rx="32" fill="${C.card}" stroke="#2E373C" stroke-width="3"/>`;
  s += `<rect x="${x0 + 26}" y="${f2(yy + 28)}" width="80" height="80" rx="20" fill="#fff"/>` + text(x0 + 66, yy + 82, cd[4], 40, { w: 800, fill: C.ink, anchor: 'middle' });
  s += text(x0 + 128, yy + 64, cd[0], fit(cd[0], 40, 800, 'VU', x1 - x0 - 220), { w: 800, fill: '#fff' });
  s += text(x0 + 128, yy + 104, cd[1], 27, { w: 500, fill: C.grey });
  s += icon('heart', x1 - 68, yy + 30, 1.8, C.grey);
  s += text(x0 + 28, yy + 180, cd[2], 44, { w: 800, fill: '#fff' });
  s += text(x0 + 28, yy + 236, dist || cd[3], 26, { w: 500, fill: C.grey });
  return s + '</g>';
}
function phoneUI(t, ox, oy, sc) {
  const sx = PH.x + PH.bez, sy = PH.y + PH.bez, sw = PH.w - 2 * PH.bez, sh = PH.h - 2 * PH.bez;
  let s = `<g transform="translate(${f2(540 + ox)} ${f2(1290 + oy)}) scale(${f2(sc)}) translate(-540 -1290)">`;
  s += `<rect x="${PH.x + 12}" y="${PH.y + 16}" width="${PH.w}" height="${PH.h}" rx="${PH.r}" fill="${C.ink}" opacity=".9"/>`;
  s += `<rect x="${PH.x}" y="${PH.y}" width="${PH.w}" height="${PH.h}" rx="${PH.r}" fill="#0D1113" stroke="${C.ink}" stroke-width="8"/>`;
  s += `<clipPath id="scr"><rect x="${sx}" y="${sy}" width="${sw}" height="${sh}" rx="${PH.r - 16}"/></clipPath>`;
  s += `<g clip-path="url(#scr)"><rect x="${sx}" y="${sy}" width="${sw}" height="${sh}" fill="${C.screen}"/>`;
  const X0 = sx + 38, X1 = sx + sw - 38;
  const mapU = E.inOutCubic(prog(t, T.toMap[0], T.toMap[1])); // 0 — лента, 1 — карта

  // ===== лента =====
  if (mapU < 1) {
    s += `<g transform="translate(${f2(-mapU * 260)} 0)" opacity="${f2(1 - mapU)}">`;
    s += `<image href="${LOGO}" x="${X0}" y="${sy + 92}" width="236" height="56.7"/>`;
    const tgx = X1 - 170, ruOn = LANG === 'ru';
    s += `<rect x="${tgx}" y="${sy + 88}" width="170" height="66" rx="18" fill="${C.card2}"/>`;
    s += `<rect x="${ruOn ? tgx + 6 : tgx + 87}" y="${sy + 94}" width="77" height="54" rx="14" fill="${C.screen}"/>`;
    s += text(tgx + 44, sy + 131, 'RU', 26, { w: 700, fill: ruOn ? '#fff' : C.grey, anchor: 'middle' }) + text(tgx + 126, sy + 131, 'KZ', 26, { w: 700, fill: ruOn ? C.grey : '#fff', anchor: 'middle' });
    const cy = sy + 214;
    s += icon('pin', X0 - 4, cy - 34, 2.0, C.cyan) + text(X0 + 50, cy, L.city, 40, { w: 700, fill: '#fff' });
    s += icon('chev', X0 + 60 + tw_(L.city, 40, 700, 'VU'), cy - 30, 1.7, C.grey);
    const homeOn = t > T.tapHome - 0.02 && t < T.tapHome + 0.25;
    const row = chipRow(X0, sy + 262, [[null, 'sliders', false], [L.near, 'home', homeOn], [L.mapChip, 'map', false]]);
    s += row.s; PH.chipHome = { x: row.boxes[1].x + row.boxes[1].w / 2, y: row.boxes[1].y + 37 };
    const n = tw(t, T.count[0], T.count[1], 0, 2518, E.outCubic);
    s += text(X0, sy + 390, L.count(Math.round(n / 10) * 10), 30, { w: 600, fill: C.grey });
    L.feed.forEach((cd, i) => { s += feedCard(t, cd, X0, X1, sy + 420 + i * 292, T.cards[i]); });
    s += '</g>';
    // шторка «Где вы живёте?»
    if (t >= T.sheet[0]) {
      const u = E.outCubic(prog(t, T.sheet[0], T.sheet[1]));
      const down = E.inCubic(prog(t, T.toMap[0] - 0.1, T.toMap[0] + 0.2));
      s += `<rect x="${sx}" y="${sy}" width="${sw}" height="${sh}" fill="#000" opacity="${f2(0.5 * u * (1 - down))}"/>`;
      const top = lerp(sy + sh + 20, 1180, u) + down * 800;
      s += `<g><rect x="${sx}" y="${f2(top)}" width="${sw}" height="900" rx="44" fill="#F3F6F7"/><rect x="${540 - 50}" y="${f2(top + 18)}" width="100" height="10" rx="5" fill="#C9D1D5"/>`;
      s += text(X0, top + 104, L.sheet.title, 50, { w: 800, fam: 'VD', fill: C.ink });
      s += text(X0, top + 156, L.sheet.hint, 29, { w: 500, fill: '#5E6A70' });
      const bx = X0, by = top + 200, bw = X1 - X0, bh = 104;
      const done = t >= T.located;
      const press = 1 - 0.05 * Math.sin(Math.PI * clamp(prog(t, T.tapLocate - 0.03, T.tapLocate + 0.12)));
      const du = done ? E.outBack(prog(t, T.located, T.located + 0.3)) : 0;
      s += `<g transform="translate(${f2(bx + bw / 2)} ${f2(by + bh / 2)}) scale(${f2(press)})">`;
      s += `<rect x="${f2(-bw / 2)}" y="${-bh / 2}" width="${bw}" height="${bh}" rx="28" fill="${done ? C.green : C.pin}"/>`;
      if (done) {
        const lw = tw_(L.sheet.done, 36, 800, 'VU');
        s += `<g transform="scale(${f2(clamp(du, 0, 1.1))})">` + icon('check', -lw / 2 - 40, -22, 1.9, C.ink) + text(-lw / 2 + 14, 13, L.sheet.done, 36, { w: 800, fill: C.ink }) + '</g>';
      } else {
        const fz = fit(L.sheet.btn, 32, 700, 'VU', bw - 130);
        const lw = tw_(L.sheet.btn, fz, 700, 'VU');
        s += icon('pin', -lw / 2 - 52, -24, 2.0, '#fff', 2.4) + text(-lw / 2 + 2, 11, L.sheet.btn, fz, { w: 700, fill: '#fff' });
      }
      s += '</g>';
      PH.locate = { x: bx + bw / 2, y: by + bh / 2 };
      s += text(540, by + bh + 64, L.sheet.or, 28, { w: 500, fill: '#7B868C', anchor: 'middle' });
      s += '</g>';
    }
  }

  // ===== карта =====
  if (mapU > 0) {
    s += `<g transform="translate(${f2((1 - mapU) * 400)} 0)" opacity="${f2(clamp(mapU * 1.4))}">`;
    const mapTop = sy + 300;
    s += cityMap(t, sx, mapTop, sw, sh - 300 + 40);
    s += `<rect x="${sx}" y="${sy}" width="${sw}" height="300" fill="${C.screen}"/>`;
    s += icon('back', X0 - 10, sy + 84, 2.1, '#fff', 2.6) + text(X0 + 52, sy + 128, L.mapTitle, fit(L.mapTitle, 42, 800, 'VD', X1 - X0 - 60), { w: 800, fam: 'VD', fill: '#fff' });
    const row = chipRow(X0, sy + 186, [[L.city, 'pin', false], [L.nearOn, 'home', true]]);
    s += row.s;
    // карточка вакансии рядом с домом
    if (t >= T.card[0]) {
      const u = E.outBack(prog(t, T.card[0], T.card[1]));
      const ch = 470, top = lerp(sy + sh + 30, 1904 - ch, u);
      const cd = L.job;
      s += `<g><rect x="${sx + 16}" y="${f2(top)}" width="${sw - 32}" height="${ch + 60}" rx="40" fill="${C.card}" stroke="#2E373C" stroke-width="3"/>`;
      s += `<rect x="${X0}" y="${f2(top + 34)}" width="84" height="84" rx="20" fill="#fff"/>` + text(X0 + 42, top + 90, cd[4], 42, { w: 800, fill: C.ink, anchor: 'middle' });
      s += text(X0 + 110, top + 72, cd[0], 44, { w: 800, fill: '#fff' }) + text(X0 + 110, top + 112, cd[1], 28, { w: 500, fill: C.grey });
      s += text(X0, top + 196, cd[2], 48, { w: 800, fill: '#fff' });
      // «Меньше 1 км от дома» — подсветка маркером
      const hl = clamp(prog(t, T.mark, T.mark + 0.4));
      const dz = fit(cd[3], 34, 800, 'VU', X1 - X0 - 80);
      const dw = tw_(cd[3], dz, 800, 'VU') + 86;
      s += `<rect x="${X0}" y="${f2(top + 228)}" width="${f2(dw)}" height="70" rx="20" fill="${C.card2}"/>`;
      if (hl > 0) s += `<rect x="${X0}" y="${f2(top + 228)}" width="${f2(dw * hl)}" height="70" rx="20" fill="${C.yellow}"/>`;
      s += houseIcon(X0 + 38, top + 262, 0.8) + text(X0 + 70, top + 275, cd[3], dz, { w: 800, fill: hl > 0.6 ? C.ink : C.cyan });
      // кнопка отклика
      let bl = L.apply, bw = tw_(L.apply, 32, 700, 'VU') + 72, bfill = C.cyan, chk = 0;
      const bsc = 1 - 0.08 * Math.sin(Math.PI * clamp(prog(t, T.tapApply - 0.03, T.tapApply + 0.12)));
      if (t >= T.sent) {
        const u2 = E.outBack(prog(t, T.sent, T.sent + 0.3));
        bw = lerp(bw, tw_(L.sent, 32, 700, 'VU') + 120, clamp(u2, 0, 1.05)); bl = L.sent; bfill = C.green; chk = 1;
      }
      const bx = X0, by = top + 330, bh = 92;
      s += `<g transform="translate(${f2(bx + bw / 2)} ${f2(by + bh / 2)}) scale(${f2(bsc)})"><rect x="${f2(-bw / 2)}" y="${-bh / 2}" width="${f2(bw)}" height="${bh}" rx="26" fill="${bfill}"/>`;
      s += chk ? icon('check', -bw / 2 + 24, -22, 1.8, C.ink) + text(-bw / 2 + 72, 12, bl, 32, { w: 700, fill: C.ink }) : text(0, 12, bl, 32, { w: 700, fill: C.ink, anchor: 'middle' });
      s += '</g></g>';
      PH.apply = { x: bx + 140, y: by + bh / 2 };
    }
    s += '</g>';
  }
  // статус-бар
  s += text(X0 + 10, sy + 50, '9:41', 28, { w: 700, fill: '#fff' });
  s += `<rect x="${540 - 70}" y="${sy + 18}" width="140" height="40" rx="20" fill="#000"/>`;
  s += `<rect x="${X1 - 62}" y="${sy + 30}" width="46" height="22" rx="6" fill="none" stroke="#fff" stroke-width="3"/><rect x="${X1 - 58}" y="${sy + 34}" width="32" height="14" rx="3" fill="#fff"/>`;
  s += '</g>';
  s += `<rect x="${PH.x}" y="${PH.y}" width="${PH.w}" height="${PH.h}" rx="${PH.r}" fill="none" stroke="${C.ink}" stroke-width="8"/>`;
  return s + '</g>';
}

// рука героя: заходит снизу справа и нажимает по очереди «Рядом с домом», «Я дома», метку, «Откликнуться»
function fingerAt(t) {
  const off = { x: 1180, y: 2150 };
  const k = [
    [T.tapHome - 0.5, off], [T.tapHome, PH.chipHome], [T.tapLocate, PH.locate], [T.tapLocate + 0.55, off],
    [T.tapPin - 0.5, off], [T.tapPin, PH.pin], [T.tapApply, PH.apply], [T.tapApply + 0.7, off],
  ];
  if (t < k[0][0] || t > k[k.length - 1][0]) return null;
  for (let i = 1; i < k.length; i++) {
    const [ta, a] = k[i - 1], [tb, b] = k[i];
    if (t > tb) continue;
    if (!a || !b) return null;
    const u = E.inOutCubic(prog(t, Math.max(ta, tb - 0.42), tb));
    return { x: lerp(a.x, b.x, u), y: lerp(a.y, b.y, u) };
  }
  return null;
}
function finger(t) {
  const p = fingerAt(t);
  if (!p) return '';
  let press = 0, s = '';
  for (const tt of [T.tapHome, T.tapLocate, T.tapPin, T.tapApply]) {
    press = Math.max(press, Math.sin(Math.PI * clamp(prog(t, tt - 0.05, tt + 0.12))));
    if (t > tt && t < tt + 0.45) { const ru = prog(t, tt, tt + 0.45); s += `<circle cx="${f2(p.x - 10)}" cy="${f2(p.y)}" r="${f2(36 + 110 * ru)}" fill="none" stroke="#fff" stroke-width="${f2(11 * (1 - ru))}" opacity="${f2(1 - ru)}"/>`; }
  }
  const hx = p.x + 40, hy = p.y + 38 + press * 10;
  const ax = hx + 260, ay = hy + 520;
  const d = `M${f2(ax)},${f2(ay)} Q${f2(hx + 220)},${f2(hy + 160)} ${f2(hx + 34)},${f2(hy + 40)}`;
  s += `<path d="${d}" fill="none" stroke="${C.ink}" stroke-width="104" stroke-linecap="round"/><path d="${d}" fill="none" stroke="${C.orange}" stroke-width="80" stroke-linecap="round"/>`;
  s += `<g transform="translate(${f2(hx)} ${f2(hy)}) rotate(-28) scale(${f2(1.3 * (1 - 0.08 * press))})">` +
    `<rect x="-17" y="-92" width="34" height="96" rx="17" fill="${C.skin}" stroke="${C.ink}" stroke-width="8"/>` +
    `<ellipse cx="8" cy="22" rx="46" ry="42" fill="${C.skin}" stroke="${C.ink}" stroke-width="8"/>` +
    `<rect x="-14" y="-40" width="28" height="44" fill="${C.skin}"/>` +
    `<path d="M-24,4 q14,-8 30,0 M-20,24 q16,-8 34,0" fill="none" stroke="${C.ink}" stroke-width="6" stroke-linecap="round" opacity=".5"/></g>`;
  return s;
}

// ---------- улица: дом и кафе ----------
const GROUND = 1600;
function house(x) {
  let s = `<g transform="translate(${x} ${GROUND})">`;
  s += `<rect x="-130" y="-470" width="60" height="120" fill="#8C5A44" stroke="${C.ink}" stroke-width="8"/>`; // труба
  for (let i = 0; i < 3; i++) { const ph = (i / 3 + (window.__t || 0) * 0.5) % 1; s += `<circle cx="${f2(-100 - ph * 40)}" cy="${f2(-490 - ph * 170)}" r="${f2(18 + ph * 30)}" fill="#fff" stroke="${C.ink}" stroke-width="5" opacity="${f2(1 - ph)}"/>`; }
  s += `<rect x="-150" y="-330" width="300" height="330" fill="${C.paper}" stroke="${C.ink}" stroke-width="9"/>`;
  s += `<path d="M-190,-310 L0,-500 L190,-310 Z" fill="${C.orange}" stroke="${C.ink}" stroke-width="9" stroke-linejoin="round"/>`;
  s += `<path d="M-160,-330 C-120,-360 -60,-420 0,-470 C60,-420 120,-360 160,-330 C110,-345 60,-380 0,-420 C-60,-380 -110,-345 -160,-330 Z" fill="#fff" stroke="${C.ink}" stroke-width="6" stroke-linejoin="round"/>`;
  s += `<rect x="-115" y="-250" width="100" height="90" rx="10" fill="${C.yellow}" stroke="${C.ink}" stroke-width="7"/><path d="M-65,-250 v90 M-115,-205 h100" stroke="${C.ink}" stroke-width="5"/>`;
  s += `<rect x="25" y="-190" width="90" height="190" rx="10" fill="${C.teal}" stroke="${C.ink}" stroke-width="8"/><circle cx="96" cy="-95" r="8" fill="${C.yellow}"/>`;
  return s + '</g>';
}
function cafe(x, t) {
  let s = `<g transform="translate(${x} ${GROUND})">`;
  s += `<rect x="-200" y="-470" width="400" height="470" fill="#fff" stroke="${C.ink}" stroke-width="9"/>`;
  s += `<rect x="-200" y="-470" width="400" height="80" fill="${C.ink}"/>` + text(0, -413, L.cafe, 52, { w: 900, fam: 'VD', fill: C.cyan, anchor: 'middle' });
  // полосатый козырёк
  let aw = '';
  for (let i = 0; i < 8; i++) aw += `<path d="M${-220 + i * 55},-390 h55 v52 a27.5,27.5 0 0 1 -55,0 Z" fill="${i % 2 ? '#fff' : C.cyan}" stroke="${C.ink}" stroke-width="6"/>`;
  s += aw;
  s += `<rect x="10" y="-280" width="170" height="160" rx="12" fill="${C.yellow}" stroke="${C.ink}" stroke-width="7"/>`;
  // листок «Требуется повар» в окне
  s += `<g transform="translate(95 -200) rotate(-4)"><rect x="-70" y="-50" width="140" height="100" rx="6" fill="#fff" stroke="${C.ink}" stroke-width="5"/>` + text(0, -6, L.wanted[0], fit(L.wanted[0], 26, 800, 'VU', 124), { w: 800, anchor: 'middle' }) + text(0, 28, L.wanted[1], 26, { w: 800, fill: C.red, anchor: 'middle' }) + '</g>';
  // дверь открывается, когда герой подходит
  const open = clamp(prog(t, T.bell - 0.1, T.bell + 0.25));
  const dx = -175;
  s += `<rect x="${dx}" y="-250" width="140" height="250" fill="#6B4A2E" stroke="${C.ink}" stroke-width="8"/>`;
  if (open > 0) s += `<rect x="${dx + 4}" y="-246" width="132" height="242" fill="#FFE9A8"/>`;
  s += `<rect x="${dx}" y="-250" width="${f2(140 * (1 - 0.8 * open))}" height="250" fill="${C.orange}" stroke="${C.ink}" stroke-width="8"/>`;
  if (open < 0.6) s += `<circle cx="${f2(dx + 140 * (1 - 0.8 * open) - 22)}" cy="-120" r="9" fill="${C.ink}"/>`;
  return s + '</g>';
}

// ---------- конфетти ----------
const CONF = (() => {
  const r = rng(7); const a = [];
  for (let i = 0; i < 110; i++) {
    const ang = -Math.PI / 2 + (r() - 0.5) * 2.4;
    const sp = 1100 + r() * 1500;
    a.push({ vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp, rot: r() * 360, vr: (r() - 0.5) * 900, c: [C.cyan, C.orange, C.yellow, '#fff', '#FF6B6B', '#9775FA', C.green][i % 7], w: 16 + r() * 18, h: 26 + r() * 22, ph: r() * 6, shape: r() < 0.3 ? 'c' : 'r' });
  }
  return a;
})();
function confetti(t, t0, ox, oy) {
  if (t < t0) return '';
  const dt = t - t0; let s = '';
  for (const p of CONF) {
    const drag = 1 - Math.exp(-2.2 * dt);
    const x = ox + p.vx / 2.2 * drag + wob(t, 1.3, 40, p.ph);
    const y = oy + p.vy / 2.2 * drag + 520 * dt * dt * 0.9 + 260 * dt;
    if (y > H + 80) continue;
    const flip = Math.cos(t * 9 + p.ph);
    s += p.shape === 'c'
      ? `<circle cx="${f2(x)}" cy="${f2(y)}" r="${f2(p.w * 0.55)}" fill="${p.c}" stroke="${C.ink}" stroke-width="3"/>`
      : `<g transform="translate(${f2(x)} ${f2(y)}) rotate(${f2(p.rot + p.vr * dt)}) scale(1 ${f2(flip)})"><rect x="${f2(-p.w / 2)}" y="${f2(-p.h / 2)}" width="${f2(p.w)}" height="${f2(p.h)}" rx="3" fill="${p.c}" stroke="${C.ink}" stroke-width="3"/></g>`;
  }
  return s;
}

// ---------- фоновые узоры ----------
function defs() {
  return `<defs>
  <pattern id="dots" width="44" height="44" patternUnits="userSpaceOnUse"><circle cx="22" cy="22" r="3" fill="${C.ink}" opacity=".07"/></pattern>
  <pattern id="plus" width="90" height="90" patternUnits="userSpaceOnUse"><path d="M45 35v20M35 45h20" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".45"/></pattern>
  <pattern id="grid" width="80" height="80" patternUnits="userSpaceOnUse"><path d="M80 0H0V80" fill="none" stroke="#fff" stroke-width="2" opacity=".05"/></pattern>
  <radialGradient id="vig" cx="50%" cy="45%" r="75%"><stop offset="50%" stop-color="#2F6FB0" stop-opacity="0"/><stop offset="100%" stop-color="#2F6FB0" stop-opacity=".45"/></radialGradient>
  </defs>`;
}

// ---------- кадр ----------
function frame(t) {
  uid = 0; window.__t = t;
  let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">` + defs();
  const shk = t > T.dot[1] && t < T.dot[1] + 0.35 ? Math.exp(-(t - T.dot[1]) * 12) : 0;
  s += `<g transform="translate(${f2(wob(t, 23, 14 * shk))} ${f2(wob(t, 19, 10 * shk, 1))})">`;

  // ===== ЧАСТЬ 1: зима =====
  if (t < T.expand[1] + 0.05) {
    // небо холодеет: с бумажного на ледяное
    const cold = clamp(prog(t, T.routeOut[0], T.thermo[1]));
    s += `<rect x="-80" y="-80" width="${W + 160}" height="${H + 160}" fill="${mix(C.paper, C.ice, cold)}"/><rect x="-80" y="-80" width="${W + 160}" height="${H + 160}" fill="url(#dots)"/>`;
    const freeze = clamp(prog(t, T.thermo[0], T.snow[0] + 0.5)) * (1 - clamp(prog(t, T.dot[1], T.dot[1] + 0.4)));
    if (freeze > 0) s += `<rect x="-80" y="-80" width="${W + 160}" height="${H + 160}" fill="url(#vig)" opacity="${f2(freeze)}"/>`;
    const blizzard = clamp(prog(t, T.snow[0], T.snow[0] + 0.6)) * (1 - clamp(prog(t, T.seen, T.seen + 0.6)));
    const melted = clamp(prog(t, T.dot[1], T.dot[1] + 0.3));
    s += snowfall(t, 0.45 + 0.55 * blizzard - 0.3 * melted, 0.15 + 0.8 * blizzard);
    s += busStop();
    s += ground(1660, t);

    // герой
    const ho = { t, sq: wob(t, 0.9, 0.012), ly: 0.75, lx: wob(t, 0.3, 0.15) };
    const blinks = [1.1, T.thermo[0] + 0.5, T.bus2[0] - 0.3, T.carrot + 0.4];
    let open = 1; for (const b of blinks) if (t > b && t < b + 0.14) open = 1 - Math.sin(Math.PI * (t - b) / 0.14);
    ho.open = open;
    const P = T.routeOut[0];
    const frozen = clamp(prog(t, T.thermo[0], T.thermo[1] + 0.6)) * (1 - melted);
    ho.skin = mix(C.skin, C.cold, frozen * 0.85);
    ho.frost = frozen;
    if (t < 1.2) { ho.mouth = 'smile'; ho.cheeks = 0.7; }
    else if (t < P) { ho.mouth = 'o'; ho.mo = tw(t, 1.2, 1.5, 0.5, 1); ho.eye = tw(t, 1.2, 1.5, 1, 1.2, E.outBack); ho.ly = -0.6; ho.browY = -8; }
    else if (t < T.snow[0]) {
      ho.mouth = 'teeth'; ho.chatter = 1; ho.arms = 'hug'; ho.shake = 1.4; ho.brow = -0.6; ho.eye = 1.05;
      ho.lx = t > T.bus1[0] && t < T.bus1[1] + 0.2 ? lerp(-0.9, 0.9, prog(t, T.bus1[0], T.bus1[1])) : t > T.bus2[0] && t < T.bus2[1] + 0.2 ? lerp(-0.9, 0.9, prog(t, T.bus2[0], T.bus2[1])) : wob(t, 0.8, 0.4);
      ho.x = 540 + wob(t, 17, 5); ho.ly = 0.2;
    } else if (t < T.dot[1] - 0.05) {
      ho.mouth = 'flat'; ho.arms = 'hug'; ho.brow = -0.8; ho.open = Math.min(open, tw(t, T.snow[0], T.seen, 1, 0.45)); ho.ly = 0.6; ho.lx = 0;
      ho.snowcap = clamp(prog(t, T.snow[0] + 0.3, T.snow[1]));
      ho.carrot = pop(t, T.carrot, 0.35);
    } else { // удар точки: снег слетает, взгляд вверх
      ho.mouth = 'o'; ho.mo = 0.8; ho.eye = 1.2; ho.browY = -10; ho.ly = -1; ho.lx = 0; ho.arms = 'up';
      ho.sq = 0.06 - 0.16 * Math.sin(Math.PI * clamp(prog(t, T.dot[1], T.dot[1] + 0.22)));
      if (t > T.dotUp[0] + 0.15) { ho.mouth = 'smile'; ho.cheeks = 0.6; ho.ly = tw(t, T.dotUp[0], T.dotUp[1], -1, -0.9); }
    }
    s += hero(ho);
    s += breath(t, T.thermo[0], T.snow[0] + 0.6);

    // сугроб растёт и разлетается от удара точки
    const lvl = lerp(H + 120, 1560, E.inOutCubic(prog(t, T.snow[0] + 0.1, T.snow[1])));
    s += snowMound(t, lvl, t > T.dot[1] ? prog(t, T.dot[1], T.dot[1] + 0.55) : 0);
    if (t > T.carrot && t < T.dot[1]) { // угольки-пуговицы снеговика
      const cu = pop(t, T.carrot + 0.12, 0.3);
      for (const [cx, cy] of [[540, 1720], [540, 1830]]) s += `<circle cx="${cx}" cy="${cy}" r="${f2(22 * cu)}" fill="${C.ink}"/>`;
    }
    // морковка слетает
    if (t > T.dot[1] && t < T.dot[1] + 0.8) {
      const u = t - T.dot[1];
      s += `<g transform="translate(${f2(536 + 700 * u)} ${f2(1474 - 900 * u + 1800 * u * u)}) rotate(${f2(u * 900)})"><path d="M0,-14 L92,4 L0,14 Z" fill="${C.orange}" stroke="${C.ink}" stroke-width="7" stroke-linejoin="round" transform="scale(1.3)"/></g>`;
    }

    // предметы поверх героя
    s += routeCard(t);
    s += thermometer(t);
    s += clock(t);
    s += bus(t, T.bus1, '12', 1);
    s += bus(t, T.bus2, '37', -1);

    // точка vacante
    if (t >= T.dot[0]) {
      let x = 540, y, r = 40, sqx = 1, sqy = 1;
      const land = 1900 - 640 * 1.3 - 38 * 1.3 - r + 6 - (t < T.dot[1] + 0.05 ? 92 : 0); // на снежную шапку
      if (t < T.dot[1]) { const u = prog(t, T.dot[0], T.dot[1]); y = lerp(-80, land, u * u); sqx = 0.88; sqy = 1.14; }
      else if (t < T.dotUp[0]) { y = land + 8; const u = prog(t, T.dot[1], T.dotUp[0]); sqx = 1.35 - 0.35 * u; sqy = 0.7 + 0.3 * u; }
      else { y = lerp(land, 820, E.outCubic(prog(t, T.dotUp[0], T.dotUp[1]))) + (t > T.dotUp[1] ? wob(t - T.dotUp[1], 1.8, 10) : 0); const pu = t > T.dotUp[1] ? 1 + 0.06 * Math.sin((t - T.dotUp[1]) * 14) : 1; sqx = pu; sqy = pu; }
      if (t >= T.expand[0]) { const u = E.inCubic(prog(t, T.expand[0], T.expand[1])); r = lerp(40, 1450, u); sqx = sqy = 1; y = lerp(y, 820, u); }
      if (t < T.expand[0]) {
        if (t > T.dotUp[1] - 0.1) for (let i = 0; i < 6; i++) { const a = i / 6 * Math.PI * 2 + t * 2; const rr = 78 + 8 * Math.sin(t * 9 + i); s += `<path d="M${f2(x + Math.cos(a) * rr)},${f2(y + Math.sin(a) * rr)} l${f2(Math.cos(a) * 20)},${f2(Math.sin(a) * 20)}" stroke="${C.ink}" stroke-width="7" stroke-linecap="round"/>`; }
        s += dot(x, y, r, sqx, sqy);
      } else s += `<circle cx="${x}" cy="${f2(y)}" r="${f2(r)}" fill="${C.cyan}"/>`;
    }
  }

  // ===== ЧАСТЬ 2: приложение и прогулка (циан) =====
  if (t >= T.expand[1] && t < T.wipe[1] + 0.05) {
    s += `<rect x="-80" y="-80" width="${W + 160}" height="${H + 160}" fill="${C.cyan}"/><rect x="-80" y="-80" width="${W + 160}" height="${H + 160}" fill="url(#plus)"/>`;
    // улица появляется, когда телефон уходит
    if (t >= T.phoneOut[0]) {
      const su = E.outBack(prog(t, T.phoneOut[0] + 0.05, T.street + 0.35));
      const lift = (1 - clamp(su, 0, 1.2)) * 700;
      s += `<g transform="translate(0 ${f2(lift)})">`;
      s += snowfall(t, 0.35, 0.05);
      s += house(210) + cafe(850, t) + ground(GROUND, t);
      // следы на снегу
      const wu = prog(t, T.walk[0], T.walk[1]);
      const hx = lerp(330, 745, E.inOutCubic(wu));
      for (let fx = 340; fx < hx - 40; fx += 52) s += `<ellipse cx="${fx}" cy="${GROUND + 30 + ((fx / 52) % 2 ? 14 : 0)}" rx="16" ry="7" fill="${C.snowS}" stroke="${C.ink}" stroke-width="3" stroke-opacity=".3"/>`;
      s += '</g>';
      // герой идёт от дома к кафе
      if (t >= T.street) {
        const jt = t - T.heroJump[0];
        const jump = jt > 0 ? Math.abs(Math.sin(jt * Math.PI * 2.1)) * 110 * Math.exp(-jt * 0.8) : 0;
        const phase = (t - T.walk[0]) * 2 * Math.PI * 1.7;
        const walking = t > T.walk[0] && t < T.walk[1];
        const bob = walking ? Math.abs(Math.sin(phase)) * 14 : 0;
        const hs = 0.62;
        const yy = GROUND + 6 - 190 * hs - bob - jump + lift;
        const happy = t > T.heroJump[0];
        const hat = t > T.confetti ? Math.max(0, Math.sin(clamp(prog(t, T.confetti, T.confetti + 0.7)) * Math.PI)) : 0;
        s += hero({ t, x: hx, y: yy, s: hs, rot: walking ? Math.sin(phase) * 2.5 : 0, legs: walking ? phase : 0,
          arms: happy ? 'up' : 'swing', happy, mouth: happy ? 'grin' : 'smile', cheeks: 1, lx: 0.8, ly: 0, hat, hatRot: hat * 16 });
      }
      s += confetti(t, T.confetti, 760, 1150);
    }
    // телефон
    if (t >= T.phoneIn[0] && t < T.phoneOut[1]) {
      const u = E.outBack(prog(t, T.phoneIn[0], T.phoneIn[1]));
      let oy = (1 - clamp(u, 0, 1)) * 400, sc = 0.55 + 0.45 * u;
      if (t > T.phoneOut[0]) { const v = E.inBack(prog(t, T.phoneOut[0], T.phoneOut[1])); oy = v * 1500; }
      s += phoneUI(t, 0, oy, sc);
      s += finger(t);
    }
    if (t >= T.wipe[0]) { const u = E.inCubic(prog(t, T.wipe[0], T.wipe[1])); s += `<circle cx="760" cy="1250" r="${f2(lerp(0, 1700, u))}" fill="${C.ink}"/>`; }
  }

  // ===== ЧАСТЬ 3: концовка (графит) =====
  if (t >= T.wipe[1]) {
    s += `<rect x="-80" y="-80" width="${W + 160}" height="${H + 160}" fill="${C.ink}"/><rect x="-80" y="-80" width="${W + 160}" height="${H + 160}" fill="url(#grid)"/>`;
    const e = T.end;
    const lu = pop(t, e, 0.5);
    if (lu > 0) s += `<g transform="translate(540 820) scale(${f2(lu)})"><image href="${LOGO}" x="-400" y="-96" width="800" height="192"/></g>`;
    const u2 = pop(t, e + 0.22, 0.4);
    if (u2 > 0) s += `<g transform="translate(540 1010) scale(${f2(u2)})">` + text(0, 0, 'vacante.kz', 88, { w: 900, fam: 'VD', fill: C.cyan, anchor: 'middle' }) + '</g>';
    const u3 = clamp(prog(t, e + 0.4, e + 0.75));
    if (u3 > 0) s += `<g opacity="${f2(u3)}" transform="translate(0 ${f2((1 - E.outCubic(u3)) * 30)})">` + text(540, 1118, L.endLine, fit(L.endLine, 60, 900, 'VD', 940), { w: 900, fam: 'VD', fill: '#fff', anchor: 'middle' }) + '</g>';
    const u4 = pop(t, e + 0.6, 0.4);
    if (u4 > 0) {
      const pw = tw_(L.endPill, 48, 900) + 110;
      const ctaT = vd('v9') ? T.vo.v9 + vd('v9') - 1.5 : e + 1.0;
      const pulse = 1 + 0.06 * Math.max(0, Math.sin(Math.PI * clamp(prog(t, ctaT, ctaT + 0.35)))) + 0.03 * Math.max(0, Math.sin((t - e - 1.0) * 5));
      s += `<g transform="translate(540 1240) scale(${f2(u4 * pulse)})"><rect x="${f2(-pw / 2 + 8)}" y="-46" width="${f2(pw)}" height="104" rx="52" fill="#000" opacity=".45"/><rect x="${f2(-pw / 2)}" y="-54" width="${f2(pw)}" height="104" rx="52" fill="${C.cyan}"/>` + text(0, 15, L.endPill, 48, { w: 900, fam: 'VD', fill: C.ink, anchor: 'middle' }) + '</g>';
    }
    const mu = clamp(prog(t, e + 0.8, e + 1.2));
    if (mu > 0) {
      const line = L.cities.join('  ·  ') + '  ·  ';
      const lw = tw_(line, 38, 700, 'VU');
      const off = ((t - e) * 120) % lw;
      s += `<g opacity="${f2(0.75 * mu)}">` + text(-off, 1372, line + line + line, 38, { w: 700, fill: '#8FA3AD' }) + '</g>';
    }
    const hu = E.outBack(prog(t, e + 0.3, e + 0.75));
    if (hu > 0) {
      const blink = (t > e + 1.6 && t < e + 1.74) ? 1 - Math.sin(Math.PI * (t - e - 1.6) / 0.14) : 1;
      s += hero({ t, x: 540, y: lerp(2600, 2080, hu), s: 0.95, arms: 'wave', wave: t * 9, mouth: 'smile', cheeks: 0.8, ly: -0.3, open: blink });
    }
    if (t > e + 0.35) for (let i = 0; i < 3; i++) { const ph = (t * 0.9 + i / 3) % 1; const a = -2.2 + i * 0.5; s += `<path d="M${f2(166 + Math.cos(a) * (40 + ph * 50))},${f2(888 + Math.sin(a) * (40 + ph * 50))} l${f2(Math.cos(a) * 18)},${f2(Math.sin(a) * 18)}" stroke="${C.cyan}" stroke-width="6" stroke-linecap="round" opacity="${f2(1 - ph)}"/>`; }
  }

  s += '</g>'; // тряска

  if (COVER) return s + caption(L.cover, 2.0, [0, 99], { y: 380, size: 88, accentLine: 1 }) + '</svg>';
  s += caption(L.capA, t, T.capA, { y: 400, accentLine: 1 });
  s += caption(L.capB, t, T.capB, { y: 400, accentLine: 0, size: 84 });
  s += caption(L.capC, t, T.capC, { y: 400, accentLine: 0, size: 84 });
  s += caption(L.capD, t, T.capD, { y: 420 });
  s += caption(L.capE, t, T.capE, { y: 400, accentLine: 1 });
  s += pluses(t);
  s += caption(L.capI, t, T.capI, { y: 470, size: 120, accentLine: 1 });
  return s + '</svg>';
}

// ---------- звук: список событий ----------
window.SFX = (() => {
  const a = [];
  const add = (t, name, opt = {}) => a.push(Object.assign({ t: Math.round(t * 1000) / 1000, name }, opt));
  for (const k of ['capA', 'capB', 'capC', 'capE', 'capI']) add(T[k][0], 'caption');
  add(T.capD[0], 'caption');
  T.plus.forEach(t => add(t, 'plus'));
  for (const [id, at] of Object.entries(T.vo)) if (vd(id)) add(at, 'vo', { id, dur: vd(id) });
  // хук: маршрут рисуется
  add(T.route[0], 'pop_small');
  for (let i = 0; i < 10; i++) add(T.route[0] + 0.3 + i * (T.route[1] - T.route[0] - 0.3) / 10, 'tick', { gain: 0.5 + 0.05 * i });
  add(T.routeOut[0], 'whoosh');
  // мороз
  add(T.thermo[0], 'wind', { dur: T.snow[1] - T.thermo[0] + 0.6 });
  add(T.thermo[0] + 0.2, 'slide_down');
  add(T.shiver, 'brr'); add(T.shiver + 1.6, 'brr');
  add(T.bus1[0] + 0.2, 'bus', { dur: T.bus1[1] - T.bus1[0], dir: 1 });
  add(T.bus2[0] + 0.2, 'bus', { dur: T.bus2[1] - T.bus2[0], dir: -1 });
  for (let i = 0; i < 12; i++) add(T.clock[0] + 0.1 + i * 0.1, 'tick', { gain: 0.8 });
  // сугроб
  add(T.snow[0], 'freeze', { dur: T.snow[1] - T.snow[0] });
  add(T.carrot, 'boing_small');
  add(T.seen - 0.04, 'scratch');
  add(T.seen + 0.12, 'sadtrombone');
  // точка
  add(T.dot[0], 'slide_down');
  add(T.dot[1], 'boing');
  add(T.dot[1] + 0.02, 'snowburst');
  add(T.dotUp[0], 'slide_up');
  add(T.expand[0] - 0.5, 'riser', { dur: 0.5 });
  add(T.expand[1] - 0.06, 'reveal');
  // приложение
  add(T.phoneIn[0], 'whoosh');
  T.cards.forEach(t => add(t, 'swish'));
  for (let i = 0; i < 12; i++) add(T.count[0] + i * 0.065, 'tick', { gain: 0.5 + 0.5 * (1 - i / 12) });
  for (const tt of [T.tapHome, T.tapLocate, T.tapPin, T.tapApply]) add(tt, 'tap');
  add(T.sheet[0], 'swish');
  add(T.located, 'pop_small');
  add(T.toMap[0], 'whoosh');
  add(T.homeDrop[0] + 0.25, 'thud');
  add(T.homeDrop[1], 'radar');
  T.pins.forEach((t, i) => add(t, 'pin', { pitch: [0, 2, 4, 7, 9, 12, 14, 16, 19, 21][i] }));
  add(T.card[0], 'swish');
  add(T.mark, 'marker');
  add(T.sent, 'success');
  add(T.phoneOut[0], 'whoosh_down');
  // прогулка
  const steps = Math.floor((T.walk[1] - T.walk[0]) * 1.7 * 2);
  for (let i = 0; i < steps; i++) add(T.walk[0] + 0.15 + i / (1.7 * 2), 'step', { pitch: i % 2 });
  add(T.bell, 'bell');
  add(T.heroJump[0] + 0.05, 'jump');
  add(T.confetti, 'confetti');
  add(T.wipe[0], 'whoosh');
  add(T.end, 'sting');
  add(T.end + 0.22, 'pop_small'); add(T.end + 0.6, 'pop_small');
  return a.sort((x, y) => x.t - y.t);
})();
window.TIMING = T;

const root = document.getElementById('root');
window.seek = t => { root.innerHTML = frame(COVER ? T.cover : t); };
window.ready = (async () => {
  const sizes = ['900 40px VD', '800 40px VD', '500 20px VU', '600 20px VU', '700 20px VU', '800 20px VU'];
  await Promise.all(sizes.map(f => document.fonts.load(f, 'АәҚқ₸')));
  await new Promise(r => { const im = new Image(); im.onload = r; im.onerror = r; im.src = LOGO; });
  // первый кадр рисуем дважды: координаты кнопок (PH) появляются после отрисовки телефона
  window.seek(0);
  return true;
})();
