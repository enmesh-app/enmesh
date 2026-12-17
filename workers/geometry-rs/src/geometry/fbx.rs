use std::collections::HashMap;
use std::io::Cursor;

use anyhow::{anyhow, bail, Result};
use fbxcel_dom::any::AnyDocument;
use fbxcel_dom::v7400::data::mesh::PolygonVertices;
use fbxcel_dom::v7400::object::{ObjectHandle, TypedObjectHandle};

use crate::geometry::glb_writer::{default_part_color, rgba_to_hex, write_glb, GlbPart};
use crate::geometry::{summarize_triangles, AssemblyPart, ParsedGeometry, Triangle, Vec3};

const FBX_BINARY_MAGIC: &[u8] = b"Kaydara FBX Binary  \0";
const MAX_FBX_TRIANGLES: usize = 5_000_000;

struct ExtractedPart {
    name: String,
    triangles: Vec<Triangle>,
    color_rgba: [f32; 4],
}

#[derive(Debug, Clone, Copy)]
struct FbxTrs {
    translation: [f32; 3],
    rotation_deg: [f32; 3],
    scale: [f32; 3],
}

impl Default for FbxTrs {
    fn default() -> Self {
        Self {
            translation: [0.0, 0.0, 0.0],
            rotation_deg: [0.0, 0.0, 0.0],
            scale: [1.0, 1.0, 1.0],
        }
    }
}

/// Parses binary FBX (via fbxcel-dom) or ASCII FBX meshes, resolving connected Model
/// instances and baking their accumulated transform hierarchies into triangulated parts
/// and a web-ready `.glb` derivative.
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
            id: format!("node-{idx}"),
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

    let mm_scale = read_binary_unit_mm_scale(&doc);
    let mut parts = Vec::new();
    let mut total_tris = 0usize;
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

        let mut local_tris = Vec::new();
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
                triangulate_polygon(&poly, &mut local_tris);
                poly.clear();
            }
        }

        if local_tris.is_empty() {
            continue;
        }

        // Resolve all connected Model instances for this Geometry and bake their world transforms.
        let model_instances: Vec<ObjectHandle<'_>> = obj
            .destination_objects()
            .filter_map(|conn| conn.object_handle())
            .filter(|dest| matches!(dest.get_typed(), TypedObjectHandle::Model(_)))
            .collect();

        if model_instances.is_empty() {
            total_tris = total_tris.saturating_add(local_tris.len());
            if total_tris > MAX_FBX_TRIANGLES {
                bail!("FBX triangle count exceeds safety limit ({MAX_FBX_TRIANGLES})");
            }
            let scaled = if (mm_scale - 1.0).abs() > 1e-6 {
                scale_triangles(&local_tris, mm_scale)
            } else {
                local_tris
            };
            let part_idx = parts.len();
            let name = obj
                .name()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| format!("Mesh {}", part_idx + 1));
            parts.push(ExtractedPart {
                name,
                triangles: scaled,
                color_rgba: default_part_color(part_idx),
            });
        } else {
            for model in model_instances {
                total_tris = total_tris.saturating_add(local_tris.len());
                if total_tris > MAX_FBX_TRIANGLES {
                    bail!(
                        "FBX instanced triangle count exceeds safety limit ({MAX_FBX_TRIANGLES})"
                    );
                }
                let world_mat = compute_binary_model_world_matrix(model, 0);
                let mut transformed = transform_triangles(&local_tris, &world_mat);
                if (mm_scale - 1.0).abs() > 1e-6 {
                    transformed = scale_triangles(&transformed, mm_scale);
                }
                let part_idx = parts.len();
                let name = model
                    .name()
                    .or_else(|| obj.name())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned)
                    .unwrap_or_else(|| format!("Mesh {}", part_idx + 1));
                parts.push(ExtractedPart {
                    name,
                    triangles: transformed,
                    color_rgba: default_part_color(part_idx),
                });
            }
        }
    }

    Ok(parts)
}

fn compute_binary_model_world_matrix(model: ObjectHandle<'_>, depth: usize) -> [f32; 16] {
    let local = read_binary_model_trs(model).to_matrix();
    if depth >= 32 {
        return local;
    }
    for conn in model.destination_objects() {
        if let Some(parent) = conn.object_handle() {
            if matches!(parent.get_typed(), TypedObjectHandle::Model(_)) {
                let parent_mat = compute_binary_model_world_matrix(parent, depth + 1);
                return mat4_mul(&parent_mat, &local);
            }
        }
    }
    local
}

fn read_binary_model_trs(model: ObjectHandle<'_>) -> FbxTrs {
    let mut trs = FbxTrs::default();
    let Some(props_node) = model.node().children().find(|n| n.name() == "Properties70") else {
        return trs;
    };
    for prop in props_node.children().filter(|n| n.name() == "P") {
        let attrs = prop.attributes();
        let Some(prop_name) = attrs.first().and_then(|a| a.get_string()) else {
            continue;
        };
        if attrs.len() < 7 {
            continue;
        }
        let read_f32 = |idx: usize| -> Option<f32> {
            attrs.get(idx).and_then(|a| {
                a.get_f64()
                    .map(|v| v as f32)
                    .or_else(|| a.get_f32())
                    .or_else(|| a.get_i64().map(|v| v as f32))
                    .or_else(|| a.get_i32().map(|v| v as f32))
            })
        };
        let (Some(x), Some(y), Some(z)) = (read_f32(4), read_f32(5), read_f32(6)) else {
            continue;
        };
        match prop_name {
            "Lcl Translation" => trs.translation = [x, y, z],
            "Lcl Rotation" => trs.rotation_deg = [x, y, z],
            "Lcl Scaling" => trs.scale = [x, y, z],
            _ => {}
        }
    }
    trs
}

struct AsciiGeometry {
    id: Option<i64>,
    name: String,
    triangles: Vec<Triangle>,
}

struct AsciiModel {
    name: String,
    trs: FbxTrs,
}

fn parse_fbx_ascii(bytes: &[u8]) -> Result<Vec<ExtractedPart>> {
    let text = std::str::from_utf8(bytes)
        .map_err(|_| anyhow!("FBX file is neither valid binary FBX nor UTF-8 ASCII FBX"))?;

    let mut geometries: Vec<AsciiGeometry> = Vec::new();
    let mut models: HashMap<i64, AsciiModel> = HashMap::new();
    let mut model_order: Vec<i64> = Vec::new();
    let mut connections: Vec<(i64, i64)> = Vec::new();
    let mut mm_scale: f32 = 1.0;

    let mut cur_geom_id: Option<i64> = None;
    let mut cur_geom_name: Option<String> = None;
    let mut cur_model_id: Option<i64> = None;
    let mut current_vertices: Vec<f32> = Vec::new();
    let mut current_indices: Vec<i32> = Vec::new();
    let mut mode: Option<&'static str> = None;

    let flush_geom = |geometries: &mut Vec<AsciiGeometry>,
                      geom_id: &mut Option<i64>,
                      name: &mut Option<String>,
                      verts: &mut Vec<f32>,
                      indices: &mut Vec<i32>| {
        if verts.len() >= 9 && !indices.is_empty() {
            let mut triangles = Vec::new();
            let mut poly: Vec<Vec3> = Vec::with_capacity(4);
            for &raw in indices.iter() {
                let is_end = raw < 0;
                let idx = if is_end {
                    (!raw) as usize
                } else {
                    raw as usize
                };
                let base = idx.saturating_mul(3);
                if base + 2 < verts.len() {
                    poly.push(Vec3::new(verts[base], verts[base + 1], verts[base + 2]));
                }
                if is_end {
                    triangulate_polygon(&poly, &mut triangles);
                    poly.clear();
                }
            }
            if !triangles.is_empty() {
                let idx = geometries.len();
                let part_name = name
                    .take()
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| format!("Mesh {}", idx + 1));
                geometries.push(AsciiGeometry {
                    id: geom_id.take(),
                    name: part_name,
                    triangles,
                });
            }
        }
        *geom_id = None;
        verts.clear();
        indices.clear();
    };

    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with(';') {
            continue;
        }

        if line.starts_with("Geometry:") {
            flush_geom(
                &mut geometries,
                &mut cur_geom_id,
                &mut cur_geom_name,
                &mut current_vertices,
                &mut current_indices,
            );
            cur_model_id = None;
            mode = None;
            cur_geom_id = extract_fbx_object_id(line, "Geometry:");
            cur_geom_name = extract_quoted_fbx_name(line);
            continue;
        }

        if line.starts_with("Model:") {
            flush_geom(
                &mut geometries,
                &mut cur_geom_id,
                &mut cur_geom_name,
                &mut current_vertices,
                &mut current_indices,
            );
            mode = None;
            if let Some(mid) = extract_fbx_object_id(line, "Model:") {
                let mname = extract_quoted_fbx_name(line)
                    .unwrap_or_else(|| format!("Model {}", models.len() + 1));
                models.insert(
                    mid,
                    AsciiModel {
                        name: mname,
                        trs: FbxTrs::default(),
                    },
                );
                model_order.push(mid);
                cur_model_id = Some(mid);
            } else {
                cur_model_id = None;
            }
            continue;
        }

        if line.starts_with("C:") {
            if let Some((src, dst)) = parse_ascii_connection(line) {
                connections.push((src, dst));
            }
            continue;
        }

        if line.contains("\"UnitScaleFactor\"") {
            if let Some(val) = line
                .split(',')
                .filter_map(|tok| tok.trim().parse::<f32>().ok())
                .rfind(|v| v.is_finite() && *v > 0.0)
            {
                mm_scale = val * 10.0;
            }
            continue;
        }

        if let Some(mid) = cur_model_id {
            if line.starts_with("P:") {
                if let Some(model) = models.get_mut(&mid) {
                    apply_ascii_trs_property(line, &mut model.trs);
                }
                continue;
            }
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

    flush_geom(
        &mut geometries,
        &mut cur_geom_id,
        &mut cur_geom_name,
        &mut current_vertices,
        &mut current_indices,
    );

    // Build parent lookup for Model -> Model hierarchy
    let mut parent_model: HashMap<i64, i64> = HashMap::new();
    let mut geom_to_models: HashMap<i64, Vec<i64>> = HashMap::new();
    for &(src, dst) in &connections {
        if models.contains_key(&src) && models.contains_key(&dst) {
            parent_model.insert(src, dst);
        } else if models.contains_key(&dst) {
            geom_to_models.entry(src).or_default().push(dst);
        }
    }

    let mut parts = Vec::new();
    let mut total_tris = 0usize;
    for geom in &geometries {
        let linked_models = geom
            .id
            .and_then(|gid| geom_to_models.get(&gid))
            .cloned()
            .unwrap_or_default();

        if linked_models.is_empty() {
            total_tris = total_tris.saturating_add(geom.triangles.len());
            if total_tris > MAX_FBX_TRIANGLES {
                bail!("FBX triangle count exceeds safety limit ({MAX_FBX_TRIANGLES})");
            }
            let scaled = if (mm_scale - 1.0).abs() > 1e-6 {
                scale_triangles(&geom.triangles, mm_scale)
            } else {
                geom.triangles.clone()
            };
            let idx = parts.len();
            parts.push(ExtractedPart {
                name: geom.name.clone(),
                triangles: scaled,
                color_rgba: default_part_color(idx),
            });
        } else {
            for mid in linked_models {
                total_tris = total_tris.saturating_add(geom.triangles.len());
                if total_tris > MAX_FBX_TRIANGLES {
                    bail!(
                        "FBX instanced triangle count exceeds safety limit ({MAX_FBX_TRIANGLES})"
                    );
                }
                let world_mat = compute_ascii_model_world_matrix(mid, &models, &parent_model, 0);
                let mut transformed = transform_triangles(&geom.triangles, &world_mat);
                if (mm_scale - 1.0).abs() > 1e-6 {
                    transformed = scale_triangles(&transformed, mm_scale);
                }
                let idx = parts.len();
                let name = models
                    .get(&mid)
                    .map(|m| m.name.clone())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| geom.name.clone());
                parts.push(ExtractedPart {
                    name,
                    triangles: transformed,
                    color_rgba: default_part_color(idx),
                });
            }
        }
    }

    let _ = model_order;
    Ok(parts)
}

fn compute_ascii_model_world_matrix(
    model_id: i64,
    models: &HashMap<i64, AsciiModel>,
    parents: &HashMap<i64, i64>,
    depth: usize,
) -> [f32; 16] {
    let local = models
        .get(&model_id)
        .map(|m| m.trs.to_matrix())
        .unwrap_or_else(mat4_identity);
    if depth >= 32 {
        return local;
    }
    if let Some(&pid) = parents.get(&model_id) {
        if pid != model_id {
            let parent_mat = compute_ascii_model_world_matrix(pid, models, parents, depth + 1);
            return mat4_mul(&parent_mat, &local);
        }
    }
    local
}

fn extract_fbx_object_id(line: &str, prefix: &str) -> Option<i64> {
    let rest = line.strip_prefix(prefix)?.trim();
    let first_tok = rest.split(',').next()?.trim();
    first_tok.parse::<i64>().ok()
}

fn parse_ascii_connection(line: &str) -> Option<(i64, i64)> {
    let rest = line.strip_prefix("C:")?.trim();
    let parts: Vec<&str> = rest.split(',').map(str::trim).collect();
    if parts.len() < 3 {
        return None;
    }
    let src = parts[1].parse::<i64>().ok()?;
    let dst = parts[2].parse::<i64>().ok()?;
    Some((src, dst))
}

fn apply_ascii_trs_property(line: &str, trs: &mut FbxTrs) {
    let kind = if line.contains("\"Lcl Translation\"") {
        "T"
    } else if line.contains("\"Lcl Rotation\"") {
        "R"
    } else if line.contains("\"Lcl Scaling\"") {
        "S"
    } else {
        return;
    };
    let nums: Vec<f32> = line
        .split(',')
        .filter_map(|tok| tok.trim().parse::<f32>().ok())
        .filter(|v| v.is_finite())
        .collect();
    if nums.len() >= 3 {
        let vals = [
            nums[nums.len() - 3],
            nums[nums.len() - 2],
            nums[nums.len() - 1],
        ];
        match kind {
            "T" => trs.translation = vals,
            "R" => trs.rotation_deg = vals,
            "S" => trs.scale = vals,
            _ => {}
        }
    }
}

impl FbxTrs {
    fn to_matrix(self) -> [f32; 16] {
        let rx = self.rotation_deg[0].to_radians();
        let ry = self.rotation_deg[1].to_radians();
        let rz = self.rotation_deg[2].to_radians();

        let (sx, cx) = rx.sin_cos();
        let (sy, cy) = ry.sin_cos();
        let (sz, cz) = rz.sin_cos();

        // FBX default Euler XYZ: R = Rz * Ry * Rx
        let m00 = cy * cz;
        let m01 = cz * sx * sy - cx * sz;
        let m02 = cx * cz * sy + sx * sz;
        let m10 = cy * sz;
        let m11 = cx * cz + sx * sy * sz;
        let m12 = cx * sy * sz - cz * sx;
        let m20 = -sy;
        let m21 = cy * sx;
        let m22 = cx * cy;

        let [scx, scy, scz] = self.scale;
        let [tx, ty, tz] = self.translation;

        [
            m00 * scx,
            m10 * scx,
            m20 * scx,
            0.0,
            m01 * scy,
            m11 * scy,
            m21 * scy,
            0.0,
            m02 * scz,
            m12 * scz,
            m22 * scz,
            0.0,
            tx,
            ty,
            tz,
            1.0,
        ]
    }
}

fn mat4_identity() -> [f32; 16] {
    [
        1.0, 0.0, 0.0, 0.0, // col 0
        0.0, 1.0, 0.0, 0.0, // col 1
        0.0, 0.0, 1.0, 0.0, // col 2
        0.0, 0.0, 0.0, 1.0, // col 3
    ]
}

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

/// Ear-clipping triangulator that accurately handles both convex and concave FBX faces.
fn triangulate_polygon(poly: &[Vec3], out: &mut Vec<Triangle>) {
    if poly.len() < 3 {
        return;
    }
    if poly.len() == 3 {
        out.push(Triangle {
            a: poly[0],
            b: poly[1],
            c: poly[2],
        });
        return;
    }

    // Compute Newell polygon normal to pick the best 2D projection plane.
    let mut nx = 0.0_f64;
    let mut ny = 0.0_f64;
    let mut nz = 0.0_f64;
    for i in 0..poly.len() {
        let cur = poly[i];
        let next = poly[(i + 1) % poly.len()];
        nx += ((cur.y - next.y) as f64) * ((cur.z + next.z) as f64);
        ny += ((cur.z - next.z) as f64) * ((cur.x + next.x) as f64);
        nz += ((cur.x - next.x) as f64) * ((cur.y + next.y) as f64);
    }

    let ax = nx.abs();
    let ay = ny.abs();
    let az = nz.abs();
    let proj: Vec<(f64, f64)> = poly
        .iter()
        .map(|v| {
            if ax >= ay && ax >= az {
                (v.y as f64, v.z as f64)
            } else if ay >= ax && ay >= az {
                (v.z as f64, v.x as f64)
            } else {
                (v.x as f64, v.y as f64)
            }
        })
        .collect();

    // Determine 2D signed area to know whether polygon winding is CCW (>0) or CW (<0).
    let mut signed_area2 = 0.0_f64;
    for i in 0..proj.len() {
        let (x0, y0) = proj[i];
        let (x1, y1) = proj[(i + 1) % proj.len()];
        signed_area2 += x0 * y1 - x1 * y0;
    }
    let orient = if signed_area2 >= 0.0 {
        1.0_f64
    } else {
        -1.0_f64
    };

    let cross2 = |a: (f64, f64), b: (f64, f64), c: (f64, f64)| -> f64 {
        ((b.0 - a.0) * (c.1 - a.1) - (b.1 - a.1) * (c.0 - a.0)) * orient
    };
    let point_in_tri = |p: (f64, f64), a: (f64, f64), b: (f64, f64), c: (f64, f64)| -> bool {
        let c1 = cross2(a, b, p);
        let c2 = cross2(b, c, p);
        let c3 = cross2(c, a, p);
        c1 >= -1e-9 && c2 >= -1e-9 && c3 >= -1e-9
    };

    let mut remaining: Vec<usize> = (0..poly.len()).collect();
    let mut guard = remaining.len().saturating_mul(remaining.len()).max(16);

    while remaining.len() > 3 && guard > 0 {
        guard -= 1;
        let n = remaining.len();
        let mut ear_clipped = false;
        for i in 0..n {
            let prev = remaining[(i + n - 1) % n];
            let curr = remaining[i];
            let next = remaining[(i + 1) % n];
            let (a, b, c) = (proj[prev], proj[curr], proj[next]);
            if cross2(a, b, c) <= 1e-9 {
                continue;
            }
            let has_interior = remaining.iter().any(|&idx| {
                idx != prev && idx != curr && idx != next && point_in_tri(proj[idx], a, b, c)
            });
            if !has_interior {
                out.push(Triangle {
                    a: poly[prev],
                    b: poly[curr],
                    c: poly[next],
                });
                remaining.remove(i);
                ear_clipped = true;
                break;
            }
        }
        if !ear_clipped {
            // Degenerate polygon fallback: clip first triangle and continue
            out.push(Triangle {
                a: poly[remaining[0]],
                b: poly[remaining[1]],
                c: poly[remaining[2]],
            });
            remaining.remove(1);
        }
    }

    if remaining.len() == 3 {
        out.push(Triangle {
            a: poly[remaining[0]],
            b: poly[remaining[1]],
            c: poly[remaining[2]],
        });
    }
}

/// Reads GlobalSettings.UnitScaleFactor (cm per scene unit) from binary FBX and converts
/// to a millimetre multiplier (`unit_scale_factor * 10.0`). Defaults to `1.0` when omitted.
fn read_binary_unit_mm_scale(doc: &fbxcel_dom::v7400::Document) -> f32 {
    if let Some(gs) = doc
        .tree()
        .root()
        .children()
        .find(|n| n.name() == "GlobalSettings")
    {
        if let Some(props) = gs.children().find(|n| n.name() == "Properties70") {
            for prop in props.children().filter(|n| n.name() == "P") {
                let attrs = prop.attributes();
                if attrs.first().and_then(|a| a.get_string()) == Some("UnitScaleFactor") {
                    if let Some(val) = attrs.get(4).and_then(|a| {
                        a.get_f64()
                            .map(|v| v as f32)
                            .or_else(|| a.get_f32())
                            .or_else(|| a.get_i64().map(|v| v as f32))
                    }) {
                        if val.is_finite() && val > 0.0 {
                            return val * 10.0;
                        }
                    }
                }
            }
        }
    }
    1.0
}

fn scale_triangles(tris: &[Triangle], factor: f32) -> Vec<Triangle> {
    let sc = |v: Vec3| Vec3::new(v.x * factor, v.y * factor, v.z * factor);
    tris.iter()
        .map(|t| Triangle {
            a: sc(t.a),
            b: sc(t.b),
            c: sc(t.c),
        })
        .collect()
}

fn mat4_det3(m: &[f32; 16]) -> f32 {
    m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2])
        + m[8] * (m[1] * m[6] - m[5] * m[2])
}

fn transform_triangles(tris: &[Triangle], m: &[f32; 16]) -> Vec<Triangle> {
    let flip_winding = mat4_det3(m) < 0.0;
    let xf = |v: Vec3| -> Vec3 {
        Vec3::new(
            m[0] * v.x + m[4] * v.y + m[8] * v.z + m[12],
            m[1] * v.x + m[5] * v.y + m[9] * v.z + m[13],
            m[2] * v.x + m[6] * v.y + m[10] * v.z + m[14],
        )
    };
    tris.iter()
        .map(|t| {
            let a = xf(t.a);
            let b = xf(t.b);
            let c = xf(t.c);
            if flip_winding {
                Triangle { a, b: c, c: b }
            } else {
                Triangle { a, b, c }
            }
        })
        .collect()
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
        let trimmed = token.trim().trim_end_matches('}').trim();
        if let Ok(v) = trimmed.parse::<f32>() {
            if v.is_finite() {
                out.push(v);
            }
        }
    }
}

fn parse_ints_into(s: &str, out: &mut Vec<i32>) {
    for token in s.split(',') {
        let trimmed = token.trim().trim_end_matches('}').trim();
        if let Ok(v) = trimmed.parse::<i32>() {
            out.push(v);
        }
    }
}
