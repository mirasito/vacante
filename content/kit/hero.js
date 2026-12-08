'use strict';
// Герой vacante — тот же персонаж, что в мультиках: шапка с голубым помпоном, оранжевый пуховик, варежки.
// Он же ИИ-аватар во всех говорящих фото и видео (решение 8 декабря 2026). hero({x, y, s, mouth, arms, …}) → SVG.
// Рот 'talk' открывается на p.mo (0…1, у видео — громкость голоса в этом кадре), руки 'point' показывают вправо.

let uid = 0;
function hero(o) {
  const p = Object.assign({
    x: 540, y: 1900, s: 1.3, sq: 0, rot: 0, lx: 0, ly: 0.7, open: 1, eye: 1, brow: 0, browY: 0,
    mouth: 'smile', mo: 1, cheeks: 0, arms: 'phone', wave: 0, shake: 0, hat: 0, hatRot: 0,
    happy: false, t: 0, skin: C.skin, legs: null, carrot: 0, snowcap: 0, frost: 0, chatter: 0,
    // облик (по умолчанию — герой vacante): другие персонажи мультиков меняют куртку, шапку и причёску
    coat: C.orange, coatD: C.orangeD, collar: '#F1E6D6', mitten: C.teal, cap: 'beanie', capC: C.teal, capD: C.tealD,
    capR: C.tealR, pom: C.cyan, hair: null, hairC: C.hair, flip: false,
  }, o);
  const id = 'h' + (uid++);
  const sx = p.s * (1 + p.sq), sy = p.s * (1 - p.sq);
  const k = C.ink, sk = p.skin;
  let g = `<g transform="translate(${f2(p.x)} ${f2(p.y)}) rotate(${f2(p.rot)}) scale(${f2(p.flip ? -sx : sx)} ${f2(sy)})">`;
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
  g += `<path d="M-178,60 C-184,-110 -168,-228 -112,-264 L112,-264 C168,-228 184,-110 178,60 Z" fill="${p.coat}" stroke="${k}" stroke-width="10" stroke-linejoin="round"/>`;
  g += `<path d="M0,-226 L0,56" stroke="${p.coatD}" stroke-width="8" opacity=".7"/><path d="M-112,-150 C-120,-60 -116,0 -110,60 M112,-150 C120,-60 116,0 110,60" stroke="${p.coatD}" stroke-width="8" fill="none" opacity=".5"/>`;
  // меховой воротник пуховика
  g += `<path d="M-132,-258 C-90,-206 90,-206 132,-258 C110,-282 -110,-282 -132,-258 Z" fill="${p.collar}" stroke="${k}" stroke-width="9" stroke-linejoin="round"/>`;
  // длинные волосы — за головой, до плеч
  if (p.hair === 'long') g += `<path d="M-150,-440 C-190,-330 -186,-250 -150,-214 C-110,-200 -60,-230 -40,-260 L40,-260 C60,-230 110,-200 150,-214 C186,-250 190,-330 150,-440 Z" fill="${p.hairC}" stroke="${k}" stroke-width="9" stroke-linejoin="round"/>`;
  // голова
  g += `<ellipse cx="0" cy="-400" rx="152" ry="144" fill="${sk}" stroke="${k}" stroke-width="10"/>`;
  g += `<path d="M-128,-452 q6,34 34,30 q-2,-20 10,-32 Z M128,-452 q-6,34 -34,30 q2,-20 -10,-32 Z" fill="${p.hairC}"/>`;
  if (p.cap === 'none' || p.cap === 'chef') { // волосы видны: шапка волос с чёлкой, пучок сверху
    if (p.hair === 'bun' && p.cap === 'none') g += `<circle cx="0" cy="-560" r="54" fill="${p.hairC}" stroke="${k}" stroke-width="9"/>`;
    g += `<path d="M-156,-392 C-172,-520 -84,-560 0,-560 C84,-560 172,-520 156,-392 C134,-450 90,-478 40,-470 C10,-500 -60,-486 -90,-462 C-120,-450 -146,-420 -156,-392 Z" fill="${p.hairC}" stroke="${k}" stroke-width="9" stroke-linejoin="round"/>`;
  }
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
    case 'talk': { // говорит: рот открывается на mo (0 — сомкнут, 1 — широко), видны зубы и язык
      const o = clamp(mo);
      if (o < 0.06) { g += `<path d="M-36,-296 Q0,-278 36,-296" fill="none" stroke="${k}" stroke-width="10" stroke-linecap="round"/>`; break; }
      const hh = 10 + 44 * o, ww = 40 + 12 * o;
      g += `<path d="M${f2(-ww)},-304 Q0,-310 ${f2(ww)},-304 Q${f2(ww * 0.9)},${f2(-304 + hh)} 0,${f2(-302 + hh)} Q${f2(-ww * 0.9)},${f2(-304 + hh)} ${f2(-ww)},-304 Z" fill="${C.mouth}" stroke="${k}" stroke-width="9" stroke-linejoin="round"/>`;
      if (o > 0.35) g += `<path d="M${f2(-ww * 0.5)},${f2(-302 + hh * 0.85)} Q0,${f2(-302 + hh * 0.45)} ${f2(ww * 0.5)},${f2(-302 + hh * 0.85)} Q0,${f2(-300 + hh)} ${f2(-ww * 0.5)},${f2(-302 + hh * 0.85)} Z" fill="${C.tongue}"/>`;
      g += `<path d="M${f2(-ww + 8)},-303 L${f2(ww - 8)},-303 L${f2(ww - 12)},${f2(-303 + Math.min(14, hh * 0.3))} L${f2(-ww + 12)},${f2(-303 + Math.min(14, hh * 0.3))} Z" fill="#fff"/>`;
      break;
    }
    case 'grin':
      g += `<path d="M-60,-312 Q0,-318 60,-312 Q54,-232 0,-230 Q-54,-232 -60,-312 Z" fill="${C.mouth}" stroke="${k}" stroke-width="9" stroke-linejoin="round"/>`;
      g += `<path d="M-30,-252 Q0,-280 30,-252 Q0,-236 -30,-252 Z" fill="${C.tongue}"/>`;
      g += `<path d="M-50,-310 L50,-310 L46,-292 L-46,-292 Z" fill="#fff"/>`;
      break;
  }
  // шапка (и снег на ней): вязаная с помпоном, поварской колпак, кепка или без шапки
  g += `<g transform="translate(0 ${f2(-p.hat * 90)}) rotate(${f2(p.hatRot)} 0 -470)">`;
  if (p.cap === 'beanie') {
    g += `<path d="M-156,-474 C-162,-574 -90,-626 0,-626 C90,-626 162,-574 156,-474 Z" fill="${p.capC}" stroke="${k}" stroke-width="10" stroke-linejoin="round"/>`;
    g += `<path d="M-70,-600 C-40,-614 10,-616 40,-606" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round" opacity=".25"/>`;
    g += `<rect x="-170" y="-504" width="340" height="62" rx="28" fill="${p.capD}" stroke="${k}" stroke-width="10"/>`;
    for (let x = -138; x <= 138; x += 23) g += `<line x1="${x}" y1="-494" x2="${x}" y2="-452" stroke="${p.capR}" stroke-width="5" stroke-linecap="round"/>`;
    g += `<circle cx="0" cy="-640" r="38" fill="${p.pom}" stroke="${k}" stroke-width="9"/><circle cx="-12" cy="-652" r="9" fill="#fff" opacity=".8"/>`;
  } else if (p.cap === 'chef') {
    g += `<path d="M-128,-500 C-196,-520 -184,-640 -104,-628 C-96,-720 96,-720 104,-628 C184,-640 196,-520 128,-500 Z" fill="#fff" stroke="${k}" stroke-width="10" stroke-linejoin="round"/>`;
    g += `<path d="M-60,-520 C-56,-580 -40,-620 -20,-640 M50,-520 C52,-570 60,-600 76,-616" fill="none" stroke="#D9DEE2" stroke-width="8" stroke-linecap="round"/>`;
    g += `<rect x="-140" y="-524" width="280" height="64" rx="16" fill="#fff" stroke="${k}" stroke-width="10"/>`;
  } else if (p.cap === 'cap') {
    g += `<path d="M-156,-470 C-160,-566 -90,-604 0,-604 C90,-604 160,-566 156,-470 Z" fill="${p.capC}" stroke="${k}" stroke-width="10" stroke-linejoin="round"/>`;
    g += `<path d="M30,-482 C130,-506 236,-490 262,-462 C214,-444 120,-446 30,-454 Z" fill="${p.capD}" stroke="${k}" stroke-width="9" stroke-linejoin="round"/>`;
    g += `<circle cx="0" cy="-602" r="14" fill="${p.capD}" stroke="${k}" stroke-width="7"/>`;
  }
  if (p.snowcap > 0.01) {
    const h = 70 * p.snowcap;
    g += `<path d="M-150,-560 C-150,${f2(-600 - h)} -60,${f2(-640 - h * 1.2)} 0,${f2(-650 - h * 1.3)} C60,${f2(-640 - h * 1.2)} 150,${f2(-600 - h)} 150,-560 C110,-540 60,-556 20,-546 C-30,-560 -100,-540 -150,-560 Z" fill="${C.snow}" stroke="${k}" stroke-width="8" stroke-linejoin="round"/>`;
  }
  g += `</g>`;
  // руки
  const arm = (d) => `<path d="${d}" fill="none" stroke="${k}" stroke-width="62" stroke-linecap="round"/><path d="${d}" fill="none" stroke="${p.coat}" stroke-width="43" stroke-linecap="round"/>`;
  const hand = (x, y) => `<circle cx="${f2(x)}" cy="${f2(y)}" r="31" fill="${p.mitten}" stroke="${k}" stroke-width="9"/>`; // варежки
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
  } else if (p.arms === 'point') { // левая рука на поясе, правая показывает вправо-вверх на цифры
    const wv = Math.sin(p.wave) * 10;
    g += arm('M-120,-236 Q-215,-150 -128,-70') + hand(-128, -70);
    g += arm(`M120,-236 Q250,-250 ${f2(330 + wv)},${f2(-380 + wv)}`) + hand(330 + wv, -380 + wv);
    g += `<path d="M${f2(352 + wv)},${f2(-398 + wv)} l34,-26" stroke="${k}" stroke-width="30" stroke-linecap="round"/><path d="M${f2(352 + wv)},${f2(-398 + wv)} l34,-26" stroke="${p.mitten}" stroke-width="16" stroke-linecap="round"/>`;
  } else if (p.arms === 'shrug') { // разводит руками
    g += arm('M-120,-236 Q-230,-160 -280,-250') + hand(-280, -250);
    g += arm('M120,-236 Q230,-160 280,-250') + hand(280, -250);
  } else if (p.arms === 'swing') { // идёт: руки в такт шагам
    const sw = p.legs !== null ? Math.sin(p.legs) * 50 : 0;
    g += arm(`M-120,-236 Q-200,-130 ${f2(-176 - sw)},-36`) + hand(-176 - sw, -36);
    g += arm(`M120,-236 Q200,-130 ${f2(176 - sw)},-36`) + hand(176 - sw, -36);
  }
  return g + '</g>';
}

// ---------- зимние предметы ----------
