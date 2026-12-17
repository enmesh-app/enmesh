use std::fs;
use std::path::PathBuf;
use std::time::Duration;

use anyhow::{anyhow, bail, Context, Result};
use serde::Deserialize;
use serde_json::Value;
use tokio::process::Command;
use uuid::Uuid;

use crate::geometry::glb::parse_glb;
use crate::geometry::glb_writer::{default_part_color, rgba_to_hex};
use crate::geometry::{AssemblyPart, CadEvalSummary, DimensionsMm, ParsedGeometry};

const CAD_TIMEOUT_SECS: u64 = 30;
const MAX_GLB_OUTPUT_BYTES: u64 = 128 * 1024 * 1024;

struct TempDirGuard(PathBuf);

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[derive(Debug, Deserialize)]
struct SolidCraftEvalReport {
    #[serde(default)]
    bodies: Vec<SolidCraftBody>,
    #[serde(default)]
    body_count: usize,
    total: Option<SolidCraftTotal>,
}

#[derive(Debug, Deserialize)]
struct SolidCraftBody {
    name: Option<String>,
    bbox: Option<SolidCraftBbox>,
    closed: Option<bool>,
}

#[derive(Debug, Deserialize)]
struct SolidCraftBbox {
    min: [f64; 3],
    max: [f64; 3],
}

#[derive(Debug, Deserialize)]
struct SolidCraftTotal {
    volume_mm3: Option<f64>,
    area_mm2: Option<f64>,
    faces: Option<usize>,
    edges: Option<usize>,
}

/// Parses STEP (.step/.stp) and IGES (.iges/.igs) CAD files headlessly via `solidcraft-cli`,
/// running inside a private scratch directory with bounded timeout and memory limits.
/// Never writes into read-only user library mounts.
pub async fn parse_cad_with_solidcraft(
    solidcraft_bin: &str,
    format: &str,
    bytes: &[u8],
) -> Result<ParsedGeometry> {
    if bytes.is_empty() {
        bail!("CAD file is empty");
    }

    let ext = match format {
        "step" | "stp" => "step",
        "iges" | "igs" => "iges",
        other => bail!("unsupported CAD format '{other}' for SolidCraft"),
    };

    let tmp_dir = std::env::temp_dir().join(format!("enmesh-cad-{}", Uuid::new_v4()));
    fs::create_dir_all(&tmp_dir)
        .with_context(|| format!("failed to create scratch dir {}", tmp_dir.display()))?;
    let _guard = TempDirGuard(tmp_dir.clone());

    let in_path = tmp_dir.join(format!("input.{ext}"));
    let out_glb = tmp_dir.join("preview.glb");
    let out_json = tmp_dir.join("eval.json");

    fs::write(&in_path, bytes).context("failed to write temporary CAD input file")?;

    let mut cmd = Command::new(solidcraft_bin);
    cmd.arg("run")
        .arg("--in")
        .arg(&in_path)
        .arg("--out")
        .arg(&out_glb)
        .arg("--json-out")
        .arg(&out_json)
        .arg("--quiet")
        .current_dir(&tmp_dir)
        .kill_on_drop(true);

    let output = tokio::time::timeout(Duration::from_secs(CAD_TIMEOUT_SECS), cmd.output())
        .await
        .map_err(|_| {
            anyhow!(
                "SolidCraft timed out after {CAD_TIMEOUT_SECS}s while parsing {} file",
                format.to_uppercase()
            )
        })?
        .with_context(|| {
            format!(
                "failed to launch SolidCraft binary '{solidcraft_bin}' (set SOLIDCRAFT_BIN or install solidcraft-cli)"
            )
        })?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let detail = if !stderr.is_empty() { stderr } else { stdout };
        bail!(
            "SolidCraft failed to parse {} file (exit {:?}): {}",
            format.to_uppercase(),
            output.status.code(),
            detail.chars().take(400).collect::<String>()
        );
    }

    let glb_meta = fs::metadata(&out_glb)
        .context("SolidCraft completed without producing web .glb derivative")?;
    if glb_meta.len() > MAX_GLB_OUTPUT_BYTES {
        bail!(
            "SolidCraft .glb output exceeds {} byte safety limit",
            MAX_GLB_OUTPUT_BYTES
        );
    }
    let glb_bytes = fs::read(&out_glb).context("failed to read SolidCraft .glb derivative")?;
    let mut parsed =
        parse_glb(&glb_bytes).context("failed to parse SolidCraft-generated .glb derivative")?;

    let mut assembly_parts = extract_glb_assembly_parts(&glb_bytes);

    if let Ok(json_raw) = fs::read_to_string(&out_json) {
        if let Ok(report) = serde_json::from_str::<SolidCraftEvalReport>(&json_raw) {
            let round2 = |v: f64| (v * 100.0).round() / 100.0;

            if let Some(dims) = compute_union_bbox(&report.bodies) {
                parsed.dimensions_mm = Some(dims);
            }
            if let Some(total) = &report.total {
                if let Some(vol) = total.volume_mm3 {
                    if vol.is_finite() && vol >= 0.0 {
                        parsed.volume_mm3 = Some(round2(vol));
                    }
                }
                if let Some(area) = total.area_mm2 {
                    if area.is_finite() && area >= 0.0 {
                        parsed.surface_area_mm2 = Some(round2(area));
                    }
                }
            }

            // Enrich assembly part names from SolidCraft body metadata when GLB nodes are generic
            for (idx, body) in report.bodies.iter().enumerate() {
                if let Some(body_name) = body
                    .name
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    if let Some(part) = assembly_parts.get_mut(idx) {
                        if part.name.starts_with("Part ") || part.name.starts_with("Mesh ") {
                            part.name = body_name.to_string();
                        }
                    } else if assembly_parts.is_empty() || idx >= assembly_parts.len() {
                        assembly_parts.push(AssemblyPart {
                            id: format!("part-{idx}"),
                            name: body_name.to_string(),
                            color_hex: Some(rgba_to_hex(default_part_color(idx))),
                            triangle_count: 0,
                            visible_by_default: true,
                        });
                    }
                }
            }

            let all_closed = if report.bodies.is_empty() {
                None
            } else {
                Some(report.bodies.iter().all(|b| b.closed.unwrap_or(false)))
            };
            parsed.cad_eval = Some(CadEvalSummary {
                engine: "solidcraft".to_string(),
                body_count: report.body_count.max(report.bodies.len()),
                total_faces: report.total.as_ref().and_then(|t| t.faces),
                total_edges: report.total.as_ref().and_then(|t| t.edges),
                closed: all_closed,
            });
        }
    }

    parsed.assembly_parts = assembly_parts;
    parsed.web_derivative_glb = Some(glb_bytes);
    Ok(parsed)
}

fn compute_union_bbox(bodies: &[SolidCraftBody]) -> Option<DimensionsMm> {
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    let mut any = false;

    for body in bodies {
        if let Some(b) = &body.bbox {
            for axis in 0..3 {
                if b.min[axis].is_finite() && b.max[axis].is_finite() {
                    min[axis] = min[axis].min(b.min[axis]);
                    max[axis] = max[axis].max(b.max[axis]);
                    any = true;
                }
            }
        }
    }

    if !any || !min[0].is_finite() || !max[0].is_finite() {
        return None;
    }

    let round2 = |v: f64| (v * 100.0).round() / 100.0;
    Some(DimensionsMm {
        x: round2((max[0] - min[0]).max(0.0)),
        y: round2((max[1] - min[1]).max(0.0)),
        z: round2((max[2] - min[2]).max(0.0)),
    })
}

/// Inspects a GLB's JSON chunk to extract named mesh nodes, per-part triangle counts,
/// and PBR baseColorFactor hex colors for the interactive Assembly Tree UI.
pub(crate) fn extract_glb_assembly_parts(glb: &[u8]) -> Vec<AssemblyPart> {
    if glb.len() < 20 {
        return Vec::new();
    }
    let json_len = u32::from_le_bytes([glb[12], glb[13], glb[14], glb[15]]) as usize;
    let chunk_type = u32::from_le_bytes([glb[16], glb[17], glb[18], glb[19]]);
    if chunk_type != 0x4E4F_534A || 20 + json_len > glb.len() {
        return Vec::new();
    }
    let Ok(root) = serde_json::from_slice::<Value>(&glb[20..20 + json_len]) else {
        return Vec::new();
    };

    let empty_vec = Vec::new();
    let nodes = root
        .get("nodes")
        .and_then(|v| v.as_array())
        .unwrap_or(&empty_vec);
    let meshes = root
        .get("meshes")
        .and_then(|v| v.as_array())
        .unwrap_or(&empty_vec);
    let materials = root
        .get("materials")
        .and_then(|v| v.as_array())
        .unwrap_or(&empty_vec);
    let accessors = root
        .get("accessors")
        .and_then(|v| v.as_array())
        .unwrap_or(&empty_vec);

    let mut parts = Vec::new();
    for (node_idx, node) in nodes.iter().enumerate() {
        let Some(mesh_idx) = node
            .get("mesh")
            .and_then(|v| v.as_u64())
            .map(|v| v as usize)
        else {
            continue;
        };
        let Some(mesh) = meshes.get(mesh_idx) else {
            continue;
        };
        let part_idx = parts.len();
        let name = node
            .get("name")
            .and_then(|v| v.as_str())
            .or_else(|| mesh.get("name").and_then(|v| v.as_str()))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| format!("Part {}", part_idx + 1));

        let mut tri_count = 0usize;
        let mut color_hex: Option<String> = None;

        if let Some(primitives) = mesh.get("primitives").and_then(|v| v.as_array()) {
            for prim in primitives {
                if let Some(idx_acc) = prim.get("indices").and_then(|v| v.as_u64()) {
                    if let Some(cnt) = accessors
                        .get(idx_acc as usize)
                        .and_then(|a| a.get("count"))
                        .and_then(|c| c.as_u64())
                    {
                        tri_count += (cnt as usize) / 3;
                    }
                } else if let Some(pos_acc) = prim
                    .get("attributes")
                    .and_then(|a| a.get("POSITION"))
                    .and_then(|v| v.as_u64())
                {
                    if let Some(cnt) = accessors
                        .get(pos_acc as usize)
                        .and_then(|a| a.get("count"))
                        .and_then(|c| c.as_u64())
                    {
                        tri_count += (cnt as usize) / 3;
                    }
                }

                if color_hex.is_none() {
                    if let Some(mat_idx) = prim.get("material").and_then(|v| v.as_u64()) {
                        if let Some(factor) = materials
                            .get(mat_idx as usize)
                            .and_then(|m| m.get("pbrMetallicRoughness"))
                            .and_then(|p| p.get("baseColorFactor"))
                            .and_then(|f| f.as_array())
                        {
                            if factor.len() >= 3 {
                                let r = factor[0].as_f64().unwrap_or(0.6) as f32;
                                let g = factor[1].as_f64().unwrap_or(0.6) as f32;
                                let b = factor[2].as_f64().unwrap_or(0.6) as f32;
                                color_hex = Some(rgba_to_hex([r, g, b, 1.0]));
                            }
                        }
                    }
                }
            }
        }

        parts.push(AssemblyPart {
            id: format!("node-{node_idx}"),
            name,
            color_hex: color_hex.or_else(|| Some(rgba_to_hex(default_part_color(part_idx)))),
            triangle_count: tri_count,
            visible_by_default: true,
        });
    }

    parts
}
