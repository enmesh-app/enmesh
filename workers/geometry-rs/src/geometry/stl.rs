use anyhow::{bail, Result};

use super::{summarize_triangles, ParsedGeometry, Triangle, Vec3};

fn read_f32_le(bytes: &[u8], offset: usize) -> f32 {
    let arr: [u8; 4] = bytes[offset..offset + 4].try_into().unwrap_or([0; 4]);
    f32::from_le_bytes(arr)
}

/// Parses both binary and ASCII STL files.
pub fn parse_stl(bytes: &[u8]) -> Result<ParsedGeometry> {
    if bytes.len() < 15 {
        bail!("STL buffer too short ({} bytes)", bytes.len());
    }

    // Check if binary STL size matches header triangle count exactly (safe even if header starts with "solid")
    if bytes.len() >= 84 {
        let tri_count = u32::from_le_bytes(bytes[80..84].try_into().unwrap()) as usize;
        let expected_len = 84usize.saturating_add(tri_count.saturating_mul(50));
        if expected_len == bytes.len() && tri_count > 0 {
            return parse_binary_stl(bytes, tri_count);
        }
    }

    // Try ASCII STL
    if let Ok(text) = std::str::from_utf8(bytes) {
        if text.trim_start().starts_with("solid") && text.contains("vertex") {
            return parse_ascii_stl(text);
        }
    }

    // Fallback: binary STL with trailing padding
    if bytes.len() >= 84 {
        let tri_count = u32::from_le_bytes(bytes[80..84].try_into().unwrap()) as usize;
        let max_possible = (bytes.len() - 84) / 50;
        let actual = tri_count.min(max_possible);
        if actual > 0 {
            return parse_binary_stl(bytes, actual);
        }
    }

    bail!("Unable to parse STL as binary or ASCII")
}

fn parse_binary_stl(bytes: &[u8], tri_count: usize) -> Result<ParsedGeometry> {
    let mut triangles = Vec::with_capacity(tri_count);
    for i in 0..tri_count {
        let base = 84 + i * 50;
        // Skip normal (12 bytes), read 3 vertices (36 bytes)
        let a = Vec3::new(
            read_f32_le(bytes, base + 12),
            read_f32_le(bytes, base + 16),
            read_f32_le(bytes, base + 20),
        );
        let b = Vec3::new(
            read_f32_le(bytes, base + 24),
            read_f32_le(bytes, base + 28),
            read_f32_le(bytes, base + 32),
        );
        let c = Vec3::new(
            read_f32_le(bytes, base + 36),
            read_f32_le(bytes, base + 40),
            read_f32_le(bytes, base + 44),
        );
        triangles.push(Triangle { a, b, c });
    }
    Ok(summarize_triangles(triangles, Some(true)))
}

fn parse_ascii_stl(text: &str) -> Result<ParsedGeometry> {
    let mut triangles = Vec::new();
    let mut current: [Vec3; 3] = [Vec3::new(0.0, 0.0, 0.0); 3];
    let mut idx = 0usize;

    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("vertex") {
            let mut nums = rest
                .split_whitespace()
                .filter_map(|part| part.parse::<f32>().ok());
            if let (Some(x), Some(y), Some(z)) = (nums.next(), nums.next(), nums.next()) {
                current[idx] = Vec3::new(x, y, z);
                idx += 1;
                if idx == 3 {
                    triangles.push(Triangle {
                        a: current[0],
                        b: current[1],
                        c: current[2],
                    });
                    idx = 0;
                }
            }
        }
    }

    Ok(summarize_triangles(triangles, Some(false)))
}
