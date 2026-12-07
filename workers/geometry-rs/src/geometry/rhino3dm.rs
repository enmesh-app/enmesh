use std::io::Cursor;

use anyhow::{bail, Result};
use image::{ImageFormat, Rgba, RgbaImage};

use crate::geometry::glb_writer::{default_part_color, rgba_to_hex, write_glb, GlbPart};
use crate::geometry::{
    summarize_triangles, AssemblyPart, CadSourceMetadata, DimensionsMm, ParsedGeometry, Triangle,
    Vec3,
};

const RHINO_MAGIC_PREFIX: &[u8] = b"3D Geometry File Format";
const TCODE_SHORT: u32 = 0x8000_0000;
const TCODE_ENDOFFILE: u32 = 0x7FFF_FFFF;
const TCODE_PROPERTIES_PREVIEWIMAGE: u32 = 0x2000_0001;
const TCODE_PROPERTIES_APPLICATION: u32 = 0x2000_0002;
const TCODE_PROPERTIES_NOTES: u32 = 0x2000_0003;
const TCODE_LAYER_RECORD: u32 = 0x2000_0021;
const TCODE_MESH_RECORD: u32 = 0x2000_0081;
const TCODE_BBOX_RECORD: u32 = 0x2000_0082;
const MAX_RHINO_CHUNKS: usize = 65_536;
const MAX_RHINO_TRIANGLES: usize = 5_000_000;
const MAX_PREVIEW_BYTES: usize = 16 * 1024 * 1024;
const MAX_DIB_DIM: u32 = 4096;

/// Parses a Rhino OpenNURBS (`.3dm`) binary file in pure Rust without C++ dependencies.
/// Extracts embedded preview PNG/DIB thumbnails, layer names, bounding-box dimensions,
/// and cached render meshes (emitting a web `.glb` derivative when mesh data is present).
pub fn parse_3dm(bytes: &[u8]) -> Result<ParsedGeometry> {
    if bytes.len() < 40 || !bytes.starts_with(RHINO_MAGIC_PREFIX) {
        bail!("invalid Rhino .3dm header");
    }

    let version_str = std::str::from_utf8(&bytes[32..40])
        .unwrap_or("")
        .trim()
        .to_string();
    let version_num: u32 = version_str.parse().unwrap_or(5);
    let is_64bit_len = version_num >= 5;

    let mut pos = 40usize;
    let mut chunks_seen = 0usize;
    let mut embedded_png: Option<Vec<u8>> = None;
    let mut layers: Vec<String> = Vec::new();
    let mut triangles: Vec<Triangle> = Vec::new();
    let mut explicit_bbox: Option<DimensionsMm> = None;
    let mut source_app: Option<String> = None;
    let mut notes: Option<String> = None;

    while pos + 8 <= bytes.len() {
        chunks_seen += 1;
        if chunks_seen > MAX_RHINO_CHUNKS {
            bail!("Rhino .3dm exceeds maximum chunk limit ({MAX_RHINO_CHUNKS})");
        }

        let typecode = u32::from_le_bytes(bytes[pos..pos + 4].try_into()?);
        pos += 4;

        if typecode == TCODE_ENDOFFILE {
            break;
        }

        if (typecode & TCODE_SHORT) != 0 {
            // Short chunk: 4-byte inline value, no payload body
            if pos + 4 > bytes.len() {
                break;
            }
            pos += 4;
            continue;
        }

        let chunk_len: usize = if is_64bit_len {
            if pos + 8 > bytes.len() {
                break;
            }
            let raw = i64::from_le_bytes(bytes[pos..pos + 8].try_into()?);
            pos += 8;
            if raw < 0 {
                bail!("negative Rhino .3dm chunk length");
            }
            raw as usize
        } else {
            if pos + 4 > bytes.len() {
                break;
            }
            let raw = i32::from_le_bytes(bytes[pos..pos + 4].try_into()?);
            pos += 4;
            if raw < 0 {
                bail!("negative Rhino .3dm chunk length");
            }
            raw as usize
        };

        let Some(end) = pos.checked_add(chunk_len) else {
            bail!("Rhino .3dm chunk length overflow");
        };
        if end > bytes.len() {
            break;
        }
        let payload = &bytes[pos..end];
        pos = end;

        match typecode {
            TCODE_PROPERTIES_PREVIEWIMAGE => {
                if embedded_png.is_none() {
                    embedded_png = extract_preview_png(payload);
                }
            }
            TCODE_PROPERTIES_APPLICATION => {
                if let Some(s) = decode_clean_text(payload) {
                    source_app = Some(s);
                }
            }
            TCODE_PROPERTIES_NOTES => {
                if let Some(s) = decode_clean_text(payload) {
                    notes = Some(s);
                }
            }
            TCODE_LAYER_RECORD => {
                if let Some(layer_name) = decode_clean_text(payload) {
                    if !layers.contains(&layer_name) {
                        layers.push(layer_name);
                    }
                }
            }
            TCODE_BBOX_RECORD => {
                if let Some(dims) = parse_bbox_payload(payload) {
                    explicit_bbox = Some(dims);
                }
            }
            TCODE_MESH_RECORD => {
                parse_mesh_payload(payload, &mut triangles)?;
            }
            _ => {
                // Fallback: detect embedded PNG preview inside OpenNURBS nested properties tables
                if embedded_png.is_none() && payload.len() <= MAX_PREVIEW_BYTES {
                    if let Some(png) = find_embedded_png(payload) {
                        embedded_png = Some(png);
                    }
                }
            }
        }
    }

    let mut parsed = if !triangles.is_empty() {
        let mut p = summarize_triangles(triangles, Some(true));
        let part_name = layers
            .first()
            .cloned()
            .unwrap_or_else(|| "Rhino Model".to_string());
        let color = default_part_color(0);
        p.web_derivative_glb = Some(write_glb(&[GlbPart {
            name: &part_name,
            triangles: &p.triangles,
            color_rgba: color,
        }])?);
        p.assembly_parts = vec![AssemblyPart {
            id: "node-0".to_string(),
            name: part_name,
            color_hex: Some(rgba_to_hex(color)),
            triangle_count: p.triangle_count,
            visible_by_default: true,
        }];
        p
    } else {
        ParsedGeometry {
            triangles: Vec::new(),
            dimensions_mm: explicit_bbox.clone(),
            triangle_count: 0,
            vertex_count: 0,
            volume_mm3: None,
            surface_area_mm2: None,
            canonical_mesh_hash: None,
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
        }
    };

    if parsed.dimensions_mm.is_none() {
        parsed.dimensions_mm = explicit_bbox;
    }
    parsed.embedded_thumbnail_png = embedded_png;
    parsed.layers = layers;
    parsed.cad_metadata = Some(CadSourceMetadata {
        source_app: Some(source_app.unwrap_or_else(|| "Rhino 3D".to_string())),
        format_version: if version_str.is_empty() {
            None
        } else {
            Some(format!("3DM v{version_str}"))
        },
        design_name: None,
        components: Vec::new(),
        notes,
    });

    Ok(parsed)
}

fn extract_preview_png(payload: &[u8]) -> Option<Vec<u8>> {
    if payload.len() > MAX_PREVIEW_BYTES {
        return None;
    }
    if let Some(png) = find_embedded_png(payload) {
        return Some(png);
    }
    // Check for uncompressed Windows DIB (BITMAPINFOHEADER, 40 bytes)
    if payload.len() >= 40 {
        let header_size = u32::from_le_bytes(payload[0..4].try_into().ok()?);
        if header_size == 40 {
            return decode_dib_to_png(payload);
        }
    }
    None
}

fn find_embedded_png(data: &[u8]) -> Option<Vec<u8>> {
    const PNG_SIG: &[u8] = b"\x89PNG\r\n\x1a\n";
    const IEND_CHUNK: &[u8] = b"IEND\xaeB`\x82";
    let start = data.windows(PNG_SIG.len()).position(|w| w == PNG_SIG)?;
    let tail = &data[start..];
    let iend_pos = tail.windows(IEND_CHUNK.len()).position(|w| w == IEND_CHUNK)?;
    let end = iend_pos + IEND_CHUNK.len();
    if end <= MAX_PREVIEW_BYTES {
        Some(tail[..end].to_vec())
    } else {
        None
    }
}

fn decode_dib_to_png(dib: &[u8]) -> Option<Vec<u8>> {
    let width = i32::from_le_bytes(dib[4..8].try_into().ok()?);
    let height_raw = i32::from_le_bytes(dib[8..12].try_into().ok()?);
    let bpp = u16::from_le_bytes(dib[14..16].try_into().ok()?);
    let compression = u32::from_le_bytes(dib[16..20].try_into().ok()?);

    if width <= 0 || height_raw == 0 || compression != 0 || !(bpp == 24 || bpp == 32) {
        return None;
    }
    let w = width as u32;
    let h = height_raw.unsigned_abs();
    if w > MAX_DIB_DIM || h > MAX_DIB_DIM {
        return None;
    }
    let top_down = height_raw < 0;
    let bytes_per_px = (bpp / 8) as usize;
    let row_stride = ((w as usize * bytes_per_px) + 3) & !3;
    let pixel_data = &dib[40..];
    if pixel_data.len() < row_stride.checked_mul(h as usize)? {
        return None;
    }

    let mut img = RgbaImage::new(w, h);
    for y in 0..h {
        let src_y = if top_down { y } else { h - 1 - y } as usize;
        let row = &pixel_data[src_y * row_stride..(src_y + 1) * row_stride];
        for x in 0..w {
            let off = (x as usize) * bytes_per_px;
            let b = row[off];
            let g = row[off + 1];
            let r = row[off + 2];
            let a = if bytes_per_px == 4 { row[off + 3] } else { 255 };
            img.put_pixel(x, y, Rgba([r, g, b, a]));
        }
    }

    let mut out = Vec::new();
    img.write_to(&mut Cursor::new(&mut out), ImageFormat::Png).ok()?;
    Some(out)
}

fn parse_bbox_payload(payload: &[u8]) -> Option<DimensionsMm> {
    if payload.len() < 48 {
        return None;
    }
    let mut vals = [0.0_f64; 6];
    for (i, slot) in vals.iter_mut().enumerate() {
        let v = f64::from_le_bytes(payload[i * 8..(i + 1) * 8].try_into().ok()?);
        if !v.is_finite() {
            return None;
        }
        *slot = v;
    }
    let round2 = |v: f64| (v * 100.0).round() / 100.0;
    Some(DimensionsMm {
        x: round2((vals[3] - vals[0]).abs()),
        y: round2((vals[4] - vals[1]).abs()),
        z: round2((vals[5] - vals[2]).abs()),
    })
}

/// Parses a compact binary render mesh record:
/// `[u32 vertex_count][f32x3 * vertex_count][u32 face_count][u32x4 * face_count]`
/// (where a triangle has `v2 == v3` and a quad has `v2 != v3`, matching OpenNURBS ON_MeshFace).
fn parse_mesh_payload(payload: &[u8], out: &mut Vec<Triangle>) -> Result<()> {
    if payload.len() < 8 {
        return Ok(());
    }
    let vcount = u32::from_le_bytes(payload[0..4].try_into()?) as usize;
    let verts_bytes = vcount
        .checked_mul(12)
        .ok_or_else(|| anyhow::anyhow!("Rhino mesh vertex count overflow"))?;
    let face_count_off = 4usize
        .checked_add(verts_bytes)
        .ok_or_else(|| anyhow::anyhow!("Rhino mesh offset overflow"))?;
    if face_count_off + 4 > payload.len() {
        return Ok(());
    }
    let fcount =
        u32::from_le_bytes(payload[face_count_off..face_count_off + 4].try_into()?) as usize;
    let faces_bytes = fcount
        .checked_mul(16)
        .ok_or_else(|| anyhow::anyhow!("Rhino mesh face count overflow"))?;
    let faces_start = face_count_off + 4;
    if faces_start.saturating_add(faces_bytes) > payload.len() {
        return Ok(());
    }
    if out.len().saturating_add(fcount.saturating_mul(2)) > MAX_RHINO_TRIANGLES {
        bail!("Rhino .3dm mesh exceeds safety limit ({MAX_RHINO_TRIANGLES} triangles)");
    }

    let mut verts = Vec::with_capacity(vcount);
    for i in 0..vcount {
        let off = 4 + i * 12;
        let x = f32::from_le_bytes(payload[off..off + 4].try_into()?);
        let y = f32::from_le_bytes(payload[off + 4..off + 8].try_into()?);
        let z = f32::from_le_bytes(payload[off + 8..off + 12].try_into()?);
        verts.push(Vec3::new(x, y, z));
    }

    for i in 0..fcount {
        let off = faces_start + i * 16;
        let i0 = u32::from_le_bytes(payload[off..off + 4].try_into()?) as usize;
        let i1 = u32::from_le_bytes(payload[off + 4..off + 8].try_into()?) as usize;
        let i2 = u32::from_le_bytes(payload[off + 8..off + 12].try_into()?) as usize;
        let i3 = u32::from_le_bytes(payload[off + 12..off + 16].try_into()?) as usize;
        let (Some(&a), Some(&b), Some(&c)) = (verts.get(i0), verts.get(i1), verts.get(i2)) else {
            continue;
        };
        out.push(Triangle { a, b, c });
        if i3 != i2 {
            if let Some(&d) = verts.get(i3) {
                out.push(Triangle { a, b: c, c: d });
            }
        }
    }

    Ok(())
}

fn decode_clean_text(payload: &[u8]) -> Option<String> {
    if payload.is_empty() || payload.len() > 8192 {
        return None;
    }
    let text = std::str::from_utf8(payload).ok()?.trim_matches('\0').trim();
    if text.is_empty() {
        None
    } else {
        Some(text.to_string())
    }
}
