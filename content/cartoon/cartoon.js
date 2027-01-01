'use strict';
// Мультик дня 1080×1920 из конструктора: серия episodes/<дата>-<имя>.json → cartoon.py build → timeline.json → кадры.
// Серия — цепочка сцен (S ниже): hook, street, bus, phone, place, dialog, money, bars, calendar, versus, list, think,
// win, end. Говорят герой vacante и другие персонажи (CAST), рот каждого открывается по громкости его голоса.
// window.load(tl) готовит, window.seek(t) рисует кадр, window.sfx() отдаёт звуки сцен для sound.py.
// Зоны TikTok/Reels/Shorts (HyperFrames vertical.md): всё важное между y 288 и 1248, x 120–888 (ниже 840 — до 780).
// Мультик 2.0 (14.12): камера (общий план → крупный план говорящего, наезд на панчлайн, тряска), переходы
// (рывок камеры, перемотка в прошлое, вспышка), субтитры по словам, плёночное зерно и виньетка поверх кадра.
// Рисует в #stage (проект HyperFrames, studio.py) или в #root (render.mjs).

const W = 1080, H = 1920, CAP_Y = 400, CAP_Y_DIALOG = 570, LABEL_Y = 400, STOPWATCH_Y = 296; // субтитры: верх безопасной зоны; в диалоге — под надписью
const TRANS = { whip: 0.26, flash: 0.2, rewind: 0.8, cut: 0 };
const stage = () => document.getElementById('stage') || document.getElementById('root');
const LOGO_L = '../../app/assets/logo-light.png', LOGO_D = '../../app/assets/logo-dark.png';
let TL = null, cid = 0;

// ---------- персонажи ----------
const CAST = {
  hero: {},
  boss: { coat: '#364FC7', coatD: '#2B3FA0', collar: '#DBE4FF', mitten: '#DDA57C', cap: 'none', hair: 'bun', hairC: '#3B2A22', skin: '#DDA57C' },
  chef: { coat: '#FFFFFF', coatD: '#C9D1D6', collar: '#FFFFFF', mitten: '#DDA57C', cap: 'chef', hair: 'short', hairC: '#3B2A22', skin: '#DDA57C' },
  friend: { coat: '#9C36B5', coatD: '#7B2A90', collar: '#F3D9FA', mitten: '#F06595', cap: 'beanie', capC: '#F06595', capD: '#C2255C', capR: '#A61E4D', pom: '#FFD43B', hair: 'long', hairC: '#2B1D18', skin: '#E8B48E' },
};
const SUB_COLOR = { hero: '#FFFFFF', boss: '#FFD43B', friend: '#FFC9E3' };
const ARMS = { worry: 'shrug', shock: 'up', happy: 'up', cold: 'hug', sad: 'shrug', think: 'phone', angry: 'shrug' };

function mouthAt(who, t) {
  const a = TL.mouth[who];
  return a ? a[clamp(Math.round(t * TL.fps), 0, a.length - 1)] || 0 : 0;
}
const lineAt = (sh, t) => sh.lines.find(l => t >= l.t0 - 0.05 && t < l.t1 + 0.08);
const talking = (sh, who, t) => { const l = lineAt(sh, t); return !!l && l.who === who; };
const firstLine = (sh, who) => sh.lines.find(l => l.who === who);

function face(mood, t, who, sh) {
  const blink = ((t + (who === 'hero' ? 0.7 : 2.1)) % 3.4) < 0.13 ? 0.08 : 1;
  const o = { open: blink, t, cheeks: 0.3, brow: 0.05, mouth: 'smile', eye: 1.04 };
  switch (mood) {
    case 'happy': Object.assign(o, { brow: -0.1, cheeks: 0.7, mouth: 'grin', eye: 1.06 }); break;
    case 'worry': Object.assign(o, { brow: -0.55, mouth: 'sad', eye: 1.1, cheeks: 0 }); break;
    case 'shock': Object.assign(o, { brow: -0.7, browY: -16, mouth: 'o', mo: 1, eye: 1.3, cheeks: 0 }); break;
    case 'sad': Object.assign(o, { brow: -0.95, browY: -6, mouth: 'sad', open: Math.min(blink, 0.88), ly: 0.45, eye: 1.0, cheeks: 0 }); break;
    case 'cold': Object.assign(o, { brow: -0.4, mouth: 'teeth', chatter: 1, frost: 1, shake: 1, cheeks: 0 }); break;
    case 'angry': Object.assign(o, { brow: 1.15, browY: 14, open: Math.min(blink, 0.74), eye: 0.96, mouth: 'flat', cheeks: 0 }); break;
    case 'think': Object.assign(o, { brow: -0.2, mouth: 'flat', lx: -0.5, ly: -0.8 }); break;
  }
  if (sh && talking(sh, who, t)) { // грустный и злой говорят круглым ртом: улыбчивый «talk» читается как радость
    const m = mouthAt(who, t);
    if (mood === 'sad' || mood === 'worry' || mood === 'angry') { o.mouth = 'o'; o.mo = 0.35 + m * 0.6; }
    else { o.mouth = 'talk'; o.mo = 0.12 + m * 0.88; }
  }
  return o;
}
/** Персонаж who ('hero' | 'boss' | 'friend') в сцене sh: лицо по настроению, рот по голосу, o — поза и место. */
/** Настроение персонажа по репликам: у реплики может быть moods {hero, boss, friend} — с её начала. */
function moodOf(sh, who, t) {
  let m = null;
  for (const l of sh.lines) if (l.moods && l.moods[who] && t >= l.t0 - 0.05) m = l.moods[who];
  return m;
}
function actor(who, sh, t, o) {
  const look = who === 'boss' ? (sh.boss || 'boss') : who;
  const mood = moodOf(sh, who, t) || o.mood || (who === 'hero' ? sh.mood : who === 'boss' ? sh.bossMood : sh.friendMood) || 'neutral';
  const m = talking(sh, who, t) ? mouthAt(who, t) : 0;
  const base = Object.assign({}, CAST[look] || {}, face(mood, t, who, sh), { rot: m * 1.5 + wob(t, 0.35, 1.4), sq: -m * 0.012 });
  return hero(Object.assign(base, o, { mood: undefined }));
}

// ---------- общие детали ----------
const MOOD_BG = {
  worry: ['#4C6EF5', '#5C7CFA'], shock: ['#F03E3E', '#FA5252'], sad: ['#748FFC', '#8299FA'], cold: ['#74C0FC', '#8DCDFD'],
  happy: ['#FFD43B', '#FFE066'], neutral: ['#15AABF', '#22B8CF'], think: ['#845EF7', '#9775FA'], angry: ['#F76707', '#FD7E14'],
};
function rays(cx, cy, col, rot, op = 0.6, n = 18) {
  let s = '';
  for (let i = 0; i < n; i += 2) {
    const a0 = (i / n) * 2 * Math.PI + rot * Math.PI / 180, a1 = ((i + 1) / n) * 2 * Math.PI + rot * Math.PI / 180;
    s += `<path d="M${cx},${cy} L${f2(cx + Math.cos(a0) * 2600)},${f2(cy + Math.sin(a0) * 2600)} L${f2(cx + Math.cos(a1) * 2600)},${f2(cy + Math.sin(a1) * 2600)} Z" fill="${col}" opacity="${op}"/>`;
  }
  return s;
}
function card(x, y, w, h, fill = C.white, r = 44) {
  return `<rect x="${f2(x + 10)}" y="${f2(y + 14)}" width="${f2(w)}" height="${f2(h)}" rx="${r}" fill="${C.ink}"/>` +
    `<rect x="${f2(x)}" y="${f2(y)}" width="${f2(w)}" height="${f2(h)}" rx="${r}" fill="${fill}" stroke="${C.ink}" stroke-width="8"/>`;
}
function fitLines(s, size, weight, fam, maxW, maxLines, min = 36) {
  let z = size;
  // Строк не больше maxLines, и самое длинное слово целиком внутри: «продавец-консультант?» вылезал за карточку.
  const over = ls => ls.length > maxLines || ls.some(l => tw_(l, z, weight, fam) > maxW);
  while (z > min && over(wrap(s, z, weight, fam, maxW))) z -= 2;
  return z;
}
/** Текст по центру в несколько строк вокруг cy. */
function block(cx, cy, s, size, { w = 900, fam = 'VD', fill = C.ink, maxW = 860, lh = 1.12, max = 3, extra = '' } = {}) {
  const ls = wrap(String(s), size, w, fam, maxW).slice(0, max), h = ls.length * size * lh;
  let g = '';
  ls.forEach((l, i) => { g += text(cx, cy - h / 2 + size * 0.8 + i * size * lh, l, size, { w, fam, fill, anchor: 'middle', extra }); });
  return { svg: g, h };
}
/** Карточка-заголовок: выпрыгивает, первые полсекунды дрожит. */
function titleCard(s, cy, u, { fill = C.white, ink = C.ink, size = 96, rot = -2 } = {}) {
  if (!s) return '';
  const z = fitLines(s, size, 900, 'VD', 840, 3, 56);
  const n = wrap(s, z, 900, 'VD', 840).length, h = n * z * 1.12 + 100;
  const sc = pop(u, 0.12, 0.4), sh = u < 0.7 ? wob(u, 9, 3 * (1 - u / 0.7)) : 0;
  return `<g transform="translate(540 ${cy}) rotate(${f2(rot + sh)}) scale(${f2(sc)}) translate(-540 ${-cy})">` +
    card(70, cy - h / 2, 940, h, fill) + block(540, cy, s, z, { fill: ink, maxW: 840 }).svg + '</g>';
}
function pill(cx, cy, s, z, fill = C.yellow, sc = 1) {
  const w = tw_(s, z, 800, 'VD') + z * 1.8, h = z * 1.9;
  return `<g transform="translate(${f2(cx)} ${f2(cy)}) scale(${f2(sc)})"><rect x="${f2(-w / 2 + 8)}" y="${f2(-h / 2 + 10)}" width="${f2(w)}" height="${f2(h)}" rx="${f2(h / 2)}" fill="${C.ink}"/>` +
    `<rect x="${f2(-w / 2)}" y="${f2(-h / 2)}" width="${f2(w)}" height="${f2(h)}" rx="${f2(h / 2)}" fill="${fill}" stroke="${C.ink}" stroke-width="8"/>` +
    text(0, z * 0.36, s, z, { w: 800, fam: 'VD', anchor: 'middle' }) + '</g>';
}
const num = v => Number(String(v).replace(/[^\d.]/g, '')) || 0;
const ink = (x, y, w, h, r, fill, sw = 7) => `<rect x="${f2(x)}" y="${f2(y)}" width="${f2(w)}" height="${f2(h)}" rx="${r}" fill="${fill}" stroke="${C.ink}" stroke-width="${sw}"/>`;

/** Крупный значок рядом с героем: question, money, clock, snow, alert, heart. */
function bigIcon(kind, x, y, sc, u) {
  if (!kind || sc <= 0) return '';
  let s = `<g transform="translate(${x} ${f2(y + wob(u, 0.8, 12))}) rotate(${f2(wob(u, 0.6, 8))}) scale(${f2(sc)})">`;
  if (kind === 'question' || kind === 'alert') {
    s += `<circle cx="8" cy="10" r="110" fill="${C.ink}"/><circle r="110" fill="${C.yellow}" stroke="${C.ink}" stroke-width="9"/>`;
    s += text(0, 58, kind === 'question' ? '?' : '!', 170, { w: 900, fam: 'VD', anchor: 'middle' });
  } else if (kind === 'money') {
    for (let i = 2; i >= 0; i--) s += `<g transform="translate(${-i * 16} ${i * 22}) rotate(${-8 + i * 6})">${ink(-120, -70, 240, 140, 16, i ? '#8CE99A' : '#69DB7C')}<circle r="40" fill="none" stroke="${C.ink}" stroke-width="7"/>` + text(0, 24, '₸', 64, { w: 900, fam: 'VD', anchor: 'middle' }) + '</g>';
  } else if (kind === 'clock') {
    s += `<circle cx="8" cy="10" r="110" fill="${C.ink}"/><circle r="110" fill="#fff" stroke="${C.ink}" stroke-width="9"/>`;
    s += `<line x1="0" y1="0" x2="0" y2="-62" stroke="${C.ink}" stroke-width="14" stroke-linecap="round" transform="rotate(${f2(u * 40)})"/><line x1="0" y1="0" x2="0" y2="-86" stroke="${C.red}" stroke-width="9" stroke-linecap="round" transform="rotate(${f2(u * 480)})"/><circle r="12" fill="${C.ink}"/>`;
  } else if (kind === 'snow') {
    s += `<circle cx="8" cy="10" r="110" fill="${C.ink}"/><circle r="110" fill="#D0EBFF" stroke="${C.ink}" stroke-width="9"/>`;
    for (let i = 0; i < 6; i++) s += `<g transform="rotate(${i * 60})"><path d="M0,0 V-78 M0,-48 l-20,-18 M0,-48 l20,-18" stroke="${C.ink}" stroke-width="11" stroke-linecap="round" fill="none"/></g>`;
  } else if (kind === 'heart') {
    s += `<path d="M0,90 C-150,-10 -110,-120 -40,-110 C-15,-106 0,-86 0,-70 C0,-86 15,-106 40,-110 C110,-120 150,-10 0,90 Z" fill="${C.red}" stroke="${C.ink}" stroke-width="9"/>`;
  }
  return s + '</g>';
}

// ---------- зима и город ----------
const FLAKES = (() => { const r = rng(5); return Array.from({ length: 90 }, () => ({ x: r() * 1200 - 60, y: r() * 2100, v: 90 + r() * 140, s: 5 + r() * 11, ph: r() * 6, k: r() })); })();
function snowfall(t, amount, wind = 0) {
  if (amount <= 0) return '';
  let s = '';
  for (const f of FLAKES) {
    if (f.k > amount) continue;
    const sp = f.v * (1 + wind * 2.2);
    const y = ((f.y + t * sp) % 2100) - 90;
    const x = ((f.x + wob(t, 0.35, 26, f.ph) + wind * (t * sp * 0.9) + 120000) % 1240) - 80;
    s += `<circle cx="${f2(x)}" cy="${f2(y)}" r="${f2(f.s)}" fill="#fff" stroke="${C.ink}" stroke-width="3" stroke-opacity=".35"/>`;
  }
  return s;
}
function ground(y, col = C.snow) {
  let d = `M-80,${H + 80} L-80,${y}`;
  for (let x = -80; x <= W + 80; x += 60) d += ` L${x},${f2(y + Math.sin(x * 0.013 + 1.3) * 14)}`;
  d += ` L${W + 80},${H + 80} Z`;
  return `<path d="${d}" fill="${col}" stroke="${C.ink}" stroke-width="8" stroke-linejoin="round"/>`;
}
const CITY = (() => {
  const r = rng(31), far = [], near = [];
  for (let x = 0; x < 2400;) { const w = 140 + r() * 120; far.push({ x, w, h: 420 + r() * 420 }); x += w + 8; }
  for (let x = 0; x < 2600;) { const w = 230 + r() * 150; near.push({ x, w, h: 300 + r() * 320, c: Math.floor(r() * 3), lit: r() }); x += w + 40 + r() * 60; }
  return { far, near };
})();
/** Улица: дальние силуэты и ближние дома с окнами, едут влево на off пикселей. */
function city(off, gy, warm = false) {
  let s = '';
  const farC = warm ? '#EBC9A4' : '#B9CFE1', pal = warm ? ['#D9895B', '#C96F4A', '#E0A270'] : ['#5C7C99', '#7A8FA6', '#4F6D8A'];
  for (const rep of [0, 2400]) for (const b of CITY.far) {
    const x = b.x - (off * 0.4) % 2400 + rep - 100;
    if (x > W || x + b.w < -40) continue;
    s += `<rect x="${f2(x)}" y="${f2(gy - b.h)}" width="${f2(b.w)}" height="${f2(b.h + 20)}" fill="${farC}"/>`;
  }
  for (const rep of [0, 2600]) for (const b of CITY.near) {
    const x = b.x - off % 2600 + rep - 100;
    if (x > W + 20 || x + b.w < -20) continue;
    s += ink(x, gy - b.h, b.w, b.h + 30, 6, pal[b.c]);
    s += `<rect x="${f2(x - 6)}" y="${f2(gy - b.h - 14)}" width="${f2(b.w + 12)}" height="26" rx="13" fill="#fff" stroke="${C.ink}" stroke-width="6"/>`;
    const cols = Math.floor((b.w - 40) / 64), rows = Math.floor((b.h - 80) / 92);
    for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
      const lit = ((i * 7 + j * 13 + Math.floor(b.lit * 10)) % 5) < 2;
      s += `<rect x="${f2(x + 26 + i * 64)}" y="${f2(gy - b.h + 40 + j * 92)}" width="40" height="54" rx="6" fill="${lit ? '#FFE8A3' : '#33495E'}"/>`;
    }
  }
  return s;
}
function thermo(x, y, temp, sc) {
  if (sc <= 0) return '';
  const lab = (temp < 0 ? '−' : '') + Math.abs(temp) + '°';
  return `<g transform="translate(${x} ${y}) rotate(5) scale(${f2(sc)})">${card(-150, -110, 300, 220, C.ink, 40)}` +
    `<rect x="-112" y="-70" width="40" height="120" rx="20" fill="#fff" stroke="#fff" stroke-width="4"/><rect x="-102" y="-20" width="20" height="70" rx="10" fill="#4DABF7"/><circle cx="-92" cy="58" r="28" fill="#4DABF7" stroke="#fff" stroke-width="6"/>` +
    text(42, 34, lab, 92, { w: 900, fam: 'VD', fill: C.cyan, anchor: 'middle' }) + '</g>';
}
function breath(t, x, y) {
  let s = '';
  for (let i = 0; i < 3; i++) {
    const ph = (t * 0.9 + i / 3) % 1;
    s += `<circle cx="${f2(x + ph * 150)}" cy="${f2(y - ph * 110)}" r="${f2(12 + ph * 36)}" fill="#fff" stroke="${C.ink}" stroke-width="4" stroke-opacity=".4" opacity="${f2(0.85 * (1 - ph))}"/>`;
  }
  return s;
}

// ---------- здания ----------
const KIND = {
  cafe: { wall: '#F4EFE6', awn: [C.orange, '#fff'], board: C.ink, boardInk: C.yellow, inside: 'tables' },
  shop: { wall: '#E7F5FF', awn: [C.teal, '#fff'], board: C.teal, boardInk: '#fff', inside: 'shelves' },
  warehouse: { wall: '#CED4DA', awn: null, board: C.orange, boardInk: C.ink, inside: 'boxes' },
  office: { wall: '#DBE4FF', awn: null, board: '#364FC7', boardInk: '#fff', inside: 'desks' },
  carwash: { wall: '#D0EBFF', awn: ['#1C7ED6', '#fff'], board: '#1C7ED6', boardInk: '#fff', inside: 'bubbles' },
  salon: { wall: '#FFDEEB', awn: ['#E64980', '#fff'], board: '#E64980', boardInk: '#fff', inside: 'mirrors' },
};
/** Фасад заведения шириной w с левого края x до земли gy: вывеска, навес, витрина с объявлением, дверь. */
function store(kind, x, gy, w, sign, notice, nu, { doorOpen = 0, h = 1040 } = {}) {
  const K = KIND[kind] || KIND.cafe, top = gy - h;
  let s = ink(x, top, w, h + 40, 10, K.wall, 9);
  // вывеска
  const bz = sign ? fit(sign, 64, 900, 'VD', w - 120, 30) : 0;
  s += ink(x + 30, top + 30, w - 60, 120, 24, K.board, 8);
  if (sign) s += text(x + w / 2, top + 90 + bz * 0.36, sign, bz, { w: 900, fam: 'VD', fill: K.boardInk, anchor: 'middle' });
  // навес полосками
  if (K.awn) {
    const n = Math.max(6, Math.round(w / 90)), sw = (w + 40) / n;
    for (let i = 0; i < n; i++) s += `<path d="M${f2(x - 20 + i * sw)},${top + 170} h${f2(sw)} v70 q${f2(-sw / 2)},34 ${f2(-sw)},0 Z" fill="${K.awn[i % 2]}" stroke="${C.ink}" stroke-width="6" stroke-linejoin="round"/>`;
  }
  // витрина
  const wx = x + 40, wy = top + 290, ww = w * 0.56, wh = 470;
  s += ink(wx, wy, ww, wh, 16, '#A5D8FF', 8);
  s += `<path d="M${f2(wx + 30)},${wy + 40} l120,0 M${f2(wx + 30)},${wy + 70} l70,0" stroke="#fff" stroke-width="12" stroke-linecap="round" opacity=".6"/>`;
  if (K.inside === 'shelves' || K.inside === 'boxes') for (let j = 0; j < 3; j++) {
    s += `<rect x="${f2(wx + 20)}" y="${wy + 150 + j * 110}" width="${f2(ww - 40)}" height="10" fill="#748FFC"/>`;
    for (let i = 0; i < Math.floor((ww - 60) / 70); i++) s += `<rect x="${f2(wx + 30 + i * 70)}" y="${wy + 100 + j * 110}" width="52" height="50" rx="6" fill="${[C.orange, C.yellow, '#69DB7C', '#FF8787'][(i + j) % 4]}" stroke="${C.ink}" stroke-width="4"/>`;
  } else {
    for (let i = 0; i < 2; i++) s += `<g transform="translate(${f2(wx + ww * (0.3 + i * 0.42))} ${wy + wh - 90})"><ellipse rx="70" ry="18" fill="#fff" stroke="${C.ink}" stroke-width="5"/><rect x="-8" y="10" width="16" height="70" fill="${C.ink}"/></g>`;
  }
  // дверь
  const dx = x + w * 0.66, dw = w * 0.28, dy = gy - 700;
  s += ink(dx, dy, dw, 700, 14, doorOpen > 0 ? '#2B3A42' : '#8D6E63', 8);
  if (doorOpen < 1) s += `<g transform="translate(${f2(dx)} 0) scale(${f2(1 - doorOpen * 0.8)} 1) translate(${f2(-dx)} 0)">${ink(dx, dy, dw, 700, 14, '#8D6E63', 8)}<rect x="${f2(dx + 26)}" y="${dy + 40}" width="${f2(dw - 52)}" height="260" rx="10" fill="#A5D8FF" stroke="${C.ink}" stroke-width="6"/><circle cx="${f2(dx + dw - 34)}" cy="${dy + 380}" r="14" fill="${C.yellow}" stroke="${C.ink}" stroke-width="5"/></g>`;
  // объявление на витрине
  if (notice && nu > 0) {
    const nx = wx + ww / 2, ny = wy + 120;
    const nz = fitLines(notice, 54, 900, 'VD', ww - 110, 3, 30), nh = wrap(notice, nz, 900, 'VD', ww - 110).length * nz * 1.12 + 70;
    s += `<g transform="translate(${f2(nx)} ${ny}) rotate(-4) scale(${f2(nu)})">${ink(-(ww - 70) / 2, -nh / 2 + 40, ww - 70, nh, 6, '#fff', 6)}` +
      `<rect x="-60" y="${f2(-nh / 2 + 22)}" width="120" height="36" fill="${C.yellow}" opacity=".85" transform="rotate(3)"/>` +
      block(0, 40, notice, nz, { maxW: ww - 110, fill: C.red }).svg + '</g>';
  }
  return s;
}

// ---------- телефон ----------
const PH = { x: 150, y: 540, w: 780, h: 1420, r: 90, bez: 20 };
function vacCard(x, y, w, c, a = 1) {
  if (a <= 0) return '';
  const [title, place, pay, tag] = c, h = 210;
  let s = `<g opacity="${f2(clamp(a * 3))}" transform="translate(0 ${f2((1 - E.outBack(a)) * 160)})">`;
  s += `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="30" fill="${C.card}" stroke="#2E373C" stroke-width="3"/>`;
  s += text(x + 34, y + 66, title, fit(title, 46, 800, 'VD', w - (tag ? 260 : 80), 26), { w: 800, fam: 'VD', fill: '#fff' });
  s += `<circle cx="${x + 46}" cy="${y + 106}" r="9" fill="none" stroke="${C.grey}" stroke-width="5"/>` + text(x + 66, y + 117, place || '', 32, { w: 600, fill: C.grey });
  s += text(x + 34, y + 180, pay || '', fit(pay || '', 46, 800, 'VD', w - 70, 26), { w: 800, fam: 'VD', fill: C.cyan });
  if (tag) {
    const tz = 26, tw = tw_(tag, tz, 700, 'VU') + 36;
    s += `<rect x="${f2(x + w - tw - 24)}" y="${y + 28}" width="${f2(tw)}" height="48" rx="24" fill="${C.yellow}"/>` + text(x + w - tw / 2 - 24, y + 61, tag, tz, { w: 700, anchor: 'middle' });
  }
  return s + '</g>';
}
function finger(x, y, u) { // u < 0 — палец ещё не появился, 0…1 — подъезжает, 1 — касание
  if (u < 0) return '';
  const k = E.outCubic(clamp(u)) - E.inCubic(prog(u, 1.35, 1.7)), fx = x + (1 - k) * 260, fy = y + (1 - k) * 320; // после касания уходит
  if (k <= 0 && u > 1) return u < 1.8 ? `<circle cx="${x}" cy="${y}" r="${f2(30 + (u - 1) * 260)}" fill="none" stroke="${C.cyan}" stroke-width="10" opacity="${f2(clamp(1 - (u - 1) * 2.5))}"/>` : '';
  const press = u >= 1 ? Math.max(0, 1 - (u - 1) * 3) : 0;
  let s = '';
  if (u >= 1) { const r = 30 + (u - 1) * 260; s += `<circle cx="${x}" cy="${y}" r="${f2(r)}" fill="none" stroke="${C.cyan}" stroke-width="10" opacity="${f2(clamp(1 - (u - 1) * 2.5))}"/>`; }
  s += `<g transform="translate(${f2(fx + 18)} ${f2(fy + 26 + press * 6)}) rotate(-24)">`;
  s += `<rect x="-34" y="-20" width="68" height="250" rx="34" fill="${C.skin}" stroke="${C.ink}" stroke-width="8"/><rect x="-18" y="-6" width="36" height="34" rx="12" fill="#F8D9C0"/>`;
  s += `<rect x="-70" y="150" width="150" height="200" rx="60" fill="${C.skin}" stroke="${C.ink}" stroke-width="8"/>`;
  return s + '</g>';
}
function phone(sh, u, t) {
  const P = PH, sx = P.x + P.bez, sy = P.y + P.bez, sw = P.w - 2 * P.bez, shh = P.h - 2 * P.bez;
  const enter = E.outBack(prog(u, 0, 0.4)), vib = sh.screen === 'notify' && u < (sh.t1 - sh.t0) - 0.3 ? wob(t, 23, 7) : 0;
  const id = 'scr' + (cid++);
  let s = `<g transform="translate(${f2(vib)} ${f2((1 - enter) * 700)})">`;
  s += `<rect x="${P.x + 14}" y="${P.y + 18}" width="${P.w}" height="${P.h}" rx="${P.r}" fill="#000" opacity=".5"/>`;
  s += `<rect x="${P.x}" y="${P.y}" width="${P.w}" height="${P.h}" rx="${P.r}" fill="#0D1113" stroke="${C.ink}" stroke-width="8"/>`;
  s += `<clipPath id="${id}"><rect x="${sx}" y="${sy}" width="${sw}" height="${shh}" rx="${P.r - 18}"/></clipPath><g clip-path="url(#${id})">`;
  s += `<rect x="${sx}" y="${sy}" width="${sw}" height="${shh}" fill="${C.screen}"/>`;
  const X0 = sx + 36, X1 = sx + sw - 36, CW = X1 - X0;
  const d = sh.t1 - sh.t0;
  const head = () => `<image href="${LOGO_L}" x="${X0}" y="${sy + 46}" width="210" height="50.4"/>` +
    (sh.city ? `<rect x="${f2(X1 - tw_(sh.city, 30, 700, 'VU') - 90)}" y="${sy + 38}" width="${f2(tw_(sh.city, 30, 700, 'VU') + 90)}" height="66" rx="33" fill="${C.card2}"/>` +
      `<circle cx="${f2(X1 - tw_(sh.city, 30, 700, 'VU') - 52)}" cy="${sy + 71}" r="9" fill="none" stroke="${C.cyan}" stroke-width="5"/>` + text(X1 - 24, sy + 82, sh.city, 30, { w: 700, fill: '#fff', anchor: 'end' }) : '');
  const cards = sh.cards || [];
  if (sh.screen === 'notify') {
    s += text(540, sy + 200, sh.clock || '08:15', 150, { w: 800, fam: 'VD', fill: '#fff', anchor: 'middle' });
    const items = sh.items || [], step = Math.min(0.32, (d - 0.6) / Math.max(1, items.length));
    const shown = items.filter((_, i) => u >= 0.25 + i * step);
    shown.slice().reverse().forEach((it, j) => {
      const i = shown.length - 1 - j, a = E.outBack(prog(u, 0.25 + i * step, 0.25 + i * step + 0.25)), y = sy + 300 + j * 150 + (1 - a) * -120;
      if (y > sy + shh) return;
      s += `<g opacity="${f2(clamp(a * 2))}">${`<rect x="${X0}" y="${f2(y)}" width="${CW}" height="132" rx="28" fill="#F1F3F5"/>`}` +
        `<circle cx="${X0 + 56}" cy="${f2(y + 66)}" r="34" fill="#229ED9"/><path d="M${X0 + 40},${f2(y + 66)} l30,-12 l-8,28 l-6,-10 z" fill="#fff"/>` +
        text(X0 + 112, y + 54, it[0], 30, { w: 800 }) + text(X0 + 112, y + 98, it[1], fit(it[1], 30, 500, 'VU', CW - 140, 20), { w: 500, fill: '#495057' }) + '</g>';
    });
  } else if (sh.screen === 'map') {
    const mx = sx, my = sy + 140, mw = sw, mh = shh - 140, cx = 540, cy = my + 520;
    s += `<rect x="${mx}" y="${my}" width="${mw}" height="${mh}" fill="${C.land}"/>`;
    const r = rng(21);
    for (let gx = -4; gx <= 4; gx++) for (let gy = -6; gy <= 6; gy++) { if (r() < 0.12) continue; s += `<rect x="${f2(cx + gx * 120 - 46 + r() * 6)}" y="${f2(cy + gy * 108 - 40 + r() * 6)}" width="${f2(90 + r() * 6)}" height="${f2(76 + r() * 6)}" rx="8" fill="${C.block}"/>`; }
    s += `<path d="M${mx},${cy + 54} H${mx + mw} M${cx + 60},${my} V${my + mh}" stroke="${C.major}" stroke-width="26"/>`;
    const rad = 260 * E.outCubic(prog(u, 0.6, 1.3));
    s += `<circle cx="${cx}" cy="${cy}" r="${f2(rad)}" fill="${C.cyan}" fill-opacity=".18" stroke="${C.teal}" stroke-width="5" stroke-dasharray="14 12"/>`;
    const pins = [[110, -120], [-150, -160], [200, 90], [-120, 140], [40, 210], [-230, 20], [250, -40]];
    pins.forEach(([px, py], i) => {
      const a = pop(u, 0.8 + i * 0.12, 0.3);
      if (a > 0) s += `<g transform="translate(${cx + px} ${cy + py}) scale(${f2(a)})"><path d="M0,0 C-30,-34 -30,-74 0,-74 C30,-74 30,-34 0,0 Z" fill="${i === 3 ? C.pinHot : C.pin}" stroke="#fff" stroke-width="5"/><circle cx="0" cy="-48" r="11" fill="#fff"/></g>`;
    });
    const hs = pop(u, 0.35, 0.35);
    s += `<g transform="translate(${cx} ${cy}) scale(${f2(hs * 1.6)})"><circle r="40" fill="${C.orange}" stroke="#fff" stroke-width="6"/>${`<path d="M-18,4 L0,-14 L18,4 M-12,0 V18 H12 V0" fill="none" stroke="#fff" stroke-width="6" stroke-linejoin="round"/>`}</g>`;
    s += `<rect x="${sx}" y="${sy}" width="${sw}" height="140" fill="${C.screen}"/>` + head();
    if (sh.chip) s += pill(540, my + 100, sh.chip, 40, C.cyan, pop(u, 1.4, 0.35));
  } else if (sh.screen === 'chat') {
    s += `<rect x="${sx}" y="${sy}" width="${sw}" height="150" fill="${C.card}"/>`;
    s += `<circle cx="${X0 + 40}" cy="${sy + 80}" r="40" fill="${C.orange}"/>` + text(X0 + 40, sy + 96, (sh.name || '?')[0], 44, { w: 800, fam: 'VD', fill: '#fff', anchor: 'middle' });
    s += text(X0 + 104, sy + 72, sh.name || '', 36, { w: 800, fill: '#fff' }) + text(X0 + 104, sy + 112, sh.status || '', 26, { w: 500, fill: C.grey });
    const bub = sh.bubbles || [], step = (d - 0.5) / Math.max(1, bub.length);
    let y = sy + 200;
    bub.forEach((b, i) => {
      const t0 = 0.2 + i * step;
      if (b[0] !== 'me' && u >= t0 - 0.5 && u < t0) { // «печатает…»
        s += `<rect x="${X0}" y="${y}" width="140" height="80" rx="40" fill="${C.card2}"/>`;
        for (let k = 0; k < 3; k++) s += `<circle cx="${X0 + 38 + k * 32}" cy="${y + 40}" r="${f2(9 + 4 * Math.max(0, Math.sin(u * 10 - k)))}" fill="${C.grey}"/>`;
      }
      if (u < t0) return;
      const a = E.outBack(prog(u, t0, t0 + 0.3)), me = b[0] === 'me';
      const ls = wrap(b[1], 42, 600, 'VU', CW * 0.8).slice(0, 4), bw = Math.max(...ls.map(l => tw_(l, 42, 600, 'VU'))) + 60, bh = ls.length * 54 + 44;
      const bx = me ? X1 - bw : X0;
      s += `<g transform="translate(${f2(bx + (me ? bw : 0))} ${f2(y)}) scale(${f2(a)}) translate(${f2(-(bx + (me ? bw : 0)))} ${f2(-y)})"><rect x="${f2(bx)}" y="${y}" width="${f2(bw)}" height="${bh}" rx="30" fill="${me ? C.teal : C.card2}"/>`;
      ls.forEach((l, j) => { s += text(bx + 30, y + 64 + j * 54, l, 42, { w: 600, fill: '#fff' }); });
      s += '</g>';
      y += bh + 26;
    });
  } else {
    s += head();
    let y = sy + 140;
    if (sh.screen === 'filter') {
      const chips = sh.chips || [], on = sh.on || 0, tapT = 0.75;
      let x = X0; const boxes = [];
      for (const [i, ch] of chips.entries()) {
        const cw = tw_(ch, 32, 700, 'VU') + (i === on ? 100 : 56), lit = i === on && u >= tapT;
        if (x + cw > X1 + 200) break;
        s += `<rect x="${f2(x)}" y="${y}" width="${f2(cw)}" height="78" rx="39" fill="${lit ? C.cyan : C.card2}"/>`;
        if (i === on) s += `<circle cx="${f2(x + 40)}" cy="${y + 39}" r="17" fill="${lit ? C.ink : 'none'}" stroke="${lit ? C.ink : C.grey}" stroke-width="4"/>` + (lit ? `<path d="M${f2(x + 32)},${y + 39} l6,7 l11,-13" fill="none" stroke="${C.cyan}" stroke-width="5" stroke-linecap="round"/>` : '');
        s += text(x + (i === on ? 70 : 28), y + 50, ch, 32, { w: 700, fill: lit ? C.ink : '#fff' });
        boxes.push([x, cw]); x += cw + 14;
      }
      y += 120;
      if (sh.count && u >= tapT + 0.15) s += `<g opacity="${f2(clamp(prog(u, tapT + 0.15, tapT + 0.4)))}">` + text(X0, y + 30, sh.count, fit(sh.count, 34, 700, 'VU', CW, 22), { w: 700, fill: C.yellow }) + '</g>';
      y += 70;
      cards.slice(0, 4).forEach((c, i) => { s += vacCard(X0, y + i * 236, CW, c, prog(u, tapT + 0.35 + i * 0.22, tapT + 0.75 + i * 0.22)); });
      if (boxes[on]) s += finger(boxes[on][0] + boxes[on][1] * 0.45, sy + 140 + 50, u < tapT - 0.45 ? -1 : u < tapT ? prog(u, tapT - 0.45, tapT) : 1 + (u - tapT));
    } else if (sh.screen === 'apply') {
      const c = cards[0] || ['', '', ''];
      s += vacCard(X0, y + 20, CW, c, prog(u, 0.15, 0.5));
      (sh.details || []).slice(0, 4).forEach((l, i) => { s += `<g opacity="${f2(clamp(prog(u, 0.4 + i * 0.12, 0.6 + i * 0.12)))}"><circle cx="${X0 + 18}" cy="${y + 314 + i * 70}" r="9" fill="${C.cyan}"/>` + text(X0 + 44, y + 326 + i * 70, l, fit(l, 36, 600, 'VU', CW - 60, 24), { w: 600, fill: '#fff' }) + '</g>'; });
      const tapT = Math.min(1.1, d * 0.45), done = u >= tapT, bx = X0, by = sy + 760, bw = CW, bh = 128;
      const press = 1 - 0.05 * Math.sin(Math.PI * clamp(prog(u, tapT - 0.05, tapT + 0.15)));
      const lab = done ? (sh.done || '✓') : (sh.button || ''), lz = fit(lab, 44, 800, 'VD', bw - 140, 26);
      s += `<g transform="translate(${bx + bw / 2} ${by + bh / 2}) scale(${f2(press)})"><rect x="${-bw / 2}" y="${-bh / 2}" width="${bw}" height="${bh}" rx="36" fill="${done ? C.green : C.cyan}"/>`;
      if (done) s += `<path d="M${f2(-tw_(lab, lz, 800, 'VD') / 2 - 56)},2 l14,16 l26,-30" fill="none" stroke="${C.ink}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>`;
      s += text(done ? 22 : 0, lz * 0.36, lab, lz, { w: 800, fam: 'VD', anchor: 'middle' }) + '</g>';
      s += finger(bx + bw * 0.62, by + bh / 2, u < tapT - 0.45 ? -1 : u < tapT ? prog(u, tapT - 0.45, tapT) : 1 + (u - tapT));
    } else { // feed
      if (sh.count) s += text(X0, y + 40, sh.count, fit(sh.count, 34, 700, 'VU', CW, 22), { w: 700, fill: C.yellow });
      y += 80;
      cards.slice(0, 5).forEach((c, i) => { s += vacCard(X0, y + i * 236, CW, c, prog(u, 0.3 + i * 0.22, 0.7 + i * 0.22)); });
    }
  }
  s += '</g>';
  // руки в варежках держат телефон
  const arm = (x0, y0, x1, y1) => { const d = `M${x0},${y0} Q${x0 + (x0 < 540 ? -30 : 30)},${y1 + 160} ${x1},${y1}`; return `<path d="${d}" fill="none" stroke="${C.ink}" stroke-width="86" stroke-linecap="round"/><path d="${d}" fill="none" stroke="${C.orange}" stroke-width="64" stroke-linecap="round"/>`; };
  s += arm(P.x - 90, 2010, P.x + 4, 1560) + arm(P.x + P.w + 90, 2010, P.x + P.w - 4, 1560);
  s += `<circle cx="${P.x + 4}" cy="1540" r="50" fill="${C.teal}" stroke="${C.ink}" stroke-width="9"/><circle cx="${P.x + P.w - 4}" cy="1540" r="50" fill="${C.teal}" stroke="${C.ink}" stroke-width="9"/>`;
  return s + '</g>';
}

// ---------- конфетти и монеты ----------
const CONF = (() => {
  const r = rng(7); const a = [];
  for (let i = 0; i < 110; i++) {
    const ang = -Math.PI / 2 + (r() - 0.5) * 2.4, sp = 1100 + r() * 1500;
    a.push({ vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp, rot: r() * 360, vr: (r() - 0.5) * 900, c: [C.cyan, C.orange, C.yellow, '#fff', '#FF6B6B', '#9775FA', C.green][i % 7], w: 16 + r() * 18, h: 26 + r() * 22, ph: r() * 6, shape: r() < 0.3 ? 'c' : 'r' });
  }
  return a;
})();
function confetti(u, ox, oy) {
  if (u < 0) return '';
  let s = '';
  for (const p of CONF) {
    const drag = 1 - Math.exp(-2.2 * u);
    const x = ox + p.vx / 2.2 * drag + wob(u, 1.3, 40, p.ph), y = oy + p.vy / 2.2 * drag + 470 * u * u + 260 * u;
    if (y > H + 80) continue;
    s += p.shape === 'c'
      ? `<circle cx="${f2(x)}" cy="${f2(y)}" r="${f2(p.w * 0.55)}" fill="${p.c}" stroke="${C.ink}" stroke-width="3"/>`
      : `<g transform="translate(${f2(x)} ${f2(y)}) rotate(${f2(p.rot + p.vr * u)}) scale(1 ${f2(Math.cos(u * 9 + p.ph))})"><rect x="${f2(-p.w / 2)}" y="${f2(-p.h / 2)}" width="${f2(p.w)}" height="${f2(p.h)}" rx="3" fill="${p.c}" stroke="${C.ink}" stroke-width="3"/></g>`;
  }
  return s;
}
const COINS = (() => { const r = rng(12); return Array.from({ length: 26 }, () => ({ x: 60 + r() * 960, d: r() * 1.4, v: 900 + r() * 700, r: 34 + r() * 22, ph: r() * 6 })); })();
function coins(u) {
  let s = '';
  for (const c of COINS) {
    const dt = u - c.d; if (dt < 0) continue;
    const y = -80 + dt * c.v; if (y > H + 80) continue;
    const sq = Math.abs(Math.cos(dt * 6 + c.ph));
    s += `<g transform="translate(${f2(c.x)} ${f2(y)}) scale(${f2(Math.max(0.15, sq))} 1)"><circle r="${f2(c.r)}" fill="${C.yellow}" stroke="${C.ink}" stroke-width="6"/>` + text(0, c.r * 0.36, '₸', c.r, { w: 900, fam: 'VD', fill: C.orangeD, anchor: 'middle' }) + '</g>';
  }
  return s;
}

// ---------- сцены ----------
// draw(sh, u, t): u — секунды от начала сцены, t — от начала ролика. sfx(sh): звуки сцены, t — от её начала.
const D = sh => sh.t1 - sh.t0;
const steps = (from, to, every, gain = 0.8) => { const a = []; for (let x = from; x < to; x += every) a.push({ t: x, name: 'step', pitch: a.length % 2, gain }); return a; };
const S = {
  hook: {
    draw(sh, u, t) {
      const P = MOOD_BG[sh.mood] || MOOD_BG.neutral, enter = E.outBack(prog(u, 0, 0.45));
      let s = `<rect width="${W}" height="${H}" fill="${P[0]}"/>` + rays(540, 1250, P[1], u * 8);
      s += bigIcon(sh.icon, 850, 1040, pop(u, 0.35, 0.4), u);
      if (sh.mood === 'cold') s += snowfall(t, 0.6, 0.3);
      s += actor('hero', sh, t, { x: 540, y: 1905 + (1 - enter) * 500, s: 1.3, arms: sh.arms || ARMS[sh.mood] || 'phone', wave: u * 7, ly: -0.2 });
      return s + titleCard(sh.title, 740, u);
    },
    sfx: sh => [{ t: 0.05, name: 'boing' }, { t: 0.18, name: sh.mood === 'happy' ? 'sting' : 'sweat' }].concat(sh.icon ? [{ t: 0.4, name: 'pop_small' }] : []),
  },
  street: {
    draw(sh, u, t) {
      const cold = sh.mood === 'cold' || sh.temp != null, gy = 1640, stopAt = sh.notice ? Math.min(1.8, D(sh) * 0.45) : 1e9;
      const walk = u < stopAt ? u : stopAt + 0.25 * (1 - Math.exp(-(u - stopAt) * 6));
      let s = `<rect width="${W}" height="${H}" fill="url(#sky-${cold ? 'cold' : 'day'})"/>`;
      s += city(walk * 260, gy, !cold) + ground(gy, cold ? C.snow : '#CED4DA');
      if (sh.notice) s += store(sh.kind || 'shop', tw(u, 0, stopAt, 1240, 400, E.outCubic), gy, 620, sh.sign, sh.notice, pop(u, stopAt, 0.4));
      const moving = u < stopAt;
      s += actor('hero', sh, t, { x: sh.notice ? 270 : 540, y: gy - 10 - 195 * 0.9, s: 0.9, legs: moving ? -Math.PI / 2 + walk * 9 : -Math.PI / 2, arms: moving ? 'swing' : (sh.arms || ARMS[sh.mood] || 'shrug'), lx: sh.notice && !moving ? 1 : 0, snowcap: cold ? clamp(u / 6) * 0.6 : 0 });
      if (cold) s += breath(t, (sh.notice ? 270 : 540) + 70, gy - 10 - 195 * 0.9 - 300);
      s += snowfall(t, cold ? 0.85 : 0.25, 0.25);
      if (sh.temp != null) s += thermo(800, 640, sh.temp, pop(u, 0.3, 0.4));
      return s;
    },
    sfx(sh) {
      const d = D(sh), cold = sh.mood === 'cold' || sh.temp != null, stopAt = sh.notice ? Math.min(1.8, d * 0.45) : d;
      const a = steps(0.1, stopAt, 0.35);
      if (cold) a.push({ t: 0, name: 'wind', dur: d + 0.4, gain: 0.8 }, { t: 0.5, name: 'brr' });
      if (sh.temp != null) a.push({ t: 0.3, name: 'freeze', dur: 1.2 });
      if (sh.notice) a.push({ t: stopAt, name: 'pop_small' });
      return a;
    },
  },
  bus: {
    draw(sh, u, t) {
      const gy = 1700, bt0 = 0.5, bt1 = 2.0;
      let s = `<rect width="${W}" height="${H}" fill="url(#sky-cold)"/>` + city(0, gy - 40, false) + ground(gy);
      s += `<rect x="128" y="760" width="22" height="940" rx="8" fill="${C.ink}"/>` + ink(62, 700, 154, 120, 22, '#fff');
      s += `<g transform="translate(139 748)"><rect x="-44" y="-26" width="88" height="50" rx="12" fill="${C.teal}" stroke="${C.ink}" stroke-width="5"/><rect x="-34" y="-17" width="68" height="18" rx="4" fill="#fff"/></g>` + text(139, 806, sh.num || '12', 26, { w: 800, anchor: 'middle' });
      s += actor('hero', sh, t, { x: 600, y: gy - 10 - 195 * 0.95, s: 0.95, legs: -Math.PI / 2, arms: sh.arms || 'hug', mood: sh.mood || 'cold', snowcap: clamp(u / 4) });
      s += breath(t, 670, gy - 10 - 195 * 0.95 - 320);
      if (u >= bt0 && u <= bt1) { // автобус проезжает мимо, не останавливаясь
        const x = lerp(-1000, 1980, prog(u, bt0, bt1)), y = 1400, w = 900, h = 330;
        s += `<g transform="translate(${f2(x)} ${f2(y + wob(t, 8, 4))})">`;
        for (let i = 0; i < 4; i++) s += `<line x1="${-60 - i * 30}" y1="${60 + i * 70}" x2="${-260 - i * 40}" y2="${60 + i * 70}" stroke="${C.ink}" stroke-width="10" stroke-linecap="round" opacity=".5"/>`;
        s += `<rect x="8" y="12" width="${w}" height="${h}" rx="46" fill="${C.ink}"/>` + ink(0, 0, w, h, 46, C.yellow, 9) + `<rect x="0" y="${h - 90}" width="${w}" height="40" fill="${C.orange}" opacity=".9"/>`;
        for (let i = 0; i < 5; i++) s += ink(40 + i * 150, 40, 120, 110, 18, '#5C8DB8');
        s += ink(w - 120, 34, 90, 70, 12, '#fff') + text(w - 75, 86, sh.num || '12', 46, { w: 900, fam: 'VD', anchor: 'middle' });
        s += `<path d="M30,4 C120,-34 260,-30 360,-6 C480,-38 640,-30 780,-8 C820,-20 860,-10 880,6 Z" fill="#fff" stroke="${C.ink}" stroke-width="7"/>`;
        for (const wx of [170, w - 170]) s += `<g transform="translate(${wx} ${h + 10}) rotate(${f2(u * 900)})"><circle r="62" fill="${C.ink}"/><circle r="26" fill="#9AA6AE"/><path d="M-26,0 h52" stroke="${C.ink}" stroke-width="7"/></g>`;
        s += '</g>';
      }
      if (sh.wait) { // часы и сколько ждать
        const sc = pop(u, bt1 - 0.2, 0.4);
        if (sc > 0) {
          s += `<g transform="translate(830 820) rotate(-5) scale(${f2(sc)})"><circle cx="7" cy="9" r="104" fill="${C.ink}"/><circle r="104" fill="#fff" stroke="${C.ink}" stroke-width="8"/>`;
          s += `<line x1="0" y1="0" x2="0" y2="-52" stroke="${C.ink}" stroke-width="12" stroke-linecap="round" transform="rotate(${f2(u * 125)})"/><line x1="0" y1="0" x2="0" y2="-80" stroke="${C.red}" stroke-width="8" stroke-linecap="round" transform="rotate(${f2(u * 1500)})"/><circle r="12" fill="${C.ink}"/></g>`;
          s += pill(830, 990, sh.wait, 46, C.red, sc);
        }
      }
      return s + snowfall(t, 0.7, 0.3);
    },
    sfx: sh => [{ t: 0, name: 'wind', dur: D(sh) + 0.4, gain: 0.7 }, { t: 0.5, name: 'bus', dur: 1.5 }, { t: 1.9, name: 'brr' }].concat(sh.wait ? [{ t: 1.85, name: 'tick' }, { t: 2.0, name: 'sadtrombone', gain: 0.7 }] : []),
  },
  phone: {
    dark: true,
    draw(sh, u, t) {
      return `<rect width="${W}" height="${H}" fill="${C.ink}"/><circle cx="540" cy="1150" r="760" fill="url(#glow)"/>` + phone(sh, u, t);
    },
    sfx(sh) {
      const d = D(sh), a = [{ t: 0, name: 'swish' }];
      if (sh.screen === 'notify') (sh.items || []).forEach((_, i) => a.push({ t: 0.25 + i * Math.min(0.32, (d - 0.6) / Math.max(1, sh.items.length)), name: 'notify', gain: 0.5 }));
      if (sh.screen === 'filter') a.push({ t: 0.75, name: 'tap' }, { t: 0.8, name: 'plus' }, ...(sh.cards || []).slice(0, 4).map((_, i) => ({ t: 1.1 + i * 0.22, name: 'pop_small', gain: 0.6 })));
      if (sh.screen === 'feed') (sh.cards || []).slice(0, 5).forEach((_, i) => a.push({ t: 0.3 + i * 0.22, name: 'pop_small', gain: 0.6 }));
      if (sh.screen === 'apply') { const tt_ = Math.min(1.1, d * 0.45); a.push({ t: tt_, name: 'tap' }, { t: tt_ + 0.05, name: 'success' }); }
      if (sh.screen === 'map') { a.push({ t: 0.35, name: 'thud' }, { t: 0.6, name: 'radar' }); for (let i = 0; i < 7; i++) a.push({ t: 0.8 + i * 0.12, name: 'pin', pitch: i % 3 }); if (sh.chip) a.push({ t: 1.4, name: 'plus' }); }
      if (sh.screen === 'chat') (sh.bubbles || []).forEach((b, i) => a.push({ t: 0.2 + i * (d - 0.5) / Math.max(1, sh.bubbles.length), name: b[0] === 'me' ? 'send' : 'ping' }));
      return a;
    },
  },
  place: {
    draw(sh, u, t) {
      const cold = sh.mood === 'cold', gy = 1660, warm = !cold;
      let s = `<rect width="${W}" height="${H}" fill="url(#sky-${cold ? 'cold' : 'warm'})"/>` + city(0, gy - 30, warm);
      const bossL = firstLine(sh, 'boss'), bossAt = sh.withBoss ? 0.2 : bossL ? bossL.t0 - sh.t0 - 0.5 : 1e9;
      const door = clamp(prog(u, bossAt - 0.2, bossAt + 0.15));
      s += store(sh.kind || 'cafe', 90, gy, 900, sh.sign, sh.notice, pop(u, 0.35, 0.4), { doorOpen: door, h: 1140 });
      s += ground(gy, cold ? C.snow : '#CED4DA');
      if (u >= bossAt - 0.2) {
        const b = E.outBack(prog(u, bossAt - 0.2, bossAt + 0.25));
        s += actor('boss', sh, t, { x: 90 + 900 * 0.8, y: gy - 30 - 140 + (1 - b) * 60, s: 0.72, legs: -Math.PI / 2, arms: talking(sh, 'boss', t) ? 'point' : 'shrug', flip: true, lx: 0.6, wave: u * 4, mood: sh.bossMood || 'happy' });
      }
      s += actor('hero', sh, t, { x: 200, y: gy + 40 - 195 * 0.8, s: 0.8, legs: -Math.PI / 2, arms: sh.arms || ARMS[sh.mood] || 'phone', lx: u >= bossAt ? 0.9 : 0.4, ly: u >= bossAt ? 0 : -0.6 });
      if (cold) s += snowfall(t, 0.6, 0.2);
      return s;
    },
    sfx(sh) {
      const a = [{ t: 0.35, name: 'pop_small' }], bl = firstLine(sh, 'boss');
      if (sh.withBoss || bl) a.push({ t: sh.withBoss ? 0.1 : bl.t0 - sh.t0 - 0.6, name: 'bell' });
      return a;
    },
  },
  dialog: {
    draw(sh, u, t) {
      const K = KIND[sh.kind || 'cafe'] || KIND.cafe;
      let s = `<rect width="${W}" height="${H}" fill="${K.wall}"/>`;
      for (let x = 0; x < W; x += 90) for (let y = 460; y < 1500; y += 90) s += `<rect x="${x + 4}" y="${y + 4}" width="82" height="82" rx="6" fill="#fff" opacity=".35"/>`;
      s += ink(420, 640, 300, 200, 20, '#A5D8FF') + `<path d="M570,640 V840 M420,740 H720" stroke="${C.ink}" stroke-width="7"/>`; // окно
      if (sh.kind === 'cafe' || !sh.kind) s += ink(90, 640, 230, 280, 14, C.ink) + `<circle cx="205" cy="700" r="26" fill="none" stroke="#fff" stroke-width="8"/><path d="M120,760 h170 M120,810 h120 M120,860 h150" stroke="#fff" stroke-width="10" stroke-linecap="round" opacity=".6"/>`;
      else s += `<g transform="translate(880 740)"><circle r="90" fill="#fff" stroke="${C.ink}" stroke-width="8"/><path d="M0,0 V-56 M0,0 L40,18" stroke="${C.ink}" stroke-width="10" stroke-linecap="round"/></g>`; // часы в офисе
      const who = (lineAt(sh, t) || {}).who;
      const other = sh.lines.some(l => l.who === 'friend') ? 'friend' : 'boss';
      const bump = w => (who === w ? wob(t, 2.2, 4) : 0);
      s += actor('hero', sh, t, { x: 280, y: 1720 + bump('hero'), s: 1.12, arms: sh.arms || 'phone', lx: 0.8, ly: 0 });
      const oArms = sh.otherArms ? (talking(sh, other, t) ? sh.otherArms[0] : sh.otherArms[1] || sh.otherArms[0]) : (talking(sh, other, t) ? 'wave' : 'shrug');
      s += actor(other, sh, t, { x: 810, y: 1720 + bump(other), s: 1.12, arms: oArms, flip: true, lx: 0.8, wave: u * 5 });
      s += ink(-20, 1620, W + 40, 400, 0, '#8D6E63', 10) + `<rect x="-20" y="1620" width="${W + 40}" height="40" fill="#A1887F" stroke="${C.ink}" stroke-width="8"/>`;
      return s;
    },
    sfx: sh => [{ t: 0.05, name: 'bubble' }].concat(sh.label ? [{ t: 0.25, name: sh.labelColor === C.red || sh.bad ? 'nope' : 'plus' }] : []),
  },
  money: {
    draw(sh, u, t) {
      let s = `<rect width="${W}" height="${H}" fill="${C.yellow}"/>` + rays(540, 900, '#FFE066', u * 10, 0.9) + coins(u - 0.3);
      const v = num(sh.value), k = E.outCubic(prog(u, 0.2, 1.4)), shown = Math.round(v * k / 100) * 100;
      const label = fmt(u >= 1.4 ? v : shown) + (sh.unit === undefined ? ' ₸' : sh.unit ? ' ' + sh.unit : '');
      const z = fit(label, 210, 900, 'VD', 960, 90), sc = 1 + 0.08 * Math.sin(Math.PI * clamp(prog(u, 1.4, 1.7)));
      s += `<g transform="translate(540 760) scale(${f2(sc)}) rotate(-3)">` + text(8, 12 + z * 0.36, label, z, { w: 900, fam: 'VD', fill: C.ink, anchor: 'middle' }) + text(0, z * 0.36, label, z, { w: 900, fam: 'VD', fill: '#fff', anchor: 'middle', extra: `stroke="${C.ink}" stroke-width="12" paint-order="stroke"` }) + '</g>';
      if (sh.label) {
        const lz = fitLines(sh.label, 58, 800, 'VD', 860, 2, 36), lb = block(540, 975, sh.label, lz, { w: 800, maxW: 860, max: 2 });
        s += `<g opacity="${f2(clamp(prog(u, 0.6, 0.9)))}">` + card(90, 975 - lb.h / 2 - 34, 900, lb.h + 68, '#fff', 36) + lb.svg + '</g>';
      }
      return s + actor('hero', sh, t, { x: 540, y: 1905 + wob(u, 1.6, 10), s: 1.25, arms: sh.arms || 'up', mood: sh.mood || 'happy' });
    },
    sfx: () => [{ t: 0, name: 'riser', dur: 0.3 }].concat(Array.from({ length: 10 }, (_, i) => ({ t: 0.2 + i * 0.12, name: 'tick', gain: 0.8 })), [{ t: 1.4, name: 'cash' }, { t: 1.45, name: 'reveal', gain: 0.6 }]),
  },
  bars: {
    draw(sh, u, t) {
      let s = `<rect width="${W}" height="${H}" fill="${C.paper}"/>`;
      const rows = sh.rows || [], top = Math.max(...rows.map(r => num(r[1])), 1), y0 = 470, h = 150 + rows.length * 170;
      s += `<g opacity="${f2(clamp(prog(u, 0, 0.25)))}">` + card(60, y0, 960, h, '#fff') + text(110, y0 + 84, sh.label || '', fit(sh.label || '', 46, 800, 'VD', 860, 28), { w: 800, fam: 'VD', fill: '#5E6A70' }) + '</g>';
      rows.forEach((r, i) => {
        const y = y0 + 120 + i * 170, a = 0.3 + i * Math.min(0.5, (D(sh) - 1) / Math.max(1, rows.length)), g = E.outCubic(prog(u, a, a + 0.6));
        const w = Math.max(40, 600 * num(r[1]) / top * g);
        s += text(110, y + 46, r[0], 52, { w: 800, fam: 'VD' });
        s += `<rect x="110" y="${y + 70}" width="${f2(w)}" height="70" rx="22" fill="${[C.orange, C.teal, '#748FFC', '#69DB7C'][i % 4]}" stroke="${C.ink}" stroke-width="7"/>`;
        s += `<g opacity="${f2(g)}">` + text(130 + w, y + 124, r[2] || fmt(num(r[1])), fit(r[2] || '', 52, 900, 'VD', 950 - 130 - w, 30), { w: 900, fam: 'VD' }) + '</g>';
      });
      return s + actor('hero', sh, t, { x: 260, y: 1905, s: 0.95, arms: 'point', lx: 0.5, ly: -0.6, wave: u * 4 });
    },
    sfx: sh => (sh.rows || []).map((_, i) => ({ t: 0.3 + i * Math.min(0.5, (D(sh) - 1) / Math.max(1, sh.rows.length)), name: 'slide_up', gain: 0.8 })),
  },
  calendar: {
    draw(sh, u, t) {
      const days = sh.days || [], n = days.length, flip = Math.max(0.12, (D(sh) * 0.6) / Math.max(1, n));
      const i = clamp(Math.floor((u - 0.3) / flip), 0, n - 1), last = i === n - 1 && u > 0.3 + flip * (n - 1);
      let s = `<rect width="${W}" height="${H}" fill="#D0EBFF"/>` + rays(540, 820, '#E7F5FF', u * 4, 0.8);
      const sc = pop(u, 0, 0.4);
      s += `<g transform="translate(540 820) scale(${f2(sc)}) rotate(-3) translate(-540 -820)">` + card(270, 500, 540, 640, '#fff', 40);
      s += `<path d="M278,540 Q278,508 310,508 H770 Q802,508 802,540 V660 H278 Z" fill="${C.red}" stroke="${C.ink}" stroke-width="8"/>`;
      for (const x of [380, 700]) s += `<rect x="${x - 14}" y="470" width="28" height="80" rx="14" fill="${C.grey}" stroke="${C.ink}" stroke-width="6"/>`;
      s += text(540, 625, sh.month || '', 54, { w: 900, fam: 'VD', fill: '#fff', anchor: 'middle' });
      const ph = clamp(((u - 0.3) % flip) / flip), turning = !last && u > 0.3 && ph < 0.4;
      const day = String(days[i] || ''), dz = fit(day, 250, 900, 'VD', 460, 80);
      s += text(540, 960, day, dz, { w: 900, fam: 'VD', anchor: 'middle' });
      if (turning) s += `<path d="M278,662 H802 V${f2(662 + 470 * (1 - ph / 0.4))} H278 Z" fill="#F1F3F5" stroke="${C.ink}" stroke-width="6" opacity=".9"/>`;
      if (last && sh.mark !== false) { const m = E.outCubic(prog(u, 0.3 + flip * (n - 1) + 0.1, 0.3 + flip * (n - 1) + 0.6)); s += `<ellipse cx="540" cy="880" rx="210" ry="150" fill="none" stroke="${C.red}" stroke-width="16" stroke-linecap="round" stroke-dasharray="${f2(1150 * m)} 1200" transform="rotate(-8 540 880)"/>`; }
      s += '</g>';
      if (sh.label) s += pill(540, 1240, sh.label, fit(sh.label, 52, 800, 'VD', 820, 30), C.yellow, pop(u, Math.min(1.2, D(sh) * 0.5), 0.35));
      return s + actor('hero', sh, t, { x: 540, y: 1905 + 120, s: 1.05, arms: sh.arms || ARMS[sh.mood] || 'shrug', lx: 0, ly: -0.9, mood: sh.mood || 'worry' });
    },
    sfx(sh) {
      const n = (sh.days || []).length, flip = Math.max(0.12, (D(sh) * 0.6) / Math.max(1, n));
      return Array.from({ length: n }, (_, i) => ({ t: 0.3 + i * flip, name: 'swish', gain: 0.6 })).concat([{ t: 0.3 + flip * (n - 1) + 0.1, name: 'marker' }]);
    },
  },
  versus: {
    draw(sh, u, t) {
      const L = sh.left || {}, R = sh.right || {}, li = L.items || [], ri = R.items || [], n = Math.max(li.length, ri.length);
      const span = Math.max(0.3, D(sh) - 1.2), at = (i, side) => 0.4 + (i * 2 + side) * span / Math.max(1, n * 2);
      let s = `<rect width="540" height="${H}" fill="#C5CED6"/><rect x="540" width="540" height="${H}" fill="#99E9F2"/>`;
      s += `<path d="M540,0 ${Array.from({ length: 25 }, (_, i) => `L${i % 2 ? 520 : 560},${i * 80 + 40}`).join(' ')} L540,${H}" fill="none" stroke="${C.ink}" stroke-width="10"/>`;
      s += pill(270, 560, L.title || '', fit(L.title || '', 50, 800, 'VD', 380, 28), '#fff', pop(u, 0.05, 0.35)) + pill(810, 560, R.title || '', fit(R.title || '', 50, 800, 'VD', 380, 28), C.yellow, pop(u, 0.15, 0.35));
      const row = (x, y, str, good, a) => {
        if (a <= 0) return '';
        const z = fitLines(str, 54, 800, 'VD', 360, 2, 30), ls = wrap(str, z, 800, 'VD', 360).slice(0, 2);
        let g = `<g transform="translate(${x} ${y}) scale(${f2(a)})"><circle cx="-190" cy="0" r="30" fill="${good ? C.green : C.red}" stroke="${C.ink}" stroke-width="6"/>`;
        g += good ? `<path d="M-204,0 l10,11 l20,-22" fill="none" stroke="${C.ink}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>` : `<path d="M-202,-12 l24,24 M-178,-12 l-24,24" stroke="${C.ink}" stroke-width="7" stroke-linecap="round"/>`;
        ls.forEach((l, j) => { g += text(-140, (j - (ls.length - 1) / 2) * z * 1.1 + z * 0.36, l, z, { w: 800, fam: 'VD', fill: good ? C.ink : '#495057' }); });
        return g + '</g>';
      };
      li.forEach((x, i) => { s += row(270 + 40, 740 + i * 220, x, false, E.outBack(prog(u, at(i, 0), at(i, 0) + 0.3))); });
      ri.forEach((x, i) => { s += row(810 + 40, 740 + i * 220, x, true, E.outBack(prog(u, at(i, 1), at(i, 1) + 0.3))); });
      s += actor('hero', sh, t, { x: 270, y: 1905 + 40, s: 0.7, arms: 'shrug', mood: 'sad' });
      s += actor('hero', sh, t, { x: 810, y: 1905 + 40 - Math.abs(Math.sin(u * 4)) * 20, s: 0.7, arms: 'up', mood: 'happy' });
      return s;
    },
    sfx(sh) {
      const n = Math.max((sh.left || {}).items?.length || 0, (sh.right || {}).items?.length || 0), span = Math.max(0.3, D(sh) - 1.2);
      const a = [];
      for (let i = 0; i < n; i++) { a.push({ t: 0.4 + (i * 2) * span / (n * 2), name: 'nope', gain: 0.5 }, { t: 0.4 + (i * 2 + 1) * span / (n * 2), name: 'plus' }); }
      return a;
    },
  },
  list: {
    dark: true,
    draw(sh, u, t) {
      const items = sh.items || [], span = Math.max(0.4, D(sh) - 1.0);
      let s = `<rect width="${W}" height="${H}" fill="${C.ink}"/><circle cx="540" cy="900" r="760" fill="url(#glow)"/>`;
      if (sh.title) s += `<g opacity="${f2(clamp(prog(u, 0, 0.3)))}">` + block(540, 560, sh.title, fitLines(sh.title, 66, 900, 'VD', 940, 2, 40), { fill: '#fff', maxW: 940, max: 2 }).svg + '</g>';
      items.slice(0, 5).forEach((it, i) => {
        const a = E.outBack(prog(u, 0.3 + i * span / items.length, 0.6 + i * span / items.length)), y = 700 + i * 168;
        if (a <= 0) return;
        s += `<g transform="translate(${f2((1 - a) * -300)} 0)" opacity="${f2(clamp(a))}">` + `<rect x="60" y="${y}" width="960" height="144" rx="34" fill="${C.card}" stroke="#2E373C" stroke-width="4"/>`;
        s += `<circle cx="136" cy="${y + 72}" r="46" fill="${C.cyan}"/>` + text(136, y + 92, String(i + 1), 56, { w: 900, fam: 'VD', anchor: 'middle' });
        const val = it[1] || '', vw = val ? tw_(val, 56, 900, 'VD') + 30 : 0;
        s += text(206, y + 92, it[0], fit(it[0], 60, 800, 'VD', 780 - vw, 30), { w: 800, fam: 'VD', fill: '#fff' });
        if (val) s += text(990, y + 92, val, 56, { w: 900, fam: 'VD', fill: C.yellow, anchor: 'end' });
        s += '</g>';
      });
      const who = sh.who || (sh.lines[0] && sh.lines[0].who) || 'hero'; // говорит подруга — на экране она
      return s + actor(who, sh, t, { x: 540, y: 1905 + 180, s: 1.0, arms: 'up', mood: sh.mood || 'happy' });
    },
    sfx: sh => (sh.items || []).slice(0, 5).map((_, i, a) => ({ t: 0.3 + i * Math.max(0.4, D(sh) - 1.0) / a.length, name: 'plus' })),
  },
  think: {
    draw(sh, u, t) {
      const P = MOOD_BG[sh.mood] || MOOD_BG.think;
      let s = `<rect width="${W}" height="${H}" fill="${P[0]}"/>` + rays(540, 1300, P[1], u * 5, 0.5);
      const a = E.outBack(prog(u, 0.15, 0.55));
      s += `<g transform="translate(540 760) scale(${f2(a)}) translate(-540 -760)">`;
      for (const [x, y, r] of [[600, 1060, 26], [650, 1000, 38]]) s += `<circle cx="${x}" cy="${y}" r="${r}" fill="#fff" stroke="${C.ink}" stroke-width="8"/>`;
      let d = 'M140,760';
      for (let i = 0; i <= 12; i++) { const ang = Math.PI + (i / 12) * Math.PI * 2, x = 540 + Math.cos(ang) * 420, y = 760 + Math.sin(ang) * 210; d += ` Q${f2(540 + Math.cos(ang - 0.26) * 500)},${f2(760 + Math.sin(ang - 0.26) * 270)} ${f2(x)},${f2(y)}`; }
      s += `<path d="${d} Z" fill="#fff" stroke="${C.ink}" stroke-width="9" stroke-linejoin="round"/>`;
      s += block(540, 760, sh.thought || '', fitLines(sh.thought || '', 64, 900, 'VD', 700, 3, 36), { maxW: 700 }).svg + '</g>';
      return s + actor('hero', sh, t, { x: 540, y: 1905, s: 1.3, arms: sh.arms || 'phone', mood: sh.mood || 'think', lx: -0.3, ly: -0.9 });
    },
    sfx: () => [{ t: 0.15, name: 'bubble' }, { t: 0.3, name: 'cloud', gain: 0.6 }],
  },
  win: {
    draw(sh, u, t) {
      let s = `<rect width="${W}" height="${H}" fill="${C.cyan}"/>` + rays(540, 1100, '#C5F6FA', u * 12, 0.9);
      s += confetti(u - 0.1, 540, 1150);
      s += actor('hero', sh, t, { x: 540, y: 1905 - Math.abs(Math.sin(u * 5)) * 70, s: 1.25, arms: 'up', mood: 'happy', sq: Math.sin(u * 10) * 0.02 });
      return s + titleCard(sh.badge, 700, u, { fill: C.yellow, rot: 3 });
    },
    sfx: () => [{ t: 0.1, name: 'confetti' }, { t: 0.12, name: 'success' }, { t: 0.3, name: 'jump', gain: 0.6 }],
  },
  end: {
    dark: true,
    draw(sh, u, t) {
      let s = `<rect width="${W}" height="${H}" fill="${C.ink}"/><circle cx="540" cy="1250" r="700" fill="url(#glow)"/>`;
      const a = E.outBack(prog(u, 0.05, 0.45));
      s += `<g transform="translate(540 600) scale(${f2(a)}) translate(-540 -600)"><image href="${LOGO_L}" x="240" y="528" width="600" height="144"/></g>`;
      if (sh.tagline) s += `<g opacity="${f2(clamp(prog(u, 0.3, 0.6)))}">` + block(540, 760, sh.tagline, fitLines(sh.tagline, 56, 800, 'VD', 900, 2, 34), { w: 800, fill: '#fff', maxW: 900, max: 2 }).svg + '</g>';
      if (sh.pill) s += pill(540, 920, sh.pill, fit(sh.pill, 60, 800, 'VD', 820, 34), C.yellow, pop(u, 0.5, 0.4) * (1 + 0.03 * Math.sin(u * 5)));
      return s + actor('hero', sh, t, { x: 540, y: 1905, s: 1.3, arms: 'wave', wave: u * 7, mood: 'happy' });
    },
    sfx: () => [{ t: 0.05, name: 'reveal' }, { t: 0.5, name: 'plus' }],
  },
};

// ---------- субтитры по словам ----------
// У реплики words [{w, t0, t1}] (cartoon.py: время слов по голосу). Группы по 1–3 слова, до 18 знаков, конец фразы —
// новая группа, короткий предлог не висит в конце. Слово, которое звучит, — жёлтое и чуть крупнее.
function capGroups(l) {
  if (l._groups) return l._groups;
  const out = []; let cur = [];
  const len = g => g.map(x => x.w).join(' ').length;
  for (const w of l.words || []) {
    if (cur.length && (cur.length >= 3 || len(cur) + 1 + w.w.length > 18)) {
      const last = cur[cur.length - 1];
      if (cur.length > 1 && last.w.length <= 2 && !/[.,!?…:;—]$/.test(last.w)) { cur.pop(); out.push(cur); cur = [last]; }
      else { out.push(cur); cur = []; }
    }
    cur.push(w);
    if (/[.!?…]$/.test(w.w) || (/[,:;—]$/.test(w.w) && cur.length >= 2)) { out.push(cur); cur = []; }
  }
  if (cur.length) out.push(cur);
  return (l._groups = out);
}
const CAP_COLOR = { hero: '#FFFFFF', boss: '#FFFFFF', friend: '#FFFFFF' };
function captions(sh, t) {
  const l = sh.lines.find(l => t >= l.t0 - 0.06 && t < l.t1 + 0.3);
  if (!l || !l.words || !l.words.length) return '';
  const gs = capGroups(l);
  let k = 0;
  gs.forEach((g, i) => { if (t >= g[0].t0 - 0.06) k = i; });
  const g = gs[k], words = g.map(x => x.w), line = words.join(' '), Y = sh.scene === 'dialog' ? CAP_Y_DIALOG : CAP_Y;
  const z = fit(line, 92, 900, 'VD', 860, 52);
  const ws = words.map(w => tw_(w, z, 900, 'VD')), gap = z * 0.32 + Math.max(...ws) * 0.05;
  const total = ws.reduce((a, b) => a + b, 0) + gap * (words.length - 1);
  const sc = 0.88 + 0.12 * E.outBack(prog(t, g[0].t0 - 0.06, g[0].t0 + 0.1));
  const stroke = `stroke="${C.ink}" stroke-width="${f2(z * 0.26)}" stroke-linejoin="round" paint-order="stroke"`;
  let x = 540 - total / 2, s = `<g transform="translate(540 ${Y}) scale(${f2(sc)}) translate(-540 ${-Y})">`;
  g.forEach((w, i) => {
    const on = t >= w.t0 - 0.03 && t < w.t1 + 0.04, cx = x + ws[i] / 2, ws_ = on ? 1.08 : 1;
    s += `<g transform="translate(${f2(cx)} ${Y}) scale(${ws_}) translate(${f2(-cx)} ${-Y})">` +
      text(x, Y + z * 0.35, w.w, z, { w: 900, fam: 'VD', fill: on ? C.yellow : (CAP_COLOR[l.who] || '#fff'), extra: stroke }) + '</g>';
    x += ws[i] + gap;
  });
  return s + '</g>';
}

// ---------- камера ----------
// Общий план с медленным наездом; в диалоге — крупный план того, кто говорит (жёсткая склейка на смене голоса),
// после реплики с react — реакция слушателя; punch у реплики — резкий наезд и тряска на панчлайне.
function dialogTarget(sh, t) {
  // До первой реплики камера уже на том, кто заговорит: крючок в первом кадре — лицо, а не общий план.
  const first = sh.lines[0];
  let tgt = first ? { side: first.who === 'hero' ? 'hero' : 'other', since: sh.t0 } : null;
  for (const l of sh.lines) {
    if (t < l.t0 - 0.06) break;
    const speaker = l.who === 'hero' ? 'hero' : 'other', listener = speaker === 'hero' ? 'other' : 'hero';
    tgt = l.react && t >= l.t1 + 0.04 ? { side: listener, since: l.t1 } : { side: speaker, since: l.t0 };
  }
  return tgt;
}
function camAt(sh, t) {
  const u = t - sh.t0, d = Math.max(0.5, D(sh));
  let s = sh.cam === 'still' ? 1.02 : 1.02 + 0.05 * clamp(u / d), cx = 540, cy = 960, kick = 0;
  if (sh.scene === 'dialog' && sh.cam !== 'wide') {
    const tg = dialogTarget(sh, t);
    if (tg) { s = 1.42 + 0.04 * clamp((t - tg.since) / 3); cx = tg.side === 'hero' ? 280 : 810; cy = 1250; }
  }
  const l = sh.lines.find(l => l.punch && t >= l.t0 - 0.02 && t < l.t1 + 0.6);
  if (l) { s *= 1 + 0.15 * E.outCubic(prog(t, l.t0 - 0.02, l.t0 + 0.12)); kick = clamp(1 - (t - l.t0) / 0.4); }
  for (const at of sh.shake || []) { const k = clamp(1 - (u - at) / 0.45); if (u >= at && k > 0) kick = Math.max(kick, k); }
  if (kick > 0) s = Math.max(s, 1.06);
  const hw = W / (2 * s), hh = H / (2 * s);
  cx = clamp(cx, hw, W - hw); cy = clamp(cy, hh, H - hh);
  return { s, cx, cy, sx: kick ? wob(t, 21, 16 * kick) : 0, sy: kick ? wob(t, 17, 11 * kick, 1.3) : 0 };
}
function framed(i, t, bare) {
  const sh = TL.shots[i], c = camAt(sh, t);
  return `<g transform="translate(${f2(540 + c.sx)} ${f2(960 + c.sy)}) scale(${f2(c.s)}) translate(${f2(-c.cx)} ${f2(-c.cy)})">${scene(i, t)}</g>` +
    (bare ? '' : labelOverlay(sh, t));
}
/** Надпись сцены (Ошибка 1: …) поверх камеры, в безопасной зоне. После перемотки — когда она кончилась.
 *  Сцены money, bars и calendar рисуют label сами: вторая плашка легла бы под субтитры. */
const OWN_LABEL = new Set(['money', 'bars', 'calendar']);
function labelOverlay(sh, t) {
  if (!sh.label || OWN_LABEL.has(sh.scene)) return '';
  const delay = sh.trans === 'rewind' ? TRANS.rewind : 0.2, u = t - sh.t0 - delay;
  if (u < 0) return '';
  return pill(540, LABEL_Y, sh.label, fit(sh.label, 52, 800, 'VD', 860, 30), sh.labelColor || C.yellow, pop(u, 0, 0.35));
}
/** Переход в начале сцены i: рывок камеры вбок, перемотка (предыдущая сцена бежит назад, ч/б и строки), вспышка. */
function transition(i, t) {
  const sh = TL.shots[i], kind = sh.trans || 'whip', td = TRANS[kind] || 0, u = t - sh.t0;
  if (!(i > 0 && u < td)) return null;
  const p = u / td;
  if (kind === 'whip') {
    const e = E.inOutCubic(p), dx = W * 1.08;
    return `<g filter="url(#mblur)"><g transform="translate(${f2(-dx * e)} 0)">${framed(i - 1, t)}</g>` +
      `<g transform="translate(${f2(dx * (1 - e))} 0)">${framed(i, t)}</g></g>`;
  }
  if (kind === 'flash') return framed(i, t) + `<rect width="${W}" height="${H}" fill="#fff" opacity="${f2(1 - E.outCubic(p))}"/>`;
  if (kind === 'rewind') {
    const back = TL.shots[i - 1], span = Math.min(D(back), 3.5), tb = back.t1 - 0.01 - E.inCubic(p) * span;
    let s = `<g filter="url(#vhs)">${framed(i - 1, tb, true)}</g>`;
    for (let y = (Math.floor(t * 30) * 7) % 12; y < H; y += 12) s += `<rect x="0" y="${y}" width="${W}" height="4" fill="#000" opacity=".16"/>`;
    const jy = (Math.floor(t * 30) * 37) % H;
    s += `<rect x="0" y="${jy}" width="${W}" height="26" fill="#fff" opacity=".22"/>`;
    s += `<g transform="translate(540 ${LABEL_Y})">` + `<path d="M-150,-46 L-230,0 L-150,46 Z M-60,-46 L-140,0 L-60,46 Z" fill="#fff" stroke="${C.ink}" stroke-width="6"/>` +
      text(-30, 22, sh.flash || '', 64, { w: 900, fam: 'VD', fill: '#fff', extra: `stroke="${C.ink}" stroke-width="16" stroke-linejoin="round" paint-order="stroke"` }) + '</g>';
    return s;
  }
  return null;
}

// ---------- секундомер (спидраны): у сцен подряд поле timer — до скольких секунд дойдёт к концу последней ----------
function stopwatch(t) {
  const run = TL.shots.filter(s => s.timer);
  if (!run.length) return '';
  const t0 = run[0].t0, t1 = run[run.length - 1].t1, max = Math.max(...run.map(s => num(s.timer)));
  if (t < t0 - 0.1 || t > t1 + 0.6) return '';
  const v = clamp((t - t0) / (t1 - t0)) * max, lab = v.toFixed(1).replace('.', ',') + ' с', done = t >= t1;
  const sc = pop(t, t0 - 0.1, 0.3) * (done ? 1 + 0.1 * Math.sin(Math.PI * clamp((t - t1) / 0.3)) : 1);
  return `<g transform="translate(540 ${STOPWATCH_Y}) scale(${f2(sc)})">` + pill(0, 0, '⏱ ' + lab, 46, done ? C.green : C.yellow).replace(/^<g transform="translate\(0 0\) scale\(1\)">/, '<g>') + '</g>';
}

// ---------- кадр ----------
function defs() {
  return `<defs><linearGradient id="sky-cold" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8FB8D8"/><stop offset="1" stop-color="#E4EEF5"/></linearGradient>` +
    `<linearGradient id="sky-day" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#74C0FC"/><stop offset="1" stop-color="#E7F5FF"/></linearGradient>` +
    `<linearGradient id="sky-warm" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFC078"/><stop offset="1" stop-color="#FFF4E6"/></linearGradient>` +
    `<radialGradient id="glow" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="${C.teal}" stop-opacity=".55"/><stop offset="1" stop-color="${C.teal}" stop-opacity="0"/></radialGradient>` +
    `<filter id="mblur" x="-5%" y="0" width="110%" height="100%"><feGaussianBlur stdDeviation="34 0"/></filter>` +
    `<filter id="vhs"><feColorMatrix type="saturate" values="0.12"/><feComponentTransfer><feFuncR type="linear" slope="1.05" intercept="0.03"/><feFuncB type="linear" slope="0.9" intercept="0.06"/></feComponentTransfer></filter></defs>`;
}
const shotAt = t => { let i = 0; TL.shots.forEach((s, k) => { if (s.t0 <= t) i = k; }); return i; };
function scene(i, t) { const sh = TL.shots[i]; return S[sh.scene].draw(sh, Math.max(0, t - sh.t0), t); }

window.load = tl => { TL = tl; window.DURATION = tl.dur; };
const COVER_FRAMES = 3; // первые кадры — обложка: по ним TikTok делает превью черновика
window.seek = t => {
  if (Math.round(t * TL.fps) < COVER_FRAMES) { window.cover(); grain(t); return; }
  uid = 0; cid = 0;
  const i = shotAt(t), sh = TL.shots[i];
  let g = defs() + (transition(i, t) || framed(i, t));
  g += stopwatch(t) + captions(sh, t);
  if (i > 0 && t - sh.t0 < 0.3) g += captions(TL.shots[i - 1], t);
  stage().innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${g}</svg>`;
  grain(t);
};
// Плёночное зерно: 4 заготовки шума, каждый кадр своя со сдвигом (от номера кадра — сборка повторяема).
let GRAIN = null;
function grain(t) {
  const cv = document.getElementById('grain');
  if (!cv) return;
  const x = cv.getContext('2d');
  if (!GRAIN) {
    GRAIN = [];
    for (let k = 0; k < 4; k++) {
      const im = x.createImageData(cv.width, cv.height), r = rng(1234 + k);
      for (let j = 0; j < im.data.length; j += 4) { const v = 128 + (r() - 0.5) * 200; im.data[j] = im.data[j + 1] = im.data[j + 2] = v; im.data[j + 3] = 255; }
      GRAIN.push(im);
    }
  }
  const f = Math.round(t * (TL ? TL.fps : 30));
  x.putImageData(GRAIN[f % 4], 0, 0);
}
/**
 * Обложка: первые кадры ролика (её TikTok по умолчанию берёт превью черновика) и превью в Telegram.
 * У KZ другая раскладка и цвет: 09.12 TikTok снял KZ-версию, когда рядом вышли две одинаковые на вид серии.
 */
window.cover = () => {
  uid = 0; cid = 0;
  const sh = TL.shots[0], kk = TL.lang === 'kk', t = 0.05; // до первой реплики (рот закрыт), глаза открыты
  const title = sh.title || TL.title;
  let g = defs();
  if (kk) {
    g += `<rect width="${W}" height="${H}" fill="${C.ink}"/><circle cx="540" cy="1250" r="820" fill="url(#glow)"/>` + rays(540, 1250, '#2E373C', 8, 0.8);
    g += pill(540, 330, 'ҚАЗАҚША', 54, C.cyan);
    g += titleCard(title, 690, 2, { fill: C.yellow, rot: 3 });
    g += bigIcon(sh.icon || 'question', 230, 1080, 1, 0);
    g += actor('hero', sh, t, { x: 650, y: 1905, s: 1.3, arms: 'point', mood: 'happy', flip: true, lx: -0.6, ly: -0.3 });
  } else {
    const P = MOOD_BG[sh.mood] || MOOD_BG.neutral;
    g += `<rect width="${W}" height="${H}" fill="${P[0]}"/>` + rays(540, 1250, P[1], 0);
    g += bigIcon(sh.icon, 850, 1040, 1, 0);
    g += actor('hero', sh, t, { x: 540, y: 1905, s: 1.3, arms: sh.arms || ARMS[sh.mood] || 'phone', ly: -0.2 });
    g += titleCard(title, 740, 2);
  }
  stage().innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${g}</svg>`;
};
/**
 * Звуки по времени ролика [{t, name, gain}] — записанные звуки из sounds/ (studio.py), не синтез.
 * HyperFrames sound.md: у каждого звука причина на экране, их немного, повторы чередуются. Старые имена сцен
 * переводятся в библиотеку (SFX_MAP), остальное выбрасывается. Звуки из серии (sfx у сцены) — cartoon.py.
 */
const SFX_MAP = { plus: 'pop', pop_small: 'pop2', pin: 'pop', tap: 'pop2', swish: 'whoosh', whoosh: 'whoosh', success: 'correct',
  reveal: 'swell', thud: 'boom', slide_up: 'unwhoosh', sadtrombone: 'trombone', riser: 'riser', notify: 'msg', nope: 'buzzer',
  boing: 'boing', bell: 'bell' };
const TRANS_SFX = { whip: [{ dt: -0.1, name: 'whoosh', gain: 0.55 }], rewind: [{ dt: 0, name: 'scratch', gain: 0.9 }, { dt: 0.05, name: 'unwhoosh', gain: 0.6 }],
  flash: [{ dt: 0, name: 'swell', gain: 0.7 }] };
window.sfx = () => {
  const ev = [];
  TL.shots.forEach((sh, i) => {
    if (i > 0) for (const e of TRANS_SFX[sh.trans || 'whip'] || []) ev.push({ t: +Math.max(0, sh.t0 + e.dt).toFixed(3), name: e.name, gain: e.gain });
    if (!sh.quiet) for (const e of S[sh.scene].sfx ? S[sh.scene].sfx(sh) : []) {
      const name = SFX_MAP[e.name];
      if (name && e.t >= 0 && e.t < D(sh)) ev.push({ t: +(sh.t0 + e.t).toFixed(3), name, gain: (e.gain || 1) * 0.8 });
    }
    for (const e of sh.sfx || []) ev.push({ t: e.t, name: e.name, gain: e.gain || 1 });
  });
  const seen = {}; // одинаковые звуки подряд — разные дубли: whoosh → whoosh2 → whoosh3
  const takes = { whoosh: ['whoosh', 'whoosh2', 'whoosh3'], pop: ['pop', 'pop2'] };
  return ev.sort((a, b) => a.t - b.t).map(e => {
    const tk = takes[e.name];
    if (!tk) return e;
    seen[e.name] = (seen[e.name] || 0) + 1;
    return Object.assign({}, e, { name: tk[(seen[e.name] - 1) % tk.length] });
  });
};
window.ready = Promise.all([
  ...['800 40px VD', '900 40px VD', '500 40px VU', '600 40px VU', '700 40px VU', '800 40px VU'].map(f => document.fonts.load(f, 'Жалақы ₸ әғқңөұүһі')),
  ...[LOGO_L, LOGO_D].map(src => new Promise(r => { const im = new Image(); im.onload = r; im.onerror = r; im.src = src; }))]);
