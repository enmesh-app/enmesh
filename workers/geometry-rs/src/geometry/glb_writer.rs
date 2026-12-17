use anyhow::{bail, Result};
use serde_json::{json, Value};

use crate::geometry::Triangle;

const GLB_MAGIC: u32 = 0x4654_6C67; // "glTF"
const GLB_VERSION: u32 = 2;
const CHUNK_JSON: u32 = 0x4E4F_534A; // "JSON"
const CHUNK_BIN: u32 = 0x004E_4942; // "BIN\0"

pub struct GlbPart<'a> {
    pub name: &'a str,
    pub triangles: &'a [Triangle],
    pub color_rgba: [f32; 4],
}

/// Encodes one or more named assembly parts into a self-contained binary glTF 2.0 (.glb)
/// suitable for Three.js GLTFLoader with per-part node names and PBR base colors.
pub fn write_glb(parts: &[GlbPart<'_>]) -> Result<Vec<u8>> {
    if parts.is_empty() || parts.iter().all(|p| p.triangles.is_empty()) {
        bail!("cannot write GLB from empty geometry");
    }

    let mut bin: Vec<u8> = Vec::new();
    let mut buffer_views: Vec<Value> = Vec::new();
    let mut accessors: Vec<Value> = Vec::new();
    let mut materials: Vec<Value> = Vec::new();
    let mut meshes: Vec<Value> = Vec::new();
    let mut nodes: Vec<Value> = Vec::new();
    let mut scene_nodes: Vec<usize> = Vec::new();

    for (part_idx, part) in parts.iter().enumerate() {
        if part.triangles.is_empty() {
            continue;
        }

        // Pad binary buffer to 4-byte boundary before each bufferView
        while !bin.len().is_multiple_of(4) {
            bin.push(0);
        }
        let pos_offset = bin.len();
        let mut min_xyz = [f32::INFINITY; 3];
        let mut max_xyz = [f32::NEG_INFINITY; 3];
        let vertex_count = part.triangles.len() * 3;

        for t in part.triangles {
            for v in [t.a, t.b, t.c] {
                min_xyz[0] = min_xyz[0].min(v.x);
                min_xyz[1] = min_xyz[1].min(v.y);
                min_xyz[2] = min_xyz[2].min(v.z);
                max_xyz[0] = max_xyz[0].max(v.x);
                max_xyz[1] = max_xyz[1].max(v.y);
                max_xyz[2] = max_xyz[2].max(v.z);

                bin.extend_from_slice(&v.x.to_le_bytes());
                bin.extend_from_slice(&v.y.to_le_bytes());
                bin.extend_from_slice(&v.z.to_le_bytes());
            }
        }
        let pos_len = bin.len() - pos_offset;

        let norm_offset = bin.len();
        for t in part.triangles {
            let n = t.b.sub(t.a).cross(t.c.sub(t.a)).normalize();
            for _ in 0..3 {
                bin.extend_from_slice(&n.x.to_le_bytes());
                bin.extend_from_slice(&n.y.to_le_bytes());
                bin.extend_from_slice(&n.z.to_le_bytes());
            }
        }
        let norm_len = bin.len() - norm_offset;

        let pos_bv_idx = buffer_views.len();
        buffer_views.push(json!({
            "buffer": 0,
            "byteOffset": pos_offset,
            "byteLength": pos_len,
            "target": 34962
        }));
        let norm_bv_idx = buffer_views.len();
        buffer_views.push(json!({
            "buffer": 0,
            "byteOffset": norm_offset,
            "byteLength": norm_len,
            "target": 34962
        }));

        let pos_acc_idx = accessors.len();
        accessors.push(json!({
            "bufferView": pos_bv_idx,
            "componentType": 5126,
            "count": vertex_count,
            "type": "VEC3",
            "min": min_xyz,
            "max": max_xyz
        }));
        let norm_acc_idx = accessors.len();
        accessors.push(json!({
            "bufferView": norm_bv_idx,
            "componentType": 5126,
            "count": vertex_count,
            "type": "VEC3"
        }));

        let mat_idx = materials.len();
        materials.push(json!({
            "name": format!("{}_mat", part.name),
            "pbrMetallicRoughness": {
                "baseColorFactor": part.color_rgba,
                "metallicFactor": 0.12,
                "roughnessFactor": 0.55
            }
        }));

        let mesh_idx = meshes.len();
        meshes.push(json!({
            "name": part.name,
            "primitives": [{
                "attributes": {
                    "POSITION": pos_acc_idx,
                    "NORMAL": norm_acc_idx
                },
                "material": mat_idx
            }]
        }));

        let node_idx = nodes.len();
        let node_name = if part.name.trim().is_empty() {
            format!("Part {}", part_idx + 1)
        } else {
            part.name.trim().to_string()
        };
        nodes.push(json!({
            "name": node_name,
            "mesh": mesh_idx
        }));
        scene_nodes.push(node_idx);
    }

    while !bin.len().is_multiple_of(4) {
        bin.push(0);
    }

    let gltf = json!({
        "asset": {
            "version": "2.0",
            "generator": "enmesh-geometry-worker"
        },
        "scene": 0,
        "scenes": [{
            "name": "Assembly",
            "nodes": scene_nodes
        }],
        "nodes": nodes,
        "meshes": meshes,
        "materials": materials,
        "accessors": accessors,
        "bufferViews": buffer_views,
        "buffers": [{
            "byteLength": bin.len()
        }]
    });

    let mut json_bytes = serde_json::to_vec(&gltf)?;
    while !json_bytes.len().is_multiple_of(4) {
        json_bytes.push(b' ');
    }

    let total_len = 12 + 8 + json_bytes.len() + 8 + bin.len();
    let mut out = Vec::with_capacity(total_len);
    out.extend_from_slice(&GLB_MAGIC.to_le_bytes());
    out.extend_from_slice(&GLB_VERSION.to_le_bytes());
    out.extend_from_slice(&(total_len as u32).to_le_bytes());

    out.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(&CHUNK_JSON.to_le_bytes());
    out.extend_from_slice(&json_bytes);

    out.extend_from_slice(&(bin.len() as u32).to_le_bytes());
    out.extend_from_slice(&CHUNK_BIN.to_le_bytes());
    out.extend_from_slice(&bin);

    Ok(out)
}

pub fn rgba_to_hex(rgba: [f32; 4]) -> String {
    let r = (rgba[0].clamp(0.0, 1.0) * 255.0).round() as u8;
    let g = (rgba[1].clamp(0.0, 1.0) * 255.0).round() as u8;
    let b = (rgba[2].clamp(0.0, 1.0) * 255.0).round() as u8;
    format!("#{r:02x}{g:02x}{b:02x}")
}

pub fn default_part_color(index: usize) -> [f32; 4] {
    const PALETTE: [[f32; 4]; 8] = [
        [0.44, 0.65, 0.90, 1.0],
        [0.90, 0.56, 0.36, 1.0],
        [0.39, 0.78, 0.58, 1.0],
        [0.74, 0.55, 0.88, 1.0],
        [0.92, 0.78, 0.36, 1.0],
        [0.36, 0.76, 0.82, 1.0],
        [0.88, 0.45, 0.56, 1.0],
        [0.64, 0.72, 0.80, 1.0],
    ];
    PALETTE[index % PALETTE.len()]
}
