import sys, glob, os
from PIL import Image, ImageDraw, ImageFont
src, out = sys.argv[1], sys.argv[2]
cols = int(sys.argv[3]) if len(sys.argv) > 3 else 5
w = int(sys.argv[4]) if len(sys.argv) > 4 else 300
files = sorted(glob.glob(os.path.join(src, '*.png')))
h = w * 16 // 9
rows = (len(files) + cols - 1) // cols
sheet = Image.new('RGB', (cols * (w + 8) + 8, rows * (h + 40) + 8), '#888')
d = ImageDraw.Draw(sheet)
f = ImageFont.truetype('/usr/share/fonts/opentype/inter/Inter-Bold.otf', 22)
for i, fn in enumerate(files):
    im = Image.open(fn).convert('RGB').resize((w, h), Image.LANCZOS)
    x, y = 8 + (i % cols) * (w + 8), 8 + (i // cols) * (h + 40)
    sheet.paste(im, (x, y + 32))
    d.text((x, y + 4), os.path.basename(fn), font=f, fill='white')
sheet.save(out)
