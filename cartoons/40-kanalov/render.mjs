// node render.mjs stills ru 0.5,2,5      → кадры PNG в out/stills-ru/
// node render.mjs video ru [fps]          → out/video-ru.mp4 (без звука) + out/sfx.json
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const [mode = 'stills', lang = 'ru', arg = ''] = process.argv.slice(2);
fs.mkdirSync(path.join(dir, 'out'), { recursive: true });

const browser = await chromium.launch({ args: ['--allow-file-access-from-files', '--font-render-hinting=none'] });
const page = await browser.newPage({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1 });
page.on('pageerror', e => console.error('PAGE ERROR', e.message));
// длительности реплик озвучки → сцены подстраиваются под голос
const vidx = path.join(dir, 'voice', lang, 'index.json');
const voice = fs.existsSync(vidx) ? Object.fromEntries(Object.entries(JSON.parse(fs.readFileSync(vidx, 'utf8'))).map(([k, v]) => [k, v.dur])) : {};
await page.addInitScript(v => { window.VOICE = v; }, voice);
page.on('console', m => { if (m.type() === 'error') console.error('console', m.text()); });
await page.goto('file://' + path.join(dir, 'scene.html') + '?lang=' + lang + (mode === 'cover' ? '&cover=1' : ''));
await page.evaluate(() => window.ready);
const dur = await page.evaluate(() => window.DURATION);
fs.writeFileSync(path.join(dir, 'out', 'sfx.json'), JSON.stringify(await page.evaluate(() => window.SFX), null, 1));
fs.writeFileSync(path.join(dir, 'out', 'timing.json'), JSON.stringify(await page.evaluate(() => window.TIMING), null, 1));

if (mode === 'cover') {
  await page.evaluate(t => window.seek(t), parseFloat(arg || '6.9'));
  await page.screenshot({ path: path.join(dir, 'out', `cover-${lang}.jpg`), type: 'jpeg', quality: 92 });
} else if (mode === 'stills') {
  const out = path.join(dir, 'out', 'stills-' + lang);
  fs.mkdirSync(out, { recursive: true });
  for (const ts of arg.split(',').filter(Boolean)) {
    const t = parseFloat(ts);
    await page.evaluate(t => window.seek(t), t);
    await page.screenshot({ path: path.join(out, `t${t.toFixed(2).padStart(5, '0')}.png`) });
  }
} else {
  const fps = parseInt(arg || '30', 10);
  const n = Math.round(dur * fps);
  const outFile = path.join(dir, 'out', `video-${lang}.mp4`);
  const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'png', '-i', '-',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '16', '-pix_fmt', 'yuv420p', '-r', String(fps), outFile], { stdio: ['pipe', 'inherit', 'inherit'] });
  const t0 = Date.now();
  for (let i = 0; i < n; i++) {
    await page.evaluate(t => window.seek(t), i / fps);
    const buf = await page.screenshot({ type: 'png' });
    if (!ff.stdin.write(buf)) await new Promise(r => ff.stdin.once('drain', r));
    if (i % 60 === 0) console.log(`frame ${i}/${n} ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  }
  ff.stdin.end();
  await new Promise(r => ff.on('close', r));
  console.log('done', outFile);
}
await browser.close();
