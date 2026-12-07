use std::collections::HashMap;
use std::io::Cursor;

use anyhow::{anyhow, bail, Result};
use fbxcel_dom::any::AnyDocument;
use fbxcel_dom::v7400::data::mesh::PolygonVertices;
use fbxcel_dom::v7400::object::{ObjectHandle, TypedObjectHandle};

use crate::geometry::glb_writer::{default_part_color, rgba_to_hex, write_glb, GlbPart};
use crate::geometry::{summarize_triangles, AssemblyPart, ParsedGeometry, Triangle, Vec3};

const FBX_BINARY_MAGIC: &[u8] = b"Kaydara FBX Binary  \0";

struct ExtractedPart {
    name: String,
    triangles: Vec<Triangle>,
    color_rgba: [f32; 4],
}

/// Parses binary FBX (via fbxcel-dom) or ASCII FBX meshes, extracting triangulated parts,
/// canonical mesh hash, bounding dimensions, and a web-ready `.glb` derivative.
pub fn parse_fbx(bytes: &[u8]) -> Result<ParsedGeometry> {
    let (parts, is_binary) = if bytes.starts_with(FBX_BINARY_MAGIC) {
        (parse_fbx_binary(bytes)?, true)
    } else {
        (parse_fbx_ascii(bytes)?, false)
    };

    if parts.is_empty() || parts.iter().all(|p| p.triangles.is_empty()) {
        bail!("FBX file contains no valid mesh triangles");
    }

    let all_triangles: Vec<Triangle> = parts
        .iter()
        .flat_map(|p| p.triangles.iter().copied())
        .collect();
    let mut parsed = summarize_triangles(all_triangles, Some(is_binary));

    let glb_parts: Vec<GlbPart<'_>> = parts
        .iter()
        .map(|p| GlbPart {
            name: &p.name,
            triangles: &p.triangles,
            color_rgba: p.color_rgba,
        })
        .collect();
    parsed.web_derivative_glb = Some(write_glb(&glb_parts)?);
    parsed.assembly_parts = parts
        .iter()
        .enumerate()
        .map(|(idx, p)| AssemblyPart {
            id: format!("part-{idx}"),
            name: p.name.clone(),
            color_hex: Some(rgba_to_hex(p.color_rgba)),
            triangle_count: p.triangles.len(),
            visible_by_default: true,
        })
        .collect();

    Ok(parsed)
}

fn parse_fbx_binary(bytes: &[u8]) -> Result<Vec<ExtractedPart>> {
    let doc = AnyDocument::from_seekable_reader(Cursor::new(bytes))
        .map_err(|e| anyhow!("failed to parse binary FBX document: {e}"))?;

    let AnyDocument::V7400(_ver, doc) = doc else {
        bail!("unsupported binary FBX version (expected 7.4+)");
    };

    let mut parts = Vec::new();
    for obj in doc.objects() {
        let TypedObjectHandle::Geometry(
            fbxcel_dom::v7400::object::geometry::TypedGeometryHandle::Mesh(mesh),
        ) = obj.get_typed()
        else {
            continue;
        };

        let poly_verts: PolygonVertices<'_> = mesh
            .polygon_vertices()
            .map_err(|e| anyhow!("failed reading FBX mesh polygon vertices: {e}"))?;
        let control_points: Vec<_> = poly_verts
            .raw_control_points()
            .map_err(|e| anyhow!("failed reading FBX control points: {e}"))?
            .collect();

        let mut triangles = Vec::new();
        let mut poly: Vec<Vec3> = Vec::with_capacity(4);
        for raw_idx in poly_verts.raw_polygon_vertices() {
            let is_end = *raw_idx < 0;
            let cpi = if is_end {
                (!*raw_idx) as usize
            } else {
                *raw_idx as usize
            };
            if let Some(pt) = control_points.get(cpi) {
                poly.push(Vec3::new(pt.x as f32, pt.y as f32, pt.z as f32));
            }
            if is_end {
                if poly.len() >= 3 {
                    let v0 = poly[0];
                    for pair in poly[1..].windows(2) {
                        triangles.push(Triangle {
                            a: v0,
                            b: pair[0],
                            c: pair[1],
                        });
                    }
                }
                poly.clear();
            }
        }

        if triangles.is_empty() {
            continue;
        }

        let part_idx = parts.len();
        let name = resolve_binary_mesh_name(obj, part_idx);
        let color_rgba = default_part_color(part_idx);
        parts.push(ExtractedPart {
            name,
            triangles,
            color_rgba,
        });
    }

    Ok(parts)
}

fn resolve_binary_mesh_name(obj: ObjectHandle<'_>, fallback_idx: usize) -> String {
    if let Some(name) = obj.name() {
        let clean = name.trim();
        if !clean.is_empty() {
            return clean.to_string();
        }
    }
    for dest in obj.destination_objects() {
        if let Some(name) = dest.object_handle().and_then(|o| o.name()) {
            let clean = name.trim();
            if !clean.is_empty() {
                return clean.to_string();
            }
        }
    }
    format!("Mesh {}", fallback_idx + 1)
}

fn parse_fbx_ascii(bytes: &[u8]) -> Result<Vec<ExtractedPart>> {
    let text = std::str::from_utf8(bytes)
        .map_err(|_| anyhow!("FBX file is neither valid binary FBX nor UTF-8 ASCII FBX"))?;

    let mut parts: Vec<ExtractedPart> = Vec::new();
    let mut name_map: HashMap<usize, String> = HashMap::new();
    let mut current_name: Option<String> = None;
    let mut current_vertices: Vec<f32> = Vec::new();
    let mut current_indices: Vec<i32> = Vec::new();
    let mut mode: Option<&'static str> = None;

    let flush_part = |parts: &mut Vec<ExtractedPart>,
                      name: &mut Option<String>,
                      verts: &mut Vec<f32>,
                      indices: &mut Vec<i32>| {
        if verts.len() >= 9 && !indices.is_empty() {
            let mut triangles = Vec::new();
            let mut poly: Vec<Vec3> = Vec::with_capacity(4);
            for &raw in indices.iter() {
                let is_end = raw < 0;
                let idx = if is_end { (!raw) as usize } else { raw as usize };
                let base = idx.saturating_mul(3);
                if base + 2 < verts.len() {
                    poly.push(Vec3::new(verts[base], verts[base + 1], verts[base + 2]));
                }
                if is_end {
                    if poly.len() >= 3 {
                        let v0 = poly[0];
                        for pair in poly[1..].windows(2) {
                            triangles.push(Triangle {
                                a: v0,
                                b: pair[0],
                                c: pair[1],
                            });
                        }
                    }
                    poly.clear();
                }
            }
            if !triangles.is_empty() {
                let idx = parts.len();
                let part_name = name
                    .take()
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| format!("Mesh {}", idx + 1));
                parts.push(ExtractedPart {
                    name: part_name,
                    triangles,
                    color_rgba: default_part_color(idx),
                });
            }
        }
        verts.clear();
        indices.clear();
    };

    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with(';') {
            continue;
        }

        if line.starts_with("Geometry:") || line.starts_with("Model:") {
            if line.starts_with("Geometry:") {
                flush_part(
                    &mut parts,
                    &mut current_name,
                    &mut current_vertices,
                    &mut current_indices,
                );
                mode = None;
            }
            if let Some(extracted) = extract_quoted_fbx_name(line) {
                if line.starts_with("Geometry:") {
                    current_name = Some(extracted);
                } else {
                    name_map.insert(parts.len(), extracted);
                }
            }
            continue;
        }

        if line.starts_with("Vertices:") {
            mode = Some("verts");
            if let Some(rest) = line.split("a:").nth(1) {
                parse_floats_into(rest, &mut current_vertices);
            }
            continue;
        }
        if line.starts_with("PolygonVertexIndex:") {
            mode = Some("indices");
            if let Some(rest) = line.split("a:").nth(1) {
                parse_ints_into(rest, &mut current_indices);
            }
            continue;
        }

        if line.starts_with('}') {
            mode = None;
            continue;
        }

        if let Some(active) = mode {
            let payload = line.strip_prefix("a:").unwrap_or(line);
            if active == "verts" {
                parse_floats_into(payload, &mut current_vertices);
            } else {
                parse_ints_into(payload, &mut current_indices);
            }
        }
    }

    flush_part(
        &mut parts,
        &mut current_name,
        &mut current_vertices,
        &mut current_indices,
    );

    for (idx, part) in parts.iter_mut().enumerate() {
        if part.name.starts_with("Mesh ") {
            if let Some(model_name) = name_map.get(&idx) {
                part.name = model_name.clone();
            }
        }
    }

    Ok(parts)
}

fn extract_quoted_fbx_name(line: &str) -> Option<String> {
    let first = line.find('"')?;
    let rest = &line[first + 1..];
    let second = rest.find('"')?;
    let raw = &rest[..second];
    let clean = raw
        .split("::")
        .last()
        .unwrap_or(raw)
        .trim_matches('\0')
        .trim();
    if clean.is_empty() {
        None
    } else {
        Some(clean.to_string())
    }
}

fn parse_floats_into(s: &str, out: &mut Vec<f32>) {
    for token in s.split(',') {
        let trimmed = token.trim().trim_end_matches('}');
        if let Ok(v) = trimmed.parse::<f32>() {
            if v.is_finite() {
                out.push(v);
            }
        }
    }
}

fn parse_ints_into(s: &str, out: &mut Vec<i32>) {
    for token in s.split(',') {
        let trimmed = token.trim().trim_end_matches('}');
        if let Ok(v) = trimmed.parse::<i32>() {
            out.push(v);
        }
    }
}
