import math
import os
import bpy
import bmesh

os.makedirs("assets/models", exist_ok=True)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_pbr_mat(name, base_color, metallic=0.85, roughness=0.22, emission=None, emission_strength=0.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*base_color, 1.0)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    if emission is not None and emission_strength > 0:
        bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


def add_uv_and_vcol(obj, color=(0.75, 0.85, 0.95, 1.0)):
    mesh = obj.data
    bm = bmesh.new()
    bm.from_mesh(mesh)
    uv_layer = bm.loops.layers.uv.verify()
    col_layer = bm.loops.layers.color.verify()
    # Simple spherical/box UV projection + subtle vertical AO gradient in vertex colors
    z_vals = [v.co.z for v in bm.verts]
    z_min = min(z_vals) if z_vals else -1.0
    z_max = max(z_vals) if z_vals else 1.0
    z_span = max(z_max - z_min, 1e-4)
    for face in bm.faces:
        n = face.normal
        for loop in face.loops:
            co = loop.vert.co
            if abs(n.z) > 0.7:
                u, v = co.x * 0.5 + 0.5, co.y * 0.5 + 0.5
            elif abs(n.x) > 0.7:
                u, v = co.y * 0.5 + 0.5, co.z * 0.5 + 0.5
            else:
                u, v = co.x * 0.5 + 0.5, co.z * 0.5 + 0.5
            loop[uv_layer].uv = (u, v)
            ao = 0.65 + 0.35 * ((co.z - z_min) / z_span)
            loop[col_layer] = (color[0] * ao, color[1] * ao, color[2] * ao, 1.0)
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()


def build_neural_core():
    clear_scene()

    mat_obsidian = make_pbr_mat("ObsidianAlloy", (0.04, 0.06, 0.11), metallic=0.92, roughness=0.20)
    mat_slate = make_pbr_mat("TechSlate", (0.08, 0.12, 0.20), metallic=0.78, roughness=0.30)
    mat_cyan = make_pbr_mat("CyanEmissive", (0.0, 0.94, 1.0), metallic=0.1, roughness=0.15, emission=(0.0, 0.94, 1.0), emission_strength=2.2)
    mat_blue = make_pbr_mat("ElectricBlue", (0.0, 0.45, 1.0), metallic=0.2, roughness=0.18, emission=(0.0, 0.48, 1.0), emission_strength=1.8)

    root = bpy.data.objects.new("NeuralCoreRoot", None)
    bpy.context.collection.objects.link(root)

    # Center offset so minY = 0 when exported (Blender Z -> glTF Y)
    CENTER_Z = 2.0

    # 1. Inner Faceted Neural Core Crystal (Icosahedron with beveled edges + inner glowing core)
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2, radius=0.82, location=(0, 0, CENTER_Z))
    core_shell = bpy.context.active_object
    core_shell.name = "CoreShell"
    bm = bmesh.new()
    bm.from_mesh(core_shell.data)
    # Inset faces to create futuristic armored neural facets
    bmesh.ops.inset_individual(bm, faces=bm.faces[:], thickness=0.06, depth=-0.04)
    bm.to_mesh(core_shell.data)
    bm.free()
    core_shell.data.materials.append(mat_obsidian)
    add_uv_and_vcol(core_shell, (0.6, 0.75, 0.9, 1.0))
    core_shell.parent = root

    # Inner glowing core sphere visible through insets/structure
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2, radius=0.66, location=(0, 0, CENTER_Z))
    inner_glow = bpy.context.active_object
    inner_glow.name = "CoreGlow"
    inner_glow.data.materials.append(mat_cyan)
    add_uv_and_vcol(inner_glow, (0.0, 0.95, 1.0, 1.0))
    inner_glow.parent = root

    # 2. Three Gyroscopic Rings with Tech Fins (each in its own pivot at CENTER_Z)
    ring_configs = [
        ("GyroRingOuter", 1.65, 0.055, (0.35, 0.15, 0.0), mat_slate, mat_cyan, 8),
        ("GyroRingMid", 1.32, 0.048, (-0.55, 0.45, 0.2), mat_obsidian, mat_blue, 6),
        ("GyroRingInner", 1.04, 0.036, (0.85, -0.35, 0.5), mat_slate, mat_cyan, 4),
    ]

    for rname, rad, tube, rot, body_mat, accent_mat, fin_count in ring_configs:
        pivot = bpy.data.objects.new(rname, None)
        pivot.location = (0, 0, CENTER_Z)
        pivot.rotation_euler = rot
        bpy.context.collection.objects.link(pivot)
        pivot.parent = root

        # Main metallic torus ring
        bpy.ops.mesh.primitive_torus_add(
            major_segments=64,
            minor_segments=16,
            major_radius=rad,
            minor_radius=tube,
            location=(0, 0, 0),
        )
        ring = bpy.context.active_object
        ring.name = f"{rname}_Body"
        ring.data.materials.append(body_mat)
        add_uv_and_vcol(ring, (0.7, 0.85, 1.0, 1.0))
        ring.parent = pivot

        # Thin glowing conduit ring just inside/outside
        bpy.ops.mesh.primitive_torus_add(
            major_segments=64,
            minor_segments=10,
            major_radius=rad - tube * 0.9,
            minor_radius=tube * 0.28,
            location=(0, 0, 0),
        )
        glow_ring = bpy.context.active_object
        glow_ring.name = f"{rname}_Conduit"
        glow_ring.data.materials.append(accent_mat)
        add_uv_and_vcol(glow_ring, (0.2, 0.95, 1.0, 1.0))
        glow_ring.parent = pivot

        # Node fins around the ring
        for i in range(fin_count):
            ang = (2.0 * math.pi * i) / fin_count
            fx = math.cos(ang) * rad
            fy = math.sin(ang) * rad
            bpy.ops.mesh.primitive_cube_add(size=1.0, location=(fx, fy, 0))
            fin = bpy.context.active_object
            fin.name = f"{rname}_Fin_{i}"
            fin.scale = (tube * 2.2, tube * 1.1, tube * 2.6)
            fin.rotation_euler = (0, 0, ang)
            bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
            fin.data.materials.append(accent_mat if i % 2 == 0 else body_mat)
            add_uv_and_vcol(fin, (0.8, 0.92, 1.0, 1.0))
            fin.parent = pivot

    # 3. Grounded Hexagonal Pedestal Base at Z = 0 (grounds minY = 0 cleanly)
    bpy.ops.mesh.primitive_cylinder_add(vertices=6, radius=1.55, depth=0.14, location=(0, 0, 0.07))
    base = bpy.context.active_object
    base.name = "BasePedestal"
    base.data.materials.append(mat_obsidian)
    add_uv_and_vcol(base, (0.5, 0.65, 0.85, 1.0))
    base.parent = root

    bpy.ops.mesh.primitive_torus_add(
        major_segments=6,
        minor_segments=8,
        major_radius=1.56,
        minor_radius=0.028,
        location=(0, 0, 0.14),
    )
    base_rim = bpy.context.active_object
    base_rim.name = "BasePedestalRim"
    base_rim.data.materials.append(mat_cyan)
    add_uv_and_vcol(base_rim, (0.0, 0.95, 1.0, 1.0))
    base_rim.parent = root

    # Export GLB
    out_path = os.path.abspath("assets/models/neural_core.glb")
    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format="GLB",
        export_lights=False,
        export_materials="EXPORT",
        export_image_format="WEBP",
        export_image_quality=85,
    )
    print(f"Exported {out_path}")


if __name__ == "__main__":
    build_neural_core()
