use std::io::{Cursor, Read};

use anyhow::{bail, Context, Result};
use quick_xml::events::Event;
use quick_xml::Reader;
use serde_json::Value;
use zip::ZipArchive;

use crate::archive::{
    validate_member_bounds, MAX_ARCHIVE_MEMBERS, MAX_MEMBER_UNCOMPRESSED_BYTES,
};

use super::{summarize_triangles, FilamentSlot, ParsedGeometry, PlateMetadata, Triangle, Vec3};

const MAX_3MF_THUMBNAIL_BYTES: u64 = 16 * 1024 * 1024;
const MAX_3MF_META_BYTES: u64 = 8 * 1024 * 1024;

fn read_bounded_bytes<R: Read>(reader: R, max_bytes: u64) -> Result<Vec<u8>> {
    let mut buf = Vec::new();
    reader
        .take(max_bytes.saturating_add(1))
        .read_to_end(&mut buf)?;
    if buf.len() as u64 > max_bytes {
        bail!("3MF member exceeded maximum allowed size ({max_bytes} bytes)");
    }
    Ok(buf)
}

/// Full 3MF parser supporting core `3D/3dmodel.model` XML meshes plus Bambu Studio / OrcaSlicer /
/// PrusaSlicer multi-plate metadata, filament slots, print estimates, and embedded thumbnails.
pub fn parse_3mf(bytes: &[u8]) -> Result<ParsedGeometry> {
    let mut archive = ZipArchive::new(Cursor::new(bytes)).context("failed to open 3MF container")?;
    if archive.len() > MAX_ARCHIVE_MEMBERS {
        bail!(
            "3MF archive exceeds maximum member limit ({} > {MAX_ARCHIVE_MEMBERS})",
            archive.len()
        );
    }

    let mut all_triangles: Vec<Triangle> = Vec::new();
    let mut plates: Vec<PlateMetadata> = Vec::new();
    let mut filaments: Vec<FilamentSlot> = Vec::new();
    let mut slicer_name: Option<String> = None;
    let mut embedded_thumbnail_png: Option<Vec<u8>> = None;

    let entry_names: Vec<String> = (0..archive.len())
        .filter_map(|i| {
            archive
                .by_index(i)
                .ok()
                .and_then(|e| e.name().ok().map(|n| n.into_owned()))
        })
        .collect();

    for name in &entry_names {
        let lower = name.to_ascii_lowercase();

        // 1. Parse core & sub-object 3MF XML meshes
        if lower.ends_with(".model") {
            if let Ok(entry) = archive.by_name(name) {
                validate_member_bounds(entry.compressed_size(), entry.size())?;
                let raw = read_bounded_bytes(entry, MAX_MEMBER_UNCOMPRESSED_BYTES)?;
                if let Ok(xml) = String::from_utf8(raw) {
                    let (mut tris, maybe_app) = parse_3mf_model_xml(&xml);
                    all_triangles.append(&mut tris);
                    if slicer_name.is_none() {
                        slicer_name = maybe_app;
                    }
                }
            }
        }

        // 2. Embedded thumbnail (Bambu/Orca plate_1.png or standard Thumbnail/thumbnail.png)
        if embedded_thumbnail_png.is_none()
            && (lower == "metadata/plate_1.png"
                || lower == "metadata/thumbnail.png"
                || lower == "thumbnail/thumbnail.png")
        {
            if let Ok(entry) = archive.by_name(name) {
                validate_member_bounds(entry.compressed_size(), entry.size())?;
                let buf = read_bounded_bytes(entry, MAX_3MF_THUMBNAIL_BYTES)?;
                if !buf.is_empty() {
                    embedded_thumbnail_png = Some(buf);
                }
            }
        }

        // 3. Bambu Studio / OrcaSlicer plate JSON files (Metadata/plate_1.json, plate_2.json, ...)
        if lower.starts_with("metadata/plate_") && lower.ends_with(".json") {
            let plate_num = lower
                .trim_start_matches("metadata/plate_")
                .trim_end_matches(".json")
                .parse::<i32>()
                .unwrap_or((plates.len() + 1) as i32);

            if let Ok(entry) = archive.by_name(name) {
                validate_member_bounds(entry.compressed_size(), entry.size())?;
                let raw = read_bounded_bytes(entry, MAX_3MF_META_BYTES)?;
                if let Ok(json) = serde_json::from_slice::<Value>(&raw) {
                        let filament_colors = json
                            .get("filament_colors")
                            .and_then(|v| v.as_array())
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|c| c.as_str().map(String::from))
                                    .collect::<Vec<_>>()
                            });
                        plates.push(PlateMetadata {
                            index: plate_num,
                            name: json
                                .get("name")
                                .and_then(|v| v.as_str())
                                .map(String::from)
                                .or_else(|| Some(format!("Plate {plate_num}"))),
                            object_count: json
                                .get("bbox_objects")
                                .and_then(|v| v.as_array())
                                .map(|a| a.len() as i32),
                            print_time_seconds: json
                                .get("prediction")
                                .and_then(|v| v.as_f64()),
                            filament_grams: json.get("weight").and_then(|v| v.as_f64()),
                            filament_colors,
                        });
                    }
                }
            }

        // 4. Bambu / Orca slice_info.config XML (plate estimates & filament weights)
        if lower == "metadata/slice_info.config" {
            if let Ok(entry) = archive.by_name(name) {
                validate_member_bounds(entry.compressed_size(), entry.size())?;
                let raw = read_bounded_bytes(entry, MAX_3MF_META_BYTES)?;
                if let Ok(xml) = String::from_utf8(raw) {
                    let (mut slice_plates, mut slice_filaments) = parse_slice_info_xml(&xml);
                    if plates.is_empty() {
                        plates.append(&mut slice_plates);
                    }
                    filaments.append(&mut slice_filaments);
                }
            }
        }
    }

    plates.sort_by_key(|p| p.index);

    let mut summary = summarize_triangles(all_triangles, Some(true));
    summary.plates = plates;
    summary.filaments = filaments;
    summary.slicer_name = slicer_name;
    summary.embedded_thumbnail_png = embedded_thumbnail_png;
    Ok(summary)
}

fn parse_3mf_model_xml(xml: &str) -> (Vec<Triangle>, Option<String>) {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(false);

    let mut buf = Vec::new();
    let mut current_vertices: Vec<Vec3> = Vec::new();
    let mut triangles: Vec<Triangle> = Vec::new();
    let mut in_application_meta = false;
    let mut slicer_name: Option<String> = None;
    let mut application_text = String::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                let name = e.local_name();
                match name.as_ref() {
                    "mesh" => current_vertices.clear(),
                    "vertex" => {
                        let mut x = 0.0_f32;
                        let mut y = 0.0_f32;
                        let mut z = 0.0_f32;
                        for attr in e.attributes().flatten() {
                            let val = attr.value.as_ref();
                            match attr.key.as_ref() {
                                "x" => x = val.parse().unwrap_or(0.0),
                                "y" => y = val.parse().unwrap_or(0.0),
                                "z" => z = val.parse().unwrap_or(0.0),
                                _ => {}
                            }
                        }
                        current_vertices.push(Vec3::new(x, y, z));
                    }
                    "triangle" => {
                        let mut v1 = 0usize;
                        let mut v2 = 0usize;
                        let mut v3 = 0usize;
                        for attr in e.attributes().flatten() {
                            let val = attr.value.as_ref();
                            match attr.key.as_ref() {
                                "v1" => v1 = val.parse().unwrap_or(0),
                                "v2" => v2 = val.parse().unwrap_or(0),
                                "v3" => v3 = val.parse().unwrap_or(0),
                                _ => {}
                            }
                        }
                        if v1 < current_vertices.len()
                            && v2 < current_vertices.len()
                            && v3 < current_vertices.len()
                        {
                            triangles.push(Triangle {
                                a: current_vertices[v1],
                                b: current_vertices[v2],
                                c: current_vertices[v3],
                            });
                        }
                    }
                    "metadata" => {
                        for attr in e.attributes().flatten() {
                            if attr.key.as_ref() == "name" && attr.value.as_ref() == "Application" {
                                in_application_meta = true;
                                application_text.clear();
                            }
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Text(e)) if in_application_meta => {
                application_text.push_str(e.as_ref());
            }
            Ok(Event::GeneralRef(reference)) if in_application_meta => {
                let encoded = format!("&{};", reference.as_ref());
                if let Ok(decoded) = quick_xml::escape::unescape(&encoded) {
                    application_text.push_str(&decoded);
                }
            }
            Ok(Event::End(ref e)) if e.local_name().as_ref() == "metadata" => {
                if in_application_meta && !application_text.trim().is_empty() {
                    slicer_name = Some(application_text.trim().to_string());
                }
                in_application_meta = false;
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
        buf.clear();
    }

    (triangles, slicer_name)
}

fn parse_slice_info_xml(xml: &str) -> (Vec<PlateMetadata>, Vec<FilamentSlot>) {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut buf = Vec::new();
    let mut plates = Vec::new();
    let mut filaments = Vec::new();
    let mut current_plate: Option<PlateMetadata> = None;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => match e.local_name().as_ref() {
                "plate" => {
                    current_plate = Some(PlateMetadata {
                        index: (plates.len() + 1) as i32,
                        name: None,
                        object_count: None,
                        print_time_seconds: None,
                        filament_grams: None,
                        filament_colors: None,
                    });
                }
                "metadata" => {
                    if let Some(ref mut plate) = current_plate {
                        let mut key = String::new();
                        let mut value = String::new();
                        for attr in e.attributes().flatten() {
                            match attr.key.as_ref() {
                                "key" => key = attr.value.as_ref().to_owned(),
                                "value" => value = attr.value.as_ref().to_owned(),
                                _ => {}
                            }
                        }
                        match key.as_str() {
                            "index" => {
                                if let Ok(idx) = value.parse() {
                                    plate.index = idx;
                                }
                            }
                            "prediction" => {
                                plate.print_time_seconds = value.parse().ok();
                            }
                            "weight" => {
                                plate.filament_grams = value.parse().ok();
                            }
                            _ => {}
                        }
                    }
                }
                "filament" => {
                    let mut slot = FilamentSlot {
                        slot: None,
                        material_type: None,
                        color: None,
                        used_grams: None,
                    };
                    for attr in e.attributes().flatten() {
                        let val = attr.value.as_ref().to_owned();
                        match attr.key.as_ref() {
                            "id" => slot.slot = val.parse().ok(),
                            "type" => slot.material_type = Some(val),
                            "color" => slot.color = Some(val),
                            "used_g" => slot.used_grams = val.parse().ok(),
                            _ => {}
                        }
                    }
                    filaments.push(slot);
                }
                _ => {}
            },
            Ok(Event::End(ref e)) if e.local_name().as_ref() == "plate" => {
                if let Some(p) = current_plate.take() {
                    plates.push(p);
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
        buf.clear();
    }

    (plates, filaments)
}

#[cfg(test)]
mod xml_upgrade_tests {
    use super::parse_3mf_model_xml;

    #[test]
    fn escaped_application_name_keeps_complete_text() {
        let xml =
            "<model><metadata name=\"Application\">Orca &amp; Bambu&#32;Studio</metadata></model>";
        let (_, application) = parse_3mf_model_xml(xml);
        assert_eq!(application.as_deref(), Some("Orca & Bambu Studio"));
    }
}
