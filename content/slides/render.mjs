// node content/slides/render.mjs OUT_DIR → OUT_DIR/<id>-<lang>/01.png … 06.png по OUT_DIR/specs.json (slides.py)
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const { chromium } = createRequire(import.meta.url)('playwright');

const dir = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(process.argv[2] || path.join(dir, 'out'));
const specs = JSON.parse(fs.readFileSync(path.join(out, 'specs.json'), 'utf8'));
const browser = await chromium.launch({ args: ['--allow-file-access-from-files', '--font-render-hinting=none'] });
const page = await browser.newPage({ viewport: { width: 1080, height: 1350 }, deviceScaleFactor: 1 });
let errors = 0;
page.on('pageerror', e => { errors++; console.error('PAGE ERROR', e.message); });
await page.goto('file://' + path.join(dir, 'slides.html'));
await page.evaluate(() => window.ready);
for (const spec of specs) {
  const folder = path.join(out, `${spec.id}-${spec.lang}`);
  fs.mkdirSync(folder, { recursive: true });
  for (let i = 0; i < spec.frames.length; i++) {
    await page.evaluate(([f, i, n, lang]) => window.draw(f, i, n, lang), [spec.frames[i], i, spec.frames.length, spec.lang]);
    await page.screenshot({ path: path.join(folder, `${String(i + 1).padStart(2, '0')}.png`) });
  }
  console.log('готово', folder);
}
await browser.close();
if (errors) process.exit(1);
