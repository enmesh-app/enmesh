use std::io::{Cursor, Read};

use anyhow::{bail, Context, Result};
use quick_xml::events::Event;
use quick_xml::Reader;
use serde_json::Value;
use zip::ZipArchive;

use crate::archive::{
    sanitize_archive_inner_path, validate_member_bounds, MAX_ARCHIVE_MEMBERS,
    MAX_MEMBER_UNCOMPRESSED_BYTES,
};
use crate::geometry::{parse_format_bytes, AssemblyPart, CadSourceMetadata, ParsedGeometry};

const MAX_MANIFEST_BYTES: u64 = 4 * 1024 * 1024;
const MAX_THUMBNAIL_BYTES: u64 = 16 * 1024 * 1024;
const MAX_NESTED_F3D_BYTES: u64 = 64 * 1024 * 1024;

/// Parses Autodesk Fusion 360 `.f3d` and `.f3z` ZIP containers safely in place without
/// unpacking to read-only storage. Extracts embedded preview PNGs, design metadata from
/// `Manifest.dat`, component manifests, and any embedded mesh previews.
pub fn parse_fusion(bytes: &[u8]) -> Result<ParsedGeometry> {
    parse_fusion_inner(bytes, 0)
}

fn parse_fusion_inner(bytes: &[u8], depth: usize) -> Result<ParsedGeometry> {
    let mut archive =
        ZipArchive::new(Cursor::new(bytes)).context("invalid Fusion .f3d/.f3z ZIP container")?;

    if archive.len() > MAX_ARCHIVE_MEMBERS {
        bail!(
            "Fusion archive exceeds maximum member limit ({} > {MAX_ARCHIVE_MEMBERS})",
            archive.len()
        );
    }

    let mut preview_png: Option<Vec<u8>> = None;
    let mut preview_priority: u8 = 0;
    let mut design_name: Option<String> = None;
    let mut format_version: Option<String> = None;
    let mut components: Vec<String> = Vec::new();
    let mut embedded_mesh: Option<ParsedGeometry> = None;
    let mut nested_f3d_bytes: Option<Vec<u8>> = None;

    for idx in 0..archive.len() {
        let mut entry = archive.by_index(idx)?;
        if entry.is_dir() {
            continue;
        }
        let raw_name = entry.name()?.into_owned();
        let Some(clean_path) = sanitize_archive_inner_path(&raw_name)? else {
            continue;
        };
        validate_member_bounds(entry.compressed_size(), entry.size())?;

        let lower = clean_path.to_ascii_lowercase();

        // 1. Embedded preview PNG (prefer Previews/Thumbnail.png > *thumbnail*.png > any *.png)
        if lower.ends_with(".png") && entry.size() <= MAX_THUMBNAIL_BYTES {
            let prio = if lower.ends_with("previews/thumbnail.png") {
                3
            } else if lower.contains("thumbnail") || lower.contains("preview") {
                2
            } else {
                1
            };
            if prio > preview_priority {
                let png = read_bounded(&mut entry, MAX_THUMBNAIL_BYTES)?;
                if png.starts_with(b"\x89PNG\r\n\x1a\n") {
                    preview_png = Some(png);
                    preview_priority = prio;
                }
            }
            continue;
        }

        // 2. Design manifest (Manifest.dat / Manifest.json / Manifest.xml)
        if (lower.ends_with("manifest.dat")
            || lower.ends_with("manifest.json")
            || lower.ends_with("manifest.xml"))
            && entry.size() <= MAX_MANIFEST_BYTES
        {
            let raw = read_bounded(&mut entry, MAX_MANIFEST_BYTES)?;
            if let Ok(text) = std::str::from_utf8(&raw) {
                parse_fusion_manifest(
                    text,
                    &mut design_name,
                    &mut format_version,
                    &mut components,
                );
            }
            continue;
        }

        // 3. Distributed .f3z archive referencing nested .f3d component designs
        if lower.ends_with(".f3d") {
            let comp_name = clean_path
                .rsplit('/')
                .next()
                .unwrap_or(&clean_path)
                .trim_end_matches(".f3d")
                .trim_end_matches(".F3D")
                .to_string();
            if !comp_name.is_empty() && !components.contains(&comp_name) {
                components.push(comp_name);
            }
            if depth == 0 && nested_f3d_bytes.is_none() && entry.size() <= MAX_NESTED_F3D_BYTES {
                nested_f3d_bytes = Some(read_bounded(&mut entry, MAX_NESTED_F3D_BYTES)?);
            }
            continue;
        }

        // 4. Optional embedded mesh preview (.stl / .obj / .3mf)
        if embedded_mesh.is_none() && entry.size() <= MAX_MEMBER_UNCOMPRESSED_BYTES {
            let mesh_fmt = if lower.ends_with(".stl") {
                Some("stl")
            } else if lower.ends_with(".obj") {
                Some("obj")
            } else if lower.ends_with(".3mf") {
                Some("3mf")
            } else {
                None
            };
            if let Some(fmt) = mesh_fmt {
                let mesh_bytes = read_bounded(&mut entry, MAX_MEMBER_UNCOMPRESSED_BYTES)?;
                if let Ok(parsed) = parse_format_bytes(fmt, &mesh_bytes) {
                    if !parsed.triangles.is_empty() {
                        embedded_mesh = Some(parsed);
                    }
                }
            }
        }
    }

    // For .f3z containers, extract nested .f3d metadata and fallback mesh geometry independently
    // of whether an outer preview PNG was already found, while keeping outer assets if present.
    if depth == 0
        && (preview_png.is_none()
            || design_name.is_none()
            || format_version.is_none()
            || embedded_mesh.is_none())
    {
        if let Some(nested) = nested_f3d_bytes {
            if let Ok(mut child) = parse_fusion_inner(&nested, depth + 1) {
                if preview_png.is_none() {
                    preview_png = child.embedded_thumbnail_png.take();
                }
                if design_name.is_none() {
                    design_name = child.cad_metadata.as_ref().and_then(|m| m.design_name.clone());
                }
                if format_version.is_none() {
                    format_version = child
                        .cad_metadata
                        .as_ref()
                        .and_then(|m| m.format_version.clone());
                }
                if let Some(meta) = child.cad_metadata.take() {
                    for comp in meta.components {
                        if !components.contains(&comp) {
                            components.push(comp);
                        }
                    }
                }
                if embedded_mesh.is_none() && !child.triangles.is_empty() {
                    embedded_mesh = Some(child);
                }
            }
        }
    }

    let mut result = embedded_mesh.unwrap_or(ParsedGeometry {
        triangles: Vec::new(),
        dimensions_mm: None,
        triangle_count: 0,
        vertex_count: 0,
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

    if preview_png.is_some() {
        result.embedded_thumbnail_png = preview_png;
    }
    if result.assembly_parts.is_empty() && !components.is_empty() {
        result.assembly_parts = components
            .iter()
            .enumerate()
            .map(|(idx, name)| AssemblyPart {
                id: format!("component-{idx}"),
                name: name.clone(),
                color_hex: None,
                triangle_count: 0,
                visible_by_default: true,
            })
            .collect();
    }
    result.cad_metadata = Some(CadSourceMetadata {
        source_app: Some("Autodesk Fusion".to_string()),
        format_version,
        design_name,
        components,
        notes: None,
    });

    Ok(result)
}

fn read_bounded<R: Read>(reader: &mut R, max_bytes: u64) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    reader
        .take(max_bytes.saturating_add(1))
        .read_to_end(&mut out)?;
    if out.len() as u64 > max_bytes {
        bail!("Fusion archive member exceeded maximum allowed size ({max_bytes} bytes)");
    }
    Ok(out)
}

fn parse_fusion_manifest(
    text: &str,
    design_name: &mut Option<String>,
    format_version: &mut Option<String>,
    components: &mut Vec<String>,
) {
    let trimmed = text.trim();
    if trimmed.starts_with('{') {
        if let Ok(json) = serde_json::from_str::<Value>(trimmed) {
            if design_name.is_none() {
                *design_name = json
                    .get("name")
                    .or_else(|| json.get("designName"))
                    .or_else(|| json.get("title"))
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned);
            }
            if format_version.is_none() {
                *format_version = json
                    .get("version")
                    .or_else(|| json.get("applicationVersion"))
                    .or_else(|| json.get("fusionVersion"))
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned);
            }
            for key in ["components", "references", "assets"] {
                if let Some(arr) = json.get(key).and_then(|v| v.as_array()) {
                    for item in arr {
                        let cname = item
                            .as_str()
                            .or_else(|| item.get("name").and_then(|v| v.as_str()))
                            .map(str::trim)
                            .filter(|s| !s.is_empty());
                        if let Some(name) = cname {
                            if !components.iter().any(|c| c == name) {
                                components.push(name.to_string());
                            }
                        }
                    }
                }
            }
            return;
        }
    }

    if trimmed.starts_with('<') {
        let mut reader = Reader::from_str(trimmed);
        reader.config_mut().trim_text(false);
        let mut current_text = String::new();
        loop {
            match reader.read_event() {
                Ok(Event::Start(e)) | Ok(Event::Empty(e)) => {
                    let current_tag = e.name().as_ref().to_ascii_lowercase();
                    current_text.clear();
                    for attr in e.attributes().flatten() {
                        let key = attr.key.as_ref().to_ascii_lowercase();
                        let val = attr.value.as_ref().trim().to_string();
                        if val.is_empty() {
                            continue;
                        }
                        if (current_tag.contains("component") || current_tag.contains("occurrence"))
                            && key == "name"
                            && !components.contains(&val)
                        {
                            components.push(val);
                        } else if design_name.is_none()
                            && (current_tag.contains("design") || current_tag.contains("asset"))
                            && key == "name"
                        {
                            *design_name = Some(val);
                        } else if format_version.is_none() && key == "version" {
                            *format_version = Some(val);
                        }
                    }
                }
                Ok(Event::Text(t)) => {
                    current_text.push_str(t.as_ref());
                }
                Ok(Event::GeneralRef(reference)) => {
                    let encoded = format!("&{};", reference.as_ref());
                    if let Ok(decoded) = quick_xml::escape::unescape(&encoded) {
                        current_text.push_str(&decoded);
                    }
                }
                Ok(Event::End(e)) => {
                    let current_tag = e.name().as_ref().to_ascii_lowercase();
                    let val = current_text.trim().to_string();
                    current_text.clear();
                    if val.is_empty() {
                        continue;
                    }
                    if design_name.is_none() && matches!(current_tag.as_str(), "name" | "designname")
                    {
                        *design_name = Some(val);
                    } else if format_version.is_none()
                        && matches!(current_tag.as_str(), "version" | "applicationversion")
                    {
                        *format_version = Some(val);
                    } else if current_tag == "component" && !components.contains(&val) {
                        components.push(val);
                    }
                }
                Ok(Event::Eof) | Err(_) => break,
                _ => {}
            }
        }
    }
}

#[cfg(test)]
mod xml_upgrade_tests {
    use super::parse_fusion_manifest;

    #[test]
    fn escaped_design_name_keeps_complete_text() {
        let mut design = None;
        let mut version = None;
        let mut components = Vec::new();
        parse_fusion_manifest(
            "<design><name>A &amp; B&#32;C</name><component name=\"gear\"/>  </design>",
            &mut design,
            &mut version,
            &mut components,
        );
        assert_eq!(design.as_deref(), Some("A & B C"));
        assert_eq!(components, ["gear"]);
    }
}
