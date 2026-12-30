"""Render dice as SVG (d0 to d99), drawn as exact shapes rather than traced pixels.

Each SVG has:
  - a body shape filled with the CSS variable --die-color (clear if unset),
  - translucent white highlights and black shadows on each face,
  - solid black edges.
Inline the SVG (or <use> it from a sprite) and set --die-color to color the die. Shown
through <img> instead, the body stays clear and whatever is behind the die shows
through, like the PNGs; mask/d{n}.svg then gives the die's outline for CSS mask-image.

Shapes: true shapes for d2 (coin), d4, d6, d8, d10, d12, d20, evenly
spread faces for the rest, and a plain sphere for d0 and d1 (use d0.svg for any size
without its own file).

Usage:
    python dice_svg.py              # every size from 0 to 99
    python dice_svg.py 6 19 99      # just these sizes
"""
import os
import sys
import numpy as np
from scipy.spatial import ConvexHull
from dice_geometry import face_outline, polyhedron_faces, face_directions, full_cut_radius

SIZES = range(0, 100)       # Button Men allows die sizes 0-99
EXACT_SIZES = (4, 6, 8, 10, 12, 20)  # use the true shape; d2 is always drawn as a coin
EXTENT = 1.06               # Half-width of the view; every die's corners sit on the unit sphere
EDGE_WIDTH = 0.016          # Black edge thickness, as a fraction of the image width
VIEW_ELEV, VIEW_AZIM = 20, -60  # Camera angle (degrees)
COIN_VIEW_ELEV = 55         # Look down more on the coin so its face shows
COIN_HALF_THICKNESS = 0.16

# Lighting, then how brightness turns into the overlay: brighter than NEUTRAL becomes
# translucent white, darker becomes translucent black, NEUTRAL itself is clear.
AMBIENT, DIFFUSE, SPECULAR, SHININESS = 0.25, 0.6, 0.35, 40
NEUTRAL = 0.55
MAX_WHITE = 0.75            # Opacity of the brightest highlight
MAX_BLACK = 0.65            # Opacity of the darkest shadow

PREVIEW_COLORS = ["#d62728", "#1f77b4", "#2ca02c", "#ff7f0e", "#9467bd", "#e6c229", "#17becf", "#8c564b"]

def camera(elev, azim):
    """Unit vectors: toward the viewer, screen right, screen up."""
    e, a = np.radians(elev), np.radians(azim)
    toward = np.array([np.cos(e) * np.cos(a), np.cos(e) * np.sin(a), np.sin(e)])
    right = np.array([-np.sin(a), np.cos(a), 0.0])
    up = np.cross(toward, right)
    return toward, right, up

def die_shape(n):
    """The solid as a list of convex pieces it must stay inside:
    flat face planes, plus the sphere (or a cylinder for the coin) where faces don't close it off."""
    if n == 2:
        normals = np.array([[0, 0, 1.0], [0, 0, -1.0]])
        return dict(normals=normals, radius=COIN_HALF_THICKNESS, sphere=False, cylinder=True,
                    elev=COIN_VIEW_ELEV)
    normals = face_directions(n, exact=n in EXACT_SIZES, view_azim=VIEW_AZIM)
    return dict(normals=normals, radius=full_cut_radius(normals), sphere=len(normals) < 4,
                cylinder=False, elev=VIEW_ELEV)

OUT_DIR = "dice_svg"
VIEWBOX = 100           # SVG units across; the image scales to any size
SPHERE_SIZES = (0, 1)   # drawn as a plain sphere
GRADIENT_STOPS = 24     # samples used to shade curved surfaces
OUTLINE_POINTS = 120    # points traced around each curved face (d3)
STROKE = EDGE_WIDTH * VIEWBOX
SCALE = VIEWBOX / (2 * EXTENT)  # SVG units per unit of die radius
CENTER = VIEWBOX / 2

class View:
    """Camera, lighting and projection for one die."""
    def __init__(self, elev):
        self.toward, self.right, self.up = camera(elev, VIEW_AZIM)
        light = -0.45 * self.right + 0.65 * self.up + 0.6 * self.toward
        self.light = light / np.linalg.norm(light)
        half = self.light + self.toward
        self.half = half / np.linalg.norm(half)

    def project(self, pts):
        """3D points -> SVG (x, y), with y pointing down."""
        pts = np.atleast_2d(pts)
        return np.column_stack([CENTER + SCALE * (pts @ self.right), CENTER - SCALE * (pts @ self.up)])

    def unproject_sphere(self, xy):
        """SVG points inside the unit sphere's outline -> the front surface point there."""
        sx, sy = (xy[:, 0] - CENTER) / SCALE, (CENTER - xy[:, 1]) / SCALE
        depth = np.sqrt(np.clip(1 - sx ** 2 - sy ** 2, 0, None))
        return np.outer(sx, self.right) + np.outer(sy, self.up) + np.outer(depth, self.toward)

    def shade(self, normals):
        """Brightness -> (color, opacity) of the overlay, same rule as the PNGs."""
        normals = np.atleast_2d(normals)
        level = (AMBIENT + DIFFUSE * np.clip(normals @ self.light, 0, None)
                 + SPECULAR * np.clip(normals @ self.half, 0, None) ** SHININESS)
        white = np.clip((level - NEUTRAL) / (1 - NEUTRAL), 0, 1) * MAX_WHITE
        black = np.clip((NEUTRAL - level) / NEUTRAL, 0, 1) * MAX_BLACK
        return [("#fff", w) if w > 0 else ("#000", b) for w, b in zip(white, black)]

def pts_attr(xy):
    return " ".join(f"{x:.2f},{y:.2f}" for x, y in xy)

def num(v):
    return f"{v:.2f}"

def gradient_stops(shades, offsets):
    return "".join(f'<stop offset="{o:.3f}" stop-color="{c}" stop-opacity="{a:.3f}"/>'
                   for o, (c, a) in zip(offsets, shades))

def face_polygon(xy, shade):
    color, opacity = shade
    return f'<polygon points="{pts_attr(xy)}" fill="{color}" fill-opacity="{opacity:.3f}"/>'

def sphere_gradient(view, gid):
    """Radial gradient approximating a lit sphere: focused on the highlight, and exact
    along the line from the highlight through the center."""
    focus = view.project(view.light)[0]
    away = np.array([CENTER, CENTER]) - focus
    away = away / np.linalg.norm(away) if np.linalg.norm(away) > 1e-9 else np.array([0.0, 1.0])
    far_edge = np.array([CENTER, CENTER]) + away * SCALE * 0.999
    offsets = np.linspace(0, 1, GRADIENT_STOPS)
    samples = focus + offsets[:, None] * (far_edge - focus)
    stops = gradient_stops(view.shade(view.unproject_sphere(samples)), offsets)
    return (f'<radialGradient id="{gid}" gradientUnits="userSpaceOnUse" cx="{num(CENTER)}" cy="{num(CENTER)}" '
            f'r="{num(SCALE)}" fx="{num(focus[0])}" fy="{num(focus[1])}">{stops}</radialGradient>')

def svg_document(defs, body_d, layers, mask=False):
    if mask:
        return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {VIEWBOX} {VIEWBOX}">'
                f'<path d="{body_d}" fill="#fff" stroke="#fff" stroke-width="{num(STROKE)}" '
                f'stroke-linejoin="round"/></svg>\n')
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {VIEWBOX} {VIEWBOX}">'
            f'<defs>{defs}</defs>'
            f'<path class="die-body" d="{body_d}" style="fill:var(--die-color, transparent)"/>'
            f'<g stroke="#000" stroke-width="{num(STROKE)}" stroke-linejoin="round" stroke-linecap="round">'
            f'{layers}</g></svg>\n')

def polygon_path(xy):
    return "M" + " L".join(f"{x:.2f},{y:.2f}" for x, y in xy) + " Z"

def circle_path(cx, cy, r):
    return (f"M{num(cx - r)},{num(cy)} A{num(r)},{num(r)} 0 1 0 {num(cx + r)},{num(cy)} "
            f"A{num(r)},{num(r)} 0 1 0 {num(cx - r)},{num(cy)} Z")

def sphere_svg(n):
    view = View(elev=20)
    gid = f"d{n}-sphere"
    body = circle_path(CENTER, CENTER, SCALE)
    layers = f'<circle cx="{num(CENTER)}" cy="{num(CENTER)}" r="{num(SCALE)}" fill="url(#{gid})"/>'
    return sphere_gradient(view, gid), body, layers

def coin_svg(n, elev):
    """A flat cylinder: top face, plus the curved band around its side."""
    view = View(elev)
    h = COIN_HALF_THICKNESS
    top, bottom = view.project([0, 0, h])[0], view.project([0, 0, -h])[0]
    rim = view.project(np.column_stack([np.cos(t := np.linspace(0, 2 * np.pi, 360)), np.sin(t), np.zeros_like(t)]))
    rx = (rim[:, 0].max() - rim[:, 0].min()) / 2
    ry = (rim[:, 1].max() - rim[:, 1].min()) / 2

    left_t, right_t = (top[0] - rx, top[1]), (top[0] + rx, top[1])
    left_b, right_b = (bottom[0] - rx, bottom[1]), (bottom[0] + rx, bottom[1])
    arc = f"A{num(rx)},{num(ry)} 0 0"
    band = (f"M{num(left_t[0])},{num(left_t[1])} L{num(left_b[0])},{num(left_b[1])} "
            f"{arc} 0 {num(right_b[0])},{num(right_b[1])} L{num(right_t[0])},{num(right_t[1])} "
            f"{arc} 1 {num(left_t[0])},{num(left_t[1])} Z")
    body = (f"M{num(left_t[0])},{num(left_t[1])} L{num(left_b[0])},{num(left_b[1])} "
            f"{arc} 0 {num(right_b[0])},{num(right_b[1])} L{num(right_t[0])},{num(right_t[1])} "
            f"{arc} 0 {num(left_t[0])},{num(left_t[1])} Z")

    # Side band: brightness changes from left to right around the curve
    forward = view.toward * [1, 1, 0]
    forward /= np.linalg.norm(forward)
    s = np.linspace(-1, 1, GRADIENT_STOPS)
    side_normals = np.outer(s, view.right) + np.outer(np.sqrt(1 - s ** 2), forward)
    gid = f"d{n}-band"
    defs = (f'<linearGradient id="{gid}" gradientUnits="userSpaceOnUse" x1="{num(left_b[0])}" y1="0" '
            f'x2="{num(right_b[0])}" y2="0">{gradient_stops(view.shade(side_normals), (s + 1) / 2)}</linearGradient>')
    color, opacity = view.shade([0, 0, 1])[0]
    layers = (f'<path d="{band}" fill="url(#{gid})"/>'
              f'<ellipse cx="{num(top[0])}" cy="{num(top[1])}" rx="{num(rx)}" ry="{num(ry)}" '
              f'fill="{color}" fill-opacity="{opacity:.3f}"/>')
    return defs, body, layers

def open_svg(n, shape):
    """Few-faced dice (d3) that keep some of the sphere: the lit sphere shows wherever
    no flat face covers it, cut down to the die's outline."""
    view = View(shape['elev'])
    normals, radius = shape['normals'], shape['radius']
    outlines = [face_outline(normals, k, radius, OUTLINE_POINTS) for k in range(len(normals))]

    # Outline of the whole die: every face edge, plus the sphere's rim where it is still uncut
    t = np.linspace(0, 2 * np.pi, 360, endpoint=False)
    rim = np.outer(np.cos(t), view.right) + np.outer(np.sin(t), view.up)
    rim = rim[np.all(rim @ normals.T <= radius + 1e-9, axis=1)]
    flat = view.project(np.vstack(outlines + [rim]))
    hull = flat[ConvexHull(flat).vertices]
    body = polygon_path(hull)

    gid, cid = f"d{n}-sphere", f"d{n}-clip"
    defs = sphere_gradient(view, gid) + f'<clipPath id="{cid}"><path d="{body}"/></clipPath>'
    layers = f'<circle cx="{num(CENTER)}" cy="{num(CENTER)}" r="{num(SCALE)}" fill="url(#{gid})" stroke="none" clip-path="url(#{cid})"/>'
    for k, outline in enumerate(outlines):
        if normals[k] @ view.toward > 1e-9:
            layers += face_polygon(view.project(outline), view.shade(normals[k])[0])
    layers += f'<path d="{body}" fill="none"/>'
    return defs, body, layers

def closed_svg(n, shape):
    """Fully carved dice: only flat faces, drawn as polygons from their exact corners."""
    view = View(shape['elev'])
    normals, radius = shape['normals'], shape['radius']
    faces = polyhedron_faces(normals, radius)
    layers, visible_corners = "", []
    for k, corners in enumerate(faces):
        if normals[k] @ view.toward > 1e-9:
            xy = view.project(corners)
            layers += face_polygon(xy, view.shade(normals[k])[0])
            visible_corners.append(xy)
    flat = np.vstack(visible_corners)
    body = polygon_path(flat[ConvexHull(flat).vertices])
    return "", body, layers

def die_svg(n, mask=False):
    if n in SPHERE_SIZES:
        parts = sphere_svg(n)
    else:
        shape = die_shape(n)
        if shape['cylinder']:
            parts = coin_svg(n, shape['elev'])
        elif shape['sphere']:
            parts = open_svg(n, shape)
        else:
            parts = closed_svg(n, shape)
    return svg_document(*parts, mask=mask)

def preview_page(sizes, out_path):
    """Every die inlined and colored with --die-color, as it would look in a page."""
    tiles = "".join(
        f'<figure style="--die-color:{PREVIEW_COLORS[i % len(PREVIEW_COLORS)]}">'
        f'{die_svg(n).strip()}<figcaption>d{n}</figcaption></figure>'
        for i, n in enumerate(sizes))
    page = f"""<!doctype html>
<html><head><meta charset="utf-8"><title>Dice SVG Preview</title>
<style>
  body {{ background:#f4f4f4; font-family:system-ui, sans-serif; margin:16px; }}
  .grid {{ display:grid; grid-template-columns:repeat(auto-fill, minmax(96px, 1fr)); gap:8px; }}
  figure {{ margin:0; text-align:center; }}
  figure svg {{ width:100%; height:auto; display:block; }}
  figcaption {{ font-size:12px; color:#333; }}
</style></head>
<body><div class="grid">{tiles}</div></body></html>
"""
    with open(out_path, "w") as f:
        f.write(page)

if __name__ == "__main__":
    sizes = [int(a) for a in sys.argv[1:] if a.isdigit()] or list(SIZES)
    os.makedirs(os.path.join(OUT_DIR, "mask"), exist_ok=True)
    for n in sizes:
        with open(os.path.join(OUT_DIR, f"d{n}.svg"), "w") as f:
            f.write(die_svg(n))
        with open(os.path.join(OUT_DIR, "mask", f"d{n}.svg"), "w") as f:
            f.write(die_svg(n, mask=True))
        print(f"d{n}", end=" ", flush=True)
    print()
    preview_page(sizes, os.path.join(OUT_DIR, "preview.html"))
    print(f"Saved {len(sizes)} dice and preview.html to {OUT_DIR}/")
