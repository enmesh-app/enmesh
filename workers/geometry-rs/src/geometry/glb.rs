use anyhow::{bail, Result};
use serde_json::Value;

use super::{DimensionsMm, ParsedGeometry};

/// Parses a binary glTF (.glb) header and JSON chunk to extract bounding box and vertex/triangle counts.
pub fn parse_glb(bytes: &[u8]) -> Result<ParsedGeometry> {
    if bytes.len() < 20 || &bytes[0..4] != b"glTF" {
        bail!("Invalid GLB magic header");
    }
    let chunk_len = u32::from_le_bytes(bytes[12..16].try_into().unwrap()) as usize;
    let chunk_type = &bytes[16..20];
    if chunk_type != b"JSON" || bytes.len() < 20 + chunk_len {
        bail!("Missing or truncated GLB JSON chunk");
    }

    let json: Value = serde_json::from_slice(&bytes[20..20 + chunk_len])?;
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    let mut vertex_count = 0usize;

    if let Some(accessors) = json.get("accessors").and_then(|v| v.as_array()) {
        for acc in accessors {
            let acc_type = acc.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if acc_type == "VEC3" {
                if let (Some(amin), Some(amax)) = (
                    acc.get("min").and_then(|v| v.as_array()),
                    acc.get("max").and_then(|v| v.as_array()),
                ) {
                    if amin.len() == 3 && amax.len() == 3 {
                        for axis in 0..3 {
                            if let (Some(lo), Some(hi)) = (amin[axis].as_f64(), amax[axis].as_f64())
                            {
                                min[axis] = min[axis].min(lo);
                                max[axis] = max[axis].max(hi);
                            }
                        }
                        vertex_count += acc.get("count").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                    }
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
    })
}
