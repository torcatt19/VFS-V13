"""Renderiza un clip del stickman 3D con una animación de la biblioteca.

Uso:
  blender -b plantilla.blend --python render_stickman.py -- --anim talk --duration 3.5 --out C:/ruta/frames
         [--fps 30] [--bg f4efe6 | --transparent] [--scale 1.0]

Escribe una secuencia PNG en --out (frame_0001.png …). El Gateway la convierte a MP4/WebM con su FFmpeg.
Imprime 'STICKMAN_FRAMES <n>' al terminar.
"""
import argparse
import math
import os
import sys

import bpy
from mathutils import Quaternion, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from stickman_anims import ANIMS  # noqa: E402

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
p = argparse.ArgumentParser()
p.add_argument("--anim", default="talk", choices=sorted(ANIMS.keys()))
p.add_argument("--duration", type=float, default=3.0)
p.add_argument("--out", required=True)
p.add_argument("--fps", type=int, default=30)
p.add_argument("--bg", default="f4efe6")
p.add_argument("--theme", type=int, default=-1, help="0-4: fondo con color y formas; -1: fondo liso (--bg)")
p.add_argument("--transparent", action="store_true")
p.add_argument("--scale", type=float, default=1.0)
p.add_argument("--width", type=int, default=1080)
p.add_argument("--height", type=int, default=1920)
p.add_argument("--engine", default="workbench", choices=["workbench", "eevee"])
args = p.parse_args(argv)

THEMES = [  # fondo, círculo, suelo, acento
    ("ffc94a", "ffdf8f", "f2a71b", "ff6b4a"),
    ("5cc8f2", "a6e3fa", "2f9fd0", "ffd23f"),
    ("ff8f73", "ffc0ae", "e8684a", "ffe14d"),
    ("7ddba3", "b9f0cd", "45b577", "ff7a59"),
    ("b79cf5", "d9cbfb", "8c6bdc", "ffd23f"),
]
theme = THEMES[args.theme % len(THEMES)] if args.theme >= 0 and not args.transparent else None
if theme:
    args.bg = theme[0]


def srgb(hexa):
    vals = [int(hexa[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in vals)


scene = bpy.context.scene
arm = bpy.data.objects["VFS_Stickman"]
fn = ANIMS[args.anim]
dur = max(0.5, min(30.0, args.duration))
frames = max(1, int(round(dur * args.fps)))

scene.render.fps = args.fps
scene.render.resolution_x = args.width
scene.render.resolution_y = args.height
scene.frame_start = 1
scene.frame_end = frames
scene.render.film_transparent = bool(args.transparent)
scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_mode = "RGBA" if args.transparent else "RGB"
if not args.transparent:
    h = args.bg.lstrip("#")
    rgb = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    lin = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in rgb]
    scene.world.node_tree.nodes["Background"].inputs[0].default_value = (*lin, 1.0)
arm.scale = (args.scale, args.scale, args.scale)

# Motor: Workbench (plano, muy rápido) por defecto; Eevee si se pide.
if args.engine == "workbench":
    scene.render.engine = "BLENDER_WORKBENCH"
    sh = scene.display.shading
    sh.light = "FLAT"
    sh.color_type = "MATERIAL"
    try:
        scene.display.render_aa = "8"
    except Exception:
        pass
    for m in bpy.data.materials:
        node = m.node_tree.nodes.get("Emission") if m.use_nodes else None
        if node:
            m.diffuse_color = tuple(node.inputs[0].default_value)
    if not args.transparent:
        scene.world.color = scene.world.node_tree.nodes["Background"].inputs[0].default_value[:3]
else:
    scene.render.engine = "BLENDER_EEVEE"

# Eje de giro: Y del mundo (perpendicular a la cámara), expresado en el espacio de cada hueso.
WORLD_AXIS = Vector((0, -1, 0))  # + = antihorario visto desde la cámara
axes = {pb.name: (pb.bone.matrix_local.to_3x3().inverted() @ WORLD_AXIS).normalized() for pb in arm.pose.bones}

# Escenario: círculo que late, suelo y formas que flotan (todo plano, detrás del muñeco)
def flat(name, hexa):
    m = bpy.data.materials.new(name)
    m.diffuse_color = (*srgb(hexa), 1.0)
    return m


def add(obj_op, mat, **kw):
    obj_op(**kw)
    o = bpy.context.active_object
    o.data.materials.append(mat)
    return o


decor = []
if theme:
    face = (math.pi / 2, 0, 0)
    disc = add(bpy.ops.mesh.primitive_cylinder_add, flat("disc", theme[1]), vertices=96, radius=1.0, depth=0.02, location=(0, 3, 1.45), rotation=face)
    add(bpy.ops.mesh.primitive_cube_add, flat("floor", theme[2]), size=1, location=(0, 2.5, -1.48), scale=(12, 0.02, 3.0))
    shadow = add(bpy.ops.mesh.primitive_cylinder_add, flat("shadow", theme[0]), vertices=48, radius=0.5, depth=0.02, location=(0, 2, -0.04), rotation=face)
    shadow.scale = (1, 0.13, 1)
    accent = flat("accent", theme[3])
    for i, (x, z, r, verts) in enumerate([(-0.95, 2.75, 0.1, 48), (0.98, 2.5, 0.13, 3), (-1.0, 1.0, 0.08, 4), (1.0, 1.1, 0.07, 48), (0.62, 3.1, 0.07, 4), (-0.5, 3.2, 0.06, 3)]):
        decor.append((add(bpy.ops.mesh.primitive_cylinder_add, accent, vertices=verts, radius=r, depth=0.02, location=(x, 2, z), rotation=face), x, z, i))
cam = scene.camera
cam_scale = cam.data.ortho_scale

if arm.animation_data:
    arm.animation_data_clear()
base_x = arm.location.x
step = 1
for f in range(1, frames + 1, step):
    t = (f - 1) / args.fps
    pose = fn(t, dur)
    for pb in arm.pose.bones:
        ang = math.radians(pose.get(pb.name, 0.0))
        pb.rotation_quaternion = Quaternion(axes[pb.name], ang)
        pb.keyframe_insert("rotation_quaternion", frame=f)
    root = arm.pose.bones["root"]
    root.location = (0, pose.get("bob", 0.0), 0)  # Y local del hueso raíz = Z del mundo
    root.keyframe_insert("location", frame=f)
    arm.location.x = base_x + pose.get("x", 0.0)
    arm.keyframe_insert("location", frame=f)
    if theme:
        pulse = 1 + 0.035 * math.sin(2 * math.pi * 0.9 * t)
        disc.scale = (pulse, pulse, 1)
        disc.keyframe_insert("scale", frame=f)
        shadow.location.x = arm.location.x
        shadow.keyframe_insert("location", frame=f)
        for o, x, z, i in decor:
            o.location.x = x + 0.05 * math.sin(1.3 * t + i)
            o.location.z = z + 0.1 * math.sin(1.9 * t + 1.7 * i)
            o.rotation_euler = (math.pi / 2, 0.8 * t * (1 if i % 2 else -1), 0)
            o.keyframe_insert("location", frame=f)
            o.keyframe_insert("rotation_euler", frame=f)
        # acercamiento continuo de la cámara: el plano nunca queda quieto
        cam.data.ortho_scale = cam_scale * (0.98 - 0.12 * min(1.0, t / max(dur, 0.01)))
        cam.data.keyframe_insert("ortho_scale", frame=f)

os.makedirs(args.out, exist_ok=True)
scene.render.filepath = os.path.join(os.path.abspath(args.out), "frame_")
bpy.ops.render.render(animation=True)
print("STICKMAN_FRAMES", frames)
