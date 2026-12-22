use std::io::{Cursor, Read};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail, Context, Result};
use flate2::read::{DeflateDecoder, GzDecoder};
use sevenz_rust::{Archive as SevenZArchive, Password, SevenZReader};
use sha2::{Digest, Sha256};
use tar::Archive as TarArchive;
use zip::ZipArchive;

use crate::formats::{classify_format, detect_format, is_indexable_format};
use crate::s3_range::RangeReader;

/// Strict archive safety limits (zip-slip & decompression-bomb defense).
pub const MAX_ARCHIVE_MEMBERS: usize = 4096;
pub const MAX_MEMBER_UNCOMPRESSED_BYTES: u64 = 128 * 1024 * 1024; // 128 MiB
pub const MAX_COMPRESSION_RATIO: u64 = 200;
const RATIO_CHECK_MIN_BYTES: u64 = 1024 * 1024; // 1 MiB

#[derive(Debug, Clone)]
pub struct ArchiveMemberInfo {
    pub inner_path: String,
    pub filename: String,
    pub format: String,
    pub category: String,
    pub compressed_size: i64,
    pub uncompressed_size: i64,
    pub byte_offset: i64,
}

/// Stage 3 dedup fingerprint: deterministic SHA-256 over the sorted `(inner_path, uncompressed_size)`
/// manifest of an archive so re-zipped or re-compressed packs with identical contents match.
pub fn compute_archive_manifest_hash(members: &[ArchiveMemberInfo]) -> String {
    let mut entries: Vec<(String, i64)> = members
        .iter()
        .map(|m| (m.inner_path.to_ascii_lowercase(), m.uncompressed_size))
        .collect();
    entries.sort();
    let mut hasher = Sha256::new();
    for (path, size) in entries {
        hasher.update(path.as_bytes());
        hasher.update(b"\0");
        hasher.update(size.to_le_bytes());
        hasher.update(b"\n");
    }
    hex::encode(hasher.finalize())
}

/// Validates and normalizes an archive member path, strictly rejecting path traversal (zip-slip),
/// absolute paths, Windows drive prefixes, NUL bytes, and control characters.
/// Returns `Ok(None)` for harmless macOS metadata entries that should be skipped.
pub fn sanitize_archive_inner_path(raw: &str) -> Result<Option<String>> {
    if raw.contains('\0') {
        bail!("archive member path contains NUL byte");
    }
    if raw.chars().any(|c| c.is_control()) {
        bail!("archive member path contains control characters");
    }
    if raw.starts_with('/') || raw.starts_with('\\') {
        bail!("archive member path '{raw}' is absolute");
    }
    let bytes = raw.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        bail!("archive member path '{raw}' contains a drive prefix");
    }

    let normalized = raw.replace('\\', "/");
    let trimmed = normalized.trim_end_matches('/');
    if trimmed.is_empty() {
        return Ok(None);
    }

    let mut clean_segments = Vec::new();
    for seg in trimmed.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            bail!("archive member path '{raw}' contains path traversal ('..')");
        }
        clean_segments.push(seg);
    }

    if clean_segments.is_empty() {
        return Ok(None);
    }

    let joined = clean_segments.join("/");
    if joined.starts_with("__MACOSX/")
        || joined.contains("/__MACOSX/")
        || joined.ends_with(".DS_Store")
        || clean_segments
            .last()
            .is_some_and(|name| name.starts_with("._"))
    {
        return Ok(None);
    }

    Ok(Some(joined))
}

/// Enforces member size and compression-ratio limits to block decompression bombs
/// and oversized compressed payload fetches.
pub fn validate_member_bounds(compressed_size: u64, uncompressed_size: u64) -> Result<()> {
    if compressed_size > MAX_MEMBER_UNCOMPRESSED_BYTES {
        bail!(
            "archive member exceeds maximum compressed size ({compressed_size} > {MAX_MEMBER_UNCOMPRESSED_BYTES})"
        );
    }
    if uncompressed_size > MAX_MEMBER_UNCOMPRESSED_BYTES {
        bail!(
            "archive member exceeds maximum uncompressed size ({uncompressed_size} > {MAX_MEMBER_UNCOMPRESSED_BYTES})"
        );
    }
    if compressed_size > 0 && uncompressed_size > RATIO_CHECK_MIN_BYTES {
        let ratio = uncompressed_size / compressed_size;
        if ratio > MAX_COMPRESSION_RATIO {
            bail!(
                "archive member exceeds maximum compression ratio ({ratio}x > {MAX_COMPRESSION_RATIO}x)"
            );
        }
    }
    Ok(())
}

fn read_bounded<R: Read>(reader: R, max_bytes: u64) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    reader
        .take(max_bytes.saturating_add(1))
        .read_to_end(&mut out)?;
    if out.len() as u64 > max_bytes {
        bail!("archive member stream exceeded maximum allowed size ({max_bytes} bytes)");
    }
    Ok(out)
}

fn make_member(
    inner_path: String,
    compressed_size: u64,
    uncompressed_size: u64,
    byte_offset: u64,
) -> Result<Option<ArchiveMemberInfo>> {
    validate_member_bounds(compressed_size, uncompressed_size)?;
    let filename = Path::new(&inner_path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(&inner_path)
        .to_string();

    let format = detect_format(&filename);
    if !is_indexable_format(format) {
        return Ok(None);
    }

    Ok(Some(ArchiveMemberInfo {
        inner_path,
        filename,
        format: format.to_string(),
        category: classify_format(format).to_string(),
        compressed_size: compressed_size as i64,
        uncompressed_size: uncompressed_size as i64,
        byte_offset: byte_offset as i64,
    }))
}

// =============================================================================
// Unified Dispatchers (Local Files — strictly read-only)
// =============================================================================

pub fn inspect_archive_path(format: &str, path: &Path) -> Result<Vec<ArchiveMemberInfo>> {
    let bytes = std::fs::read(path)
        .with_context(|| format!("failed to read archive {}", path.display()))?;
    match format {
        "zip" => inspect_zip_bytes(&bytes),
        "tar" => inspect_tar_bytes(&bytes, false),
        "tgz" => inspect_tar_bytes(&bytes, true),
        "7z" => inspect_7z_bytes(&bytes),
        "rar" => inspect_rar_bytes(&bytes),
        other => bail!("unsupported archive format '{other}'"),
    }
}

pub fn read_archive_member(format: &str, path: &Path, inner_path: &str) -> Result<Vec<u8>> {
    let clean_target = sanitize_archive_inner_path(inner_path)?
        .ok_or_else(|| anyhow!("invalid archive member path '{inner_path}'"))?;
    match format {
        "zip" => read_zip_member(path, &clean_target),
        "tar" => read_tar_member(path, &clean_target, false),
        "tgz" => read_tar_member(path, &clean_target, true),
        "7z" => read_7z_member(path, &clean_target),
        "rar" => read_rar_member(path, &clean_target),
        other => bail!("unsupported archive format '{other}'"),
    }
}

// =============================================================================
// 1. ZIP (Local & In-Memory)
// =============================================================================

/// Scans a ZIP archive central directory in place without extracting any members to disk.
pub fn inspect_zip_bytes(bytes: &[u8]) -> Result<Vec<ArchiveMemberInfo>> {
    let reader = Cursor::new(bytes);
    let mut archive = ZipArchive::new(reader).context("failed to read ZIP central directory")?;
    if archive.len() > MAX_ARCHIVE_MEMBERS {
        bail!(
            "ZIP archive exceeds maximum member limit ({} > {MAX_ARCHIVE_MEMBERS})",
            archive.len()
        );
    }
    let mut members = Vec::new();

    for i in 0..archive.len() {
        let entry = archive.by_index_raw(i)?;
        if entry.is_dir() {
            continue;
        }
        let raw_name = entry.name()?;
        let Some(inner_path) = sanitize_archive_inner_path(&raw_name)? else {
            continue;
        };
        if let Some(info) = make_member(
            inner_path,
            entry.compressed_size(),
            entry.size(),
            entry.header_start(),
        )? {
            members.push(info);
        }
    }

    Ok(members)
}

/// Reads a single member out of a ZIP file in memory on demand with strict size bounds.
pub fn read_zip_member(archive_path: &Path, inner_path: &str) -> Result<Vec<u8>> {
    let target = sanitize_archive_inner_path(inner_path)?
        .ok_or_else(|| anyhow!("invalid ZIP member path '{inner_path}'"))?;
    let file = std::fs::File::open(archive_path)
        .with_context(|| format!("failed to open archive {}", archive_path.display()))?;
    let mut archive = ZipArchive::new(file)?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i)?;
        if entry.is_dir() {
            continue;
        }
        let raw_name = entry.name()?;
        let Some(clean) = sanitize_archive_inner_path(&raw_name)? else {
            continue;
        };
        if clean == target {
            validate_member_bounds(entry.compressed_size(), entry.size())?;
            return read_bounded(&mut entry, MAX_MEMBER_UNCOMPRESSED_BYTES);
        }
    }
    bail!("member '{target}' not found in ZIP")
}

// =============================================================================
// 2. TAR & TAR.GZ / TGZ
// =============================================================================

pub fn inspect_tar_bytes(bytes: &[u8], gzipped: bool) -> Result<Vec<ArchiveMemberInfo>> {
    if gzipped {
        let gz = GzDecoder::new(Cursor::new(bytes));
        inspect_tar_reader(gz)
    } else {
        inspect_tar_reader(Cursor::new(bytes))
    }
}

fn inspect_tar_reader<R: Read>(reader: R) -> Result<Vec<ArchiveMemberInfo>> {
    let mut archive = TarArchive::new(reader);
    let mut members = Vec::new();
    let mut count = 0usize;

    for entry_res in archive.entries()? {
        count += 1;
        if count > MAX_ARCHIVE_MEMBERS {
            bail!("TAR archive exceeds maximum member limit ({MAX_ARCHIVE_MEMBERS})");
        }
        let entry = entry_res?;
        if !entry.header().entry_type().is_file() {
            continue;
        }
        let raw_path = entry
            .path()?
            .to_str()
            .ok_or_else(|| anyhow!("TAR member path is not valid UTF-8"))?
            .to_string();
        let Some(inner_path) = sanitize_archive_inner_path(&raw_path)? else {
            continue;
        };
        let size = entry.header().size()?;
        let offset = entry.raw_file_position();
        if let Some(info) = make_member(inner_path, size, size, offset)? {
            members.push(info);
        }
    }

    Ok(members)
}

pub fn read_tar_member(archive_path: &Path, inner_path: &str, gzipped: bool) -> Result<Vec<u8>> {
    let target = sanitize_archive_inner_path(inner_path)?
        .ok_or_else(|| anyhow!("invalid TAR member path '{inner_path}'"))?;
    let file = std::fs::File::open(archive_path)
        .with_context(|| format!("failed to open archive {}", archive_path.display()))?;
    if gzipped {
        read_tar_member_reader(GzDecoder::new(file), &target)
    } else {
        read_tar_member_reader(file, &target)
    }
}

fn read_tar_member_reader<R: Read>(reader: R, target: &str) -> Result<Vec<u8>> {
    let mut archive = TarArchive::new(reader);
    for entry_res in archive.entries()? {
        let entry = entry_res?;
        if !entry.header().entry_type().is_file() {
            continue;
        }
        let raw_path = entry
            .path()?
            .to_str()
            .ok_or_else(|| anyhow!("TAR member path is not valid UTF-8"))?
            .to_string();
        let Some(clean) = sanitize_archive_inner_path(&raw_path)? else {
            continue;
        };
        if clean == target {
            let size = entry.header().size()?;
            validate_member_bounds(size, size)?;
            return read_bounded(entry, MAX_MEMBER_UNCOMPRESSED_BYTES);
        }
    }
    bail!("member '{target}' not found in TAR archive")
}

// =============================================================================
// 3. 7Z (Pure Rust via sevenz-rust)
// =============================================================================

pub fn inspect_7z_bytes(bytes: &[u8]) -> Result<Vec<ArchiveMemberInfo>> {
    let mut cursor = Cursor::new(bytes);
    let archive = SevenZArchive::read(&mut cursor, bytes.len() as u64, &[])
        .map_err(|e| anyhow!("failed to inspect 7Z header: {e}"))?;
    if archive.files.len() > MAX_ARCHIVE_MEMBERS {
        bail!(
            "7Z archive exceeds maximum member limit ({} > {MAX_ARCHIVE_MEMBERS})",
            archive.files.len()
        );
    }

    let mut members = Vec::new();
    for (idx, entry) in archive.files.iter().enumerate() {
        if entry.is_directory {
            continue;
        }
        let Some(inner_path) = sanitize_archive_inner_path(&entry.name)? else {
            continue;
        };
        let uncompressed = entry.size;
        if let Some(info) = make_member(inner_path, 0, uncompressed, idx as u64)? {
            members.push(info);
        }
    }

    Ok(members)
}

pub fn read_7z_member(archive_path: &Path, inner_path: &str) -> Result<Vec<u8>> {
    let target = sanitize_archive_inner_path(inner_path)?
        .ok_or_else(|| anyhow!("invalid 7Z member path '{inner_path}'"))?;
    let bytes = std::fs::read(archive_path)
        .with_context(|| format!("failed to open 7Z archive {}", archive_path.display()))?;
    read_7z_member_bytes(&bytes, &target)
}

pub fn read_7z_member_bytes(bytes: &[u8], target: &str) -> Result<Vec<u8>> {
    let clean_target = sanitize_archive_inner_path(target)?
        .ok_or_else(|| anyhow!("invalid 7Z member path '{target}'"))?;
    let mut reader = SevenZReader::new(Cursor::new(bytes), bytes.len() as u64, Password::empty())
        .map_err(|e| anyhow!("failed to open 7Z archive: {e}"))?;

    let mut found: Option<Vec<u8>> = None;
    reader
        .for_each_entries(|entry, data| {
            if entry.is_directory {
                return Ok(true);
            }
            if let Ok(Some(clean)) = sanitize_archive_inner_path(&entry.name) {
                if clean == clean_target {
                    validate_member_bounds(0, entry.size)
                        .map_err(|e| sevenz_rust::Error::other(e.to_string()))?;
                    let extracted = read_bounded(data, MAX_MEMBER_UNCOMPRESSED_BYTES)
                        .map_err(|e| sevenz_rust::Error::other(e.to_string()))?;
                    found = Some(extracted);
                    return Ok(false);
                }
            }
            Ok(true)
        })
        .map_err(|e| anyhow!("failed reading 7Z member '{clean_target}': {e}"))?;

    found.ok_or_else(|| anyhow!("member '{clean_target}' not found in 7Z archive"))
}

// =============================================================================
// 4. RAR (Pure-Rust RAR4/RAR5 header inspector + stored extractor + bsdtar/7z fallback)
// =============================================================================

const RAR4_SIG: &[u8] = b"Rar!\x1a\x07\x00";
const RAR5_SIG: &[u8] = b"Rar!\x1a\x07\x01\x00";

pub(crate) fn external_archive_enabled(value: Option<&str>) -> bool {
    value == Some("1")
}

#[derive(Debug, Clone)]
struct RarEntrySpan {
    info: ArchiveMemberInfo,
    data_offset: usize,
    data_len: usize,
    is_stored: bool,
}

fn read_rar5_vint(bytes: &[u8], pos: &mut usize) -> Result<u64> {
    let mut val: u64 = 0;
    let mut shift = 0u32;
    for _ in 0..10 {
        if *pos >= bytes.len() {
            bail!("unexpected EOF reading RAR5 vint");
        }
        let b = bytes[*pos];
        *pos += 1;
        val |= ((b & 0x7f) as u64) << shift;
        if b & 0x80 == 0 {
            return Ok(val);
        }
        shift += 7;
    }
    bail!("RAR5 vint overflow")
}

fn parse_rar5_entries(bytes: &[u8]) -> Result<Vec<RarEntrySpan>> {
    let mut pos = RAR5_SIG.len();
    let mut entries = Vec::new();
    let mut total_seen = 0usize;

    while pos + 4 <= bytes.len() {
        // 4-byte header CRC32
        pos += 4;
        let header_size_u64 = read_rar5_vint(bytes, &mut pos)?;
        let header_size = usize::try_from(header_size_u64)
            .map_err(|_| anyhow!("RAR5 header size exceeds platform addressable range"))?;
        let header_start = pos;
        let header_end = header_start
            .checked_add(header_size)
            .ok_or_else(|| anyhow!("RAR5 header size overflow"))?;
        if header_end > bytes.len() {
            bail!("truncated RAR5 header");
        }

        let header_type = read_rar5_vint(bytes, &mut pos)?;
        let header_flags = read_rar5_vint(bytes, &mut pos)?;

        let _extra_size = if header_flags & 0x0001 != 0 {
            read_rar5_vint(bytes, &mut pos)?
        } else {
            0
        };
        let data_size = if header_flags & 0x0002 != 0 {
            read_rar5_vint(bytes, &mut pos)?
        } else {
            0
        };

        // Type 2 = File header, Type 5 = End of archive
        if header_type == 5 {
            break;
        }
        if header_type == 2 {
            total_seen += 1;
            if total_seen > MAX_ARCHIVE_MEMBERS {
                bail!("RAR5 archive exceeds maximum member limit ({MAX_ARCHIVE_MEMBERS})");
            }
            let file_flags = read_rar5_vint(bytes, &mut pos)?;
            let unpacked_size = read_rar5_vint(bytes, &mut pos)?;
            let _attributes = read_rar5_vint(bytes, &mut pos)?;
            if file_flags & 0x0002 != 0 {
                pos = pos.saturating_add(4); // mtime
            }
            if file_flags & 0x0004 != 0 {
                pos = pos.saturating_add(4); // data CRC32
            }
            let comp_info = read_rar5_vint(bytes, &mut pos)?;
            let _host_os = read_rar5_vint(bytes, &mut pos)?;
            let name_len_u64 = read_rar5_vint(bytes, &mut pos)?;
            let name_len = usize::try_from(name_len_u64)
                .map_err(|_| anyhow!("RAR5 filename length exceeds platform range"))?;
            let name_end = pos
                .checked_add(name_len)
                .ok_or_else(|| anyhow!("RAR5 filename length overflow"))?;
            if name_end > header_end {
                bail!("truncated RAR5 filename");
            }
            let raw_name = std::str::from_utf8(&bytes[pos..name_end])
                .context("RAR5 filename is not valid UTF-8")?;

            let is_dir = (file_flags & 0x0001) != 0;
            let comp_method = (comp_info >> 7) & 0x07;
            if !is_dir {
                if let Some(inner_path) = sanitize_archive_inner_path(raw_name)? {
                    if let Some(info) =
                        make_member(inner_path, data_size, unpacked_size, header_end as u64)?
                    {
                        let data_len = usize::try_from(data_size)
                            .map_err(|_| anyhow!("RAR5 data size exceeds platform range"))?;
                        entries.push(RarEntrySpan {
                            info,
                            data_offset: header_end,
                            data_len,
                            is_stored: comp_method == 0,
                        });
                    }
                }
            }
        }

        let data_size_usize = usize::try_from(data_size)
            .map_err(|_| anyhow!("RAR5 data size exceeds platform range"))?;
        pos = header_end
            .checked_add(data_size_usize)
            .ok_or_else(|| anyhow!("RAR5 data offset overflow"))?;
        if pos > bytes.len() {
            break;
        }
    }

    Ok(entries)
}

fn parse_rar4_entries(bytes: &[u8]) -> Result<Vec<RarEntrySpan>> {
    let mut pos = RAR4_SIG.len();
    let mut entries = Vec::new();
    let mut total_seen = 0usize;

    while pos + 7 <= bytes.len() {
        let head_type = bytes[pos + 2];
        let head_flags = u16::from_le_bytes([bytes[pos + 3], bytes[pos + 4]]);
        let head_size = u16::from_le_bytes([bytes[pos + 5], bytes[pos + 6]]) as usize;
        if head_size < 7 || pos + head_size > bytes.len() {
            bail!("truncated RAR4 header");
        }

        let mut add_size: u64 = 0;
        if head_flags & 0x8000 != 0 && pos + 11 <= bytes.len() {
            add_size = u32::from_le_bytes([
                bytes[pos + 7],
                bytes[pos + 8],
                bytes[pos + 9],
                bytes[pos + 10],
            ]) as u64;
        }

        // 0x7B = ENDARC, 0x74 = FILE_HEAD
        if head_type == 0x7B {
            break;
        }
        if head_type == 0x74 && head_size >= 32 {
            total_seen += 1;
            if total_seen > MAX_ARCHIVE_MEMBERS {
                bail!("RAR4 archive exceeds maximum member limit ({MAX_ARCHIVE_MEMBERS})");
            }
            let pack_size = u32::from_le_bytes([
                bytes[pos + 7],
                bytes[pos + 8],
                bytes[pos + 9],
                bytes[pos + 10],
            ]) as u64;
            let unp_size = u32::from_le_bytes([
                bytes[pos + 11],
                bytes[pos + 12],
                bytes[pos + 13],
                bytes[pos + 14],
            ]) as u64;
            let method = bytes[pos + 25];
            let name_size = u16::from_le_bytes([bytes[pos + 26], bytes[pos + 27]]) as usize;
            let is_dir = (head_flags & 0x00E0) == 0x00E0;

            let mut name_offset = pos + 32;
            if head_flags & 0x0100 != 0 {
                // LARGE file (64-bit high parts)
                name_offset += 8;
            }
            if !is_dir && name_offset + name_size <= pos + head_size {
                let raw_name = decode_rar4_filename(
                    &bytes[name_offset..name_offset + name_size],
                    head_flags & 0x0200 != 0,
                );
                if let Some(inner_path) = sanitize_archive_inner_path(&raw_name)? {
                    let data_offset = pos + head_size;
                    if let Some(info) =
                        make_member(inner_path, pack_size, unp_size, data_offset as u64)?
                    {
                        entries.push(RarEntrySpan {
                            info,
                            data_offset,
                            data_len: pack_size as usize,
                            is_stored: method == 0x30,
                        });
                    }
                }
            }
            add_size = pack_size;
        }

        pos = pos
            .checked_add(head_size)
            .and_then(|v| v.checked_add(add_size as usize))
            .ok_or_else(|| anyhow!("RAR4 offset overflow"))?;
    }

    Ok(entries)
}

fn decode_rar4_filename(raw: &[u8], is_unicode: bool) -> String {
    if !is_unicode {
        return String::from_utf8_lossy(raw).into_owned();
    }
    let Some(nul_pos) = raw.iter().position(|&b| b == 0) else {
        return String::from_utf8_lossy(raw).into_owned();
    };
    let ascii = &raw[..nul_pos];
    let enc = &raw[nul_pos + 1..];
    if enc.is_empty() {
        return String::from_utf8_lossy(ascii).into_owned();
    }

    let high_byte = enc[0] as u16;
    let mut enc_pos = 1usize;
    let mut ascii_pos = 0usize;
    let mut flags: u8 = 0;
    let mut flag_bits: u8 = 0;
    let mut units: Vec<u16> = Vec::with_capacity(ascii.len());

    while enc_pos < enc.len() {
        if flag_bits == 0 {
            flags = enc[enc_pos];
            enc_pos += 1;
            flag_bits = 8;
        }
        let mode = (flags >> 6) & 0x03;
        flags <<= 2;
        flag_bits -= 2;

        match mode {
            0 => {
                if enc_pos >= enc.len() {
                    break;
                }
                units.push(enc[enc_pos] as u16);
                enc_pos += 1;
                ascii_pos += 1;
            }
            1 => {
                if enc_pos >= enc.len() {
                    break;
                }
                units.push((high_byte << 8) | (enc[enc_pos] as u16));
                enc_pos += 1;
                ascii_pos += 1;
            }
            2 => {
                if enc_pos + 1 >= enc.len() {
                    break;
                }
                let lo = enc[enc_pos] as u16;
                let hi = enc[enc_pos + 1] as u16;
                units.push((hi << 8) | lo);
                enc_pos += 2;
                ascii_pos += 1;
            }
            _ => {
                if enc_pos >= enc.len() {
                    break;
                }
                let mut length = enc[enc_pos] as usize;
                enc_pos += 1;
                if (length & 0x80) != 0 {
                    if enc_pos >= enc.len() {
                        break;
                    }
                    let correction = enc[enc_pos];
                    enc_pos += 1;
                    length = (length & 0x7F) + 2;
                    for _ in 0..length {
                        if ascii_pos >= ascii.len() {
                            break;
                        }
                        let lo = ascii[ascii_pos].wrapping_add(correction) as u16;
                        units.push((high_byte << 8) | lo);
                        ascii_pos += 1;
                    }
                } else {
                    length += 2;
                    for _ in 0..length {
                        if ascii_pos >= ascii.len() {
                            break;
                        }
                        units.push(ascii[ascii_pos] as u16);
                        ascii_pos += 1;
                    }
                }
            }
        }
    }

    if units.is_empty() {
        String::from_utf8_lossy(ascii).into_owned()
    } else {
        String::from_utf16_lossy(&units)
    }
}

fn parse_rar_spans(bytes: &[u8]) -> Result<Vec<RarEntrySpan>> {
    if bytes.starts_with(RAR5_SIG) {
        parse_rar5_entries(bytes)
    } else if bytes.starts_with(RAR4_SIG) {
        parse_rar4_entries(bytes)
    } else {
        bail!("invalid RAR signature (expected RAR4 or RAR5 header)")
    }
}

pub fn inspect_rar_bytes(bytes: &[u8]) -> Result<Vec<ArchiveMemberInfo>> {
    Ok(parse_rar_spans(bytes)?
        .into_iter()
        .map(|s| s.info)
        .collect())
}

pub fn read_rar_member(archive_path: &Path, inner_path: &str) -> Result<Vec<u8>> {
    let target = sanitize_archive_inner_path(inner_path)?
        .ok_or_else(|| anyhow!("invalid RAR member path '{inner_path}'"))?;
    let bytes = std::fs::read(archive_path)
        .with_context(|| format!("failed to open RAR archive {}", archive_path.display()))?;
    let spans = parse_rar_spans(&bytes)?;
    let span = spans
        .into_iter()
        .find(|s| s.info.inner_path == target)
        .ok_or_else(|| anyhow!("member '{target}' not found in RAR archive"))?;

    validate_member_bounds(
        span.info.compressed_size.max(0) as u64,
        span.info.uncompressed_size.max(0) as u64,
    )?;

    if span.is_stored {
        let end = span
            .data_offset
            .checked_add(span.data_len)
            .ok_or_else(|| anyhow!("RAR stored member offset overflow"))?;
        if end > bytes.len() {
            bail!("truncated RAR stored member '{target}'");
        }
        return Ok(bytes[span.data_offset..end].to_vec());
    }

    if !external_archive_enabled(std::env::var("ENMESH_EXTERNAL_ARCHIVES").ok().as_deref()) {
        bail!("compressed RAR requires ENMESH_EXTERNAL_ARCHIVES=1");
    }

    // The helper sees a single validated member. Bound both its output and
    // lifetime so a malformed archive cannot hold the worker indefinitely.
    for (bin, args) in [
        (
            "bsdtar",
            vec![
                "-xOf".to_string(),
                archive_path.to_string_lossy().to_string(),
                "--".to_string(),
                target.clone(),
            ],
        ),
        (
            "7z",
            vec![
                "e".to_string(),
                "-so".to_string(),
                "-bd".to_string(),
                "-spd".to_string(),
                "--".to_string(),
                archive_path.to_string_lossy().to_string(),
                target.clone(),
            ],
        ),
    ] {
        let Ok(mut child) = Command::new(bin)
            .args(&args)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .stdout(Stdio::piped())
            .spawn()
        else {
            continue;
        };
        let stdout = child.stdout.take().expect("piped output");
        let reader = std::thread::spawn(move || {
            let mut data = Vec::new();
            let result = stdout
                .take(MAX_MEMBER_UNCOMPRESSED_BYTES + 1)
                .read_to_end(&mut data);
            (result, data)
        });
        let deadline = Instant::now() + Duration::from_secs(30);
        let status = loop {
            if let Some(status) = child.try_wait()? {
                break Some(status);
            }
            if Instant::now() >= deadline {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
            std::thread::sleep(Duration::from_millis(10));
        };
        let (read, data) = reader
            .join()
            .map_err(|_| anyhow!("RAR helper output reader failed"))?;
        read?;
        if data.len() as u64 > MAX_MEMBER_UNCOMPRESSED_BYTES {
            bail!("RAR member '{target}' exceeded maximum allowed size");
        }
        if status.is_some_and(|s| s.success()) {
            return Ok(data);
        }
    }

    bail!("compressed RAR member '{target}' requires bsdtar or 7z on PATH")
}

// =============================================================================
// 5. S3 HTTP Range ZIP Inspection & Single-Member Extraction
// =============================================================================

const ZIP_EOCD_SIG: u32 = 0x0605_4b50;
const ZIP64_EOCD_LOCATOR_SIG: u32 = 0x0706_4b50;
const ZIP64_EOCD_SIG: u32 = 0x0606_4b50;
const ZIP_CD_HEADER_SIG: u32 = 0x0201_4b50;
const ZIP_LOCAL_HEADER_SIG: u32 = 0x0403_4b50;

fn le_u16(b: &[u8], off: usize) -> Result<u16> {
    let slice: [u8; 2] = b
        .get(off..off + 2)
        .ok_or_else(|| anyhow!("unexpected EOF reading u16"))?
        .try_into()?;
    Ok(u16::from_le_bytes(slice))
}

fn le_u32(b: &[u8], off: usize) -> Result<u32> {
    let slice: [u8; 4] = b
        .get(off..off + 4)
        .ok_or_else(|| anyhow!("unexpected EOF reading u32"))?
        .try_into()?;
    Ok(u32::from_le_bytes(slice))
}

fn le_u64(b: &[u8], off: usize) -> Result<u64> {
    let slice: [u8; 8] = b
        .get(off..off + 8)
        .ok_or_else(|| anyhow!("unexpected EOF reading u64"))?
        .try_into()?;
    Ok(u64::from_le_bytes(slice))
}

/// Inspects a remote ZIP archive using only HTTP Range requests (tail EOCD + Central Directory)
/// without downloading the full archive body.
pub async fn inspect_zip_range(reader: &dyn RangeReader) -> Result<Vec<ArchiveMemberInfo>> {
    let total_len = reader.content_length().await?;
    if total_len < 22 {
        bail!("remote ZIP file is too small ({total_len} bytes)");
    }

    let tail_size = total_len.min(65_557);
    let tail_start = total_len - tail_size;
    let tail = reader.read_range(tail_start, total_len - 1).await?;

    // Scan backwards for EOCD signature PK\x05\x06
    let mut eocd_pos = None;
    for i in (0..=tail.len().saturating_sub(22)).rev() {
        if le_u32(&tail, i)? == ZIP_EOCD_SIG {
            let comment_len = le_u16(&tail, i + 20)? as usize;
            if i + 22 + comment_len == tail.len() {
                eocd_pos = Some(i);
                break;
            }
        }
    }
    let eocd_idx = eocd_pos.ok_or_else(|| anyhow!("ZIP End of Central Directory not found"))?;

    let mut cd_size = le_u32(&tail, eocd_idx + 12)? as u64;
    let mut cd_offset = le_u32(&tail, eocd_idx + 16)? as u64;
    let mut total_entries = le_u16(&tail, eocd_idx + 10)? as u64;

    // Handle ZIP64 EOCD if sentinel values are present
    if (cd_offset == 0xFFFF_FFFF || cd_size == 0xFFFF_FFFF || total_entries == 0xFFFF)
        && eocd_idx >= 20
        && le_u32(&tail, eocd_idx - 20)? == ZIP64_EOCD_LOCATOR_SIG
    {
        let zip64_eocd_offset = le_u64(&tail, eocd_idx - 12)?;
        let z64 = reader
            .read_range(zip64_eocd_offset, zip64_eocd_offset + 55)
            .await?;
        if le_u32(&z64, 0)? != ZIP64_EOCD_SIG {
            bail!("invalid ZIP64 EOCD signature");
        }
        total_entries = le_u64(&z64, 32)?;
        cd_size = le_u64(&z64, 40)?;
        cd_offset = le_u64(&z64, 48)?;
    }

    if total_entries as usize > MAX_ARCHIVE_MEMBERS {
        bail!("remote ZIP exceeds maximum member limit ({total_entries} > {MAX_ARCHIVE_MEMBERS})");
    }
    if cd_size == 0 || cd_offset + cd_size > total_len {
        bail!("invalid ZIP Central Directory bounds");
    }
    if cd_size > 32 * 1024 * 1024 {
        bail!("ZIP Central Directory exceeds 32 MiB safety limit");
    }

    let cd_bytes = reader
        .read_range(cd_offset, cd_offset + cd_size - 1)
        .await?;
    let mut pos = 0usize;
    let mut parsed_entries = 0usize;
    let mut members = Vec::new();

    while pos + 46 <= cd_bytes.len() {
        parsed_entries += 1;
        if parsed_entries > MAX_ARCHIVE_MEMBERS {
            bail!("ZIP archive exceeds maximum member limit ({MAX_ARCHIVE_MEMBERS})");
        }
        if le_u32(&cd_bytes, pos)? != ZIP_CD_HEADER_SIG {
            bail!("unexpected Central Directory header signature at offset {pos}");
        }
        let mut compressed_size = le_u32(&cd_bytes, pos + 20)? as u64;
        let mut uncompressed_size = le_u32(&cd_bytes, pos + 24)? as u64;
        let name_len = le_u16(&cd_bytes, pos + 28)? as usize;
        let extra_len = le_u16(&cd_bytes, pos + 30)? as usize;
        let comment_len = le_u16(&cd_bytes, pos + 32)? as usize;
        let mut local_header_offset = le_u32(&cd_bytes, pos + 42)? as u64;

        let name_start = pos + 46;
        let name_end = name_start
            .checked_add(name_len)
            .ok_or_else(|| anyhow!("Central Directory filename length overflow"))?;
        let extra_end = name_end
            .checked_add(extra_len)
            .ok_or_else(|| anyhow!("Central Directory extra length overflow"))?;
        let next_pos = extra_end
            .checked_add(comment_len)
            .ok_or_else(|| anyhow!("Central Directory comment length overflow"))?;
        if extra_end > cd_bytes.len() {
            bail!("truncated Central Directory entry");
        }

        // Resolve per-entry ZIP64 extended information extra field (header ID 0x0001)
        if uncompressed_size == 0xFFFF_FFFF
            || compressed_size == 0xFFFF_FFFF
            || local_header_offset == 0xFFFF_FFFF
        {
            resolve_zip64_extra(
                &cd_bytes[name_end..extra_end],
                &mut uncompressed_size,
                &mut compressed_size,
                &mut local_header_offset,
            )?;
        }

        let raw_name = std::str::from_utf8(&cd_bytes[name_start..name_end])
            .context("ZIP filename is not valid UTF-8")?;

        if !raw_name.ends_with('/') {
            if let Some(inner_path) = sanitize_archive_inner_path(raw_name)? {
                if let Some(info) = make_member(
                    inner_path,
                    compressed_size,
                    uncompressed_size,
                    local_header_offset,
                )? {
                    members.push(info);
                }
            }
        }

        pos = next_pos;
    }

    Ok(members)
}

/// Parses ZIP64 Extended Information Extra Field (0x0001) for a Central Directory entry.
pub(crate) fn resolve_zip64_extra(
    extra: &[u8],
    uncompressed_size: &mut u64,
    compressed_size: &mut u64,
    local_header_offset: &mut u64,
) -> Result<()> {
    let mut off = 0usize;
    while off + 4 <= extra.len() {
        let header_id = le_u16(extra, off)?;
        let data_size = le_u16(extra, off + 2)? as usize;
        let block_start = off + 4;
        let block_end = block_start
            .checked_add(data_size)
            .ok_or_else(|| anyhow!("ZIP64 extra field length overflow"))?;
        if block_end > extra.len() {
            bail!("truncated ZIP64 extra field");
        }
        if header_id == 0x0001 {
            let mut cursor = block_start;
            if *uncompressed_size == 0xFFFF_FFFF {
                if cursor + 8 > block_end {
                    bail!("missing uncompressed size in ZIP64 extra field");
                }
                *uncompressed_size = le_u64(extra, cursor)?;
                cursor += 8;
            }
            if *compressed_size == 0xFFFF_FFFF {
                if cursor + 8 > block_end {
                    bail!("missing compressed size in ZIP64 extra field");
                }
                *compressed_size = le_u64(extra, cursor)?;
                cursor += 8;
            }
            if *local_header_offset == 0xFFFF_FFFF {
                if cursor + 8 > block_end {
                    bail!("missing local header offset in ZIP64 extra field");
                }
                *local_header_offset = le_u64(extra, cursor)?;
            }
            return Ok(());
        }
        off = block_end;
    }
    bail!("ZIP64 sentinel present in Central Directory entry without 0x0001 extra field")
}

/// Extracts a single member from a remote ZIP archive using HTTP Range requests starting at
/// `member.byte_offset`, supporting Stored (0) and Deflate (8) compression with strict bounds.
pub async fn read_zip_member_range(
    reader: &dyn RangeReader,
    member: &ArchiveMemberInfo,
) -> Result<Vec<u8>> {
    let _ = sanitize_archive_inner_path(&member.inner_path)?
        .ok_or_else(|| anyhow!("invalid ZIP member path '{}'", member.inner_path))?;
    let compressed_size = member.compressed_size.max(0) as u64;
    let uncompressed_size = member.uncompressed_size.max(0) as u64;
    validate_member_bounds(compressed_size, uncompressed_size)?;

    let offset = member.byte_offset.max(0) as u64;
    let total_len = reader.content_length().await?;
    if offset + 30 > total_len {
        bail!("ZIP local file header offset out of bounds");
    }

    // Fetch local header + filename/extra + compressed bytes (with 2 KiB slack for extra fields)
    let initial_end =
        (offset + 30 + member.inner_path.len() as u64 + 2048 + compressed_size).min(total_len - 1);
    let mut chunk = reader.read_range(offset, initial_end).await?;
    if chunk.len() < 30 || le_u32(&chunk, 0)? != ZIP_LOCAL_HEADER_SIG {
        bail!("invalid ZIP local file header signature at offset {offset}");
    }

    let method = le_u16(&chunk, 8)?;
    let name_len = le_u16(&chunk, 26)? as usize;
    let extra_len = le_u16(&chunk, 28)? as usize;
    let data_start = 30 + name_len + extra_len;
    let data_end = data_start + compressed_size as usize;

    if data_end > chunk.len() {
        let needed_end = (offset + data_end as u64 - 1).min(total_len - 1);
        chunk = reader.read_range(offset, needed_end).await?;
    }
    if data_end > chunk.len() {
        bail!("truncated remote ZIP member data");
    }

    let payload = &chunk[data_start..data_end];
    match method {
        0 => {
            if payload.len() as u64 > MAX_MEMBER_UNCOMPRESSED_BYTES {
                bail!("ZIP stored member exceeds size limit");
            }
            Ok(payload.to_vec())
        }
        8 => read_bounded(DeflateDecoder::new(payload), MAX_MEMBER_UNCOMPRESSED_BYTES),
        other => bail!("unsupported ZIP compression method {other} for S3 Range extraction"),
    }
}
