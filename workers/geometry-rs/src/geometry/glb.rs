use anyhow::{bail, Context, Result};
use serde_json::Value;

use crate::geometry::{summarize_triangles, DimensionsMm, ParsedGeometry, Triangle, Vec3};

const CHUNK_JSON: u32 = 0x4E4F_534A; // "JSON"
const CHUNK_BIN: u32 = 0x004E_4942; // "BIN\0"

pub fn parse_glb(bytes: &[u8]) -> Result<ParsedGeometry> {
    if bytes.len() < 20 || &bytes[0..4] != b"glTF" {
        bail!("invalid GLB header");
    }

    let json_len = u32::from_le_bytes(bytes[12..16].try_into()?) as usize;
    let json_type = u32::from_le_bytes(bytes[16..20].try_into()?);
    if json_type != CHUNK_JSON || bytes.len() < 20 + json_len {
        bail!("GLB JSON chunk missing or truncated");
    }

    let root: Value =
        serde_json::from_slice(&bytes[20..20 + json_len]).context("invalid GLB JSON")?;

    let bin_start = 20 + json_len;
    let bin_slice: Option<&[u8]> = if bin_start + 8 <= bytes.len() {
        let bin_len = u32::from_le_bytes(bytes[bin_start..bin_start + 4].try_into()?) as usize;
        let bin_type = u32::from_le_bytes(bytes[bin_start + 4..bin_start + 8].try_into()?);
        if bin_type == CHUNK_BIN && bin_start + 8 + bin_len <= bytes.len() {
            Some(&bytes[bin_start + 8..bin_start + 8 + bin_len])
        } else {
            None
        }
    } else {
        None
    };

    if let Some(bin) = bin_slice {
        let triangles = extract_glb_triangles(&root, bin)?;
        if !triangles.is_empty() {
            return Ok(summarize_triangles(triangles, Some(true)));
        }
    }

    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    let mut vertex_count = 0usize;

    if let Some(accessors) = root.get("accessors").and_then(|v| v.as_array()) {
        for acc in accessors {
            let is_vec3 = acc.get("type").and_then(|v| v.as_str()) == Some("VEC3");
            if !is_vec3 {
                continue;
            }
            if let (Some(a_min), Some(a_max)) = (
                acc.get("min").and_then(|v| v.as_array()),
                acc.get("max").and_then(|v| v.as_array()),
            ) {
                if a_min.len() == 3 && a_max.len() == 3 {
                    for i in 0..3 {
                        if let (Some(lo), Some(hi)) = (a_min[i].as_f64(), a_max[i].as_f64()) {
                            min[i] = min[i].min(lo);
                            max[i] = max[i].max(hi);
                        }
                    }
                    vertex_count += acc.get("count").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                }
            }
        }
    }

    let dimensions_mm = if min[0].is_finite() && max[0].is_finite() {
        let round2 = |v: f64| (v * 100.0).round() / 100.0;
        Some(DimensionsMm {
            x: round2((max[0] - min[0]).max(0.0)),
            y: round2((max[1] - min[1]).max(0.0)),
            z: round2((max[2] - min[2]).max(0.0)),
        })
    } else {
        None
    };

    Ok(ParsedGeometry {
        triangles: Vec::new(),
        dimensions_mm,
        triangle_count: vertex_count / 3,
        vertex_count,
        volume_mm3: None,
        surface_area_mm2: None,
        canonical_mesh_hash: None,
        shape_vector: None,
        is_binary: Some(true),
        plates: Vec::new(),
        filaments: Vec::new(),
        slicer_name: None,
        embedded_thumbnail_png: None,
        assembly_parts: Vec::new(),
        web_derivative_glb: None,
        cad_eval: None,
        layers: Vec::new(),
        cad_metadata: None,
    })
}

const MAX_SCENE_NODE_VISITS: usize = 65_536;
const MAX_GLB_TRIANGLES: usize = 5_000_000;

fn extract_glb_triangles(root: &Value, bin: &[u8]) -> Result<Vec<Triangle>> {
    let empty = Vec::new();
    let meshes = root
        .get("meshes")
        .and_then(|v| v.as_array())
        .unwrap_or(&empty);
    let nodes = root
        .get("nodes")
        .and_then(|v| v.as_array())
        .unwrap_or(&empty);
    let accessors = root
        .get("accessors")
        .and_then(|v| v.as_array())
        .unwrap_or(&empty);
    let buffer_views = root
        .get("bufferViews")
        .and_then(|v| v.as_array())
        .unwrap_or(&empty);

    // Pre-extract local triangles for each mesh index with a strict cumulative budget
    let mut mesh_tris: Vec<Vec<Triangle>> = Vec::with_capacity(meshes.len());
    let mut total_local_tris = 0usize;
    for mesh in meshes {
        let mut tris = Vec::new();
        if let Some(primitives) = mesh.get("primitives").and_then(|v| v.as_array()) {
            for prim in primitives {
                // Support glTF triangle topologies: 4 = TRIANGLES, 5 = TRIANGLE_STRIP, 6 = TRIANGLE_FAN
                let mode = prim.get("mode").and_then(|v| v.as_u64()).unwrap_or(4);
                if !matches!(mode, 4 | 5 | 6) {
                    continue;
                }
                let Some(pos_idx) = prim
                    .get("attributes")
                    .and_then(|a| a.get("POSITION"))
                    .and_then(|v| v.as_u64())
                    .map(|v| v as usize)
                else {
                    continue;
                };

                // Pre-check triangle budget before decoding/allocating vertex or index buffers
                let raw_count = if let Some(idx_acc) = prim
                    .get("indices")
                    .and_then(|v| v.as_u64())
                    .map(|v| v as usize)
                {
                    accessors
                        .get(idx_acc)
                        .and_then(|a| a.get("count"))
                        .and_then(|c| c.as_u64())
                        .unwrap_or(0) as usize
                } else {
                    accessors
                        .get(pos_idx)
                        .and_then(|a| a.get("count"))
                        .and_then(|c| c.as_u64())
                        .unwrap_or(0) as usize
                };
                let expected_tris = if mode == 4 {
                    raw_count / 3
                } else {
                    raw_count.saturating_sub(2)
                };
                total_local_tris = total_local_tris.saturating_add(expected_tris);
                if total_local_tris > MAX_GLB_TRIANGLES {
                    bail!(
                        "GLB local mesh triangle count exceeds safety limit ({MAX_GLB_TRIANGLES})"
                    );
                }

                let Some(positions) = read_vec3_accessor(accessors, buffer_views, bin, pos_idx)
                else {
                    continue;
                };

                let verts_idx: Vec<usize> = if let Some(idx_acc) = prim
                    .get("indices")
                    .and_then(|v| v.as_u64())
                    .map(|v| v as usize)
                {
                    match read_index_accessor(accessors, buffer_views, bin, idx_acc) {
                        Some(indices) => indices,
                        None => continue,
                    }
                } else {
                    (0..positions.len()).collect()
                };

                match mode {
                    4 => {
                        for chunk in verts_idx.chunks_exact(3) {
                            if let (Some(&a), Some(&b), Some(&c)) = (
                                positions.get(chunk[0]),
                                positions.get(chunk[1]),
                                positions.get(chunk[2]),
                            ) {
                                tris.push(Triangle { a, b, c });
                            }
                        }
                    }
                    5 => {
                        for i in 0..verts_idx.len().saturating_sub(2) {
                            let (i0, i1, i2) = if i % 2 == 0 {
                                (verts_idx[i], verts_idx[i + 1], verts_idx[i + 2])
                            } else {
                                (verts_idx[i], verts_idx[i + 2], verts_idx[i + 1])
                            };
                            if let (Some(&a), Some(&b), Some(&c)) =
                                (positions.get(i0), positions.get(i1), positions.get(i2))
                            {
                                tris.push(Triangle { a, b, c });
                            }
                        }
                    }
                    6 => {
                        if let Some(&first_idx) = verts_idx.first() {
                            for i in 1..verts_idx.len().saturating_sub(1) {
                                if let (Some(&a), Some(&b), Some(&c)) = (
                                    positions.get(first_idx),
                                    positions.get(verts_idx[i]),
                                    positions.get(verts_idx[i + 1]),
                                ) {
                                    tris.push(Triangle { a, b, c });
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
        mesh_tris.push(tris);
    }

    // Traverse active scene hierarchy with cycle detection, traversal/output budgets,
    // and accumulated transforms so instanced/transformed nodes are accurately represented.
    let active_scene_idx = root.get("scene").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
    let scene_roots: Vec<usize> = root
        .get("scenes")
        .and_then(|v| v.as_array())
        .and_then(|scenes| scenes.get(active_scene_idx).or_else(|| scenes.first()))
        .and_then(|scene| scene.get("nodes"))
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_u64().map(|n| n as usize))
                .collect()
        })
        .unwrap_or_default();

    let mut out = Vec::new();
    if !scene_roots.is_empty() && !nodes.is_empty() {
        let mut on_stack = vec![false; nodes.len()];
        let mut visits = 0usize;
        for root_idx in scene_roots {
            traverse_glb_node(
                root_idx,
                &mat4_identity(),
                0,
                nodes,
                &mesh_tris,
                &mut on_stack,
                &mut visits,
                &mut out,
            )?;
        }
    } else {
        for tris in mesh_tris {
            if out.len().saturating_add(tris.len()) > MAX_GLB_TRIANGLES {
                bail!("GLB triangle count exceeds safety limit ({MAX_GLB_TRIANGLES})");
            }
            out.extend(tris);
        }
    }

    Ok(out)
}

#[allow(clippy::too_many_arguments)]
fn traverse_glb_node(
    node_idx: usize,
    parent_mat: &[f32; 16],
    depth: usize,
    nodes: &[Value],
    mesh_tris: &[Vec<Triangle>],
    on_stack: &mut [bool],
    visits: &mut usize,
    out: &mut Vec<Triangle>,
) -> Result<()> {
    if depth > 64 {
        bail!("GLB scene hierarchy exceeds maximum nesting depth (64)");
    }
    let Some(node) = nodes.get(node_idx) else {
        return Ok(());
    };
    if on_stack[node_idx] {
        bail!("GLB scene graph contains a cycle at node {node_idx}");
    }
    *visits += 1;
    if *visits > MAX_SCENE_NODE_VISITS {
        bail!("GLB scene traversal exceeds maximum node visit budget ({MAX_SCENE_NODE_VISITS})");
    }

    on_stack[node_idx] = true;
    let local_mat = node_local_matrix(node);
    let world_mat = mat4_mul(parent_mat, &local_mat);

    if let Some(mesh_idx) = node
        .get("mesh")
        .and_then(|v| v.as_u64())
        .map(|v| v as usize)
    {
        if let Some(tris) = mesh_tris.get(mesh_idx) {
            if out.len().saturating_add(tris.len()) > MAX_GLB_TRIANGLES {
                on_stack[node_idx] = false;
                bail!("GLB triangle count exceeds safety limit ({MAX_GLB_TRIANGLES})");
            }
            let flip_winding = mat4_det3(&world_mat) < 0.0;
            for t in tris {
                let a = mat4_transform_point(&world_mat, t.a);
                let b = mat4_transform_point(&world_mat, t.b);
                let c = mat4_transform_point(&world_mat, t.c);
                out.push(if flip_winding {
                    Triangle { a, b: c, c: b }
                } else {
                    Triangle { a, b, c }
                });
            }
        }
    }

    if let Some(children) = node.get("children").and_then(|v| v.as_array()) {
        for child in children {
            if let Some(c_idx) = child.as_u64().map(|v| v as usize) {
                if let Err(err) = traverse_glb_node(
                    c_idx,
                    &world_mat,
                    depth + 1,
                    nodes,
                    mesh_tris,
                    on_stack,
                    visits,
                    out,
                ) {
                    on_stack[node_idx] = false;
                    return Err(err);
                }
            }
        }
    }

    on_stack[node_idx] = false;
    Ok(())
}

fn mat4_identity() -> [f32; 16] {
    [
        1.0, 0.0, 0.0, 0.0, // col 0
        0.0, 1.0, 0.0, 0.0, // col 1
        0.0, 0.0, 1.0, 0.0, // col 2
        0.0, 0.0, 0.0, 1.0, // col 3
    ]
}

/// Column-major 4x4 matrix multiplication (glTF convention).
fn mat4_mul(a: &[f32; 16], b: &[f32; 16]) -> [f32; 16] {
    let mut out = [0.0f32; 16];
    for col in 0..4 {
        for row in 0..4 {
            out[col * 4 + row] = a[row] * b[col * 4]
                + a[4 + row] * b[col * 4 + 1]
                + a[8 + row] * b[col * 4 + 2]
                + a[12 + row] * b[col * 4 + 3];
        }
    }
    out
}

fn mat4_det3(m: &[f32; 16]) -> f32 {
    m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2])
        + m[8] * (m[1] * m[6] - m[5] * m[2])
}

fn mat4_transform_point(m: &[f32; 16], v: Vec3) -> Vec3 {
    Vec3::new(
        m[0] * v.x + m[4] * v.y + m[8] * v.z + m[12],
        m[1] * v.x + m[5] * v.y + m[9] * v.z + m[13],
        m[2] * v.x + m[6] * v.y + m[10] * v.z + m[14],
    )
}

fn node_local_matrix(node: &Value) -> [f32; 16] {
    if let Some(arr) = node.get("matrix").and_then(|v| v.as_array()) {
        if arr.len() == 16 {
            let mut m = [0.0f32; 16];
            for (i, val) in arr.iter().enumerate() {
                m[i] = val.as_f64().unwrap_or(0.0) as f32;
            }
            return m;
        }
    }
    let t = node
        .get("translation")
        .and_then(|v| v.as_array())
        .filter(|a| a.len() == 3)
        .map(|a| {
            [
                a[0].as_f64().unwrap_or(0.0) as f32,
                a[1].as_f64().unwrap_or(0.0) as f32,
                a[2].as_f64().unwrap_or(0.0) as f32,
            ]
        })
        .unwrap_or([0.0, 0.0, 0.0]);
    let r = node
        .get("rotation")
        .and_then(|v| v.as_array())
        .filter(|a| a.len() == 4)
        .map(|a| {
            [
                a[0].as_f64().unwrap_or(0.0) as f32,
                a[1].as_f64().unwrap_or(0.0) as f32,
                a[2].as_f64().unwrap_or(0.0) as f32,
                a[3].as_f64().unwrap_or(1.0) as f32,
            ]
        })
        .unwrap_or([0.0, 0.0, 0.0, 1.0]);
    let s = node
        .get("scale")
        .and_then(|v| v.as_array())
        .filter(|a| a.len() == 3)
        .map(|a| {
            [
                a[0].as_f64().unwrap_or(1.0) as f32,
                a[1].as_f64().unwrap_or(1.0) as f32,
                a[2].as_f64().unwrap_or(1.0) as f32,
            ]
        })
        .unwrap_or([1.0, 1.0, 1.0]);

    let (x, y, z, w) = (r[0], r[1], r[2], r[3]);
    let (x2, y2, z2) = (x + x, y + y, z + z);
    let (xx, xy, xz) = (x * x2, x * y2, x * z2);
    let (yy, yz, zz) = (y * y2, y * z2, z * z2);
    let (wx, wy, wz) = (w * x2, w * y2, w * z2);

    [
        (1.0 - (yy + zz)) * s[0],
        (xy + wz) * s[0],
        (xz - wy) * s[0],
        0.0,
        (xy - wz) * s[1],
        (1.0 - (xx + zz)) * s[1],
        (yz + wx) * s[1],
        0.0,
        (xz + wy) * s[2],
        (yz - wx) * s[2],
        (1.0 - (xx + yy)) * s[2],
        0.0,
        t[0],
        t[1],
        t[2],
        1.0,
    ]
}

fn read_vec3_accessor(
    accessors: &[Value],
    buffer_views: &[Value],
    bin: &[u8],
    acc_idx: usize,
) -> Option<Vec<Vec3>> {
    let acc = accessors.get(acc_idx)?;
    if acc.get("componentType")?.as_u64()? != 5126 || acc.get("type")?.as_str()? != "VEC3" {
        return None;
    }
    let count = acc.get("count")?.as_u64()? as usize;
    if count > MAX_GLB_TRIANGLES * 3 {
        return None;
    }

    let mut out = if let Some(bv_idx) = acc
        .get("bufferView")
        .and_then(|v| v.as_u64())
        .map(|v| v as usize)
    {
        let bv = buffer_views.get(bv_idx)?;
        let bv_offset = bv.get("byteOffset").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
        let acc_offset = acc.get("byteOffset").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
        let stride = bv
            .get("byteStride")
            .and_then(|v| v.as_u64())
            .map(|v| v as usize)
            .unwrap_or(12);
        if stride < 12 {
            return None;
        }
        let start = bv_offset.checked_add(acc_offset)?;
        let mut buf = Vec::with_capacity(count.min(2_000_000));
        for i in 0..count {
            let off = start.checked_add(i.checked_mul(stride)?)?;
            if off + 12 > bin.len() {
                return None;
            }
            let x = f32::from_le_bytes(bin[off..off + 4].try_into().ok()?);
            let y = f32::from_le_bytes(bin[off + 4..off + 8].try_into().ok()?);
            let z = f32::from_le_bytes(bin[off + 8..off + 12].try_into().ok()?);
            buf.push(Vec3::new(x, y, z));
        }
        buf
    } else {
        vec![Vec3::new(0.0, 0.0, 0.0); count]
    };

    // Apply glTF 2.0 sparse accessor overrides when present
    if let Some(sparse) = acc.get("sparse") {
        let sparse_count = sparse.get("count")?.as_u64()? as usize;
        let idx_obj = sparse.get("indices")?;
        let val_obj = sparse.get("values")?;

        let idx_bv = buffer_views.get(idx_obj.get("bufferView")?.as_u64()? as usize)?;
        let idx_comp = idx_obj.get("componentType")?.as_u64()?;
        let idx_elem_size = match idx_comp {
            5121 => 1usize,
            5123 => 2usize,
            5125 => 4usize,
            _ => return None,
        };
        let idx_start = (idx_bv
            .get("byteOffset")
            .and_then(|v| v.as_u64())
            .unwrap_or(0) as usize)
            .checked_add(
                idx_obj
                    .get("byteOffset")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0) as usize,
            )?;

        let val_bv = buffer_views.get(val_obj.get("bufferView")?.as_u64()? as usize)?;
        let val_start = (val_bv
            .get("byteOffset")
            .and_then(|v| v.as_u64())
            .unwrap_or(0) as usize)
            .checked_add(
                val_obj
                    .get("byteOffset")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0) as usize,
            )?;

        for i in 0..sparse_count {
            let ioff = idx_start.checked_add(i.checked_mul(idx_elem_size)?)?;
            let voff = val_start.checked_add(i.checked_mul(12)?)?;
            if ioff + idx_elem_size > bin.len() || voff + 12 > bin.len() {
                return None;
            }
            let target_idx = match idx_comp {
                5121 => bin[ioff] as usize,
                5123 => u16::from_le_bytes(bin[ioff..ioff + 2].try_into().ok()?) as usize,
                5125 => u32::from_le_bytes(bin[ioff..ioff + 4].try_into().ok()?) as usize,
                _ => return None,
            };
            let x = f32::from_le_bytes(bin[voff..voff + 4].try_into().ok()?);
            let y = f32::from_le_bytes(bin[voff + 4..voff + 8].try_into().ok()?);
            let z = f32::from_le_bytes(bin[voff + 8..voff + 12].try_into().ok()?);
            if let Some(slot) = out.get_mut(target_idx) {
                *slot = Vec3::new(x, y, z);
            }
        }
    }

    Some(out)
}

fn read_index_accessor(
    accessors: &[Value],
    buffer_views: &[Value],
    bin: &[u8],
    acc_idx: usize,
) -> Option<Vec<usize>> {
    let acc = accessors.get(acc_idx)?;
    let comp = acc.get("componentType")?.as_u64()?;
    let elem_size = match comp {
        5121 => 1usize, // UNSIGNED_BYTE
        5123 => 2usize, // UNSIGNED_SHORT
        5125 => 4usize, // UNSIGNED_INT
        _ => return None,
    };
    let count = acc.get("count")?.as_u64()? as usize;
    if count > MAX_GLB_TRIANGLES * 3 {
        return None;
    }

    let mut out = if let Some(bv_idx) = acc
        .get("bufferView")
        .and_then(|v| v.as_u64())
        .map(|v| v as usize)
    {
        let bv = buffer_views.get(bv_idx)?;
        let bv_offset = bv.get("byteOffset").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
        let acc_offset = acc.get("byteOffset").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
        let stride = bv
            .get("byteStride")
            .and_then(|v| v.as_u64())
            .map(|v| v as usize)
            .unwrap_or(elem_size);
        if stride < elem_size {
            return None;
        }
        let start = bv_offset.checked_add(acc_offset)?;
        let mut buf = Vec::with_capacity(count.min(6_000_000));
        for i in 0..count {
            let off = start.checked_add(i.checked_mul(stride)?)?;
            if off + elem_size > bin.len() {
                return None;
            }
            let val = match comp {
                5121 => bin[off] as usize,
                5123 => u16::from_le_bytes(bin[off..off + 2].try_into().ok()?) as usize,
                5125 => u32::from_le_bytes(bin[off..off + 4].try_into().ok()?) as usize,
                _ => return None,
            };
            buf.push(val);
        }
        buf
    } else {
        vec![0usize; count]
    };

    if let Some(sparse) = acc.get("sparse") {
        let sparse_count = sparse.get("count")?.as_u64()? as usize;
        let idx_obj = sparse.get("indices")?;
        let val_obj = sparse.get("values")?;

        let idx_bv = buffer_views.get(idx_obj.get("bufferView")?.as_u64()? as usize)?;
        let idx_comp = idx_obj.get("componentType")?.as_u64()?;
        let idx_elem_size = match idx_comp {
            5121 => 1usize,
            5123 => 2usize,
            5125 => 4usize,
            _ => return None,
        };
        let idx_start = (idx_bv
            .get("byteOffset")
            .and_then(|v| v.as_u64())
            .unwrap_or(0) as usize)
            .checked_add(
                idx_obj
                    .get("byteOffset")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0) as usize,
            )?;

        let val_bv = buffer_views.get(val_obj.get("bufferView")?.as_u64()? as usize)?;
        let val_start = (val_bv
            .get("byteOffset")
            .and_then(|v| v.as_u64())
            .unwrap_or(0) as usize)
            .checked_add(
                val_obj
                    .get("byteOffset")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0) as usize,
            )?;

        for i in 0..sparse_count {
            let ioff = idx_start.checked_add(i.checked_mul(idx_elem_size)?)?;
            let voff = val_start.checked_add(i.checked_mul(elem_size)?)?;
            if ioff + idx_elem_size > bin.len() || voff + elem_size > bin.len() {
                return None;
            }
            let target_idx = match idx_comp {
                5121 => bin[ioff] as usize,
                5123 => u16::from_le_bytes(bin[ioff..ioff + 2].try_into().ok()?) as usize,
                5125 => u32::from_le_bytes(bin[ioff..ioff + 4].try_into().ok()?) as usize,
                _ => return None,
            };
            let val = match comp {
                5121 => bin[voff] as usize,
                5123 => u16::from_le_bytes(bin[voff..voff + 2].try_into().ok()?) as usize,
                5125 => u32::from_le_bytes(bin[voff..voff + 4].try_into().ok()?) as usize,
                _ => return None,
            };
            if let Some(slot) = out.get_mut(target_idx) {
                *slot = val;
            }
        }
    }

    Some(out)
}
