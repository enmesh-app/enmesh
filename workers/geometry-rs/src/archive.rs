use std::io::{Cursor, Read};
use std::path::Path;

use anyhow::{Context, Result};
use zip::ZipArchive;

use crate::formats::{classify_format, detect_format, is_indexable_format};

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

/// Scans a ZIP archive central directory in place without extracting any members to disk.
pub fn inspect_zip_bytes(bytes: &[u8]) -> Result<Vec<ArchiveMemberInfo>> {
    let reader = Cursor::new(bytes);
    let mut archive = ZipArchive::new(reader).context("failed to read ZIP central directory")?;
    let mut members = Vec::new();

    for i in 0..archive.len() {
        let entry = archive.by_index_raw(i)?;
        if entry.is_dir() {
            continue;
        }
        let inner_path = entry.name()?.trim_start_matches('/').to_string();
        if inner_path.contains("__MACOSX/") || inner_path.ends_with(".DS_Store") {
            continue;
        }
        let filename = Path::new(&inner_path)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(&inner_path)
            .to_string();

        let format = detect_format(&filename);
        if !is_indexable_format(format) {
            continue;
        }

        members.push(ArchiveMemberInfo {
            inner_path,
            filename,
            format: format.to_string(),
            category: classify_format(format).to_string(),
            compressed_size: entry.compressed_size() as i64,
            uncompressed_size: entry.size() as i64,
            byte_offset: entry.header_start() as i64,
        });
    }

    Ok(members)
}

/// Reads a single member out of a ZIP file in memory on demand.
pub fn read_zip_member(archive_path: &Path, inner_path: &str) -> Result<Vec<u8>> {
    let file = std::fs::File::open(archive_path)
        .with_context(|| format!("failed to open archive {}", archive_path.display()))?;
    let mut archive = ZipArchive::new(file)?;
    let normalized = inner_path.trim_start_matches('/');
    let mut entry = archive
        .by_name(normalized)
        .with_context(|| format!("member '{}' not found in ZIP", normalized))?;
    let mut buf = Vec::with_capacity(entry.size() as usize);
    entry.read_to_end(&mut buf)?;
    Ok(buf)
}
