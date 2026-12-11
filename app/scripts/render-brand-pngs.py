#!/usr/bin/env python3
"""Regenerate the Phasewick PNG icons and link-preview card from the SVGs in public/brand/.

Usage (from app/):  python3 scripts/render-brand-pngs.py

Needs headless Google Chrome or Chromium (set CHROME=/path/to/chrome to pick one) and Python Pillow.
Runs offline. Each image is rendered at 2x to 16x its final size and scaled down with Lanczos for clean edges.
"""
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image

BRAND = Path(__file__).resolve().parent.parent / "public" / "brand"
NAVY = "#2b2250"


def chrome_bin() -> str:
    for c in [os.environ.get("CHROME"), "google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]:
        if c and shutil.which(c):
            return shutil.which(c)
    sys.exit("Headless Chrome or Chromium not found. Set CHROME=/path/to/chrome.")


def svg(name: str) -> str:
    return (BRAND / name).read_text(encoding="utf-8")


def page(body: str, w: int, h: int, bg: str = "transparent", css: str = "") -> str:
    return f"""<!doctype html><meta charset="utf-8"><style>
html, body {{ margin: 0; width: {w}px; height: {h}px; overflow: hidden; background: {bg}; }}
.fill > svg {{ display: block; width: {w}px; height: {h}px; }}
{css}</style><body>{body}</body>"""


def shoot(html: str, w: int, h: int, tmp: Path, scale: int = 1) -> Image.Image:
    """Screenshots the page at w x h CSS pixels and returns a (w*scale) x (h*scale) RGBA image."""
    src = tmp / "page.html"
    src.write_text(html, encoding="utf-8")
    shot = tmp / "shot.png"
    shot.unlink(missing_ok=True)
    subprocess.run([chrome_bin(), "--headless=new", "--no-sandbox", "--disable-gpu", "--hide-scrollbars", f"--force-device-scale-factor={scale}",
                    "--default-background-color=00000000", f"--window-size={w},{h}", f"--screenshot={shot}", src.as_uri()],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120)
    im = Image.open(shot).convert("RGBA")
    want = (w * scale, h * scale)
    return im if im.size == want else im.crop((0, 0, *want))


def render_square(svg_name: str, tmp: Path, bg: str = "transparent") -> Image.Image:
    return shoot(page(f'<div class="fill">{svg(svg_name)}</div>', 512, 512, bg), 512, 512, tmp)


OG_CSS = """
body { font-family: Manrope, "IBM Plex Sans", "Segoe UI", system-ui, -apple-system, Roboto, Helvetica, Arial, sans-serif; color: #f4f1ff;
  background: radial-gradient(1100px 560px at 12% 0%, #43367f 0%, #2b2250 48%, #1d173a 100%); }
.card { position: relative; width: 1200px; height: 630px; display: flex; flex-direction: column; justify-content: center; padding: 0 110px 40px; box-sizing: border-box; }
.logo svg { display: block; width: 640px; height: auto; position: relative; }
.rule { width: 60px; height: 4px; border-radius: 2px; background: #ff8a3d; margin: 34px 0 0 171px; }
.tag { margin: 22px 0 0 171px; font-size: 38px; font-weight: 500; letter-spacing: .01em; color: #d6d0f0; }
.waves { position: absolute; left: 0; bottom: 0; width: 1200px; height: 220px; }
"""
OG_WAVES = """<svg class="waves" viewBox="0 0 1200 220" preserveAspectRatio="none" aria-hidden="true">
<path d="M0 150C100 90 200 90 300 150S500 210 600 150S800 90 900 150S1100 210 1200 150" fill="none" stroke="#ffffff" stroke-opacity=".07" stroke-width="3"/>
<path d="M0 182C100 122 200 122 300 182S500 242 600 182S800 122 900 182S1100 242 1200 182" fill="none" stroke="#ffffff" stroke-opacity=".04" stroke-width="3"/>
</svg>"""


def og_card(tmp: Path) -> Image.Image:
    body = f'<div class="card">{OG_WAVES}<div class="logo">{svg("phasewick-logo-dark.svg")}</div><div class="rule"></div><div class="tag">Your next follow-up, first.</div></div>'
    return shoot(page(body, 1200, 630, NAVY, OG_CSS), 1200, 630, tmp, scale=2).resize((1200, 630), Image.LANCZOS).convert("RGB")


def main() -> None:
    with tempfile.TemporaryDirectory() as t:
        tmp = Path(t)
        fav = render_square("favicon.svg", tmp)
        fav.resize((32, 32), Image.LANCZOS).save(BRAND / "favicon-32.png", optimize=True)
        fav.save(BRAND / "favicon.ico", sizes=[(16, 16), (32, 32), (48, 48)])
        render_square("phasewick-mark.svg", tmp).save(BRAND / "icon-512.png", optimize=True)
        # iOS rounds the corners itself and turns transparency black, so this icon is full-bleed and opaque.
        render_square("phasewick-mark.svg", tmp, bg=NAVY).resize((180, 180), Image.LANCZOS).convert("RGB").save(BRAND / "apple-touch-icon.png", optimize=True)
        og_card(tmp).save(BRAND / "og-card.png", optimize=True)
    for name in ["favicon-32.png", "apple-touch-icon.png", "icon-512.png", "og-card.png", "favicon.ico"]:
        with Image.open(BRAND / name) as im:
            print(f"{name}: {im.size[0]}x{im.size[1]}")


if __name__ == "__main__":
    main()
