"""Crea la plantilla stickman.blend (muñeco con esqueleto, cámara 9:16, luz plana).

Uso:  blender -b --factory-startup --python build_stickman.py -- [ruta_salida.blend]
"""
import os
import sys

import bpy
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = os.path.abspath(argv[0]) if argv else os.path.join(HERE, "stickman.blend")

LINE = 0.055  # grosor de las líneas (radio)
BODY_COLOR = (0.012, 0.012, 0.016, 1.0)

# --- escena limpia ---
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "BLENDER_EEVEE"
scene.render.resolution_x = 1080
scene.render.resolution_y = 1920
scene.render.fps = 30
scene.view_settings.view_transform = "Standard"
try:
    scene.eevee.taa_render_samples = 8
except Exception:
    pass

# Fondo (color plano, se cambia al renderizar)
world = bpy.data.worlds.new("VFS_World")
scene.world = world
world.use_nodes = True
bg = world.node_tree.nodes.get("Background")
bg.inputs[0].default_value = (0.957, 0.937, 0.902, 1.0)
bg.inputs[1].default_value = 1.0

# Material plano (emisión: sin sombras, estilo dibujo)
mat = bpy.data.materials.new("VFS_Stick")
mat.use_nodes = True
nt = mat.node_tree
for n in list(nt.nodes):
    nt.nodes.remove(n)
emit = nt.nodes.new("ShaderNodeEmission")
emit.inputs[0].default_value = BODY_COLOR
emit.inputs[1].default_value = 1.0
outn = nt.nodes.new("ShaderNodeOutputMaterial")
nt.links.new(emit.outputs[0], outn.inputs[0])

# --- esqueleto (plano X-Z, la cámara mira hacia +Y) ---
arm_data = bpy.data.armatures.new("VFS_StickRig")
arm = bpy.data.objects.new("VFS_Stickman", arm_data)
scene.collection.objects.link(arm)
bpy.context.view_layer.objects.active = arm
bpy.ops.object.mode_set(mode="EDIT")

def bone(name, head, tail, parent=None):
    b = arm_data.edit_bones.new(name)
    b.head = Vector(head)
    b.tail = Vector(tail)
    b.roll = 0.0
    if parent:
        b.parent = arm_data.edit_bones[parent]
        b.use_connect = (Vector(head) - arm_data.edit_bones[parent].tail).length < 1e-4
    return b

bone("root", (0, 0, 1.0), (0, 0, 1.08))
bone("spine", (0, 0, 1.0), (0, 0, 1.68), "root")
bone("head", (0, 0, 1.68), (0, 0, 1.86), "spine")
bone("upper_arm.L", (0, 0, 1.6), (0.26, 0, 1.3), "spine")
bone("forearm.L", (0.26, 0, 1.3), (0.4, 0, 0.98), "upper_arm.L")
bone("upper_arm.R", (0, 0, 1.6), (-0.26, 0, 1.3), "spine")
bone("forearm.R", (-0.26, 0, 1.3), (-0.4, 0, 0.98), "upper_arm.R")
bone("thigh.L", (0, 0, 1.0), (0.14, 0, 0.52), "root")
bone("shin.L", (0.14, 0, 0.52), (0.19, 0, 0.04), "thigh.L")
bone("thigh.R", (0, 0, 1.0), (-0.14, 0, 0.52), "root")
bone("shin.R", (-0.14, 0, 0.52), (-0.19, 0, 0.04), "thigh.R")
bpy.ops.object.mode_set(mode="POSE")
for pb in arm.pose.bones:
    pb.rotation_mode = "QUATERNION"
bpy.ops.object.mode_set(mode="OBJECT")
bpy.context.view_layer.update()

def attach(obj, bone_name):
    """Emparenta obj al hueso conservando su posición."""
    pb = arm.pose.bones[bone_name]
    world = obj.matrix_world.copy()
    obj.parent = arm
    obj.parent_type = "BONE"
    obj.parent_bone = bone_name
    obj.matrix_parent_inverse = (arm.matrix_world @ pb.matrix @ Matrix.Translation((0, pb.length, 0))).inverted()
    obj.matrix_world = world

def limb(bone_name):
    b = arm_data.bones[bone_name]
    head, tail = b.head_local, b.tail_local
    vec = tail - head
    bpy.ops.mesh.primitive_cylinder_add(vertices=16, radius=LINE, depth=vec.length, location=(head + tail) / 2)
    cyl = bpy.context.active_object
    cyl.rotation_mode = "QUATERNION"
    cyl.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(vec.normalized())
    cyl.name = "line_" + bone_name
    cyl.data.materials.append(mat)
    bpy.ops.object.shade_smooth()
    bpy.context.view_layer.update()
    attach(cyl, bone_name)
    # articulación redonda al final del hueso
    bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=8, radius=LINE, location=tail)
    j = bpy.context.active_object
    j.name = "joint_" + bone_name
    j.data.materials.append(mat)
    bpy.ops.object.shade_smooth()
    bpy.context.view_layer.update()
    attach(j, bone_name)

# "head" dibuja el cuello: sin él la cabeza queda separada del cuerpo
for name in ["spine", "head", "upper_arm.L", "forearm.L", "upper_arm.R", "forearm.R", "thigh.L", "shin.L", "thigh.R", "shin.R"]:
    limb(name)

# Cabeza: aro (estilo stickman clásico) + relleno claro
bpy.ops.mesh.primitive_torus_add(major_radius=0.2, minor_radius=LINE, major_segments=48, minor_segments=12, location=(0, 0, 2.06), rotation=(1.5708, 0, 0))
ring = bpy.context.active_object
ring.name = "head_ring"
ring.data.materials.append(mat)
bpy.ops.object.shade_smooth()
fill_mat = bpy.data.materials.new("VFS_HeadFill")
fill_mat.use_nodes = True
fnt = fill_mat.node_tree
for n in list(fnt.nodes):
    fnt.nodes.remove(n)
femit = fnt.nodes.new("ShaderNodeEmission")
femit.inputs[0].default_value = (1, 1, 1, 1)
fout = fnt.nodes.new("ShaderNodeOutputMaterial")
fnt.links.new(femit.outputs[0], fout.inputs[0])
bpy.ops.mesh.primitive_cylinder_add(vertices=48, radius=0.2, depth=0.02, location=(0, 0.03, 2.06), rotation=(1.5708, 0, 0))
fill = bpy.context.active_object
fill.name = "head_fill"
fill.data.materials.append(fill_mat)
# Ojos
for x in (-0.07, 0.07):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=12, ring_count=6, radius=0.028, location=(x, -0.03, 2.09))
    e = bpy.context.active_object
    e.name = "eye"
    e.data.materials.append(mat)
bpy.context.view_layer.update()
for o in [ring, fill] + [o for o in scene.objects if o.name.startswith("eye")]:
    attach(o, "head")

# --- cámara ortográfica 9:16 ---
cam_data = bpy.data.cameras.new("VFS_Cam")
cam_data.type = "ORTHO"
cam_data.ortho_scale = 4.2
cam = bpy.data.objects.new("VFS_Cam", cam_data)
cam.location = (0, -10, 1.3)
cam.rotation_euler = (1.5708, 0, 0)
scene.collection.objects.link(cam)
scene.camera = cam

bpy.ops.wm.save_as_mainfile(filepath=OUT)
print("STICKMAN_BUILT", OUT)
