use anyhow::{bail, Result};

use super::{summarize_triangles, ParsedGeometry, Triangle, Vec3};

pub fn parse_ply(bytes: &[u8]) -> Result<ParsedGeometry> {
    let text = String::from_utf8_lossy(bytes);
    let mut lines = text.lines();

    let first = lines.next().unwrap_or("").trim();
    if first != "ply" {
        bail!("Invalid PLY magic header");
    }

    let mut is_ascii = false;
    let mut vertex_count = 0usize;
    let mut face_count = 0usize;

    for line in &mut lines {
        let trimmed = line.trim();
        if trimmed == "end_header" {
            break;
        }
        if trimmed.starts_with("format ascii") {
            is_ascii = true;
        } else if let Some(rest) = trimmed.strip_prefix("element vertex ") {
            vertex_count = rest.trim().parse().unwrap_or(0);
        } else if let Some(rest) = trimmed.strip_prefix("element face ") {
            face_count = rest.trim().parse().unwrap_or(0);
        }
    }

    if !is_ascii {
        return Ok(ParsedGeometry {
            triangles: Vec::new(),
            dimensions_mm: None,
            triangle_count: face_count,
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
        });
    }

    let mut vertices = Vec::with_capacity(vertex_count);
    for _ in 0..vertex_count {
        let Some(line) = lines.next() else { break };
        let mut nums = line
            .split_whitespace()
            .filter_map(|p| p.parse::<f32>().ok());
        if let (Some(x), Some(y), Some(z)) = (nums.next(), nums.next(), nums.next()) {
            vertices.push(Vec3::new(x, y, z));
        }
    }

    let mut triangles = Vec::with_capacity(face_count);
    for _ in 0..face_count {
        let Some(line) = lines.next() else { break };
        let mut parts = line
            .split_whitespace()
            .filter_map(|p| p.parse::<usize>().ok());
        let Some(n) = parts.next() else { continue };
        let indices: Vec<usize> = parts.take(n).collect();
        for i in 1..indices.len().saturating_sub(1) {
            if let (Some(&a), Some(&b), Some(&c)) =
                (indices.first(), indices.get(i), indices.get(i + 1))
            {
                if a < vertices.len() && b < vertices.len() && c < vertices.len() {
                    triangles.push(Triangle {
                        a: vertices[a],
                        b: vertices[b],
                        c: vertices[c],
                    });
                }
            }
        }
    }

    let mut summary = summarize_triangles(triangles, Some(false));
    summary.vertex_count = vertices.len();
    Ok(summary)
}
