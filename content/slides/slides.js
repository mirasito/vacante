'use strict';
// Кадр слайдшоу 1080×1350 (4:5: карусель Instagram и фото-пост TikTok) по описанию из slides.py.
// window.draw(frame, index, total, lang) рисует кадр в #root. Герой vacante — из ../kit/hero.js.
// Правила из разборов вирусных слайдшоу: текст крупный, в центре, не под статус-баром телефона (верхние 150 px
// пустые), на первом кадре — человек и его сомнение, а не функции приложения.

const SW = 1080, SH = 1350;
const LOGO_W = '../../app/assets/logo-light.png'; // белый «.вакантэ»
const LOGO_D = '../../app/assets/logo-dark.png';

function lines(s, size, weight, fam, maxW, max = 6) {
  const out = wrap(s, size, weight, fam, maxW);
  return out.length > max ? out.slice(0, max) : out;
}

/** Абзац с переносами; возвращает SVG и высоту. */
function para(x, y, s, size, { w = 800, fam = 'VD', fill = C.ink, maxW = 900, anchor = 'start', lh = 1.16, max = 6 } = {}) {
  const ls = lines(s, size, w, fam, maxW, max);
  let g = '';
  ls.forEach((l, i) => { g += text(x, y + i * size * lh, l, size, { w, fam, fill, anchor }); });
  return { svg: g, h: ls.length * size * lh };
}

/** Подбирает кегль, при котором абзац влезает в maxLines строк. */
function fitPara(s, size, weight, fam, maxW, maxLines, min = 34) {
  let z = size;
  while (z > min && wrap(s, z, weight, fam, maxW).length > maxLines) z -= 2;
  return z;
}

/** Облачко реплики: прямоугольник с хвостиком к (tx, ty). */
function bubble(x, y, w, h, tx, ty, { fill = C.white, stroke = C.ink } = {}) {
  const r = 44, bx = clamp(tx, x + 80, x + w - 80);
  const base = ty > y + h ? y + h : y;
  const dir = ty > y + h ? 1 : -1;
  return `<path d="M${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h - r} Q${x + w},${y + h} ${x + w - r},${y + h}` +
    (dir > 0 ? ` H${bx + 34} L${tx},${ty} L${bx - 34},${y + h}` : ` H${x + r}`) +
    ` H${x + r} Q${x},${y + h} ${x},${y + h - r} V${y + r} Q${x},${y} ${x + r},${y} Z" fill="${fill}" stroke="${stroke}" stroke-width="8" stroke-linejoin="round"/>`;
}

function header(dark, index, total) {
  return `<image href="${dark ? LOGO_W : LOGO_D}" x="64" y="150" width="210" height="50.4"/>` +
    text(SW - 64, 186, `${index + 1}/${total}`, 34, { w: 700, fill: dark ? 'rgba(255,255,255,.55)' : 'rgba(27,32,35,.45)', anchor: 'end' });
}

function pill(cx, y, label, { fill = C.cyan, fg = C.ink, size = 46 } = {}) {
  const w = tw_(label, size, 800, 'VD') + 96;
  return `<rect x="${cx - w / 2}" y="${y}" width="${w}" height="${size * 2}" rx="${size}" fill="${fill}" stroke="${C.ink}" stroke-width="7"/>` +
    text(cx, y + size * 1.36, label, size, { w: 800, fam: 'VD', fill: fg, anchor: 'middle' });
}

/** Реплика героя внизу слева, хвостик к его голове справа. */
function sideBubble(s, fill) {
  const z = fitPara(s, 44, 800, 'VD', 540, 2, 30), n = wrap(s, z, 800, 'VD', 540).length;
  const h = n * z * 1.16 + 56, w = Math.min(620, Math.max(...wrap(s, z, 800, 'VD', 540).map(l => tw_(l, z, 800, 'VD'))) + 72);
  const y = 1200 - h;
  return `<path d="M${64 + 36},${y} H${64 + w - 36} Q${64 + w},${y} ${64 + w},${y + 36} V${y + h * 0.45} L${720},${y + h * 0.62} L${64 + w},${y + h * 0.75} V${y + h - 36} Q${64 + w},${y + h} ${64 + w - 36},${y + h} H${100} Q64,${y + h} 64,${y + h - 36} V${y + 36} Q64,${y} 100,${y} Z" fill="${fill}" stroke="${C.ink}" stroke-width="7" stroke-linejoin="round"/>` +
    para(100, y + 28 + z * 0.86, s, z, { maxW: 540, max: 2 }).svg;
}

function source(s, dark) {
  return s ? para(64, SH - 54, s, 26, { w: 500, fam: 'VU', fill: dark ? 'rgba(255,255,255,.6)' : 'rgba(27,32,35,.55)', maxW: 700, max: 2 }).svg : '';
}

// ---------- кадры ----------
const DRAW = {
  hook(f) {
    let g = `<rect width="${SW}" height="${SH}" fill="${C.ink}"/>`;
    g += hero({ x: 540, y: 1330, s: 0.92, mouth: f.mouth || 'talk', mo: 0.7, arms: f.arms || 'phone', brow: -0.3, cheeks: 0.4 });
    const size = fitPara(f.bubble, 78, 800, 'VD', 820, 5, 44);
    const n = wrap(f.bubble, size, 800, 'VD', 820).length, bh = n * size * 1.16 + 96;
    const by = 250;
    g += bubble(80, by, 920, bh, 560, 690);
    g += para(130, by + 48 + size * 0.86, f.bubble, size, { maxW: 820 }).svg;
    return g;
  },
  setup(f) {
    let g = `<rect width="${SW}" height="${SH}" fill="${C.paper}"/>`;
    const size = fitPara(f.title, 80, 800, 'VD', 950, 3, 54);
    const t = para(64, 300, f.title, size, { maxW: 950, max: 3 });
    g += t.svg;
    let y = 300 + t.h + 30;
    for (const l of f.lines || []) {
      const z = fit(l, 44, 700, 'VU', 840, 30);
      g += `<rect x="64" y="${y}" width="${Math.min(952, tw_(l, z, 700, 'VU') + 80)}" height="100" rx="26" fill="${C.white}" stroke="${C.ink}" stroke-width="6"/>`;
      g += text(104, y + 64, l, z, { w: 700, fam: 'VU' });
      y += 128;
    }
    if (f.text) g += para(64, y + 50, f.text, 36, { w: 600, fam: 'VU', fill: 'rgba(27,32,35,.6)', maxW: 560, max: 3 }).svg;
    g += hero({ x: 840, y: 1395, s: 0.55, mouth: 'o', mo: 0.8, arms: 'shrug', eye: 1.15, brow: 0.5 });
    return g;
  },
  bars(f) {
    let g = `<rect width="${SW}" height="${SH}" fill="${C.paper}"/>`;
    const size = fitPara(f.title, 72, 800, 'VD', 950, 2, 50);
    const t = para(64, 290, f.title, size, { maxW: 950, max: 2 });
    g += t.svg;
    g += text(64, 290 + t.h + 6, f.unit, 34, { w: 600, fam: 'VU', fill: 'rgba(27,32,35,.6)' });
    const rows = f.rows, top = Math.max(...rows.map(r => r.value)) || 1;
    const y0 = 290 + t.h + 70;
    if (rows.length <= 3) {
      // мало строк: подпись над полосой, всё крупно
      const step = Math.min(230, (1020 - y0) / rows.length), bw = 620, bh = Math.min(96, step - 80);
      rows.forEach((r, i) => {
        const y = y0 + i * step, acc = i === (f.accent || 0), w = Math.max(24, bw * r.value / top);
        g += text(64, y + 45, r.label, fit(r.label, 50, 700, 'VU', 600, 28), { w: 700, fam: 'VU' });
        if (r.note) g += text(SW - 64, y + 45, r.note, 32, { w: 500, fam: 'VU', fill: 'rgba(27,32,35,.55)', anchor: 'end' });
        const by = y + 66;
        g += `<rect x="64" y="${by}" width="${w}" height="${bh}" rx="22" fill="${acc ? C.orange : C.teal}" stroke="${C.ink}" stroke-width="5"/>`;
        g += text(64 + w + 18, by + bh / 2 + 21, r.text, 58, { w: 800, fam: 'VD' });
      });
    } else {
      // много строк: подпись слева (под ней — сколько вакансий), полоса и сумма справа
      const step = Math.min(112, (1030 - y0) / rows.length);
      const lz = 36, lw = Math.min(380, Math.max(...rows.map(r => tw_(r.label, lz, 700, 'VU'))));
      const bx = 64 + lw + 24, vz = 40, vw = Math.max(...rows.map(r => tw_(r.text, vz, 800, 'VD')));
      const bw = SW - 64 - bx - vw - 18, bh = Math.min(54, step - 26);
      rows.forEach((r, i) => {
        const y = y0 + i * step, acc = i === (f.accent || 0), w = Math.max(20, bw * r.value / top);
        const cy = y + (r.note ? 34 : 26);
        g += text(64, cy + (r.note ? -6 : 12), r.label, fit(r.label, lz, 700, 'VU', lw, 24), { w: 700, fam: 'VU' });
        if (r.note) g += text(64, cy + 28, r.note, 26, { w: 500, fam: 'VU', fill: 'rgba(27,32,35,.55)' });
        g += `<rect x="${bx}" y="${cy - bh / 2}" width="${w}" height="${bh}" rx="14" fill="${acc ? C.orange : C.teal}" stroke="${C.ink}" stroke-width="5"/>`;
        g += text(bx + w + 14, cy + vz * 0.36, r.text, vz, { w: 800, fam: 'VD' });
      });
    }
    if (f.bubble) g += sideBubble(f.bubble, C.yellow);
    g += hero({ x: 860, y: 1460, s: 0.5, mouth: 'grin', arms: 'point', eye: 1.1, brow: 0.3, cheeks: 0.6 });
    g += source(f.source, false);
    return g;
  },
  range(f) {
    let g = `<rect width="${SW}" height="${SH}" fill="${C.ink}"/>`;
    const size = fitPara(f.title, 66, 800, 'VD', 950, 3, 48);
    const t = para(64, 300, f.title, size, { fill: C.white, maxW: 950, max: 3 });
    g += t.svg;
    const bz = fitPara(f.big, 96, 900, 'VD', 950, 3, 56);
    g += para(64, 300 + t.h + 60 + bz * 0.8, f.big, bz, { w: 900, fill: C.yellow, maxW: 950, max: 3 }).svg;
    if (f.bubble) g += sideBubble(f.bubble, C.cyan);
    g += hero({ x: 860, y: 1460, s: 0.5, mouth: 'talk', mo: 0.5, arms: 'phone', happy: true, cheeks: 0.5 });
    g += source(f.source, true);
    return g;
  },
  app(f) {
    let g = `<rect width="${SW}" height="${SH}" fill="${C.teal}"/>`;
    const size = fitPara(f.title, 70, 800, 'VD', 950, 2, 54);
    const t = para(64, 300, f.title, size, { fill: C.white, maxW: 950, max: 3 });
    g += t.svg;
    const tx = para(64, 300 + t.h + 16, f.text, 38, { w: 600, fam: 'VU', fill: 'rgba(255,255,255,.85)', maxW: 950, max: 2 });
    g += tx.svg;
    // телефон целиком (под ним — ссылка): чипы фильтров и столько карточек вакансий, сколько влезает
    const px = 210, pw = 660, py = 300 + t.h + tx.h + 50, ch = 168;
    const fits = Math.max(1, Math.min(3, (f.cards || []).length, Math.floor((SH - 236 - py - 126) / (ch + 18))));
    const pb = py + 126 + fits * (ch + 18) + 18;
    g += `<rect x="${px}" y="${py}" width="${pw}" height="${pb - py}" rx="64" fill="${C.ink}"/>`;
    g += `<rect x="${px + 16}" y="${py + 16}" width="${pw - 32}" height="${pb - py - 32}" rx="50" fill="${C.screen}" stroke="#3A454B" stroke-width="4"/>`;
    let cy = py + 48, cx = px + 48;
    const chips = f.lang === 'kk' ? ['Қала', 'Мамандық', 'Үйге жақын'] : ['Город', 'Профессия', 'Рядом с домом'];
    let cz = 28;
    while (cz > 20 && chips.reduce((a, c) => a + tw_(c, cz, 700, 'VU') + 52, 0) > pw - 96) cz -= 1;
    for (const chip of chips) {
      const w = tw_(chip, cz, 700, 'VU') + 40;
      g += `<rect x="${cx}" y="${cy}" width="${w}" height="54" rx="27" fill="${C.card2}"/>` + text(cx + 20, cy + 27 + cz * 0.36, chip, cz, { w: 700, fam: 'VU', fill: C.white });
      cx += w + 12;
    }
    cy += 78;
    const btn = f.lang === 'kk' ? 'Өтініш беру' : 'Откликнуться';
    const bw = tw_(btn, 26, 700, 'VU') + 40;
    for (const card of (f.cards || []).slice(0, fits)) {
      g += `<rect x="${px + 44}" y="${cy}" width="${pw - 88}" height="${ch}" rx="28" fill="${C.card}"/>`;
      g += text(px + 76, cy + 52, card.title, fit(card.title, 36, 800, 'VD', pw - 152, 24), { w: 800, fam: 'VD', fill: C.white });
      g += text(px + 76, cy + 90, card.where, 28, { w: 600, fam: 'VU', fill: C.grey });
      g += text(px + 76, cy + 140, card.pay, fit(card.pay, 38, 800, 'VD', pw - 152 - bw - 24, 22), { w: 800, fam: 'VD', fill: C.cyan });
      g += `<rect x="${px + pw - 76 - bw}" y="${cy + 104}" width="${bw}" height="50" rx="25" fill="${C.cyan}"/>` + text(px + pw - 76 - bw / 2, cy + 138, btn, 26, { w: 700, fam: 'VU', anchor: 'middle' });
      cy += ch + 18;
    }
    g += pill(540, Math.min(SH - 160, pb + 50), f.cta || 'vacante.kz', { fill: C.yellow });
    return g;
  },
  follow(f) {
    let g = `<rect width="${SW}" height="${SH}" fill="${C.orange}"/>`;
    const size = fitPara(f.title, 76, 800, 'VD', 950, 3, 52);
    const t = para(64, 300, f.title, size, { fill: C.white, maxW: 950, max: 3 });
    g += t.svg;
    const tx = para(64, 300 + t.h + 30, f.text, 42, { w: 700, fam: 'VU', fill: C.ink, maxW: 600, max: 4 });
    g += tx.svg;
    g += pill(64 + (tw_(f.cta || 'vacante.kz', 40, 800, 'VD') + 96) / 2, 300 + t.h + tx.h + 70, f.cta || 'vacante.kz', { fill: C.white, size: 40 });
    g += hero({ x: 760, y: 1500, s: 0.8, mouth: 'grin', arms: 'wave', wave: 0.8, happy: true, cheeks: 0.7 });
    return g;
  },
};

window.draw = (frame, index, total, lang) => {
  uid = 0;
  const f = Object.assign({ lang }, frame);
  const dark = ['hook', 'range', 'app', 'follow'].includes(f.kind);
  let g = DRAW[f.kind](f);
  g += header(dark, index, total);
  document.getElementById('root').innerHTML =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SW}" height="${SH}" viewBox="0 0 ${SW} ${SH}">${g}</svg>`;
};
window.ready = Promise.all([
  ...['800 40px VD', '900 40px VD', '500 40px VU', '600 40px VU', '700 40px VU', '800 40px VU'].map(f => document.fonts.load(f, 'Жалақы ₸ әғқңөұүһі')),
  ...[LOGO_W, LOGO_D].map(src => new Promise(r => { const im = new Image(); im.onload = r; im.onerror = r; im.src = src; }))]);
