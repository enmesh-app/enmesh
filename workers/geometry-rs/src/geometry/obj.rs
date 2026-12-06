use anyhow::Result;

use super::{summarize_triangles, ParsedGeometry, Triangle, Vec3};

pub fn parse_obj(bytes: &[u8]) -> Result<ParsedGeometry> {
    let text = String::from_utf8_lossy(bytes);
    let mut vertices: Vec<Vec3> = Vec::new();
    let mut triangles: Vec<Triangle> = Vec::new();

    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("v ") {
            let mut nums = rest
                .split_whitespace()
                .filter_map(|p| p.parse::<f32>().ok());
            if let (Some(x), Some(y), Some(z)) = (nums.next(), nums.next(), nums.next()) {
                vertices.push(Vec3::new(x, y, z));
            }
        } else if let Some(rest) = trimmed.strip_prefix("f ") {
            let mut face_indices: Vec<usize> = Vec::new();
            for token in rest.split_whitespace() {
                let first = token.split('/').next().unwrap_or("");
                if let Ok(raw_idx) = first.parse::<isize>() {
                    let resolved = if raw_idx < 0 {
                        (vertices.len() as isize + raw_idx) as usize
                    } else {
                        (raw_idx - 1) as usize
                    };
                    if resolved < vertices.len() {
                        face_indices.push(resolved);
                    }
                }
            }
            // Fan triangulation for quads / n-gons
            for i in 1..face_indices.len().saturating_sub(1) {
                triangles.push(Triangle {
                    a: vertices[face_indices[0]],
                    b: vertices[face_indices[i]],
                    c: vertices[face_indices[i + 1]],
                });
            }
        }
    }

    let mut summary = summarize_triangles(triangles, Some(false));
    summary.vertex_count = vertices.len();
    Ok(summary)
}
