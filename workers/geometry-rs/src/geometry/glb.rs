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
        let triangles = extract_glb_triangles(&root, bin);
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
        is_binary: Some(true),
        plates: Vec::new(),
        filaments: Vec::new(),
        slicer_name: None,
        embedded_thumbnail_png: None,
        assembly_parts: Vec::new(),
        web_derivative_glb: None,
        cad_eval: None,
    })
}

fn extract_glb_triangles(root: &Value, bin: &[u8]) -> Vec<Triangle> {
    let empty = Vec::new();
    let meshes = root.get("meshes").and_then(|v| v.as_array()).unwrap_or(&empty);
    let accessors = root
        .get("accessors")
        .and_then(|v| v.as_array())
        .unwrap_or(&empty);
    let buffer_views = root
        .get("bufferViews")
        .and_then(|v| v.as_array())
        .unwrap_or(&empty);

    let mut triangles = Vec::new();

    for mesh in meshes {
        let Some(primitives) = mesh.get("primitives").and_then(|v| v.as_array()) else {
            continue;
        };
        for prim in primitives {
            // Only triangle lists (mode omitted or 4)
            let mode = prim.get("mode").and_then(|v| v.as_u64()).unwrap_or(4);
            if mode != 4 {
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
            let Some(positions) = read_vec3_accessor(accessors, buffer_views, bin, pos_idx) else {
                continue;
            };

            if let Some(idx_acc) = prim
                .get("indices")
                .and_then(|v| v.as_u64())
                .map(|v| v as usize)
            {
                if let Some(indices) = read_index_accessor(accessors, buffer_views, bin, idx_acc) {
                    for chunk in indices.chunks_exact(3) {
                        if let (Some(&a), Some(&b), Some(&c)) = (
                            positions.get(chunk[0]),
                            positions.get(chunk[1]),
                            positions.get(chunk[2]),
                        ) {
                            triangles.push(Triangle { a, b, c });
                        }
                    }
                }
            } else {
                for chunk in positions.chunks_exact(3) {
                    triangles.push(Triangle {
                        a: chunk[0],
                        b: chunk[1],
                        c: chunk[2],
                    });
                }
            }
        }
    }

    triangles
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
    let bv_idx = acc.get("bufferView")?.as_u64()? as usize;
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
    let mut out = Vec::with_capacity(count.min(2_000_000));
    for i in 0..count {
        let off = start.checked_add(i.checked_mul(stride)?)?;
        if off + 12 > bin.len() {
            return None;
        }
        let x = f32::from_le_bytes(bin[off..off + 4].try_into().ok()?);
        let y = f32::from_le_bytes(bin[off + 4..off + 8].try_into().ok()?);
        let z = f32::from_le_bytes(bin[off + 8..off + 12].try_into().ok()?);
        out.push(Vec3::new(x, y, z));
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
    let bv_idx = acc.get("bufferView")?.as_u64()? as usize;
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
    let mut out = Vec::with_capacity(count.min(6_000_000));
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
        out.push(val);
    }
    Some(out)
}
