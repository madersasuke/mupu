"""Render the original 幕谱 favicon design as a Windows multi-size icon."""

from pathlib import Path
from PIL import Image, ImageDraw

SCALE = 4
SIZE = 256
image = Image.new("RGBA", (SIZE * SCALE, SIZE * SCALE), (0, 0, 0, 0))
draw = ImageDraw.Draw(image)
draw.rounded_rectangle(
    (0, 0, SIZE * SCALE - 1, SIZE * SCALE - 1),
    radius=72 * SCALE,
    fill="#171c19",
)
for x, y0, y1 in ((64, 112, 144), (96, 72, 184), (128, 96, 160), (160, 52, 204), (192, 108, 148)):
    draw.line((x * SCALE, y0 * SCALE, x * SCALE, y1 * SCALE), fill="#c5ef73", width=20 * SCALE)
    for y in (y0, y1):
        r = 10 * SCALE
        draw.ellipse((x * SCALE - r, y * SCALE - r, x * SCALE + r, y * SCALE + r), fill="#c5ef73")
image = image.resize((SIZE, SIZE), Image.Resampling.LANCZOS)
target = Path(__file__).with_name("mupu.ico")
image.save(target, format="ICO", sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
print(target)
