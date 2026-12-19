"""Escena 3D del Director (Blender, motor Workbench): ciudad, interior, laboratorio, paisaje, estudio, carretera.

Misma interfaz que antes:
  blender --background --python render_director_scene.py -- --spec scene.json --out frames/ --duration 4 --fps 24 --width 540 --height 960
Mejoras: modelos procedurales con detalle (fachadas con ventanas, tiendas con toldo, coches redondeados con ruedas y faros,
personas con cuerpo completo, árboles por capas, farolas, aceras y calzada), bordes biselados, cámara que SIEMPRE mira
a la escena (restricción Track To), animaciones drive_by y flythrough, y paletas por luz y estilo.
"""
import argparse
import json
import math
import os
import random
import sys

import bpy
from mathutils import Matrix, Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
parser = argparse.ArgumentParser()
parser.add_argument("--spec", required=True)
parser.add_argument("--out", required=True)
parser.add_argument("--duration", type=float, default=4)
parser.add_argument("--fps", type=int, default=24)
parser.add_argument("--width", type=int, default=540)
parser.add_argument("--height", type=int, default=960)
args = parser.parse_args(argv)

with open(args.spec, "r", encoding="utf-8-sig") as f:
    spec = json.load(f)

# El script solo acepta instrucciones estructuradas y tipos de objeto permitidos.
ENVIRONMENTS = {"city", "interior", "lab", "landscape", "studio", "product_stage", "road"}
OBJECT_TYPES = {"building", "vehicle", "product", "table", "machine", "person", "tree", "rock", "light", "sign"}
CAMERAS = {"wide", "push_in", "orbit", "tracking", "aerial", "static"}
LIGHTING = {"daylight", "golden_hour", "night", "neon", "studio", "soft"}
ANIMATIONS = {"none", "turntable", "drive_by", "flythrough", "assembly", "idle"}
STYLES = {"cinematic", "realistic", "stylized", "sci_fi", "advertising"}

environment = spec.get("environment", "studio")
camera_mode = spec.get("camera", "wide")
lighting = spec.get("lighting", "studio")
animation = spec.get("animation", "none")
style = spec.get("style", "cinematic")
objects = spec.get("objects", [])

if environment not in ENVIRONMENTS:
    raise ValueError("Entorno no permitido")
if camera_mode not in CAMERAS or lighting not in LIGHTING:
    raise ValueError("Configuracion de camara o iluminacion no permitida")
if animation not in ANIMATIONS or style not in STYLES:
    raise ValueError("Animacion o estilo no permitido")
if not isinstance(objects, list) or len(objects) > 12:
    raise ValueError("La escena admite entre 0 y 12 objetos")
for item in objects:
    if not isinstance(item, dict) or item.get("type") not in OBJECT_TYPES:
        raise ValueError("Tipo de objeto no permitido")

duration = max(1.0, min(float(args.duration), 8.0))
fps = max(12, min(int(args.fps), 30))
frames = max(2, int(duration * fps))
rng = random.Random(json.dumps(spec, sort_keys=True))

# ---------------------------------------------------------------- escena y render
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "BLENDER_WORKBENCH"
scene.render.resolution_x = args.width
scene.render.resolution_y = args.height
scene.render.resolution_percentage = 100
scene.render.fps = fps
scene.frame_start = 1
scene.frame_end = frames

NIGHT = lighting in ("night", "neon")
sh = scene.display.shading
sh.light = "STUDIO"
sh.color_type = "OBJECT"
sh.show_shadows = True
sh.shadow_intensity = 0.55 if not NIGHT else 0.35
sh.show_cavity = True
sh.cavity_type = "BOTH"
sh.curvature_ridge_factor = 0.8
sh.curvature_valley_factor = 0.9
sh.show_object_outline = True
sh.object_outline_color = (0.05, 0.05, 0.07)
sh.show_specular_highlight = style in ("realistic", "advertising", "sci_fi")
scene.display.render_aa = "8"
sun_dirs = {"golden_hour": (0.75, -0.35, 0.35), "daylight": (0.4, -0.5, 0.75), "night": (-0.3, -0.6, 0.6),
            "neon": (-0.3, -0.6, 0.6), "studio": (0.45, -0.55, 0.7), "soft": (0.3, -0.6, 0.75)}
scene.display.light_direction = sun_dirs[lighting]
scene.display.shadow_shift = 0.08
scene.display.shadow_focus = 0.85
scene.view_settings.view_transform = "Standard"
scene.view_settings.exposure = {"night": 0.7, "neon": 0.8}.get(lighting, 1.5)

SKY = {"daylight": (0.55, 0.75, 0.97), "golden_hour": (1.0, 0.62, 0.35), "night": (0.04, 0.06, 0.16),
       "neon": (0.12, 0.04, 0.22), "studio": (0.85, 0.87, 0.9), "soft": (0.9, 0.9, 0.92)}
world = bpy.data.worlds.new("DirectorWorld")
scene.world = world
world.color = tuple(c ** 1.7 / (2 ** scene.view_settings.exposure) for c in SKY[lighting])
sh.background_type = "WORLD"

# Paletas por estilo (fachadas, ropa, coches)
FACADES = {
    "stylized": [(0.96, 0.78, 0.55), (0.62, 0.82, 0.9), (0.95, 0.6, 0.55), (0.75, 0.88, 0.65), (0.98, 0.9, 0.7), (0.78, 0.7, 0.9)],
    "cinematic": [(0.55, 0.5, 0.48), (0.42, 0.46, 0.52), (0.66, 0.6, 0.52), (0.5, 0.42, 0.38), (0.6, 0.62, 0.64)],
    "realistic": [(0.72, 0.66, 0.58), (0.58, 0.55, 0.52), (0.8, 0.76, 0.7), (0.62, 0.48, 0.4), (0.7, 0.7, 0.72)],
    "advertising": [(0.98, 0.98, 0.98), (0.95, 0.35, 0.3), (0.2, 0.5, 0.95), (0.98, 0.8, 0.2), (0.25, 0.8, 0.55)],
    "sci_fi": [(0.2, 0.24, 0.32), (0.16, 0.2, 0.3), (0.3, 0.34, 0.44), (0.12, 0.16, 0.22)],
}[style]
CLOTHES = [(0.9, 0.3, 0.25), (0.2, 0.45, 0.85), (0.95, 0.75, 0.2), (0.25, 0.65, 0.45), (0.55, 0.3, 0.7), (0.15, 0.15, 0.2), (0.95, 0.95, 0.95)]
SKINS = [(0.95, 0.78, 0.62), (0.82, 0.6, 0.42), (0.6, 0.4, 0.28), (0.45, 0.3, 0.2)]
CARS = [(0.85, 0.15, 0.15), (0.15, 0.35, 0.8), (0.95, 0.95, 0.95), (0.1, 0.1, 0.12), (0.95, 0.75, 0.1), (0.3, 0.6, 0.4)]
WINDOW_DAY = (0.45, 0.62, 0.78)
WINDOW_NIGHT = (1.0, 0.85, 0.45)
NEON = [(1.0, 0.2, 0.7), (0.2, 0.9, 1.0), (0.6, 0.3, 1.0)]

def rgba(c):
    # paletas en sRGB -> lineal parcial: colores vivos en vez de pastel lavado
    return tuple(max(0.0, v) ** 1.7 for v in c[:3]) + (1.0,)

# ---------------------------------------------------------------- primitivas con detalle
def finish(obj, color, bevel=0.0, smooth=False):
    obj.color = rgba(color)
    if bevel > 0:
        m = obj.modifiers.new("bevel", "BEVEL")
        m.width = bevel
        m.segments = 2
        m.limit_method = "ANGLE"
    if smooth:
        bpy.ops.object.shade_smooth()
    return obj

def box(loc, size, color, bevel=0.03, name="box"):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    o = bpy.context.object
    o.name = name
    o.scale = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    return finish(o, color, bevel)

def cyl(loc, r, depth, color, rot=(0, 0, 0), verts=20, name="cyl"):
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=r, depth=depth, location=loc, rotation=rot)
    o = bpy.context.object
    o.name = name
    return finish(o, color, smooth=True)

def ball(loc, r, color, scale=(1, 1, 1), name="ball"):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=20, ring_count=12, radius=r, location=loc)
    o = bpy.context.object
    o.name = name
    o.scale = scale
    return finish(o, color, smooth=True)

def parent_all(root, parts):
    for p in parts:
        p.parent = root
        p.matrix_parent_inverse = Matrix.Translation(-root.location)

def empty(loc, name="group"):
    e = bpy.data.objects.new(name, None)
    e.location = loc
    scene.collection.objects.link(e)
    return e

# ---------------------------------------------------------------- modelos
def building(x, y, w=2.2, d=2.0, h=None, color=None, shop=False, desc=""):
    h = h or rng.uniform(3.5, 8.5)
    color = color or rng.choice(FACADES)
    g = empty((x, y, 0), "building")
    parts = [box((x, y, h / 2), (w, d, h), color, 0.05, "facade")]
    parts.append(box((x, y, h + 0.08), (w + 0.12, d + 0.12, 0.16), tuple(c * 0.8 for c in color), 0.02, "roof"))
    win = WINDOW_NIGHT if NIGHT else WINDOW_DAY
    floors = int((h - (1.6 if shop else 0.6)) / 1.0)
    cols = max(2, int(w / 0.7))
    for f in range(floors):
        z = (1.9 if shop else 0.9) + f * 1.0
        for c in range(cols):
            wx = x - w / 2 + (c + 0.5) * (w / cols)
            lit = (not NIGHT) or rng.random() < 0.7
            parts.append(box((wx, y - d / 2 - 0.01, z), (w / cols * 0.55, 0.04, 0.55), win if lit else (0.1, 0.1, 0.14), 0.0, "window"))
    if shop:
        awn = rng.choice([(0.85, 0.2, 0.2), (0.15, 0.5, 0.4), (0.95, 0.7, 0.15), (0.2, 0.35, 0.75)])
        parts.append(box((x, y - d / 2 - 0.35, 1.55), (w * 0.95, 0.7, 0.08), awn, 0.02, "awning"))
        for s in range(5):
            parts.append(box((x - w * 0.4 + s * w * 0.2, y - d / 2 - 0.7, 1.5), (w * 0.09, 0.04, 0.16), (0.98, 0.98, 0.96), 0.0, "awning_stripe"))
        parts.append(box((x, y - d / 2 - 0.02, 0.7), (w * 0.8, 0.05, 1.2), (0.6, 0.78, 0.88) if not NIGHT else (1.0, 0.8, 0.45), 0.0, "shopwindow"))
        parts.append(box((x, y - d / 2 - 0.06, 1.95), (w * 0.6, 0.06, 0.28), rng.choice(NEON) if NIGHT else (0.98, 0.96, 0.9), 0.02, "shopsign"))
    parent_all(g, parts)
    return g

def car(x, y, color=None, heading=0.0):
    color = color or rng.choice(CARS)
    g = empty((x, y, 0), "vehicle")
    parts = [box((x, y, 0.55), (2.1, 0.95, 0.5), color, 0.12, "body"),
             box((x - 0.1, y, 0.98), (1.15, 0.85, 0.42), color, 0.12, "cabin"),
             box((x - 0.1, y - 0.43, 0.98), (1.0, 0.02, 0.32), (0.2, 0.28, 0.36), 0.0, "glass_side"),
             box((x + 0.47, y, 0.98), (0.02, 0.78, 0.32), (0.2, 0.28, 0.36), 0.0, "glass_front")]
    for wx in (-0.68, 0.68):
        for wy in (-0.47, 0.47):
            parts.append(cyl((x + wx, y + wy, 0.3), 0.27, 0.18, (0.05, 0.05, 0.06), rot=(math.pi / 2, 0, 0), name="wheel"))
            parts.append(cyl((x + wx, y + wy * 1.02, 0.3), 0.13, 0.19, (0.7, 0.7, 0.72), rot=(math.pi / 2, 0, 0), name="rim"))
    for wy in (-0.3, 0.3):
        parts.append(box((x + 1.06, y + wy, 0.62), (0.04, 0.2, 0.12), (1.0, 0.95, 0.7), 0.0, "headlight"))
    parent_all(g, parts)
    g.rotation_euler.z = heading
    return g

def person(x, y, shirt=None, heading=0.0, scale=1.0):
    shirt = shirt or rng.choice(CLOTHES)
    skin = rng.choice(SKINS)
    pants = rng.choice([(0.15, 0.18, 0.3), (0.2, 0.2, 0.22), (0.4, 0.32, 0.25)])
    s = scale
    g = empty((x, y, 0), "person")
    parts = []
    for side in (-0.11, 0.11):
        parts.append(cyl((x + side * s, y, 0.42 * s), 0.08 * s, 0.84 * s, pants, name="leg"))
        parts.append(box((x + side * s, y - 0.05 * s, 0.04 * s), (0.13 * s, 0.24 * s, 0.08 * s), (0.08, 0.08, 0.08), 0.02, "shoe"))
    parts.append(cyl((x, y, 1.12 * s), 0.21 * s, 0.62 * s, shirt, name="torso"))
    parts.append(ball((x, y, 1.45 * s), 0.21 * s, shirt, (1, 0.8, 0.45), "shoulders"))
    for side in (-0.27, 0.27):
        parts.append(cyl((x + side * s, y, 1.12 * s), 0.065 * s, 0.6 * s, shirt, name="arm"))
        parts.append(ball((x + side * s, y, 0.8 * s), 0.07 * s, skin, name="hand"))
    parts.append(cyl((x, y, 1.6 * s), 0.07 * s, 0.12 * s, skin, name="neck"))
    parts.append(ball((x, y, 1.8 * s), 0.17 * s, skin, (1, 1, 1.08), "head"))
    parts.append(ball((x, y + 0.02 * s, 1.88 * s), 0.175 * s, rng.choice([(0.1, 0.07, 0.05), (0.35, 0.22, 0.1), (0.85, 0.7, 0.4)]), (1, 1, 0.7), "hair"))
    parent_all(g, parts)
    g.rotation_euler.z = heading
    return g

def tree(x, y, size=1.0):
    g = empty((x, y, 0), "tree")
    green = rng.choice([(0.2, 0.55, 0.25), (0.25, 0.62, 0.3), (0.16, 0.46, 0.22)])
    parts = [cyl((x, y, 0.75 * size), 0.13 * size, 1.5 * size, (0.38, 0.24, 0.13), name="trunk")]
    for i, (dz, r) in enumerate(((1.7, 0.85), (2.25, 0.68), (2.7, 0.45))):
        parts.append(ball((x + rng.uniform(-0.1, 0.1), y, dz * size), r * size, tuple(min(1, c * (1 + i * 0.12)) for c in green), name="canopy"))
    parent_all(g, parts)
    return g

def lamp(x, y):
    g = empty((x, y, 0), "lamp")
    parts = [cyl((x, y, 1.6), 0.05, 3.2, (0.18, 0.18, 0.2), name="pole"),
             box((x + 0.25, y, 3.2), (0.6, 0.12, 0.08), (0.18, 0.18, 0.2), 0.01, "arm"),
             ball((x + 0.5, y, 3.1), 0.12, (1.0, 0.9, 0.55) if NIGHT else (0.95, 0.95, 0.9), name="bulb")]
    parent_all(g, parts)
    return g

def table_set(x, y, color=None):
    color = color or (0.55, 0.36, 0.22)
    g = empty((x, y, 0), "table")
    parts = [cyl((x, y, 0.75), 0.55, 0.06, color, verts=32, name="top"), cyl((x, y, 0.37), 0.05, 0.74, (0.15, 0.15, 0.16), name="stem"),
             cyl((x, y, 0.02), 0.28, 0.04, (0.15, 0.15, 0.16), name="foot")]
    for a in (0.0, math.pi):
        cx, cy = x + 0.85 * math.cos(a), y + 0.85 * math.sin(a)
        parts.append(box((cx, cy, 0.45), (0.42, 0.42, 0.06), (0.25, 0.25, 0.28), 0.02, "chair"))
        parts.append(box((cx + 0.19 * math.cos(a), cy, 0.75), (0.05, 0.42, 0.6), (0.25, 0.25, 0.28), 0.02, "chair_back"))
    for dx in (-0.18, 0.2):
        parts.append(cyl((x + dx, y, 0.84), 0.06, 0.12, (0.97, 0.97, 0.95), name="cup"))
    parent_all(g, parts)
    return g

def product(x, y, color=None):
    color = color or rng.choice([(0.95, 0.35, 0.3), (0.2, 0.5, 0.95), (0.98, 0.98, 0.98), (0.12, 0.12, 0.14)])
    g = empty((x, y, 0), "product")
    parts = [cyl((x, y, 0.6), 0.75, 0.2, (0.92, 0.92, 0.94), verts=48, name="pedestal"),
             box((x, y, 1.35), (0.7, 0.45, 1.3), color, 0.15, "item"),
             box((x, y - 0.235, 1.45), (0.5, 0.02, 0.35), (0.98, 0.98, 0.98), 0.0, "label")]
    parent_all(g, parts)
    return g

def machine(x, y):
    g = empty((x, y, 0), "machine")
    parts = [box((x, y, 0.9), (1.4, 0.9, 1.8), (0.82, 0.84, 0.88), 0.06, "cabinet"),
             box((x, y - 0.46, 1.25), (0.9, 0.03, 0.55), (0.1, 0.6, 0.85), 0.0, "screen")]
    for i, c in enumerate(((0.95, 0.3, 0.3), (0.95, 0.85, 0.2), (0.3, 0.85, 0.4))):
        parts.append(cyl((x - 0.3 + i * 0.3, y - 0.47, 0.7), 0.07, 0.04, c, rot=(math.pi / 2, 0, 0), name="button"))
    parent_all(g, parts)
    return g

def rock(x, y):
    return ball((x, y, 0.35), 0.7, (0.5, 0.48, 0.46), (1.3, 0.9, 0.6), "rock")

def sign(x, y, color=None):
    color = color or rng.choice(NEON if NIGHT else [(0.95, 0.35, 0.3), (0.2, 0.5, 0.95), (0.98, 0.75, 0.15)])
    g = empty((x, y, 0), "sign")
    parts = [cyl((x - 0.6, y, 1.1), 0.05, 2.2, (0.2, 0.2, 0.22), name="post"), cyl((x + 0.6, y, 1.1), 0.05, 2.2, (0.2, 0.2, 0.22), name="post"),
             box((x, y, 2.0), (1.6, 0.1, 0.8), color, 0.03, "board")]
    parent_all(g, parts)
    return g

# ---------------------------------------------------------------- entornos
focus = Vector((0, 0, 1.2))
GROUND = {"city": (0.42, 0.43, 0.46), "road": (0.36, 0.38, 0.4), "landscape": (0.42, 0.62, 0.32), "lab": (0.85, 0.87, 0.9),
          "interior": (0.62, 0.48, 0.36), "studio": (0.9, 0.9, 0.92), "product_stage": (0.9, 0.9, 0.92)}
box((0, 6, -0.15), (60, 60, 0.3), tuple(c * (0.45 if NIGHT else 1) for c in GROUND[environment]), 0.0, "ground")

def street_layout():
    box((0, -2.2, 0.01), (40, 4.0, 0.04), (0.16, 0.16, 0.18), 0.0, "asphalt")
    for xm in range(-18, 19, 3):
        box((xm, -2.2, 0.04), (1.4, 0.12, 0.02), (0.95, 0.92, 0.8), 0.0, "lane_mark")
    box((0, 0.6, 0.08), (40, 1.6, 0.16), (0.7, 0.7, 0.72), 0.01, "sidewalk")
    box((0, -5.0, 0.08), (40, 1.6, 0.16), (0.7, 0.7, 0.72), 0.01, "sidewalk_far")

if environment in ("city", "road"):
    street_layout()
    # Hilera principal de fachadas detrás de la acera + skyline al fondo
    n_req = sum(1 for o in objects if o["type"] == "building")
    req_x = [(-0.5 * (n_req - 1) + k) * 3.0 for k in range(n_req)]  # huecos para los edificios pedidos
    x = -13.0
    while x < 13.5:
        w = rng.uniform(1.8, 2.6)
        hit = next((q for q in req_x if x < q + 1.4 and x + w > q - 1.4), None)
        if hit is not None:
            x = hit + 1.45
            continue
        building(x + w / 2, 2.5, w, 2.6, rng.uniform(3.5, 7.5), shop=rng.random() < 0.35)
        x += w + 0.15
    for i in range(14):
        bx = -14 + i * 2.2
        building(bx, rng.uniform(8, 11), 2.0, 2.0, rng.uniform(6, 13), color=tuple(c * 0.75 for c in rng.choice(FACADES)))
    for lx in (-6, 0, 6):
        lamp(lx, 0.1)
    for tx in (-3.5, 3.5):
        tree(tx, 0.4, 0.8)
    focus = Vector((0, 0, 1.4))
elif environment == "landscape":
    for i in range(7):
        bpy.ops.mesh.primitive_cone_add(vertices=6, radius1=rng.uniform(4, 7), radius2=0.0, depth=rng.uniform(5, 9), location=(-15 + i * 5, rng.uniform(16, 22), 2.5))
        m = finish(bpy.context.object, (0.42, 0.45, 0.55), 0.0)
        bpy.ops.mesh.primitive_cone_add(vertices=6, radius1=1.6, radius2=0.0, depth=2.0, location=(m.location.x, m.location.y, m.location.z + m.dimensions.z / 2 - 0.9))
        finish(bpy.context.object, (0.96, 0.97, 1.0), 0.0)
    for i in range(5):
        ball((-10 + i * 5, 9, -1.5), 4.5, (0.38, 0.58, 0.3), (1.6, 1.0, 0.6), "hill")
    box((4, 4, 0.02), (7, 4, 0.04), (0.3, 0.55, 0.8), 0.0, "lake")
    for i in range(16):
        tree(rng.uniform(-12, 12), rng.uniform(2, 12), rng.uniform(0.7, 1.3))
    for i in range(5):
        rock(rng.uniform(-6, 6), rng.uniform(-1, 3))
elif environment == "interior":
    box((0, 5, 5), (24, 0.2, 10), (0.94, 0.9, 0.84), 0.0, "back_wall")
    box((-7, 0, 5), (0.2, 12, 10), (0.9, 0.86, 0.8), 0.0, "side_wall")
    box((2, 4.88, 2.6), (4, 0.05, 2.0), SKY[lighting], 0.0, "window_view")
    for sx in (-4.5, -1.8):
        box((sx, 4.7, 1.9), (2.2, 0.4, 0.08), (0.5, 0.34, 0.22), 0.01, "shelf")
        for k in range(5):
            cyl((sx - 0.8 + k * 0.4, 4.7, 2.1), 0.09, 0.3, rng.choice(CLOTHES), name="jar")
    box((-3.5, 3.6, 0.55), (4.5, 0.9, 1.1), (0.4, 0.27, 0.18), 0.04, "counter")
    for lx in (-3, 1, 4):
        cyl((lx, 1.5, 4.3), 0.02, 1.2, (0.15, 0.15, 0.15), name="lamp_cord")
        ball((lx, 1.5, 3.65), 0.22, (1.0, 0.85, 0.5), (1, 1, 0.7), "lamp_shade")
    focus = Vector((0, 1.5, 1.1))
elif environment == "lab":
    box((0, 5, 5), (24, 0.2, 10), (0.86, 0.9, 0.94), 0.0, "lab_wall")
    for i, bx in enumerate((-4, 0, 4)):
        box((bx, 3.5, 0.5), (3.0, 1.0, 1.0), (0.92, 0.93, 0.95), 0.04, "bench")
        box((bx, 3.6, 1.45), (1.4, 0.08, 0.85), (0.08, 0.1, 0.14), 0.02, "monitor")
        box((bx, 3.55, 1.45), (1.25, 0.02, 0.7), (0.1, 0.75, 0.9) if i % 2 == 0 else (0.35, 0.9, 0.5), 0.0, "monitor_screen")
        for k in range(3):
            cyl((bx - 0.9 + k * 0.3, 3.2, 1.12), 0.07, 0.25, rng.choice([(0.3, 0.7, 1.0), (0.4, 1.0, 0.6), (1.0, 0.5, 0.8)]), name="flask")
elif environment in ("studio", "product_stage"):
    bpy.ops.mesh.primitive_cylinder_add(vertices=128, radius=14, depth=24, location=(0, 0, 11.8))
    wall = finish(bpy.context.object, (0.93, 0.93, 0.95) if style != "sci_fi" else (0.12, 0.14, 0.2), 0.0)
    bpy.ops.object.shade_smooth()
    focus = Vector((0, 0, 1.2))

# ---------------------------------------------------------------- objetos pedidos por el Director
want = objects or [{"type": "product", "description": spec.get("subject", "Producto")}]
crowd_words = ("llen", "crowd", "gente", "multitud", "people", "personas", "clientes")
slots = [(-2.4, -0.2), (0.0, -0.4), (2.4, -0.2), (-1.2, 1.2), (1.2, 1.2), (-3.6, 1.0), (3.6, 1.0), (0.0, 1.6)]
created = []
for i, item in enumerate(want):
    kind = item["type"]
    desc = str(item.get("description", "")).lower()
    sx, sy = slots[i % len(slots)]
    if environment in ("city", "road") and kind in ("person",):
        sy = 0.6 + rng.uniform(-0.3, 0.3)
    if environment in ("city", "road") and kind == "vehicle":
        sy = rng.choice((-1.3, -3.1))
    if kind == "building":
        shop = any(k in desc for k in ("caf", "tienda", "shop", "store", "restaur", "bar", "panader", "local"))
        if environment in ("city", "road"):
            sx = req_x[len([o for o in created if o.name.startswith("building")])] / 1.4
        created.append(building(sx * 1.4, 2.6 if environment in ("city", "road") else sy + 2, 2.6, 2.4, rng.uniform(3.5, 6), shop=shop, desc=desc))
    elif kind == "vehicle":
        created.append(car(sx, sy, heading=0.0 if sy < -2 else math.pi))
    elif kind == "person":
        if any(k in desc for k in crowd_words):
            spots = [(-2.6, 0.3), (-1.3, 0.9), (0.1, 0.4), (1.3, 0.95), (2.5, 0.35), (3.4, 0.8), (-3.5, 0.8)]
            depth = 0.0 if environment in ("city", "road") else 1.6
            for px, py in spots:
                created.append(person(px + rng.uniform(-0.2, 0.2), py + (rng.uniform(0, depth) if depth else 0), heading=rng.uniform(-1.2, 1.2)))
        else:
            created.append(person(sx, sy, heading=rng.uniform(-0.6, 0.6)))
    elif kind == "tree":
        created.append(tree(sx, sy + 1.0))
    elif kind == "table":
        created.append(table_set(sx, sy + 0.8))
    elif kind == "product":
        created.append(product(sx if len(want) > 1 else 0.0, sy if len(want) > 1 else 0.0))
    elif kind == "machine":
        created.append(machine(sx, sy + 1.0))
    elif kind == "rock":
        created.append(rock(sx, sy))
    elif kind == "light":
        created.append(lamp(sx, sy + 0.6))
    elif kind == "sign":
        created.append(sign(sx, sy + 0.8))

# ---------------------------------------------------------------- cámara (siempre mirando al foco)
target = empty(tuple(focus), "camera_target")
cam_data = bpy.data.cameras.new("DirectorCamera")
cam_data.lens = 40
cam_data.shift_y = 0.08  # menos suelo vacio en vertical
cam_data.clip_end = 300
cam = bpy.data.objects.new("DirectorCamera", cam_data)
scene.collection.objects.link(cam)
scene.camera = cam
tc = cam.constraints.new("TRACK_TO")
tc.target = target
tc.track_axis = "TRACK_NEGATIVE_Z"
tc.up_axis = "UP_Y"

CLOSE = {"studio": 0.5, "product_stage": 0.5, "interior": 0.8, "lab": 0.8}.get(environment, 0.85)
if len(want) > 2 and environment in ("studio", "product_stage"):
    CLOSE = 0.75

def key_cam(frame, loc):
    loc = (loc[0] * CLOSE, loc[1] * CLOSE, max(1.5, loc[2] * CLOSE * (1.0 if camera_mode == "aerial" else 0.8)))
    cam.location = loc
    cam.keyframe_insert(data_path="location", frame=frame)

base = {"wide": (6.5, -13.5, 4.2), "static": (4.5, -10.5, 3.0), "push_in": (5.5, -13.0, 3.8), "tracking": (7.0, -10.0, 2.6),
        "orbit": (0.0, -11.0, 3.4), "aerial": (0.0, -9.0, 13.0)}[camera_mode]
if camera_mode == "push_in":
    key_cam(1, base); key_cam(frames, (2.8, -7.0, 2.4))
elif camera_mode == "tracking":
    key_cam(1, (6.5, -8.5, 2.4)); key_cam(frames, (-6.5, -8.5, 2.4))
    target.location = (2.0, 0, 1.3); target.keyframe_insert("location", frame=1)
    target.location = (-2.0, 0, 1.3); target.keyframe_insert("location", frame=frames)
elif camera_mode == "orbit":
    for f in range(1, frames + 1, max(1, frames // 12)):
        a = -0.6 + 1.2 * (f - 1) / max(1, frames - 1)
        key_cam(f, (11.0 * math.sin(a), -11.0 * math.cos(a), 3.6))
elif camera_mode == "aerial":
    key_cam(1, base); key_cam(frames, (0.0, -6.5, 10.5))
else:
    key_cam(1, base); key_cam(frames, tuple(v * 0.97 for v in base))  # deriva mínima para que nunca quede congelado
if animation == "flythrough":
    key_cam(1, (0.0, -14.0, 2.2)); key_cam(frames, (0.0, -4.0, 2.0))
    target.location = (0, 8, 1.6)

# ---------------------------------------------------------------- animación de objetos
for idx, obj in enumerate(created):
    if animation == "turntable":
        obj.rotation_euler.z = 0
        obj.keyframe_insert("rotation_euler", frame=1)
        obj.rotation_euler.z = math.tau
        obj.keyframe_insert("rotation_euler", frame=frames)
    elif animation == "assembly":
        final = obj.location.copy()
        obj.location.z -= 3
        obj.keyframe_insert("location", frame=1)
        obj.location = final
        obj.keyframe_insert("location", frame=min(frames, 8 + idx * 4))
    elif animation == "idle" and obj.name.startswith("person"):
        z = obj.location.z
        for f in range(1, frames + 1, 6):
            obj.location.z = z + 0.03 * math.sin(f / 3 + idx)
            obj.keyframe_insert("location", frame=f)
# drive_by: coches de la escena (y uno extra) cruzan por la calzada
if animation == "drive_by" or environment == "road":
    movers = [o for o in created if o.name.startswith("vehicle")]
    if not movers:
        movers = [car(-12, -1.3, heading=0.0)]
    for k, o in enumerate(movers):
        lane_y = -1.3 if k % 2 == 0 else -3.1
        dirn = 1 if lane_y == -1.3 else -1
        o.rotation_euler.z = 0.0 if dirn > 0 else math.pi
        o.location = (-6 * dirn - k * 3 * dirn, lane_y, 0)
        o.keyframe_insert("location", frame=1)
        o.location = (6 * dirn - k * 3 * dirn, lane_y, 0)
        o.keyframe_insert("location", frame=frames)
# peatones caminando suavemente en la ciudad
if environment in ("city", "road") and animation in ("drive_by", "idle", "none", "flythrough"):
    for k, o in enumerate([o for o in created if o.name.startswith("person")]):
        x0 = o.location.x
        dirn = 1 if k % 2 == 0 else -1
        o.rotation_euler.z = -math.pi / 2 if dirn > 0 else math.pi / 2
        o.keyframe_insert("location", frame=1)
        o.location.x = x0 + dirn * 0.6 * duration
        o.keyframe_insert("location", frame=frames)
        o.keyframe_insert("rotation_euler", frame=1)

# interpolación lineal para movimientos continuos (sin frenadas)
for ob in bpy.data.objects:
    ad = ob.animation_data
    if not ad or not ad.action:
        continue
    try:
        for fc in ad.action.fcurves:
            for kp in fc.keyframe_points:
                kp.interpolation = "LINEAR" if ob.type != "CAMERA" else "BEZIER"
    except Exception:
        pass  # acciones por capas (Blender 5): se queda la interpolación por defecto

scene.frame_set(1)
os.makedirs(args.out, exist_ok=True)
scene.render.image_settings.file_format = "PNG"
scene.render.filepath = os.path.join(os.path.abspath(args.out), "frame_")
bpy.ops.render.render(animation=True)
print("DIRECTOR_SCENE_OK", environment, len(objects), frames)
