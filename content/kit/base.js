'use strict';
// Общий набор конструктора vacante: палитра, утилиты, текст. Подключается раньше hero.js и сцены.
// Взято из мультика «Рядом с домом» (cartoons/ryadom-s-domom/scene.js); старые серии держат свои копии,
// чтобы правки набора не меняли уже вышедшие ролики.

const C = {
  ink: '#1B2023', paper: '#F4EFE6', cyan: '#8AF0FF', teal: '#0B7A90', tealD: '#095E6F', tealR: '#074B59',
  orange: '#FF7A3D', orangeD: '#E2601F', skin: '#E9B487', cold: '#BFD6E6', hair: '#2E2420', yellow: '#FFD43B',
  white: '#FFFFFF', grey: '#A3ADB3', card: '#252C30', card2: '#323B40', screen: '#1B2023', red: '#FA5252',
  green: '#3DDC84', mouth: '#7A2730', tongue: '#FF7B8A', ice: '#CFE3EE', snow: '#FFFFFF', snowS: '#D6E8F2',
  pin: '#08758C', pinHot: '#C2410C', land: '#F2EFE9', block: '#E4DDD2', road: '#FFFFFF', roadE: '#D9D0C3',
  major: '#FCD6A4', majorE: '#E2B377', water: '#AAD3DF', park: '#CDEBB0', pants: '#33405C',
};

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
/** Число с пробелами и знак ₸ не рвём между строками: «110 000 ₸» — одно слово. */
const SPLIT = /(?<!\d) | (?!\d{3}(?!\d)|₸)/;
function wrap(s, size, weight, fam, maxW) {
  const words = s.split(SPLIT); const lines = []; let cur = '';
  for (const w of words) { const n = cur ? cur + ' ' + w : w; if (tw_(n, size, weight, fam) <= maxW || !cur) cur = n; else { lines.push(cur); cur = w; } }
  if (cur) lines.push(cur); return lines;
}
function text(x, y, s, size, { w = 700, fam = 'VU', fill = C.ink, anchor = 'start', extra = '' } = {}) {
  return `<text x="${f2(x)}" y="${f2(y)}" font-family="${fam}" font-weight="${w}" font-size="${f2(size)}" fill="${fill}" text-anchor="${anchor}" ${extra}>${esc(s)}</text>`;
}
/** Размер шрифта, при котором строка влезает в ширину. */
function fit(s, size, weight, fam, maxW, min = 18) { let z = size; while (tw_(s, z, weight, fam) > maxW && z > min) z -= 1; return z; }

