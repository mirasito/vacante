'use strict';
// «40 каналов» — мультик vacante.kz для Instagram Reels. 1080×1920, кадр = чистая функция времени t.
// window.seek(t) рисует кадр, window.SFX — список звуков для audio.py, window.DURATION — длина ролика.

const W = 1080, H = 1920;
const LOGO = '../../app/assets/logo-light.png'; // белый логотип «.вакантэ»
const C = {
  ink: '#1B2023', paper: '#F4EFE6', cyan: '#8AF0FF', teal: '#0B7A90', tealD: '#095E6F', tealR: '#074B59',
  orange: '#FF7A3D', orangeD: '#E2601F', skin: '#E9B487', hair: '#2E2420', yellow: '#FFD43B',
  white: '#FFFFFF', grey: '#A3ADB3', card: '#252C30', card2: '#323B40', screen: '#1B2023', red: '#FA5252',
  green: '#3DDC84', mouth: '#7A2730', tongue: '#FF7B8A',
};
const QS = new URLSearchParams(location.search);
const LANG = QS.get('lang') || 'ru';
const COVER = QS.get('cover') === '1'; // обложка: кадр хаоса с подписью-хуком

// ---------- тексты ----------
const TXT = {
  ru: {
    capA: ['POV: ищешь работу', 'в Telegram-каналах'],
    capB: ['Подписался', 'на 40 каналов'],
    capC: ['Половина — без зарплаты', 'и адреса'],
    capD: ['И каждый раз…'],
    capE: ['А если всё', 'в одном месте?'],
    plus: ['Все вакансии в одной ленте', 'Зарплата и адрес сразу', 'Отклик в 1 клик'],
    capI: ['Работа', 'найдена!'],
    posts: [
      ['Работа Алматы', 'Требуется сотрудник. Подробности в лс'],
      ['Вакансии KZ', 'ЗП договорная'],
      ['Подработка 24/7', 'Опыт от 5 лет, возраст до 25'],
      ['Работа сегодня', 'Срочно!!! Нужен был вчера'],
      ['Халтура Алматы', 'Звоните, пишите, приходите'],
      ['Ищу работу KZ', 'Вакансия закрыта'],
    ],
    ask: 'Актуально?', no: 'Уже нашли', seen: 'Просмотрено',
    city: 'Алматы', filters: 'Фильтры', near: 'Рядом с домом', all: 'Все',
    count: n => `${fmt(n)} вакансий`, apply: 'Откликнуться', sent: 'Отклик отправлен',
    cards: [
      ['Официант', 'Кафе в центре · ул. Абая', '250 000 – 350 000 ₸/мес', '12 мин назад', 'К'],
      ['Бариста', 'Кофейня · пр. Достык', '9 000 ₸ за смену', 'Оплата в день', 'Б'],
      ['Продавец-кассир', 'Супермаркет · мкр Самал', '230 000 ₸/мес', '2 ч назад', 'С'],
    ],
    reply: ['Кафе в центре', 'Приходите завтра в 10:00 на стажировку'], now: 'сейчас',
    endLine: 'Все вакансии Казахстана', endPill: 'Найди работу сегодня',
    cities: ['Алматы', 'Астана', 'Шымкент', 'Караганда', 'Актау', 'Атырау', 'Павлодар', 'Усть-Каменогорск', 'Семей', 'Костанай', 'Актобе', 'Уральск', 'Тараз', 'Кызылорда'],
  },
  kk: {
    capA: ['POV: Telegram-арналардан', 'жұмыс іздейсің'],
    capB: ['40 арнаға', 'жазылдым'],
    capC: ['Жартысында жалақы да,', 'мекенжай да жоқ'],
    capD: ['Және әр жолы…'],
    capE: ['Ал бәрі бір', 'жерде болса?'],
    plus: ['Барлық вакансия бір лентада', 'Жалақы мен мекенжай бірден', 'Өтінім бір басумен'],
    capI: ['Жұмыс', 'табылды!'],
    posts: [
      ['Жұмыс Алматы', 'Қызметкер керек. Жеке хатқа жазыңыз'],
      ['Вакансия KZ', 'Жалақы келісім бойынша'],
      ['Қосымша жұмыс 24/7', 'Тәжірибе 5 жылдан, жасы 25-ке дейін'],
      ['Бүгін жұмыс', 'Шұғыл!!! Кеше керек еді'],
      ['Жұмыс тез', 'Қоңырау шалыңыз, жазыңыз, келіңіз'],
      ['Жұмыс іздеймін KZ', 'Вакансия жабылды'],
    ],
    ask: 'Әлі керек пе?', no: 'Тауып қойдық', seen: 'Қаралды',
    city: 'Алматы', filters: 'Сүзгілер', near: 'Үйге жақын', all: 'Барлығы',
    count: n => `${fmt(n)} бос орын`, apply: 'Өтінім жіберу', sent: 'Өтінім жіберілді',
    cards: [
      ['Даяшы', 'Орталықтағы кафе · Абай к-сі', '250 000 – 350 000 ₸/ай', '12 мин бұрын', 'К'],
      ['Бариста', 'Кофехана · Достық д-лы', 'Ауысымына 9 000 ₸', 'Күнделікті төлем', 'Б'],
      ['Сатушы-кассир', 'Супермаркет · Самал ш/а', '230 000 ₸/ай', '2 сағ бұрын', 'С'],
    ],
    reply: ['Орталықтағы кафе', 'Ертең сағат 10:00-де тағылымдамаға келіңіз'], now: 'қазір',
    endLine: 'Қазақстанның барлық вакансиясы', endPill: 'Жұмысты бүгін тап',
    cities: ['Алматы', 'Астана', 'Шымкент', 'Қарағанды', 'Ақтау', 'Атырау', 'Павлодар', 'Өскемен', 'Семей', 'Қостанай', 'Ақтөбе', 'Орал', 'Тараз', 'Қызылорда'],
  },
};
const L = TXT[LANG];

// ---------- тайминг ----------
// Сцены подстраиваются под длину реплик озвучки (window.VOICE = {id: секунды}, его подставляет render.mjs);
// без озвучки (казахская версия) остаются базовые длины.
const VOICE = window.VOICE || {};
const vd = id => VOICE[id] || 0;
const T = (() => {
  const T = { vo: {} };
  // 1. хук: уведомления сыплются
  const hookLen = Math.max(3.1, 0.15 + vd('v1') + 0.25);
  T.vo.v1 = 0.15;
  T.capA = [0.05, hookLen * 0.5]; T.capB = [hookLen * 0.5 + 0.07, hookLen - 0.05]; T.pings = [0.18, hookLen - 0.15];
  // 2. посты без зарплаты
  const P = hookLen, postsLen = Math.max(4.3, 0.1 + vd('v2') + 0.35);
  T.vo.v2 = P + 0.1;
  T.posts = [0, 1, 2, 3, 4, 5].map(i => P + 0.05 + i * (postsLen - 1.3) / 5);
  T.capC = [P + 0.85, P + postsLen - 0.08]; T.sweat = P + 1.5; T.calm = P + 1.9;
  // 3. «Актуально?» — «Уже нашли»
  const Ch = P + postsLen;
  T.dim = Ch; T.vo.v3 = Ch + 0.15;
  T.seen = vd('v3') ? Ch + 0.15 + vd('v3') + 0.05 : Ch + 2.46;
  T.chat = [0.24, 0.67, 1.12, 1.55, 2.0].map(x => Ch + 0.24 + (x - 0.24) * (T.seen - Ch - 0.46) / 1.76);
  T.capD = [Ch + 0.12, T.seen - 0.04]; T.cloud = T.seen + 0.18;
  // 4. точка vacante падает и раскрывается
  const D = T.seen + 0.7;
  T.dot = [D, D + 0.4]; T.dotUp = [D + 0.45, D + 0.87]; T.vo.v4 = D + 0.5;
  const dotLen = Math.max(1.47, 0.5 + vd('v4') + 0.05);
  T.capE = [D + 0.45, D + dotLen + 0.28]; T.expand = [D + dotLen - 0.4, D + dotLen];
  // 5. лента vacante и три плюса
  const A = D + dotLen;
  T.phoneIn = [A - 0.04, A + 0.4]; T.cards = [A + 0.53, A + 0.73, A + 0.93]; T.count = [A + 0.48, A + 1.38];
  const p1 = A + 0.45, p2 = Math.max(A + 1.9, p1 + vd('v5') + 0.15), p3 = Math.max(p2 + 1.0, p2 + vd('v6') + 0.15);
  T.vo.v5 = p1; T.vo.v6 = p2; T.vo.v7 = p3; T.plus = [p1, p2, p3]; T.mark = p2 + 0.07;
  T.tap = [0, p3 + Math.max(0.5, vd('v7') * 0.8)]; T.tap[0] = T.tap[1] - 0.43;
  T.sent = T.tap[1] + 0.1; T.banner = T.sent + 0.57;
  const appEnd = Math.max(T.banner + 0.75, p3 + vd('v7') + 0.25);
  T.phoneOut = [appEnd, appEnd + 0.33];
  // 6. радость
  const J = appEnd + 0.23;
  T.heroJump = [J, J + 0.35]; T.confetti = J + 0.13; T.vo.v8 = J + 0.15;
  const joyLen = Math.max(1.71, 0.15 + vd('v8') + 0.4);
  T.capI = [J + 0.13, J + joyLen - 0.04];
  // 7. концовка
  T.wipe = [J + joyLen, J + joyLen + 0.42]; T.end = T.wipe[1] + 0.04; T.vo.v9 = T.end + 0.3;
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
  outElastic: u => (u === 0 ? 0 : u === 1 ? 1 : Math.pow(2, -9 * u) * Math.sin((u * 10 - 0.75) * (2 * Math.PI) / 3) + 1),
};
const tw = (t, a, b, from, to, e = E.outCubic) => lerp(from, to, e(prog(t, a, b)));
const pop = (t, t0, d = 0.32) => (t < t0 ? 0 : E.outBack(prog(t, t0, t0 + d)));
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const f2 = n => Math.round(n * 100) / 100;
function fmt(n) { return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' '); }
function rng(seed) { return function () { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const wob = (t, f, a, ph = 0) => Math.sin(t * f * 2 * Math.PI + ph) * a;

const mctx = document.createElement('canvas').getContext('2d');
function tw_(s, size, weight = 800, fam = 'VD') { mctx.font = `${weight} ${size}px ${fam}`; return mctx.measureText(s).width; }
function wrap(s, size, weight, fam, maxW) {
  const words = s.split(' '); const lines = []; let cur = '';
  for (const w of words) { const n = cur ? cur + ' ' + w : w; if (tw_(n, size, weight, fam) <= maxW || !cur) cur = n; else { lines.push(cur); cur = w; } }
  if (cur) lines.push(cur); return lines;
}
function text(x, y, s, size, { w = 700, fam = 'VU', fill = C.ink, anchor = 'start', extra = '' } = {}) {
  return `<text x="${f2(x)}" y="${f2(y)}" font-family="${fam}" font-weight="${w}" font-size="${size}" fill="${fill}" text-anchor="${anchor}" ${extra}>${esc(s)}</text>`;
}

// ---------- подписи ----------
function caption(lines, t, [t0, t1], { y = 410, size = 76, rot = -2, bg = C.ink, fg = C.white, accentLine = -1 } = {}) {
  if (t < t0 || t > t1 + 0.25) return '';
  let sz = size;
  while (Math.max(...lines.map(l => tw_(l, sz, 900))) > 880 && sz > 40) sz -= 2;
  const lh = sz * 1.3, total = lines.length * lh; let out = '';
  lines.forEach((l, i) => {
    const st = t0 + i * 0.08;
    let sc = pop(t, st, 0.34) * (1 - E.inCubic(prog(t, t1, t1 + 0.2)));
    if (sc <= 0.001) return;
    const w = tw_(l, sz, 900) + sz * 0.72, h = sz * 1.24;
    const cy = y - total / 2 + i * lh + lh / 2;
    const r = rot * (i % 2 ? -0.6 : 1);
    const fill = i === accentLine ? C.yellow : fg;
    const box = i === accentLine ? C.ink : bg;
    out += `<g transform="translate(540 ${f2(cy)}) rotate(${r}) scale(${f2(sc)})">` +
      `<rect x="${f2(-w / 2 + 7)}" y="${f2(-h / 2 + 9)}" width="${f2(w)}" height="${f2(h)}" rx="${f2(sz * 0.28)}" fill="${C.ink}" opacity="${bg === C.ink ? 0 : 1}"/>` +
      `<rect x="${f2(-w / 2)}" y="${f2(-h / 2)}" width="${f2(w)}" height="${f2(h)}" rx="${f2(sz * 0.28)}" fill="${box}" stroke="${C.ink}" stroke-width="${bg === C.ink ? 0 : 6}"/>` +
      text(0, sz * 0.36, l, sz, { w: 900, fam: 'VD', fill, anchor: 'middle' }) + '</g>';
  });
  return out;
}

// ---------- три плюса над телефоном ----------
function pluses(t) {
  if (t < T.plus[0] || t > T.phoneOut[0] + 0.3) return '';
  let sz = 62; while (Math.max(...L.plus.map(l => tw_(l, sz, 900))) > 800 && sz > 40) sz -= 2;
  const h = sz * 1.42, gap = sz * 1.68;
  const widths = L.plus.map(l => tw_(l, sz, 900) + sz * 0.7);
  const x0 = 540 - (Math.max(...widths) + 96) / 2;
  const out1 = E.inCubic(prog(t, T.phoneOut[0], T.phoneOut[0] + 0.25));
  let s = '';
  L.plus.forEach((l, i) => {
    const sc = pop(t, T.plus[i], 0.36) * (1 - out1);
    if (sc <= 0.001) return;
    const cy = 312 + i * gap, w = widths[i];
    const now = t < (T.plus[i + 1] || T.phoneOut[0]);
    s += `<g transform="translate(${f2(x0 + 40)} ${cy}) scale(${f2(sc)}) translate(${f2(-x0 - 40)} ${-cy})">`;
    s += `<circle cx="${f2(x0 + 44)}" cy="${f2(cy + 4)}" r="38" fill="${C.ink}"/><circle cx="${f2(x0 + 40)}" cy="${cy}" r="38" fill="${now ? C.yellow : C.green}" stroke="${C.ink}" stroke-width="6"/>`;
    s += `<path d="M${f2(x0 + 40)},${cy - 18} v36 M${f2(x0 + 22)},${cy} h36" stroke="${C.ink}" stroke-width="10" stroke-linecap="round"/>`;
    s += `<rect x="${f2(x0 + 96)}" y="${f2(cy - h / 2)}" width="${f2(w)}" height="${h}" rx="18" fill="${C.ink}"/>`;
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
    mouth: 'smile', mo: 1, cheeks: 0, sweat: 0, arms: 'phone', wave: 0, shake: 0, badge: 0, hat: 0, hatRot: 0,
    happy: false, buzz: 0, dizzy: 0, t: 0,
  }, o);
  const id = 'h' + (uid++);
  const sx = p.s * (1 + p.sq), sy = p.s * (1 - p.sq);
  const k = C.ink;
  let g = `<g transform="translate(${f2(p.x)} ${f2(p.y)}) rotate(${f2(p.rot)}) scale(${f2(sx)} ${f2(sy)})">`;
  // уши, туловище
  g += `<circle cx="-150" cy="-392" r="30" fill="${C.skin}" stroke="${k}" stroke-width="9"/><circle cx="150" cy="-392" r="30" fill="${C.skin}" stroke="${k}" stroke-width="9"/>`;
  g += `<path d="M-178,60 C-184,-110 -168,-228 -112,-264 L112,-264 C168,-228 184,-110 178,60 Z" fill="${C.orange}" stroke="${k}" stroke-width="10" stroke-linejoin="round"/>`;
  g += `<path d="M-112,-150 C-120,-60 -116,0 -110,60 M112,-150 C120,-60 116,0 110,60" stroke="${C.orangeD}" stroke-width="8" fill="none" opacity=".5"/>`;
  g += `<path d="M-120,-262 C-84,-212 84,-212 120,-262" fill="${C.orangeD}" stroke="${k}" stroke-width="9" stroke-linejoin="round"/>`;
  g += `<path d="M-34,-228 L-38,-168 M34,-228 L38,-174" stroke="${C.white}" stroke-width="9" stroke-linecap="round"/>`;
  g += `<circle cx="-38" cy="-164" r="8" fill="${C.white}" stroke="${k}" stroke-width="4"/><circle cx="38" cy="-170" r="8" fill="${C.white}" stroke="${k}" stroke-width="4"/>`;
  // голова
  g += `<ellipse cx="0" cy="-400" rx="152" ry="144" fill="${C.skin}" stroke="${k}" stroke-width="10"/>`;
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
    if (p.dizzy > 0) {
      const a = p.t * 720 * side;
      g += `<g transform="translate(${cx} ${cy}) rotate(${f2(a)})"><path d="M0,0 m-4,0 a4,4 0 1,1 8,0 a8,8 0 1,1 -16,0 a12,12 0 1,1 24,0 a16,16 0 1,1 -32,0" fill="none" stroke="${k}" stroke-width="5"/></g>`;
    } else {
      const pr = 17 * Math.min(1.15, p.eye);
      const px = cx + p.lx * 14, py = cy + p.ly * 16;
      g += `<circle cx="${f2(px)}" cy="${f2(py)}" r="${f2(pr)}" fill="${k}"/><circle cx="${f2(px - 6)}" cy="${f2(py - 7)}" r="5.5" fill="#fff"/>`;
    }
    // веко
    const lid = (1 - p.open) * 2 * ry;
    if (lid > 0.5) g += `<rect x="${cx - 45}" y="${f2(cy - ry - 2)}" width="90" height="${f2(lid + 2)}" fill="${C.skin}"/><line x1="${cx - 45}" y1="${f2(cy - ry + lid)}" x2="${cx + 45}" y2="${f2(cy - ry + lid)}" stroke="${k}" stroke-width="8"/>`;
    g += `</g><ellipse cx="${cx}" cy="${cy}" rx="${f2(rx)}" ry="${f2(ry)}" fill="none" stroke="${k}" stroke-width="8"/>`;
  }
  // брови
  for (const side of [-1, 1]) {
    const a = p.brow * 20 * -side;
    g += `<g transform="translate(${side * 58} ${-428 + p.browY - (p.eye - 1) * 30}) rotate(${f2(a)})"><path d="M-27,4 Q0,-8 27,4" fill="none" stroke="${k}" stroke-width="12" stroke-linecap="round"/></g>`;
  }
  // нос, рот
  g += `<path d="M-11,-330 Q0,-318 11,-330" fill="none" stroke="${k}" stroke-width="8" stroke-linecap="round"/>`;
  const mo = p.mo;
  switch (p.mouth) {
    case 'smile': g += `<path d="M-44,-300 Q0,-262 44,-300" fill="none" stroke="${k}" stroke-width="10" stroke-linecap="round"/>`; break;
    case 'flat': g += `<path d="M-30,-292 L30,-292" fill="none" stroke="${k}" stroke-width="10" stroke-linecap="round"/>`; break;
    case 'sad': g += `<path d="M-38,-280 Q0,-308 38,-280" fill="none" stroke="${k}" stroke-width="10" stroke-linecap="round"/>`; break;
    case 'worried': g += `<path d="M-44,-290 q11,-11 22,0 t22,0 t22,0 t22,0" fill="none" stroke="${k}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>`; break;
    case 'o': g += `<ellipse cx="0" cy="-288" rx="${f2(20 * mo)}" ry="${f2(27 * mo)}" fill="${C.mouth}" stroke="${k}" stroke-width="8"/>`; break;
    case 'grin':
      g += `<path d="M-60,-312 Q0,-318 60,-312 Q54,-232 0,-230 Q-54,-232 -60,-312 Z" fill="${C.mouth}" stroke="${k}" stroke-width="9" stroke-linejoin="round"/>`;
      g += `<path d="M-30,-252 Q0,-280 30,-252 Q0,-236 -30,-252 Z" fill="${C.tongue}"/>`;
      g += `<path d="M-50,-310 L50,-310 L46,-292 L-46,-292 Z" fill="#fff"/>`;
      break;
  }
  // шапка
  g += `<g transform="translate(0 ${f2(-p.hat * 90)}) rotate(${f2(p.hatRot)} 0 -470)">`;
  g += `<path d="M-156,-474 C-162,-574 -90,-626 0,-626 C90,-626 162,-574 156,-474 Z" fill="${C.teal}" stroke="${k}" stroke-width="10" stroke-linejoin="round"/>`;
  g += `<path d="M-70,-600 C-40,-614 10,-616 40,-606" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round" opacity=".25"/>`;
  g += `<rect x="-170" y="-504" width="340" height="62" rx="28" fill="${C.tealD}" stroke="${k}" stroke-width="10"/>`;
  for (let x = -138; x <= 138; x += 23) g += `<line x1="${x}" y1="-494" x2="${x}" y2="-452" stroke="${C.tealR}" stroke-width="5" stroke-linecap="round"/>`;
  g += `<circle cx="0" cy="-640" r="38" fill="${C.cyan}" stroke="${k}" stroke-width="9"/><circle cx="-12" cy="-652" r="9" fill="#fff" opacity=".8"/>`;
  g += `</g>`;
  // руки
  const arm = (d) => `<path d="${d}" fill="none" stroke="${k}" stroke-width="62" stroke-linecap="round"/><path d="${d}" fill="none" stroke="${C.orange}" stroke-width="43" stroke-linecap="round"/>`;
  const hand = (x, y) => `<circle cx="${f2(x)}" cy="${f2(y)}" r="31" fill="${C.skin}" stroke="${k}" stroke-width="9"/>`;
  if (p.arms === 'phone') {
    const jx = p.shake ? wob(p.t, 31, 6 * p.shake) : 0, jy = p.shake ? wob(p.t, 27, 4 * p.shake, 1) : 0;
    g += arm('M-120,-236 Q-205,-120 -64,-140') + arm('M120,-236 Q205,-120 64,-140');
    g += `<g transform="translate(${f2(jx)} ${f2(jy)})">`;
    if (p.buzz > 0) {
      const o = f2(p.buzz);
      g += `<path d="M-92,-200 q-18,40 0,80 M-112,-212 q-24,52 0,104 M92,-200 q18,40 0,80 M112,-212 q24,52 0,104" fill="none" stroke="${k}" stroke-width="7" stroke-linecap="round" opacity="${o}"/>`;
    }
    g += `<rect x="-60" y="-262" width="120" height="204" rx="22" fill="${k}"/><rect x="-60" y="-262" width="120" height="204" rx="22" fill="none" stroke="#3A454B" stroke-width="5"/>`;
    g += `<circle cx="-30" cy="-234" r="10" fill="#39444A"/><circle cx="0" cy="-150" r="12" fill="${C.cyan}"/>`;
    if (p.badge > 0) {
      const bs = String(p.badge);
      const bw = Math.max(64, 24 + bs.length * 22);
      g += `<g transform="translate(50 -262)"><rect x="${-bw / 2}" y="-32" width="${bw}" height="64" rx="32" fill="${C.red}" stroke="${k}" stroke-width="7"/>` + text(0, 13, bs, 36, { w: 800, fill: '#fff', anchor: 'middle' }) + '</g>';
    }
    g += `</g>`;
    g += hand(-64 + jx, -140 + jy) + hand(64 + jx, -140 + jy);
  } else if (p.arms === 'up') {
    const w1 = wob(p.t, 2.2, 14), w2 = wob(p.t, 2.2, 14, 1.4);
    g += arm(`M-120,-236 Q-232,-318 ${f2(-236 + w1)},-482`) + arm(`M120,-236 Q232,-318 ${f2(236 + w2)},-482`);
    g += hand(-236 + w1, -482) + hand(236 + w2, -482);
  } else if (p.arms === 'wave') {
    const wv = Math.sin(p.wave) * 28;
    g += arm('M-120,-236 Q-200,-140 -150,-50') + hand(-150, -50);
    g += arm(`M120,-236 Q236,-300 ${f2(240 + wv)},-460`) + hand(240 + wv, -460);
  }
  // пот
  if (p.sweat > 0) {
    const sw = p.sweat;
    const drop = (x, y, s) => `<g transform="translate(${x} ${y}) scale(${f2(s)})"><path d="M0,-34 C14,-12 22,0 22,10 A22,22 0 1,1 -22,10 C-22,0 -14,-12 0,-34 Z" fill="#9FE3FF" stroke="${k}" stroke-width="6"/><circle cx="-7" cy="8" r="5" fill="#fff"/></g>`;
    g += drop(168, -470 + wob(p.t, 1.5, 6), sw) + drop(-176, -420 + wob(p.t, 1.3, 5, 2), sw * 0.75);
  }
  return g + '</g>';
}

// ---------- предметы ----------
const PAL = ['#FF6B6B', '#4DABF7', '#FAB005', '#40C057', '#9775FA', '#FD7E14', '#15AABF', '#E64980'];
const PAL_D = ['#E03131', '#1971C2', '#E67700', '#2B8A3E', '#6741D9', '#D9480F', '#0C8599', '#C2255C'];
const LETTERS = 'РВЖАҚБТКСМНӨПДЕ';

function postBubble(x, y, rot, sc, name, body, ci, letter, w = 492) {
  if (sc <= 0.001) return '';
  const lines = wrap(body, 38, 700, 'VU', w - 60);
  const h = 98 + lines.length * 48;
  let s = `<g transform="translate(${f2(x)} ${f2(y)}) rotate(${f2(rot)}) scale(${f2(sc)})">`;
  s += `<rect x="${-w / 2 + 9}" y="${-h / 2 + 11}" width="${w}" height="${h}" rx="30" fill="${C.ink}"/>`;
  s += `<rect x="${-w / 2}" y="${-h / 2}" width="${w}" height="${h}" rx="30" fill="#fff" stroke="${C.ink}" stroke-width="6"/>`;
  s += `<circle cx="${-w / 2 + 52}" cy="${-h / 2 + 50}" r="27" fill="${PAL[ci]}" stroke="${C.ink}" stroke-width="4"/>`;
  s += text(-w / 2 + 52, -h / 2 + 61, letter, 30, { w: 800, fill: '#fff', anchor: 'middle' });
  s += text(-w / 2 + 92, -h / 2 + 61, name, 29, { w: 700, fill: PAL_D[ci] });
  lines.forEach((l, i) => { s += text(-w / 2 + 30, -h / 2 + 128 + i * 48, l, 38, { w: 700 }); });
  return s + '</g>';
}

function chatBubble(side, y, label, sc, { fill = '#fff', fg = C.ink, size = 46 } = {}) {
  if (sc <= 0.001) return '';
  const w = tw_(label, size, 800, 'VU') + 72, h = size * 2.05;
  const right = side === 'out';
  const ax = right ? 1000 : 80; // точка крепления
  const x0 = right ? ax - w : ax;
  let s = `<g transform="translate(${ax} ${f2(y + h / 2)}) scale(${f2(sc)}) translate(${-ax} ${f2(-(y + h / 2))})">`;
  const tail = right
    ? `<path d="M${ax - 40},${y + h - 30} Q${ax - 4},${y + h - 6} ${ax + 22},${y + h + 4} Q${ax - 30},${y + h + 6} ${ax - 70},${y + h - 14} Z" fill="${fill}" stroke="${C.ink}" stroke-width="6" stroke-linejoin="round"/>`
    : `<path d="M${ax + 40},${y + h - 30} Q${ax + 4},${y + h - 6} ${ax - 22},${y + h + 4} Q${ax + 30},${y + h + 6} ${ax + 70},${y + h - 14} Z" fill="${fill}" stroke="${C.ink}" stroke-width="6" stroke-linejoin="round"/>`;
  s += `<rect x="${f2(x0 + 8)}" y="${y + 10}" width="${f2(w)}" height="${f2(h)}" rx="${f2(h / 2)}" fill="${C.ink}"/>`;
  s += tail;
  s += `<rect x="${f2(x0)}" y="${y}" width="${f2(w)}" height="${f2(h)}" rx="${f2(h / 2)}" fill="${fill}" stroke="${C.ink}" stroke-width="6"/>`;
  s += text(x0 + w / 2, y + h / 2 + size * 0.36, label, size, { w: 800, fill: fg, anchor: 'middle' });
  return s + '</g>';
}

function ping(x, y, r, ci, letter, n, sc, op = 1) {
  if (sc <= 0.001) return '';
  return `<g transform="translate(${f2(x)} ${f2(y)}) scale(${f2(sc)})" opacity="${f2(op)}">` +
    `<circle cx="5" cy="7" r="${r}" fill="${C.ink}"/><circle r="${r}" fill="${PAL[ci]}" stroke="${C.ink}" stroke-width="6"/>` +
    text(0, r * 0.36, letter, r * 0.95, { w: 800, fill: '#fff', anchor: 'middle' }) +
    `<circle cx="${f2(r * 0.72)}" cy="${f2(-r * 0.72)}" r="${f2(r * 0.42)}" fill="${C.red}" stroke="${C.ink}" stroke-width="5"/>` +
    text(r * 0.72, -r * 0.72 + r * 0.16, String(n), r * 0.44, { w: 800, fill: '#fff', anchor: 'middle' }) + '</g>';
}

function cloud(x, y, sc, t) {
  if (sc <= 0.001) return '';
  const cs = [[-90, 10, 62], [-30, -30, 78], [50, -20, 70], [100, 18, 55], [0, 26, 66]];
  let s = `<g transform="translate(${f2(x)} ${f2(y)}) scale(${f2(sc)})">`;
  // капли
  for (let i = 0; i < 6; i++) {
    const ph = ((t * 1.6 + i * 0.37) % 1);
    const dx = -90 + i * 36, dy = 80 + ph * 150;
    s += `<path d="M${dx},${f2(dy)} l-8,22" stroke="#4DABF7" stroke-width="9" stroke-linecap="round" opacity="${f2(1 - ph)}"/>`;
  }
  for (const [cx, cy, r] of cs) s += `<circle cx="${cx}" cy="${cy}" r="${r + 5}" fill="${C.ink}"/>`;
  for (const [cx, cy, r] of cs) s += `<circle cx="${cx}" cy="${cy}" r="${r - 3}" fill="#9AA6AE"/>`;
  s += `<path d="M-70,-10 q20,-30 50,-28" fill="none" stroke="#fff" stroke-width="10" stroke-linecap="round" opacity=".45"/>`;
  return s + '</g>';
}

function dot(x, y, r, sqx = 1, sqy = 1) {
  return `<g transform="translate(${f2(x)} ${f2(y)}) scale(${f2(sqx)} ${f2(sqy)})"><circle r="${f2(r)}" fill="${C.cyan}" stroke="${C.ink}" stroke-width="6"/><ellipse cx="${f2(-r * 0.32)}" cy="${f2(-r * 0.36)}" rx="${f2(r * 0.22)}" ry="${f2(r * 0.15)}" fill="#fff" opacity=".85"/></g>`;
}

function icon(name, x, y, s, color) {
  const st = `fill="none" stroke="${color}" stroke-width="${f2(2.2)}" stroke-linecap="round" stroke-linejoin="round"`;
  const paths = {
    pin: `<path d="M12 21s-6-5.4-6-10.5A6 6 0 0 1 18 10.5C18 15.6 12 21 12 21z" ${st}/><circle cx="12" cy="10.5" r="2.2" ${st}/>`,
    chev: `<path d="M7 10l5 5 5-5" ${st}/>`,
    sliders: `<path d="M4 7h10M18 7h2M4 17h4M12 17h8" ${st}/><circle cx="16" cy="7" r="2" ${st}/><circle cx="10" cy="17" r="2" ${st}/>`,
    home: `<path d="M4 11l8-6 8 6v8a1 1 0 0 1-1 1h-4v-5h-6v5H5a1 1 0 0 1-1-1z" ${st}/>`,
    heart: `<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" ${st}/>`,
    check: `<path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="${color}" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>`,
  };
  return `<g transform="translate(${f2(x)} ${f2(y)}) scale(${f2(s)})">${paths[name]}</g>`;
}

// ---------- телефон с приложением ----------
const PH = { x: 130, y: 560, w: 820, h: 1460, r: 84, bez: 18 };
function phoneUI(t, ox, oy, sc) {
  const sx = PH.x + PH.bez, sy = PH.y + PH.bez, sw = PH.w - 2 * PH.bez, sh = PH.h - 2 * PH.bez;
  let s = `<g transform="translate(${f2(540 + ox)} ${f2(1290 + oy)}) scale(${f2(sc)}) translate(-540 -1290)">`;
  s += `<rect x="${PH.x + 12}" y="${PH.y + 16}" width="${PH.w}" height="${PH.h}" rx="${PH.r}" fill="${C.ink}" opacity=".9"/>`;
  s += `<rect x="${PH.x}" y="${PH.y}" width="${PH.w}" height="${PH.h}" rx="${PH.r}" fill="#0D1113" stroke="${C.ink}" stroke-width="8"/>`;
  s += `<clipPath id="scr"><rect x="${sx}" y="${sy}" width="${sw}" height="${sh}" rx="${PH.r - 16}"/></clipPath>`;
  s += `<g clip-path="url(#scr)"><rect x="${sx}" y="${sy}" width="${sw}" height="${sh}" fill="${C.screen}"/>`;
  const X0 = sx + 38, X1 = sx + sw - 38;
  // статус-бар
  s += text(X0 + 10, sy + 50, '9:41', 28, { w: 700, fill: '#fff' });
  s += `<rect x="${540 - 70}" y="${sy + 18}" width="140" height="40" rx="20" fill="#000"/>`;
  s += `<rect x="${X1 - 62}" y="${sy + 30}" width="46" height="22" rx="6" fill="none" stroke="#fff" stroke-width="3"/><rect x="${X1 - 58}" y="${sy + 34}" width="32" height="14" rx="3" fill="#fff"/>`;
  // шапка: логотип и RU/KZ
  s += `<image href="${LOGO}" x="${X0}" y="${sy + 92}" width="236" height="56.7"/>`;
  const tgx = X1 - 170;
  s += `<rect x="${tgx}" y="${sy + 88}" width="170" height="66" rx="18" fill="${C.card2}"/>`;
  const ruOn = LANG === 'ru';
  s += `<rect x="${ruOn ? tgx + 6 : tgx + 87}" y="${sy + 94}" width="77" height="54" rx="14" fill="${C.screen}"/>`;
  s += text(tgx + 44, sy + 131, 'RU', 26, { w: 700, fill: ruOn ? '#fff' : C.grey, anchor: 'middle' }) + text(tgx + 126, sy + 131, 'KZ', 26, { w: 700, fill: ruOn ? C.grey : '#fff', anchor: 'middle' });
  // город
  const cy = sy + 214;
  s += icon('pin', X0 - 4, cy - 34, 2.0, C.cyan) + text(X0 + 50, cy, L.city, 40, { w: 700, fill: '#fff' });
  s += icon('chev', X0 + 60 + tw_(L.city, 40, 700, 'VU'), cy - 30, 1.7, C.grey);
  // чипы
  let chx = X0; const chy = sy + 262;
  const chip = (label, ic, on) => {
    const w = tw_(label, 30, 600, 'VU') + (ic ? 104 : 56);
    let c = `<rect x="${f2(chx)}" y="${chy}" width="${f2(w)}" height="74" rx="37" fill="${on ? '#fff' : 'none'}" stroke="${on ? '#fff' : C.card2}" stroke-width="3"/>`;
    if (ic) c += icon(ic, chx + 26, chy + 16, 1.75, '#fff');
    c += text(chx + (ic ? 76 : 28), chy + 48, label, 30, { w: 600, fill: on ? C.ink : '#fff' });
    chx += w + 14; return c;
  };
  s += chip(L.filters, 'sliders', false) + chip(L.near, 'home', false) + chip(L.all, null, true);
  // счётчик
  const n = tw(t, T.count[0], T.count[1], 0, 3700, E.outCubic);
  s += text(X0, sy + 390, L.count(Math.round(n / 10) * 10), 30, { w: 600, fill: C.grey });
  // карточки
  const cardTop = sy + 420, cardH = 318, gap = 24;
  L.cards.forEach((cd, i) => {
    const t0 = T.cards[i];
    if (t < t0) return;
    const u = E.outBack(prog(t, t0, t0 + 0.42));
    const y = cardTop + i * (cardH + gap) + (1 - u) * 260;
    const op = clamp(prog(t, t0, t0 + 0.18));
    s += `<g opacity="${f2(op)}">`;
    s += `<rect x="${X0}" y="${f2(y)}" width="${X1 - X0}" height="${cardH}" rx="34" fill="${C.card}" stroke="#2E373C" stroke-width="3"/>`;
    s += `<rect x="${X0 + 28}" y="${f2(y + 30)}" width="84" height="84" rx="20" fill="#fff"/>` + text(X0 + 70, y + 86, cd[4], 42, { w: 800, fill: C.ink, anchor: 'middle' });
    s += text(X0 + 136, y + 68, cd[0], 42, { w: 800, fill: '#fff' });
    // адрес: подсветка
    const hl = i === 0 ? clamp(prog(t, T.mark, T.mark + 0.4)) : 0;
    s += text(X0 + 136, y + 108, cd[1], 28, { w: 500, fill: hl > 0 ? '#E9F1F4' : C.grey });
    if (hl > 0) s += `<rect x="${X0 + 136}" y="${f2(y + 118)}" width="${f2(tw_(cd[1], 28, 500, 'VU') * hl)}" height="6" rx="3" fill="${C.yellow}"/>`;
    s += icon('heart', X1 - 70, y + 34, 1.9, C.grey);
    // зарплата
    const hs = i === 0 ? clamp(prog(t, T.mark + 0.15, T.mark + 0.55)) : 0;
    const salSz = tw_(cd[2], 48, 800, 'VU') > (X1 - X0 - 56) ? 40 : 48;
    if (hs > 0) s += `<rect x="${X0 + 20}" y="${f2(y + 150)}" width="${f2((tw_(cd[2], salSz, 800, 'VU') + 20) * hs)}" height="${salSz + 20}" rx="12" fill="${C.yellow}" opacity=".95"/>`;
    s += text(X0 + 30, y + 150 + salSz + 2, cd[2], salSz, { w: 800, fill: hs > 0.5 ? C.ink : '#fff' });
    // время или тег
    if (i === 1) {
      const tw2 = tw_(cd[3], 25, 600, 'VU') + 36;
      s += `<rect x="${X0 + 28}" y="${f2(y + 234)}" width="${f2(tw2)}" height="52" rx="14" fill="${C.card2}"/>` + text(X0 + 46, y + 268, cd[3], 25, { w: 600, fill: '#D5DDE1' });
    } else s += text(X0 + 30, y + 272, cd[3], 27, { w: 500, fill: C.grey });
    // кнопка
    let bl = L.apply, bw = tw_(L.apply, 30, 700, 'VU') + 64, bfill = C.cyan, bsc = 1, chk = 0;
    if (i === 0) {
      bsc = 1 - 0.08 * Math.sin(Math.PI * clamp(prog(t, T.tap[1] - 0.03, T.tap[1] + 0.12)));
      if (t >= T.sent) {
        const u2 = E.outBack(prog(t, T.sent, T.sent + 0.3));
        const w2 = tw_(L.sent, 30, 700, 'VU') + 110;
        bw = lerp(bw, w2, clamp(u2, 0, 1.05)); bl = L.sent; bfill = C.green; chk = 1;
      }
    }
    const bx1 = X1 - 28, by = y + 210, bh = 84;
    s += `<g transform="translate(${f2(bx1 - bw / 2)} ${f2(by + bh / 2)}) scale(${f2(bsc)})">`;
    s += `<rect x="${f2(-bw / 2)}" y="${-bh / 2}" width="${f2(bw)}" height="${bh}" rx="24" fill="${bfill}"/>`;
    if (chk) s += icon('check', -bw / 2 + 22, -21, 1.75, C.ink) + text(-bw / 2 + 68, 11, bl, 30, { w: 700, fill: C.ink });
    else s += text(0, 11, bl, 30, { w: 700, fill: C.ink, anchor: 'middle' });
    s += `</g></g>`;
    if (i === 0) PH.btn = { x: bx1 - bw / 2, y: by + bh / 2 };
  });
  // уведомление от работодателя
  if (t >= T.banner) {
    const u = E.outBack(prog(t, T.banner, T.banner + 0.4));
    const by = lerp(sy - 220, sy + 70, u);
    const bw = sw - 40, bx = sx + 20;
    const lines = wrap(L.reply[1], 34, 600, 'VU', bw - 160);
    const bh = 100 + lines.length * 44;
    s += `<g><rect x="${bx + 6}" y="${f2(by + 8)}" width="${bw}" height="${bh}" rx="34" fill="#000" opacity=".35"/>`;
    s += `<rect x="${bx}" y="${f2(by)}" width="${bw}" height="${bh}" rx="34" fill="#F3F6F7"/>`;
    s += `<rect x="${bx + 26}" y="${f2(by + 26)}" width="78" height="78" rx="20" fill="${C.ink}"/>` + text(bx + 65, by + 80, 'К', 40, { w: 800, fill: '#fff', anchor: 'middle' });
    s += text(bx + 128, by + 60, L.reply[0], 34, { w: 800, fill: C.ink }) + text(bx + bw - 30, by + 58, L.now, 24, { w: 500, fill: '#7B868C', anchor: 'end' });
    lines.forEach((l, i) => { s += text(bx + 128, by + 106 + i * 44, l, 34, { w: 600, fill: '#39454B' }); });
    s += '</g>';
  }
  s += '</g>';
  s += `<rect x="${PH.x}" y="${PH.y}" width="${PH.w}" height="${PH.h}" rx="${PH.r}" fill="none" stroke="${C.ink}" stroke-width="8"/>`;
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
  <radialGradient id="vig" cx="50%" cy="45%" r="75%"><stop offset="55%" stop-color="#FF4D4D" stop-opacity="0"/><stop offset="100%" stop-color="#FF4D4D" stop-opacity=".35"/></radialGradient>
  </defs>`;
}

// ---------- пинги и посты: позиции ----------
const PINGS = (() => {
  const r = rng(42); const a = []; const n = 28;
  for (let i = 0; i < n; i++) {
    const u = i / (n - 1);
    const tt = T.pings[0] + (T.pings[1] - T.pings[0]) * Math.pow(u, 0.62);
    let x, y, tries = 0;
    do { x = 90 + r() * 900; y = 600 + r() * 760; tries++; } while (tries < 30 && Math.abs(x - 540) < 230 && y > 1080);
    a.push({ t: tt, x, y, r: 40 + r() * 18, ci: Math.floor(r() * PAL.length), l: LETTERS[Math.floor(r() * LETTERS.length)], n: 1 + Math.floor(r() * 9) });
  }
  return a;
})();
const POSTS_POS = [[282, 640, -3.5], [800, 705, 3], [278, 865, 2.2], [802, 930, -2.6], [290, 1085, -1.6], [795, 1150, 2.8]];

// ---------- кадр ----------
function frame(t) {
  uid = 0;
  let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">` + defs();

  // тряска камеры при ударе точки
  const shk = t > T.dot[1] && t < T.dot[1] + 0.35 ? Math.exp(-(t - T.dot[1]) * 12) : 0;
  s += `<g transform="translate(${f2(wob(t, 23, 14 * shk))} ${f2(wob(t, 19, 10 * shk, 1))})">`;

  // ===== ЧАСТЬ 1: хаос (бумага) =====
  if (t < T.expand[1] + 0.05) {
    s += `<rect x="-80" y="-80" width="${W + 160}" height="${H + 160}" fill="${C.paper}"/><rect x="-80" y="-80" width="${W + 160}" height="${H + 160}" fill="url(#dots)"/>`;
    const chaos = clamp(prog(t, T.capB[0], T.dim - 0.4)) * (1 - clamp(prog(t, T.dot[1], T.dot[1] + 0.4)));
    if (chaos > 0) s += `<rect x="-80" y="-80" width="${W + 160}" height="${H + 160}" fill="url(#vig)" opacity="${f2(chaos)}"/>`;

    // падение мусора после удара точки
    const fall = t > T.dot[1] ? (t - T.dot[1]) : 0;
    const fallY = 0.5 * 7000 * fall * fall;
    const fallLayer = (inner, k = 1) => fall > 0 ? `<g transform="translate(0 ${f2(fallY * k)}) rotate(${f2(fall * 18 * k)} 540 900)">${inner}</g>` : inner;

    // пинги
    let pg = '';
    const pingOp = 1 - 0.65 * clamp(prog(t, T.posts[0] - 0.1, T.posts[0] + 0.3));
    for (const p of PINGS) {
      if (t < p.t) continue;
      const u = prog(t, p.t, p.t + 0.3);
      const sc = E.outBack(u);
      const x = lerp(540, p.x, E.outCubic(u)), y = lerp(1640, p.y, E.outCubic(u)) - Math.sin(u * Math.PI) * 120;
      pg += ping(x + wob(t, 0.7, 4, p.x), y + wob(t, 0.9, 5, p.y), p.r, p.ci, p.l, p.n, sc, pingOp);
    }
    s += fallLayer(pg, 1.1);


    // затемнение перед чатом
    const dim = clamp(prog(t, T.dim, T.dim + 0.3));
    if (dim > 0) s += `<rect x="-80" y="-80" width="${W + 160}" height="${H + 160}" fill="${C.paper}" opacity="${f2(0.88 * dim)}"/>`;

    // чат «Актуально?»
    let ch = '';
    const rows = [['out', L.ask], ['in', L.no], ['out', L.ask], ['in', L.no], ['out', L.ask]];
    rows.forEach(([side, lab], i) => {
      const t0 = T.chat[i];
      if (t < t0) return;
      const y = 560 + i * 112;
      const sc = pop(t, t0, 0.3);
      ch += side === 'out' ? chatBubble('out', y, lab, sc, { fill: C.cyan }) : chatBubble('in', y, lab, sc, { fill: '#fff' });
    });
    if (t >= T.seen) {
      const u = clamp(prog(t, T.seen, T.seen + 0.25));
      ch += `<g opacity="${f2(u)}">` + text(992, 560 + 4 * 112 + 132, L.seen + ' ✓✓', 32, { w: 600, fill: '#7B868C', anchor: 'end' }) + '</g>';
    }
    s += fallLayer(ch, 0.8);

    // герой
    const ho = { t };
    // базовое дыхание
    ho.sq = wob(t, 0.9, 0.012);
    ho.ly = 0.75; ho.lx = wob(t, 0.3, 0.15);
    // моргание
    const blinks = [1.2, T.posts[0] + 0.3, T.dim - 0.8, T.chat[3]];
    let open = 1; for (const b of blinks) if (t > b && t < b + 0.14) open = 1 - Math.sin(Math.PI * (t - b) / 0.14);
    ho.open = open;
    ho.badge = t < T.pings[0] ? 0 : (t < T.pings[1] ? Math.max(1, Math.round(40 * Math.pow(prog(t, T.pings[0], T.pings[1]), 1.3))) : 40);
    if (t > T.pings[1]) ho.badge = '40+';
    ho.buzz = t > 0.4 && t < T.dim - 0.1 ? clamp(Math.sin(t * 22) * 0.5 + 0.5) * clamp(prog(t, 0.4, 1.0)) : 0;
    ho.shake = t > 0.4 && t < T.dim - 0.1 ? clamp(prog(t, 0.4, T.capB[1])) * 1.2 : 0;
    // эмоции по времени
    if (t < T.capB[0]) { ho.mouth = 'smile'; ho.eye = 1; ho.brow = 0; }
    else if (t < T.posts[0]) { ho.mouth = 'o'; ho.mo = tw(t, T.capB[0], T.capB[0] + 0.3, 0.6, 1); ho.eye = tw(t, T.capB[0], T.capB[0] + 0.3, 1, 1.22, E.outBack); ho.brow = -0.3; ho.browY = -8; ho.lx = wob(t, 1.7, 0.9); ho.ly = 0.2; }
    else if (t < T.dim) { ho.mouth = 'worried'; ho.eye = 1.12; ho.brow = -0.9; ho.sweat = pop(t, T.sweat, 0.35); ho.lx = wob(t, 0.9, 0.8); ho.ly = -0.2; ho.sq = wob(t, 7, 0.01); }
    else if (t < T.seen) { ho.mouth = 'flat'; ho.eye = 1; ho.brow = -0.5; ho.lx = 0.55; ho.ly = -0.75; ho.sweat = 1 - clamp(prog(t, T.dim, T.dim + 0.3)); }
    else if (t < T.dot[1] - 0.05) { ho.mouth = 'sad'; ho.eye = 1; ho.open = 0.45; ho.brow = -1; ho.ly = 0.8; ho.lx = 0; ho.sq = tw(t, T.seen, T.seen + 0.4, 0, 0.06, E.outBack); }
    else { // удар точки и взгляд вверх
      const u = prog(t, T.dot[1], T.dot[1] + 0.1);
      ho.mouth = 'o'; ho.mo = 0.8; ho.eye = 1.2; ho.brow = 0.0; ho.browY = -10; ho.ly = -1; ho.lx = 0;
      ho.sq = 0.06 - 0.16 * Math.sin(Math.PI * clamp(prog(t, T.dot[1], T.dot[1] + 0.22)));
      if (t > T.dotUp[0] + 0.15) { ho.mouth = 'smile'; ho.ly = tw(t, T.dotUp[0], T.dotUp[1], -1, -0.9); }
      void u;
    }
    s += hero(ho);

    // посты (перед героем; на T.dim разлетаются в стороны)
    let ps = '';
    L.posts.forEach(([name, body], i) => {
      const t0 = T.posts[i];
      if (t < t0) return;
      const [x, y, r] = POSTS_POS[i];
      const sc = pop(t, t0, 0.36);
      const jit = t > T.sweat && t < T.dim ? wob(t, 9 + i, 2.5, i) : 0;
      const away = E.inBack(prog(t, T.dim + i * 0.025, T.dim + 0.32 + i * 0.025));
      const dir = x < 540 ? -1 : 1;
      if (away >= 1) return;
      ps += postBubble(x + jit + dir * away * 900, y + wob(t, 0.8, 6, i) - away * 80, r + wob(t, 0.6, 0.8, i) + dir * away * 25, sc, name, body, (i * 3 + 1) % PAL.length, LETTERS[i * 2]);
    });
    s += ps;

    // туча
    const cloudSc = t < T.cloud ? 0 : (t < T.dot[0] + 0.34 ? pop(t, T.cloud, 0.4) : 1 - clamp(prog(t, T.dot[0] + 0.34, T.dot[0] + 0.40)));
    if (cloudSc > 0) s += cloud(540, 880 + wob(t, 0.8, 6), cloudSc, t);
    if (t > T.dot[0] + 0.34 && t < T.dot[0] + 0.6) { // «пуф»
      const u = prog(t, T.dot[0] + 0.34, T.dot[0] + 0.6);
      for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2; s += `<circle cx="${f2(540 + Math.cos(a) * (80 + 160 * u))}" cy="${f2(880 + Math.sin(a) * (50 + 120 * u))}" r="${f2(26 * (1 - u))}" fill="#9AA6AE" stroke="${C.ink}" stroke-width="4"/>`; }
    }

    // точка vacante
    if (t >= T.dot[0]) {
      let x = 540, y, r = 40, sqx = 1, sqy = 1;
      const land = 1900 - 640 * 1.3 - 38 * 1.3 - r + 6; // верх помпона
      if (t < T.dot[1]) { { const u = prog(t, T.dot[0], T.dot[1]); y = lerp(-80, land, u * u); } sqx = 0.88; sqy = 1.14; }
      else if (t < T.dotUp[0]) { y = land + 8; const u = prog(t, T.dot[1], T.dotUp[0]); sqx = 1.35 - 0.35 * u; sqy = 0.7 + 0.3 * u; }
      else { y = lerp(land, 820, E.outCubic(prog(t, T.dotUp[0], T.dotUp[1]))) + (t > T.dotUp[1] ? wob(t - T.dotUp[1], 1.8, 10) : 0); const pu = t > T.dotUp[1] ? 1 + 0.06 * Math.sin((t - T.dotUp[1]) * 14) : 1; sqx = pu; sqy = pu; }
      if (t >= T.expand[0]) { const u = E.inCubic(prog(t, T.expand[0], T.expand[1])); r = lerp(40, 1450, u); sqx = sqy = 1; y = lerp(y, 820, u); }
      if (t < T.expand[0]) {
        // искры вокруг висящей точки
        if (t > T.dotUp[1] - 0.1) for (let i = 0; i < 6; i++) { const a = i / 6 * Math.PI * 2 + t * 2; const rr = 78 + 8 * Math.sin(t * 9 + i); s += `<path d="M${f2(x + Math.cos(a) * rr)},${f2(y + Math.sin(a) * rr)} l${f2(Math.cos(a) * 20)},${f2(Math.sin(a) * 20)}" stroke="${C.ink}" stroke-width="7" stroke-linecap="round"/>`; }
        s += dot(x, y, r, sqx, sqy);
      } else s += `<circle cx="${x}" cy="${f2(y)}" r="${f2(r)}" fill="${C.cyan}"/>`;
    }
  }

  // ===== ЧАСТЬ 2: приложение (циан) =====
  if (t >= T.expand[1] && t < T.wipe[1] + 0.05) {
    s += `<rect x="-80" y="-80" width="${W + 160}" height="${H + 160}" fill="${C.cyan}"/><rect x="-80" y="-80" width="${W + 160}" height="${H + 160}" fill="url(#plus)"/>`;
    // телефон
    if (t >= T.phoneIn[0] && t < T.phoneOut[1]) {
      const u = E.outBack(prog(t, T.phoneIn[0], T.phoneIn[1]));
      let oy = (1 - clamp(u, 0, 1)) * 400, sc = 0.55 + 0.45 * u;
      if (t > T.phoneOut[0]) { const v = E.inBack(prog(t, T.phoneOut[0], T.phoneOut[1])); oy = v * 1500; }
      s += phoneUI(t, 0, oy, sc);
      // рука героя нажимает кнопку
      if (t > T.tap[0] - 0.1 && t < T.sent + 0.75 && PH.btn) {
        const uin = E.outCubic(prog(t, T.tap[0] - 0.1, T.tap[1] - 0.05));
        const uout = E.inCubic(prog(t, T.sent + 0.3, T.sent + 0.75));
        const press = Math.sin(Math.PI * clamp(prog(t, T.tap[1] - 0.05, T.tap[1] + 0.12)));
        const hx = lerp(1180, PH.btn.x + 40, uin) + uout * 500, hy = lerp(2150, PH.btn.y + 38, uin) + uout * 700 + press * 10;
        if (t > T.tap[1]) { const ru = prog(t, T.tap[1], T.tap[1] + 0.45); s += `<circle cx="${f2(PH.btn.x - 10)}" cy="${f2(PH.btn.y)}" r="${f2(40 + 130 * ru)}" fill="none" stroke="#fff" stroke-width="${f2(12 * (1 - ru))}" opacity="${f2(1 - ru)}"/>`; }
        const ax = hx + 260, ay = hy + 520;
        const d = `M${f2(ax)},${f2(ay)} Q${f2(hx + 220)},${f2(hy + 160)} ${f2(hx + 34)},${f2(hy + 40)}`;
        s += `<path d="${d}" fill="none" stroke="${C.ink}" stroke-width="104" stroke-linecap="round"/><path d="${d}" fill="none" stroke="${C.orange}" stroke-width="80" stroke-linecap="round"/>`;
        s += `<g transform="translate(${f2(hx)} ${f2(hy)}) rotate(-28) scale(${f2(1.3 * (1 - 0.08 * press))})">` +
          `<rect x="-17" y="-92" width="34" height="96" rx="17" fill="${C.skin}" stroke="${C.ink}" stroke-width="8"/>` +
          `<ellipse cx="8" cy="22" rx="46" ry="42" fill="${C.skin}" stroke="${C.ink}" stroke-width="8"/>` +
          `<rect x="-14" y="-40" width="28" height="44" fill="${C.skin}"/>` +
          `<path d="M-24,4 q14,-8 30,0 M-20,24 q16,-8 34,0" fill="none" stroke="${C.ink}" stroke-width="6" stroke-linecap="round" opacity=".5"/></g>`;
      }
    }
    // герой радуется
    if (t >= T.heroJump[0]) {
      const u = E.outBack(prog(t, T.heroJump[0], T.heroJump[1]));
      const jt = t - T.heroJump[1];
      const jump = jt > 0 ? Math.abs(Math.sin(jt * Math.PI * 2.1)) * 90 * Math.exp(-jt * 0.6) : 0;
      const yy = lerp(2700, 1900, u) - jump;
      const sq = jt > 0 ? 0.05 * Math.cos(jt * Math.PI * 4.2) : 0;
      const hat = t > T.confetti ? Math.max(0, Math.sin(clamp(prog(t, T.confetti, T.confetti + 0.7)) * Math.PI)) : 0;
      s += hero({ t, y: yy, sq, arms: 'up', happy: true, mouth: 'grin', cheeks: 1, hat, hatRot: hat * 16, brow: -0.2, browY: -8 });
    }
    s += confetti(t, T.confetti, 540, 1250);
    // переход на графит
    if (t >= T.wipe[0]) { const u = E.inCubic(prog(t, T.wipe[0], T.wipe[1])); s += `<circle cx="540" cy="1250" r="${f2(lerp(0, 1500, u))}" fill="${C.ink}"/>`; }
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
    if (u3 > 0) s += `<g opacity="${f2(u3)}" transform="translate(0 ${f2((1 - E.outCubic(u3)) * 30)})">` + text(540, 1118, L.endLine, tw_(L.endLine, 60, 900) > 940 ? 50 : 60, { w: 900, fam: 'VD', fill: '#fff', anchor: 'middle' }) + '</g>';
    const u4 = pop(t, e + 0.6, 0.4);
    if (u4 > 0) {
      const pw = tw_(L.endPill, 48, 900) + 110;
      const ctaT = vd('v9') ? T.vo.v9 + vd('v9') - 1.5 : e + 1.0;
      const pulse = 1 + 0.06 * Math.max(0, Math.sin(Math.PI * clamp(prog(t, ctaT, ctaT + 0.35)))) + 0.03 * Math.max(0, Math.sin((t - e - 1.0) * 5));
      s += `<g transform="translate(540 1240) scale(${f2(u4 * pulse)})"><rect x="${f2(-pw / 2 + 8)}" y="-46" width="${f2(pw)}" height="104" rx="52" fill="#000" opacity=".45"/><rect x="${f2(-pw / 2)}" y="-54" width="${f2(pw)}" height="104" rx="52" fill="${C.cyan}"/>` + text(0, 15, L.endPill, 48, { w: 900, fam: 'VD', fill: C.ink, anchor: 'middle' }) + '</g>';
    }
    // бегущая строка городов
    const mu = clamp(prog(t, e + 0.8, e + 1.2));
    if (mu > 0) {
      const line = L.cities.join('  ·  ') + '  ·  ';
      const lw = tw_(line, 38, 700, 'VU');
      const off = ((t - e) * 120) % lw;
      s += `<g opacity="${f2(0.75 * mu)}">` + text(-off, 1372, line + line + line, 38, { w: 700, fill: '#8FA3AD' }) + '</g>';
    }
    // герой машет снизу
    const hu = E.outBack(prog(t, e + 0.3, e + 0.75));
    if (hu > 0) {
      const blink = (t > e + 1.6 && t < e + 1.74) ? 1 - Math.sin(Math.PI * (t - e - 1.6) / 0.14) : 1;
      s += hero({ t, x: 540, y: lerp(2600, 2080, hu), s: 0.95, arms: 'wave', wave: t * 9, mouth: 'smile', cheeks: 0.8, ly: -0.3, open: blink });
    }
    // искорки у точки логотипа
    if (t > e + 0.35) for (let i = 0; i < 3; i++) { const ph = (t * 0.9 + i / 3) % 1; const a = -2.2 + i * 0.5; s += `<path d="M${f2(166 + Math.cos(a) * (40 + ph * 50))},${f2(888 + Math.sin(a) * (40 + ph * 50))} l${f2(Math.cos(a) * 18)},${f2(Math.sin(a) * 18)}" stroke="${C.cyan}" stroke-width="6" stroke-linecap="round" opacity="${f2(1 - ph)}"/>`; }
  }

  s += '</g>'; // тряска

  if (COVER) return s + caption(L.capA, 2.0, [0, 99], { y: 400, size: 84 }) + '</svg>';
  // подписи поверх всего
  s += caption(L.capA, t, T.capA, { y: 400 });
  s += caption(L.capB, t, T.capB, { y: 400, accentLine: 1 });
  s += caption(L.capC, t, T.capC, { y: 400, accentLine: 0 });
  s += caption(L.capD, t, T.capD, { y: 440 });
  s += caption(L.capE, t, T.capE, { y: 400, accentLine: 1 });
  s += pluses(t);
  s += caption(L.capI, t, T.capI, { y: 520, size: 120, accentLine: 1 });
  return s + '</svg>';
}

// ---------- звук: список событий ----------
window.SFX = (() => {
  const a = [];
  const add = (t, name, opt = {}) => a.push(Object.assign({ t: Math.round(t * 1000) / 1000, name }, opt));
  for (const [k, v] of Object.entries(T)) if (k.startsWith('cap') && k !== 'capD') add(v[0], 'caption');
  T.plus.forEach(t => add(t, 'plus'));
  add(T.capD[0], 'caption');
  PINGS.forEach((p, i) => add(p.t, 'ping', { pitch: [0, 2, 4, 5, 7, 9][i % 6], gain: 0.55 + 0.45 * (i / PINGS.length) }));
  T.posts.forEach((t, i) => add(t, 'bubble', { pitch: i }));
  add(T.sweat, 'sweat');
  for (const [id, at] of Object.entries(T.vo)) if (vd(id)) add(at, 'vo', { id, dur: vd(id) });
  add(T.dim, 'swoosh_soft');
  T.chat.forEach((t, i) => add(t, i % 2 ? 'nope' : 'send'));
  add(T.seen - 0.04, 'scratch');
  add(T.seen + 0.12, 'sadtrombone');
  add(T.cloud, 'cloud');
  add(T.dot[0], 'slide_down');
  add(T.dot[0] + 0.34, 'puff');
  add(T.dot[1], 'boing');
  add(T.dotUp[0], 'slide_up');
  add(T.expand[0] - 0.5, 'riser', { dur: 0.5 });
  add(T.expand[1] - 0.06, 'reveal');
  add(T.phoneIn[0], 'whoosh');
  T.cards.forEach(t => add(t, 'swish'));
  for (let i = 0; i < 14; i++) add(T.count[0] + i * 0.065, 'tick', { gain: 0.5 + 0.5 * (1 - i / 14) });
  add(T.mark, 'marker');
  add(T.tap[1], 'tap');
  add(T.sent, 'success');
  add(T.banner + 0.1, 'notify');
  add(T.phoneOut[0], 'whoosh_down');
  add(T.heroJump[0] + 0.05, 'jump');
  add(T.confetti, 'confetti');
  add(T.wipe[0], 'whoosh');
  add(T.end, 'sting');
  add(T.end + 0.22, 'pop_small'); add(T.end + 0.6, 'pop_small');
  return a.sort((x, y) => x.t - y.t);
})();
window.TIMING = T;

const root = document.getElementById('root');
window.seek = t => { root.innerHTML = frame(t); };
window.ready = (async () => {
  const sizes = ['900 40px VD', '800 40px VD', '500 20px VU', '600 20px VU', '700 20px VU', '800 20px VU'];
  await Promise.all(sizes.map(f => document.fonts.load(f, 'АәҚқ₸')));
  await new Promise(r => { const im = new Image(); im.onload = r; im.onerror = r; im.src = LOGO; });
  window.seek(0);
  return true;
})();
