// node content/cartoon/render.mjs DIR [stills 1,5.5,9 | cover]  → DIR/video.mp4 (без звука), DIR/cover.jpg и DIR/sfx.json
// по DIR/timeline.json (cartoon.py build); stills — кадры DIR/t<сек>.png для просмотра. Ролик со звуком собирает HyperFrames (studio.py, make.sh).
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const { chromium } = createRequire(import.meta.url)('playwright');

const here = path.dirname(fileURLToPath(import.meta.url));
const [dirArg, mode = 'video', arg = ''] = process.argv.slice(2);
const dir = path.resolve(dirArg);
const tl = JSON.parse(fs.readFileSync(path.join(dir, 'timeline.json'), 'utf8'));
const browser = await chromium.launch({ args: ['--allow-file-access-from-files', '--font-render-hinting=none'] });
const page = await browser.newPage({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1 });
let errors = 0;
page.on('pageerror', e => { errors++; console.error('PAGE ERROR', e.message); });
await page.goto('file://' + path.join(here, 'cartoon.html'));
await page.evaluate(() => window.ready);
await page.evaluate(tl => window.load(tl), tl);
fs.writeFileSync(path.join(dir, 'sfx.json'), JSON.stringify(await page.evaluate(() => window.sfx())));

if (mode === 'cover') { // только обложка: посмотреть без сборки ролика
  await page.evaluate(() => window.cover());
  await page.screenshot({ path: path.join(dir, 'cover.jpg'), type: 'jpeg', quality: 92 });
} else if (mode === 'stills') {
  for (const ts of arg.split(',').filter(Boolean)) {
    await page.evaluate(t => window.seek(t), parseFloat(ts));
    await page.screenshot({ path: path.join(dir, `t${parseFloat(ts).toFixed(2).padStart(5, '0')}.png`) });
  }
} else {
  // обложка (window.cover, у RU и KZ разная): cover.jpg для Telegram и первые COVER_FRAMES кадров ролика —
  // TikTok по умолчанию ставит превью черновика по первому кадру. Звук не сдвигается: кадры заменяют начало.
  await page.evaluate(() => window.cover());
  await page.screenshot({ path: path.join(dir, 'cover.jpg'), type: 'jpeg', quality: 92 });
  const coverBuf = await page.screenshot({ type: 'jpeg', quality: 95 });
  const n = Math.round(tl.dur * tl.fps);
  const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(tl.fps), '-c:v', 'mjpeg', '-i', '-',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', String(tl.fps), path.join(dir, 'video.mp4')],
  { stdio: ['pipe', 'inherit', 'inherit'] });
  const t0 = Date.now();
  const COVER_FRAMES = 3; // 0,1 с: в начале сцены-заголовка герой ещё только выезжает, заголовка нет
  for (let i = 0; i < n; i++) {
    let buf = coverBuf;
    if (i >= COVER_FRAMES) {
      await page.evaluate(t => window.seek(t), i / tl.fps);
      buf = await page.screenshot({ type: 'jpeg', quality: 95 });
    }
    if (!ff.stdin.write(buf)) await new Promise(r => ff.stdin.once('drain', r));
    if (i % 300 === 0) console.log(`${path.basename(dir)}: кадр ${i}/${n} ${((Date.now() - t0) / 1000).toFixed(0)} с`);
  }
  ff.stdin.end();
  await new Promise(r => ff.on('close', r));
}
await browser.close();
if (errors) process.exit(1);
