"""Draws the pictures in docs/ that come from web pages: `python tools/draw_docs.py [CHROME]`, from the repo root.

First it prints two screenshots of the game in dots of white and red, as blood-lang.org does with its pictures. Then it
photographs each page with headless Chrome. Needs Pillow.
"""
import os, pathlib, shutil, subprocess, sys, tempfile
from concurrent.futures import ThreadPoolExecutor
from PIL import Image

DOCS = pathlib.Path(__file__).resolve().parent.parent / "docs"
WHITE, RED, GROUND = (242, 242, 242), (220, 31, 58), (12, 12, 12)
BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]

# A picture from the game, the part of it to print (800 wide), and an area to leave empty for words.
SCENES = {
    "scene-banner": ("flare.png", (0, 280, 800, 700), (0, 0, 345, 330)),
    "scene-tutorial": ("dome.png", (380, 500, 1180, 720), (0, 0, 800, 100)),
}
# Page, and its height in CSS pixels. All are 1200 wide.
PAGES = {"banner": 630, "tutorial": 330, "size": 330, "build-time": 383, "hosts": 780, "frame": 830, "colonist": 780}


def dots(source, box, empty):
    image = Image.open(DOCS / source).convert("RGB").crop(box)
    cells = image.load()
    for y in range(image.height):
        for x in range(image.width):
            r, g, b = cells[x, y]
            threshold = (BAYER[y % 4 * 4 + x % 4] + 0.5) / 16
            # Harvesters are green and the ship's fins pink; both become red.
            if (g > 60 and g > r * 1.25 and g > b * 1.25) or (r > 150 and r > g * 1.7 and r > b * 1.12):
                ink, amount = RED, max(r, g) / 255 * 1.5 - 0.2
            else:
                ink, amount = WHITE, ((0.3 * r + 0.55 * g + 0.15 * b) / 255 - 0.13) * 1.9
            hidden = empty[0] <= x < empty[2] and empty[1] <= y < empty[3]
            cells[x, y] = ink if amount > threshold and not hidden else GROUND
    return image


def photograph(chrome, page, height):
    # Each has its own profile, so that they can run at once.
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as profile:
        subprocess.run([chrome, "--headless=new", "--hide-scrollbars", "--no-first-run", "--allow-file-access-from-files",
                        f"--user-data-dir={profile}", "--virtual-time-budget=4000", "--force-device-scale-factor=2",
                        f"--window-size=1200,{height}", f"--screenshot={DOCS / (page + '.png')}",
                        (DOCS / (page + ".html")).as_uri()], check=True, capture_output=True, timeout=60)
    # Few colours, so a palette loses nothing you can see and makes the files much smaller.
    picture = Image.open(DOCS / f"{page}.png").convert("RGB")
    picture.quantize(128, dither=Image.Dither.NONE).save(DOCS / f"{page}.png", optimize=True)


def main():
    usual = "C:/Program Files/Google/Chrome/Application/chrome.exe"
    chrome = sys.argv[1] if len(sys.argv) > 1 else shutil.which("google-chrome") or shutil.which("chrome") or usual
    for name, scene in SCENES.items():
        dots(*scene).quantize(4).save(DOCS / "style" / f"{name}.png", optimize=True)
    with ThreadPoolExecutor(3) as pool:
        list(pool.map(lambda page: photograph(chrome, *page), PAGES.items()))


main()
