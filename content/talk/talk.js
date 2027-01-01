'use strict';
// Говорящий ролик 1080×1920: герой vacante говорит в камеру, рот открывается по громкости голоса (timeline.mouth),
// сверху — хук или то, о чём он говорит (цифра, график, фильтр, телефон), посередине — крупные субтитры.
// window.load(timeline) готовит сцену, window.seek(t) рисует кадр. Таймлайн собирает talk.py build.
// Зоны TikTok/Reels: верх 150 px и низ ~380 px закрывает интерфейс — там только тело героя, без текста.

const SW = 1080, SH = 1920;
const LOGO_W = '../../app/assets/logo-light.png';
let TL = null;

function lines(s, size, weight, fam, maxW, max = 4) { return wrap(s, size, weight, fam, maxW).slice(0, max); }
function fitLines(s, size, weight, fam, maxW, maxLines, min = 40) {
  let z = size;
  while (z > min && wrap(s, z, weight, fam, maxW).length > maxLines) z -= 2;
  return z;
}
function centered(cy, s, size, { w = 900, fam = 'VD', fill = C.white, maxW = 900, lh = 1.12, max = 4, extra = '' } = {}) {
  const ls = lines(s, size, w, fam, maxW, max), h = ls.length * size * lh;
  let g = '';
  ls.forEach((l, i) => { g += text(SW / 2, cy - h / 2 + size * 0.82 + i * size * lh, l, size, { w, fam, fill, anchor: 'middle', extra }); });
  return { svg: g, h };
}
const seg = t => TL.segs.find(s => t >= s.t0 - 0.12 && t < s.t1 + 0.3) || TL.segs.filter(s => s.t0 <= t).pop() || TL.segs[0];
// панель сверху живёт от начала реплики до начала следующей
const panelSeg = t => { let cur = TL.segs[0]; for (const s of TL.segs) if (s.t0 - 0.15 <= t) cur = s; return cur; };

function card(x, y, w, h, fill = C.white) {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="44" fill="${fill}" stroke="${C.ink}" stroke-width="8"/>`;
}

// ---------- панели над героем (y 230…800) ----------
function panel(s, t) {
  const u = pop(t, s.t0 - 0.15, 0.4), a = clamp(u);
  const sc = 0.6 + 0.4 * u;
  let g = '';
  if (s.hook) {
    const z = fitLines(s.hook, 92, 900, 'VD', 860, 3, 60);
    const n = lines(s.hook, z, 900, 'VD', 860).length, h = n * z * 1.12 + 110;
    g += card(70, 520 - h / 2, 940, h, C.white) + centered(520, s.hook, z, { w: 900, fill: C.ink, maxW: 860 }).svg;
  } else if (s.show && s.show.big) {
    g += centered(440, s.show.big, fit(s.show.big, 260, 900, 'VD', 900, 120), { w: 900, fill: C.yellow }).svg;
    g += centered(650, s.show.label || '', 54, { w: 700, fam: 'VU', fill: C.white, maxW: 860, max: 2 }).svg;
  } else if (s.show && s.show.bars) {
    const rows = s.show.bars, top = Math.max(...rows.map(r => r[1]));
    const step = rows.length > 2 ? 140 : 170; // три строки — теснее, иначе карточка заходит на субтитры
    g += card(70, 250, 940, 294 + (rows.length - 1) * step, C.paper);
    g += text(120, 330, s.show.label || '', 40, { w: 600, fam: 'VU', fill: 'rgba(27,32,35,.6)' });
    rows.forEach((r, i) => {
      const y = 380 + i * step, grow = E.outCubic(prog(t, s.t0 + i * 0.25, s.t0 + i * 0.25 + 0.6));
      const w = Math.max(30, 520 * r[1] / top * grow);
      g += text(120, y + 50, r[0], 52, { w: 800, fam: 'VD' });
      g += `<rect x="120" y="${y + 74}" width="${w}" height="66" rx="20" fill="${i ? C.teal : C.orange}" stroke="${C.ink}" stroke-width="6"/>`;
      g += text(140 + w, y + 126, r[2], 56, { w: 900, fam: 'VD', extra: `opacity="${grow}"` });
    });
  } else if (s.show && s.show.pill) {
    const z = fit(s.show.pill, 76, 800, 'VD', 760, 44), w = tw_(s.show.pill, z, 800, 'VD') + 150;
    g += `<rect x="${SW / 2 - w / 2}" y="440" width="${w}" height="${z * 2.2}" rx="${z * 1.1}" fill="${C.cyan}" stroke="${C.ink}" stroke-width="8"/>`;
    g += `<circle cx="${SW / 2 - w / 2 + 62}" cy="${440 + z * 1.1}" r="${z * 0.42}" fill="${C.ink}"/>` +
      `<path d="M${SW / 2 - w / 2 + 62 - z * 0.2},${440 + z * 1.1} l${z * 0.14},${z * 0.15} l${z * 0.26},${-z * 0.3}" fill="none" stroke="${C.cyan}" stroke-width="${z * 0.11}" stroke-linecap="round" stroke-linejoin="round"/>`;
    g += text(SW / 2 + 30, 440 + z * 1.1 + z * 0.36, s.show.pill, z, { w: 800, fam: 'VD', anchor: 'middle' });
  } else if (s.show && s.show.phone) {
    const px = 250, py = 200, pw = 580, ph = 640;
    g += `<rect x="${px}" y="${py}" width="${pw}" height="${ph}" rx="60" fill="${C.ink}" stroke="#3A454B" stroke-width="6"/>`;
    g += `<rect x="${px + 16}" y="${py + 16}" width="${pw - 32}" height="${ph - 32}" rx="46" fill="${C.screen}"/>`;
    const chip = s.show.phone, cz = fit(chip, 34, 700, 'VU', pw - 140, 22), cw = tw_(chip, cz, 700, 'VU') + 56;
    const on = t > s.t0 + 0.6;
    g += `<rect x="${px + 44}" y="${py + 52}" width="${cw}" height="70" rx="35" fill="${on ? C.cyan : C.card2}"/>` +
      text(px + 44 + cw / 2, py + 52 + 35 + cz * 0.36, chip, cz, { w: 700, fam: 'VU', fill: on ? C.ink : C.white, anchor: 'middle' });
    (s.show.cards || []).slice(0, 2).forEach((c, i) => {
      const cy = py + 150 + i * 220, a2 = clamp(prog(t, s.t0 + 0.8 + i * 0.25, s.t0 + 1.1 + i * 0.25));
      g += `<g opacity="${a2}"><rect x="${px + 44}" y="${cy}" width="${pw - 88}" height="196" rx="28" fill="${C.card}"/>` +
        text(px + 76, cy + 58, c[0], 40, { w: 800, fam: 'VD', fill: C.white }) +
        text(px + 76, cy + 102, c[1], 30, { w: 600, fam: 'VU', fill: C.grey }) +
        text(px + 76, cy + 160, c[2], fit(c[2], 40, 800, 'VD', pw - 160, 24), { w: 800, fam: 'VD', fill: C.cyan }) + '</g>';
    });
  } else if (s.show && s.show.end) {
    g += `<image href="${LOGO_W}" x="${SW / 2 - 260}" y="330" width="520" height="124.8"/>`;
    const z = 62, w = tw_(s.show.end, z, 800, 'VD') + 120;
    g += `<rect x="${SW / 2 - w / 2}" y="540" width="${w}" height="${z * 2}" rx="${z}" fill="${C.yellow}" stroke="${C.ink}" stroke-width="8"/>`;
    g += text(SW / 2, 540 + z * 1.36, s.show.end, z, { w: 800, fam: 'VD', anchor: 'middle' });
  }
  return `<g opacity="${a}" transform="translate(${SW / 2} 520) scale(${f2(sc)}) translate(${-SW / 2} -520)">${g}</g>`;
}

// ---------- субтитры (y ~895) ----------
function subtitle(t) {
  const s = seg(t);
  const c = s.chunks.find(c => t >= c.t0 && t < c.t1) || (t < s.t1 + 0.3 ? s.chunks[s.chunks.length - 1] : null);
  if (!c || t > s.t1 + 0.3) return '';
  const z = fit(c.text, 84, 900, 'VD', 940, 52), u = pop(t, c.t0, 0.18);
  const sc = 0.85 + 0.15 * u;
  const stroke = `stroke="${C.ink}" stroke-width="${z * 0.22}" stroke-linejoin="round" paint-order="stroke"`;
  return `<g transform="translate(540 895) scale(${f2(sc)}) translate(-540 -895)">` +
    text(SW / 2, 895 + z * 0.35, c.text, z, { w: 900, fam: 'VD', fill: s.hook ? C.yellow : C.white, anchor: 'middle', extra: stroke }) + '</g>';
}

window.load = tl => { TL = tl; window.DURATION = tl.dur; };
window.seek = t => {
  uid = 0;
  const f = Math.min(TL.mouth.length - 1, Math.max(0, Math.round(t * TL.fps)));
  const mo = TL.mouth[f] || 0;
  const s = seg(t), ps = panelSeg(t);
  let g = `<rect width="${SW}" height="${SH}" fill="${C.ink}"/>`;
  g += `<defs><radialGradient id="glow" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="${C.teal}" stop-opacity=".55"/><stop offset="1" stop-color="${C.teal}" stop-opacity="0"/></radialGradient></defs>`;
  g += `<circle cx="540" cy="1420" r="620" fill="url(#glow)"/>`;
  g += panel(ps, t);
  // герой: голова чуть качается в такт речи, моргает раз в ~3.4 с, руки по реплике
  const blink = ((t + 0.7) % 3.4) < 0.13 ? 0.08 : 1;
  const arms = ps.arms || 'phone', end = !!(ps.show && ps.show.end);
  g += hero({ x: 540, y: 1905 + wob(t, 0.9, 6), s: 1.4, rot: wob(t, 0.35, 1.6) + mo * 1.2, sq: -mo * 0.012,
    mouth: end && mo < 0.05 ? 'grin' : 'talk', mo: 0.15 + mo * 0.85, open: blink, arms, wave: arms === 'wave' ? 0.5 + wob(t, 1.4, 0.5) : 0,
    ly: arms === 'phone' && !ps.hook ? 0.6 : 0.05, lx: arms === 'point' ? 0.4 : 0,
    brow: ps.hook ? 0.35 : 0.1 + mo * 0.25, eye: ps.hook ? 1.12 : 1.04, cheeks: 0.35, happy: end && mo < 0.05, t });
  g += subtitle(t);
  g += `<image href="${LOGO_W}" x="64" y="150" width="190" height="45.6" opacity=".9"/>`;
  document.getElementById('root').innerHTML =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SW}" height="${SH}" viewBox="0 0 ${SW} ${SH}">${g}</svg>`;
};
window.ready = Promise.all([
  ...['800 40px VD', '900 40px VD', '500 40px VU', '600 40px VU', '700 40px VU', '800 40px VU'].map(f => document.fonts.load(f, 'Жалақы ₸ әғқңөұүһі')),
  new Promise(r => { const im = new Image(); im.onload = r; im.onerror = r; im.src = LOGO_W; })]);
