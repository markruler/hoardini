"""Regenerate the extension's simple toolbar icons (requires Pillow)."""
from pathlib import Path
from PIL import Image, ImageDraw


root = Path(__file__).parent / "icons"
root.mkdir(exist_ok=True)

for size in (16, 32, 48, 128):
    scale = 4
    s = size * scale
    image = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle((0, 0, s - 1, s - 1), radius=s * 0.27, fill=(117, 83, 225))
    draw.rounded_rectangle(
        (s * .18, s * .25, s * .76, s * .75),
        radius=s * .11,
        outline=(255, 255, 255),
        width=max(2, int(s * .075)),
    )
    draw.polygon(
        [(s * .43, s * .36), (s * .43, s * .64), (s * .64, s * .5)],
        fill=(255, 255, 255),
    )
    image.resize((size, size), Image.Resampling.LANCZOS).save(root / f"icon{size}.png")
