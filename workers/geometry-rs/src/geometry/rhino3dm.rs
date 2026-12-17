use std::io::{Cursor, Read};

use anyhow::{bail, Result};
use flate2::read::ZlibDecoder;
use image::{ImageFormat, Rgba, RgbaImage};

use crate::geometry::glb_writer::{default_part_color, rgba_to_hex, write_glb, GlbPart};
use crate::geometry::{
    summarize_triangles, AssemblyPart, CadSourceMetadata, DimensionsMm, ParsedGeometry, Triangle,
    Vec3,
};

// Official OpenNURBS 3DM header and TCODE constants (opennurbs_3dm.h)
const RHINO_START_HEADER_LEN: usize = 32;
const RHINO_MAGIC_PREFIX: &[u8] = b"3D Geometry File Format";

const TCODE_SHORT: u32 = 0x8000_0000;
const TCODE_CRC: u32 = 0x0000_8000;
const TCODE_ENDOFFILE: u32 = 0x0000_7FFF;
const TCODE_ENDOFTABLE: u32 = 0xFFFF_FFFF;

const TCODE_TABLE: u32 = 0x1000_0000;
const TCODE_TABLEREC: u32 = 0x2000_0000;
const TCODE_OPENNURBS_OBJECT: u32 = 0x0002_0000;
const TCODE_GEOMETRY: u32 = 0x0010_0000;

const TCODE_LAYER_TABLE: u32 = TCODE_TABLE | 0x0011;
const TCODE_OBJECT_TABLE: u32 = TCODE_TABLE | 0x0013;
const TCODE_PROPERTIES_TABLE: u32 = TCODE_TABLE | 0x0014;

const TCODE_PROPERTIES_NOTES: u32 = TCODE_TABLEREC | TCODE_CRC | 0x0022;
const TCODE_PROPERTIES_PREVIEWIMAGE: u32 = TCODE_TABLEREC | TCODE_CRC | 0x0023;
const TCODE_PROPERTIES_APPLICATION: u32 = TCODE_TABLEREC | TCODE_CRC | 0x0024;
const TCODE_PROPERTIES_COMPRESSED_PREVIEWIMAGE: u32 = TCODE_TABLEREC | TCODE_CRC | 0x0025;

const TCODE_LAYER_RECORD: u32 = TCODE_TABLEREC | TCODE_CRC | 0x0050;
const TCODE_OBJECT_RECORD: u32 = TCODE_TABLEREC | TCODE_CRC | 0x0070;

const TCODE_OPENNURBS_CLASS: u32 = TCODE_OPENNURBS_OBJECT | 0x7FFA;
const TCODE_OPENNURBS_CLASS_DATA: u32 = TCODE_OPENNURBS_OBJECT | TCODE_CRC | 0x7FFC;
const TCODE_MESH_OBJECT: u32 = TCODE_GEOMETRY | 0x0015;

const MAX_RHINO_CHUNKS: usize = 65_536;
const MAX_RHINO_TRIANGLES: usize = 5_000_000;
const MAX_PREVIEW_BYTES: usize = 16 * 1024 * 1024;
const MAX_DIB_DIM: u32 = 4096;

#[derive(Default)]
struct RhinoExtractState {
    chunks_seen: usize,
    embedded_png: Option<Vec<u8>>,
    layers: Vec<String>,
    triangles: Vec<Triangle>,
    explicit_bbox: Option<DimensionsMm>,
    source_app: Option<String>,
    notes: Option<String>,
}

/// Parses a Rhino OpenNURBS (`.3dm`) binary file in pure Rust following the OpenNURBS
/// 32-byte start header and nested table chunk stream specification.
/// Extracts embedded PNG/DIB preview thumbnails, application metadata, layer names,
/// bounding-box dimensions, and render meshes (emitting a web `.glb` derivative).
pub fn parse_3dm(bytes: &[u8]) -> Result<ParsedGeometry> {
    if bytes.len() < RHINO_START_HEADER_LEN || !bytes.starts_with(RHINO_MAGIC_PREFIX) {
        bail!("invalid Rhino .3dm header");
    }

    // OpenNURBS start header is 32 bytes: 24-byte banner + 8-byte ASCII version at 24..32.
    let version_str = std::str::from_utf8(&bytes[24..32])
        .unwrap_or("")
        .trim()
        .to_string();
    let version_num: u32 = version_str.parse().unwrap_or(5);
    let is_64bit_len = version_num >= 5;

    let mut state = RhinoExtractState::default();
    walk_chunks(
        &bytes[RHINO_START_HEADER_LEN..],
        is_64bit_len,
        0,
        &mut state,
    )?;

    let mut parsed = if !state.triangles.is_empty() {
        let mut p = summarize_triangles(state.triangles, Some(true));
        let part_name = state
            .layers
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
            dimensions_mm: state.explicit_bbox.clone(),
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
        }
    };

    if parsed.dimensions_mm.is_none() {
        parsed.dimensions_mm = state.explicit_bbox;
    }
    parsed.embedded_thumbnail_png = state.embedded_png;
    parsed.layers = state.layers;
    parsed.cad_metadata = Some(CadSourceMetadata {
        source_app: Some(state.source_app.unwrap_or_else(|| "Rhino 3D".to_string())),
        format_version: if version_str.is_empty() {
            None
        } else {
            Some(format!("3DM v{version_str}"))
        },
        design_name: None,
        components: Vec::new(),
        notes: state.notes,
    });

    Ok(parsed)
}

fn walk_chunks(
    stream: &[u8],
    is_64bit_len: bool,
    depth: usize,
    state: &mut RhinoExtractState,
) -> Result<()> {
    if depth > 8 {
        return Ok(());
    }
    let mut pos = 0usize;
    while pos + 4 <= stream.len() {
        state.chunks_seen += 1;
        if state.chunks_seen > MAX_RHINO_CHUNKS {
            bail!("Rhino .3dm exceeds maximum chunk limit ({MAX_RHINO_CHUNKS})");
        }

        let typecode = u32::from_le_bytes(stream[pos..pos + 4].try_into()?);
        pos += 4;

        if typecode == TCODE_ENDOFFILE || typecode == TCODE_ENDOFTABLE {
            break;
        }

        if (typecode & TCODE_SHORT) != 0 {
            if pos + 4 > stream.len() {
                break;
            }
            pos += 4;
            continue;
        }

        let chunk_len: usize = if is_64bit_len {
            if pos + 8 > stream.len() {
                break;
            }
            let raw = i64::from_le_bytes(stream[pos..pos + 8].try_into()?);
            pos += 8;
            if raw < 0 {
                bail!("negative Rhino .3dm chunk length");
            }
            raw as usize
        } else {
            if pos + 4 > stream.len() {
                break;
            }
            let raw = i32::from_le_bytes(stream[pos..pos + 4].try_into()?);
            pos += 4;
            if raw < 0 {
                bail!("negative Rhino .3dm chunk length");
            }
            raw as usize
        };

        let Some(end) = pos.checked_add(chunk_len) else {
            bail!("Rhino .3dm chunk length overflow");
        };
        if end > stream.len() {
            break;
        }
        let raw_body = &stream[pos..end];
        pos = end;

        // OpenNURBS chunks with TCODE_CRC carry a 4-byte trailing CRC32
        let payload = if (typecode & TCODE_CRC) != 0 && raw_body.len() >= 4 {
            &raw_body[..raw_body.len() - 4]
        } else {
            raw_body
        };

        match typecode {
            TCODE_PROPERTIES_TABLE | TCODE_LAYER_TABLE | TCODE_OBJECT_TABLE => {
                walk_chunks(payload, is_64bit_len, depth + 1, state)?;
            }
            TCODE_PROPERTIES_PREVIEWIMAGE => {
                if state.embedded_png.is_none() {
                    state.embedded_png = extract_preview_png(payload);
                }
            }
            TCODE_PROPERTIES_COMPRESSED_PREVIEWIMAGE => {
                if state.embedded_png.is_none() {
                    state.embedded_png = extract_compressed_preview_png(payload);
                }
            }
            TCODE_PROPERTIES_APPLICATION => {
                if let Some(app) = parse_application_record(payload) {
                    state.source_app = Some(app);
                }
            }
            TCODE_PROPERTIES_NOTES => {
                if let Some(notes) = parse_notes_record(payload) {
                    state.notes = Some(notes);
                }
            }
            TCODE_LAYER_RECORD => {
                if let Some(layer_name) =
                    parse_layer_record(payload, is_64bit_len, depth + 1, &mut state.chunks_seen)?
                {
                    if !state.layers.contains(&layer_name) {
                        state.layers.push(layer_name);
                    }
                }
            }
            TCODE_OBJECT_RECORD | TCODE_OPENNURBS_CLASS => {
                walk_chunks(payload, is_64bit_len, depth + 1, state)?;
            }
            TCODE_OPENNURBS_CLASS_DATA | TCODE_MESH_OBJECT => {
                parse_mesh_or_bbox_chunk(payload, state)?;
            }
            _ => {}
        }
    }
    Ok(())
}

/// Decodes OpenNURBS `ON_3dmApplication::Read` (`[u8 major][u8 minor][ON_String/ON_wString name]`).
fn parse_application_record(payload: &[u8]) -> Option<String> {
    if payload.len() >= 6 {
        // OpenNURBS chunk version header (major, minor) followed by length-prefixed string
        if let Some((name, _)) = read_on_string(&payload[2..]) {
            return Some(name);
        }
    }
    decode_clean_text(payload)
}

fn parse_notes_record(payload: &[u8]) -> Option<String> {
    if payload.len() >= 10 {
        // ON_3dmNotes: [u8 major][u8 minor][...flags][ON_wString notes]
        if let Some((notes, _)) = read_on_string(&payload[2..]) {
            return Some(notes);
        }
    }
    decode_clean_text(payload)
}

/// Decodes `TCODE_LAYER_RECORD` (`ON_Layer` inside `TCODE_OPENNURBS_CLASS` or direct record).
fn parse_layer_record(
    payload: &[u8],
    is_64bit_len: bool,
    depth: usize,
    chunks_seen: &mut usize,
) -> Result<Option<String>> {
    // Check if payload wraps an ON_Layer inside nested TCODE_OPENNURBS_CLASS chunks
    if payload.len() >= 12 {
        let first_tc = u32::from_le_bytes(payload[0..4].try_into()?);
        if first_tc == TCODE_OPENNURBS_CLASS {
            let mut sub_layers = Vec::new();
            walk_layer_class_chunks(payload, is_64bit_len, depth, chunks_seen, &mut sub_layers)?;
            if let Some(name) = sub_layers.into_iter().next() {
                return Ok(Some(name));
            }
        }
    }
    Ok(parse_on_layer_data(payload))
}

fn walk_layer_class_chunks(
    stream: &[u8],
    is_64bit_len: bool,
    depth: usize,
    chunks_seen: &mut usize,
    layers: &mut Vec<String>,
) -> Result<()> {
    if depth > 8 {
        bail!("Rhino .3dm layer class hierarchy exceeds maximum nesting depth (8)");
    }
    let mut pos = 0usize;
    while pos + 4 <= stream.len() {
        *chunks_seen += 1;
        if *chunks_seen > MAX_RHINO_CHUNKS {
            bail!("Rhino .3dm exceeds maximum chunk limit ({MAX_RHINO_CHUNKS})");
        }
        let tc = u32::from_le_bytes(stream[pos..pos + 4].try_into()?);
        pos += 4;
        if (tc & TCODE_SHORT) != 0 {
            pos = pos.saturating_add(4);
            continue;
        }
        let len = if is_64bit_len {
            if pos + 8 > stream.len() {
                break;
            }
            let v = i64::from_le_bytes(stream[pos..pos + 8].try_into()?);
            pos += 8;
            if v < 0 {
                break;
            }
            v as usize
        } else {
            if pos + 4 > stream.len() {
                break;
            }
            let v = i32::from_le_bytes(stream[pos..pos + 4].try_into()?);
            pos += 4;
            if v < 0 {
                break;
            }
            v as usize
        };
        if pos.saturating_add(len) > stream.len() {
            break;
        }
        let raw = &stream[pos..pos + len];
        pos += len;
        let payload = if (tc & TCODE_CRC) != 0 && raw.len() >= 4 {
            &raw[..raw.len() - 4]
        } else {
            raw
        };
        if tc == TCODE_OPENNURBS_CLASS {
            walk_layer_class_chunks(payload, is_64bit_len, depth + 1, chunks_seen, layers)?;
        } else if tc == TCODE_OPENNURBS_CLASS_DATA {
            if let Some(name) = parse_on_layer_data(payload) {
                layers.push(name);
            }
        }
    }
    Ok(())
}

/// Parses OpenNURBS `ON_Layer::Read`: `[u8 major][u8 minor][i32 layer_index][ON_wString/ON_String name]`.
fn parse_on_layer_data(payload: &[u8]) -> Option<String> {
    if payload.len() >= 10 {
        // Try standard ON_Layer v1+: major (u8), minor (u8), layer_index (i32), name (ON_String)
        if let Some((name, _)) = read_on_string(&payload[6..]) {
            return Some(name);
        }
        if let Some((name, _)) = read_on_string(&payload[2..]) {
            return Some(name);
        }
    }
    decode_clean_text(payload)
}

/// Reads an OpenNURBS length-prefixed UTF-8 or UTF-16LE string (`[i32 char_count][bytes]`).
fn read_on_string(data: &[u8]) -> Option<(String, usize)> {
    if data.len() < 4 {
        return None;
    }
    let count = i32::from_le_bytes(data[0..4].try_into().ok()?);
    if count <= 0 || count > 4096 {
        return None;
    }
    let len = count as usize;

    // Try UTF-8 first (OpenNURBS v5+ writes UTF-8 in ON_wString / ON_String)
    if 4 + len <= data.len() {
        let slice = &data[4..4 + len];
        if let Ok(s) = std::str::from_utf8(slice) {
            let clean = s.trim_matches('\0').trim();
            if !clean.is_empty() && clean.chars().all(|c| !c.is_control() || c == '\n') {
                return Some((clean.to_string(), 4 + len));
            }
        }
    }

    // Fallback: UTF-16LE (older OpenNURBS files)
    let byte_len = len.checked_mul(2)?;
    if 4 + byte_len <= data.len() {
        let mut units = Vec::with_capacity(len);
        for i in 0..len {
            units.push(u16::from_le_bytes([data[4 + i * 2], data[4 + i * 2 + 1]]));
        }
        let s = String::from_utf16_lossy(&units);
        let clean = s.trim_matches('\0').trim();
        if !clean.is_empty() {
            return Some((clean.to_string(), 4 + byte_len));
        }
    }

    None
}

fn extract_compressed_preview_png(payload: &[u8]) -> Option<Vec<u8>> {
    if payload.len() < 8 {
        return None;
    }
    // Try raw PNG first
    if let Some(png) = find_embedded_png(payload) {
        return Some(png);
    }
    // OpenNURBS compressed bitmap: locate zlib header (0x78 0x9C / 0x78 0x01 / 0x78 0xDA)
    let zlib_start = payload
        .windows(2)
        .position(|w| w[0] == 0x78 && matches!(w[1], 0x01 | 0x5E | 0x9C | 0xDA))?;
    let mut decoder = ZlibDecoder::new(&payload[zlib_start..]);
    let mut decompressed = Vec::new();
    decoder
        .by_ref()
        .take(MAX_PREVIEW_BYTES as u64 + 1)
        .read_to_end(&mut decompressed)
        .ok()?;
    if decompressed.len() > MAX_PREVIEW_BYTES {
        return None;
    }
    extract_preview_png(&decompressed)
}

fn extract_preview_png(payload: &[u8]) -> Option<Vec<u8>> {
    if payload.len() > MAX_PREVIEW_BYTES {
        return None;
    }
    if let Some(png) = find_embedded_png(payload) {
        return Some(png);
    }
    // OpenNURBS ON_WindowsBitmap starts with a 40-byte BITMAPINFOHEADER (or after 2-byte version)
    for offset in [0usize, 2, 4, 8] {
        if payload.len() >= offset + 40 {
            let header_size = u32::from_le_bytes(payload[offset..offset + 4].try_into().ok()?);
            if header_size == 40 {
                if let Some(png) = decode_dib_to_png(&payload[offset..]) {
                    return Some(png);
                }
            }
        }
    }
    None
}

fn find_embedded_png(data: &[u8]) -> Option<Vec<u8>> {
    const PNG_SIG: &[u8] = b"\x89PNG\r\n\x1a\n";
    const IEND_CHUNK: &[u8] = b"IEND\xaeB`\x82";
    let start = data.windows(PNG_SIG.len()).position(|w| w == PNG_SIG)?;
    let tail = &data[start..];
    let iend_pos = tail
        .windows(IEND_CHUNK.len())
        .position(|w| w == IEND_CHUNK)?;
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
    img.write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
        .ok()?;
    Some(out)
}

/// Parses an OpenNURBS `ON_Mesh` chunk (`[u8 major][u8 minor][u32 vcount][f32x3*vcount][u32 fcount][u32x4*fcount]`)
/// or an `ON_BoundingBox` (6 x f64) payload.
fn parse_mesh_or_bbox_chunk(payload: &[u8], state: &mut RhinoExtractState) -> Result<()> {
    // Try OpenNURBS versioned mesh payload (2-byte major/minor prefix) then unprefixed
    for start in [2usize, 0usize] {
        if payload.len() >= start + 8 {
            let before = state.triangles.len();
            parse_mesh_payload(&payload[start..], &mut state.triangles)?;
            if state.triangles.len() > before {
                return Ok(());
            }
        }
    }
    // Check for standalone 48-byte ON_BoundingBox (6 x f64: min_x, min_y, min_z, max_x, max_y, max_z)
    if state.explicit_bbox.is_none() && payload.len() == 48 {
        state.explicit_bbox = parse_bbox_payload(payload);
    }
    Ok(())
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

fn parse_mesh_payload(payload: &[u8], out: &mut Vec<Triangle>) -> Result<()> {
    if payload.len() < 8 {
        return Ok(());
    }
    let vcount = u32::from_le_bytes(payload[0..4].try_into()?) as usize;
    if vcount < 3 || vcount > MAX_RHINO_TRIANGLES * 3 {
        return Ok(());
    }
    let Some(verts_bytes) = vcount.checked_mul(12) else {
        return Ok(());
    };
    let Some(face_count_off) = 4usize.checked_add(verts_bytes) else {
        return Ok(());
    };
    if face_count_off + 4 > payload.len() {
        return Ok(());
    }
    let fcount =
        u32::from_le_bytes(payload[face_count_off..face_count_off + 4].try_into()?) as usize;
    if fcount == 0 {
        return Ok(());
    }
    let Some(faces_bytes) = fcount.checked_mul(16) else {
        return Ok(());
    };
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
        if !(x.is_finite() && y.is_finite() && z.is_finite()) {
            return Ok(());
        }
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
