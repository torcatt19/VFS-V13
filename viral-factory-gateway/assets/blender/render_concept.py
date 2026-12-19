"""Prueba de escenas de conceptos abstractos (estilo plano con contorno de tinta).

Uso:  blender -b --factory-startup --python render_concept.py -- --kit growth --duration 3 --out C:/ruta/frames
Kits: growth (barras que suben y flecha), network (nodos que aparecen y se conectan).
"""
import argparse
import math
import os
import random
import sys

import bpy
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
p = argparse.ArgumentParser()
p.add_argument("--kit", default="growth", choices=["growth", "network"])
p.add_argument("--duration", type=float, default=3.0)
p.add_argument("--out", required=True)
p.add_argument("--fps", type=int, default=30)
p.add_argument("--width", type=int, default=1080)
p.add_argument("--height", type=int, default=1920)
p.add_argument("--seed", type=int, default=7)
p.add_argument("--engine", default="workbench", choices=["eevee", "workbench"])
args = p.parse_args(argv)
random.seed(args.seed)

PALETTE = {
    "bg": (1.0, 0.96, 0.88), "ink": (0.06, 0.06, 0.08),
    "a": (1.0, 0.28, 0.2), "b": (0.1, 0.55, 1.0), "c": (1.0, 0.78, 0.05), "d": (0.15, 0.82, 0.45),
}

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "BLENDER_WORKBENCH"
scene.render.resolution_x, scene.render.resolution_y = args.width, args.height
scene.render.fps = args.fps
frames = max(1, int(round(args.duration * args.fps)))
scene.frame_start, scene.frame_end = 1, frames
sh = scene.display.shading
sh.light = "STUDIO"
sh.studio_light = "outdoor.sl" if "outdoor.sl" in [s.name for s in bpy.context.preferences.studio_lights] else sh.studio_light
sh.show_shadows = True
sh.shadow_intensity = 0.3
sh.show_specular_highlight = False
scene.view_settings.exposure = 0.55
sh.show_cavity = True
sh.cavity_type = "BOTH"
sh.curvature_ridge_factor = 1.0
sh.curvature_valley_factor = 1.0
scene.display.light_direction = (0.45, -0.55, 0.7)
scene.display.shadow_shift = 0.1
scene.display.shadow_focus = 0.9
sh.color_type = "OBJECT"
sh.show_object_outline = True
sh.object_outline_color = PALETTE["ink"]
try:
    scene.display.render_aa = "8"
except Exception:
    pass
scene.view_settings.view_transform = "Standard"
world = bpy.data.worlds.new("W")
scene.world = world
world.color = PALETTE["bg"]
if args.engine == "eevee":
    scene.render.engine = "BLENDER_EEVEE"
    scene.view_settings.view_transform = "AgX"
    world.use_nodes = True
    bgn = world.node_tree.nodes.get("Background")
    bgn.inputs[0].default_value = (*PALETTE["bg"], 1.0)
    bgn.inputs[1].default_value = 0.9
    sun_d = bpy.data.lights.new("sun", "SUN")
    sun_d.energy = 3.5
    sun_d.angle = math.radians(12)
    sun = bpy.data.objects.new("sun", sun_d)
    sun.rotation_euler = (math.radians(40), math.radians(18), math.radians(30))
    scene.collection.objects.link(sun)
    try:
        scene.eevee.taa_render_samples = 16
        scene.eevee.use_shadows = True
    except Exception:
        pass

_MATS = {}

def col(o, c):
    o.color = (*c, 1.0)
    if scene.render.engine != "BLENDER_WORKBENCH":
        key_ = tuple(round(x, 3) for x in c)
        m = _MATS.get(key_)
        if m is None:
            m = bpy.data.materials.new("m%d" % len(_MATS))
            m.use_nodes = True
            bsdf = m.node_tree.nodes.get("Principled BSDF")
            bsdf.inputs["Base Color"].default_value = (*c, 1.0)
            bsdf.inputs["Roughness"].default_value = 0.45
            _MATS[key_] = m
        o.data.materials.clear()
        o.data.materials.append(m)

def key(o, prop, frame, value):
    setattr(o, prop, value)
    o.keyframe_insert(prop, frame=frame)

def ease(u):
    u = max(0.0, min(1.0, u))
    return 1 - (1 - u) ** 3

cam_data = bpy.data.cameras.new("C")
cam_data.type = "ORTHO"
cam = bpy.data.objects.new("C", cam_data)
scene.collection.objects.link(cam)
scene.camera = cam

# Suelo
bpy.ops.mesh.primitive_plane_add(size=40, location=(0, 0, 0))
floor = bpy.context.active_object
col(floor, PALETTE["bg"])

if args.kit == "growth":
    cam_data.ortho_scale = 12.5
    cam.location = (6, -9, 6.5)
    cam.rotation_euler = (math.radians(62), 0, math.radians(33))
    heights = [0.8, 1.4, 2.1, 3.0, 4.2]
    colors = [PALETTE["b"], PALETTE["d"], PALETTE["c"], PALETTE["a"], PALETTE["a"]]
    for i, (h, c) in enumerate(zip(heights, colors)):
        bpy.ops.mesh.primitive_cube_add(size=1, location=(i * 1.15 - 2.3, 0, 0))
        bar = bpy.context.active_object
        bar.scale = (0.8, 0.8, 0.001)
        col(bar, c)
        # origen en la base para crecer hacia arriba
        bar.data.transform(__import__("mathutils").Matrix.Translation((0, 0, 0.5)))
        start = 1 + int(i * frames * 0.12)
        end = start + int(frames * 0.35)
        for f in range(start, min(end, frames) + 1, 2):
            u = ease((f - start) / max(1, end - start))
            bar.scale = (0.8, 0.8, max(0.001, h * u))
            bar.keyframe_insert("scale", frame=f)
    # Flecha que sube en diagonal
    bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=0.12, depth=1, location=(0, 0, 0))
    shaft = bpy.context.active_object
    col(shaft, PALETTE["ink"])
    bpy.ops.mesh.primitive_cone_add(vertices=24, radius1=0.35, depth=0.6, location=(0, 0, 0))
    tip = bpy.context.active_object
    col(tip, PALETTE["a"])
    a0, a1 = Vector((-2.6, -1.0, 1.2)), Vector((2.6, -1.0, 5.4))
    d = (a1 - a0)
    rot = Vector((0, 0, 1)).rotation_difference(d.normalized()).to_euler()
    for o in (shaft, tip):
        o.rotation_euler = rot
    s0 = int(frames * 0.45)
    for f in range(1, frames + 1, 2):
        u = ease((f - s0) / max(1, frames - s0 - 5)) if f >= s0 else 0.0
        length = max(0.01, d.length * u)
        mid = a0 + d.normalized() * (length / 2)
        shaft.scale = (1, 1, length)
        shaft.location = mid
        tip.location = a0 + d.normalized() * (length + 0.25)
        tip.scale = (1, 1, 1) if u > 0.02 else (0.001, 0.001, 0.001)
        shaft.keyframe_insert("scale", frame=f); shaft.keyframe_insert("location", frame=f)
        tip.keyframe_insert("location", frame=f); tip.keyframe_insert("scale", frame=f)
else:  # network
    cam_data.ortho_scale = 13.5
    cam.location = (0, -12, 9)
    cam.rotation_euler = (math.radians(52), 0, 0)
    pts = []
    for i in range(12):
        pts.append(Vector((random.uniform(-3.2, 3.2), random.uniform(-2.5, 4.5), random.uniform(0.6, 2.2))))
    nodes = []
    pal = [PALETTE["a"], PALETTE["b"], PALETTE["c"], PALETTE["d"]]
    for i, pt in enumerate(pts):
        bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=12, radius=0.32 if i else 0.55, location=pt)
        n = bpy.context.active_object
        bpy.ops.object.shade_smooth()
        col(n, pal[i % 4] if i else PALETTE["a"])
        start = 1 + int(i * frames * 0.05)
        for f in (1, start, start + 6, start + 10):
            s = 0.001 if f <= start else (1.25 if f == start + 6 else 1.0)
            n.scale = (s, s, s)
            n.keyframe_insert("scale", frame=min(f, frames))
        nodes.append((n, start))
    # Conexiones: cada nodo con el centro y con su vecino más cercano
    edges = set()
    for i in range(1, len(pts)):
        edges.add((0, i))
        j = min((k for k in range(len(pts)) if k != i), key=lambda k: (pts[k] - pts[i]).length)
        edges.add(tuple(sorted((i, j))))
    for (i, j) in edges:
        a, b = pts[i], pts[j]
        d = b - a
        bpy.ops.mesh.primitive_cylinder_add(vertices=12, radius=0.05, depth=1, location=a)
        e = bpy.context.active_object
        col(e, PALETTE["ink"])
        e.rotation_euler = Vector((0, 0, 1)).rotation_difference(d.normalized()).to_euler()
        start = max(nodes[i][1], nodes[j][1]) + 6
        end = start + 12
        for f in range(1, frames + 1, 2):
            u = ease((f - start) / max(1, end - start)) if f >= start else 0.0
            length = max(0.001, d.length * u)
            e.scale = (1, 1, length)
            e.location = a + d.normalized() * (length / 2)
            e.keyframe_insert("scale", frame=f); e.keyframe_insert("location", frame=f)
    # Rotación lenta de cámara alrededor
    pivot = bpy.data.objects.new("pivot", None)
    scene.collection.objects.link(pivot)
    pivot.location = (0, 1, 1.2)
    cam.parent = pivot
    cam.location = (0, -13, 8)
    for f in (1, frames):
        pivot.rotation_euler = (0, 0, math.radians(-12 if f == 1 else 12))
        pivot.keyframe_insert("rotation_euler", frame=f)

# Cámara siempre apuntando al centro de la escena
target = bpy.data.objects.new("target", None)
scene.collection.objects.link(target)
target.location = (0, 0, 2.0) if args.kit == "growth" else (0, 1, 1.4)
tc = cam.constraints.new("TRACK_TO")
tc.target = target
tc.track_axis = "TRACK_NEGATIVE_Z"
tc.up_axis = "UP_Y"

os.makedirs(args.out, exist_ok=True)
scene.render.image_settings.file_format = "PNG"
scene.render.filepath = os.path.join(os.path.abspath(args.out), "frame_")
bpy.ops.render.render(animation=True)
print("CONCEPT_FRAMES", frames)
