"""Draws the Ortayol consumer app mark (bold converging arcs framing a central waypoint ring
and warm gold meeting hub) on an electric cobalt tile, and writes all web/mobile icons.
Run from the repository root: python3 scripts/make_icons.py
"""
from __future__ import annotations

import math
from pathlib import Path
from PIL import Image, ImageDraw

COBALT_TOP = (10, 102, 255)     # #0A66FF crisp upper electric cobalt
COBALT_BASE = (0, 82, 224)      # #0052E0 core brand cobalt
COBALT_DEEP = (0, 58, 178)      # #003AB2 deep lower cobalt
GOLD = (255, 184, 0)            # #FFB800 warm destination hub spark
WHITE = (255, 255, 255)
ROOT = Path(__file__).resolve().parent.parent
SS = 4  # 4x supersampling for razor-sharp anti-aliasing


def _arc_points(cx: float, cy: float, r: float, start_deg: float, end_deg: float, steps: int = 96):
    pts = []
    for i in range(steps + 1):
        a = math.radians(start_deg + (end_deg - start_deg) * (i / steps))
        pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    return pts


def _thick_polyline(draw: ImageDraw.ImageDraw, pts, width: float, color):
    r = width / 2.0
    for i in range(len(pts) - 1):
        draw.line([pts[i], pts[i + 1]], fill=color, width=int(round(width)))
    for x, y in pts[::2] + [pts[-1]]:
        draw.ellipse((x - r, y - r, x + r, y + r), fill=color)


def _dot(draw: ImageDraw.ImageDraw, cx: float, cy: float, r: float, color):
    draw.ellipse((cx - r, cy - r, cx + r, cy + r), fill=color)


def mark(size: int, scale: float, background, stroke_rgb, core_rgb, gradient: bool = False):
    """Draw the bold geometric Ortayol emblem: balanced converging arcs + waypoint ring + warm gold core."""
    big = size * SS
    image = Image.new("RGBA", (big, big), background)
    if gradient and background[3] == 255:
        grad = ImageDraw.Draw(image)
        for y in range(big):
            t = y / max(1, big - 1)
            r = int(round(COBALT_TOP[0] * (1 - t) + COBALT_DEEP[0] * t))
            g = int(round(COBALT_TOP[1] * (1 - t) + COBALT_DEEP[1] * t))
            b = int(round(COBALT_TOP[2] * (1 - t) + COBALT_DEEP[2] * t))
            grad.line([(0, y), (big, y)], fill=(r, g, b, 255))

    draw = ImageDraw.Draw(image)
    cx, cy = big / 2.0, big / 2.0
    unit = big * scale

    stroke = stroke_rgb + (255,)
    core = core_rgb + (255,)

    # Outer symmetric converging route arcs (bold, balanced consumer mark)
    outer_r = unit * 0.40
    arc_w = unit * 0.115
    _thick_polyline(draw, _arc_points(cx, cy, outer_r, 132, 228), arc_w, stroke)
    _thick_polyline(draw, _arc_points(cx, cy, outer_r, -48, 48), arc_w, stroke)

    # Central Ortayol waypoint ring (clean geometric O)
    ring_r = unit * 0.215
    ring_w = unit * 0.095
    _thick_polyline(draw, _arc_points(cx, cy, ring_r, 0, 360, steps=160), ring_w, stroke)

    # Warm gold central meeting beacon
    _dot(draw, cx, cy, unit * 0.095, core)

    return image.resize((size, size), Image.LANCZOS)


def save(image: Image.Image, path: str, opaque: bool = False):
    out = ROOT / path
    (image.convert("RGB") if opaque else image).save(out, optimize=True)
    print("wrote", out.relative_to(ROOT), image.size)


# iOS / App Store icon: crisp electric cobalt tile with bold white converging-O mark & warm gold core.
save(mark(1024, 0.78, COBALT_BASE + (255,), WHITE, GOLD, gradient=True), "mobile/assets/icon.png", opaque=True)
# Android adaptive foreground: transparent inside safe zone; background is #0052E0 in app.config.js.
save(mark(1024, 0.58, (0, 0, 0, 0), WHITE, GOLD), "mobile/assets/adaptive-icon.png")
# Android themed (monochrome) icon: pure white silhouette.
save(mark(1024, 0.58, (0, 0, 0, 0), WHITE, WHITE), "mobile/assets/monochrome-icon.png")
# Splash & light/dark safe mark: electric cobalt emblem with warm gold core on transparent.
save(mark(1024, 0.86, (0, 0, 0, 0), COBALT_BASE, GOLD), "mobile/assets/splash-icon.png")

(ROOT / "frontend/public/favicon.svg").write_text("""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs>
    <linearGradient id="ortayol-cobalt" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#0A66FF"/>
      <stop offset="100%" stop-color="#003AB2"/>
    </linearGradient>
  </defs>
  <rect width="64" height="64" rx="16" fill="url(#ortayol-cobalt)"/>
  <g fill="none" stroke="#FFFFFF" stroke-linecap="round">
    <path d="M18.6 17.2 A20 20 0 0 0 18.6 46.8" stroke-width="5.6"/>
    <path d="M45.4 17.2 A20 20 0 0 1 45.4 46.8" stroke-width="5.6"/>
    <circle cx="32" cy="32" r="10.8" stroke-width="4.8"/>
  </g>
  <circle cx="32" cy="32" r="4.8" fill="#FFB800"/>
</svg>
""", encoding="utf-8")
print("wrote frontend/public/favicon.svg")
