use std::fs;
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};

use anyhow::{anyhow, Context, Result};
use chrono::Utc;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::{FromRow, PgPool, Postgres, Transaction};
use tracing::{debug, info, warn};
use uuid::Uuid;
use walkdir::WalkDir;

use crate::archive::{
    compute_archive_manifest_hash, inspect_archive_path, inspect_zip_range, read_archive_member,
    read_zip_member_range, ArchiveMemberInfo,
};
use crate::config::WorkerConfig;
use crate::dedup::handle_run_dedup_scan;
use crate::formats::{classify_format, detect_format, is_indexable_format};
use crate::geometry::cad::parse_cad_with_solidcraft;
use crate::geometry::descriptor::format_pgvector;
use crate::geometry::parse_format_bytes;
use crate::geometry::render::{
    render_contact_sheet_2x2, render_mesh_thumbnail_png, render_mesh_thumbnail_webp,
};
use crate::queue::{notify_event, update_job_progress, ClaimedJob};
use crate::s3_range::{RangeReader, S3RangeReader, S3SourceConfig};

#[derive(Debug, FromRow)]
struct StorageSourceRow {
    id: Uuid,
    kind: String,
    config_json: Value,
}

fn sha256_reader(mut input: impl Read) -> Result<String> {
    let mut hash = Sha256::new();
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        match input.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => hash.update(&buffer[..read]),
            Err(error) if error.kind() == ErrorKind::Interrupted => continue,
            Err(error) => return Err(error.into()),
        }
    }
    Ok(hex::encode(hash.finalize()))
}

#[derive(Debug, FromRow)]
struct FileEntryRow {
    id: Uuid,
    org_id: Uuid,
    storage_source_id: Uuid,
    parent_archive_id: Option<Uuid>,
    relative_path: String,
    inner_path: Option<String>,
    filename: String,
    format: String,
    size_bytes: i64,
    compressed_size: Option<i64>,
    byte_offset: Option<i64>,
}

pub async fn dispatch_job(pool: &PgPool, cfg: &WorkerConfig, job: &ClaimedJob) -> Result<String> {
    match job.job_type.as_str() {
        "scan_storage_source" => handle_scan_storage_source(pool, job).await,
        "process_geometry" => handle_process_geometry(pool, cfg, job).await,
        "run_dedup_scan" => handle_run_dedup_scan(pool, job).await,
        "analyze_thumbnail" => crate::vision::analyze_thumbnail(pool, cfg, job).await,
        other => Err(anyhow!("unsupported job_type '{other}'")),
    }
}

/// Non-destructively scans a `local_ro` or `local_rw` storage source, indexing all 3D models,
/// companion media, and in-place ZIP archive members without ever writing sidecars to the source.
async fn handle_scan_storage_source(pool: &PgPool, job: &ClaimedJob) -> Result<String> {
    let source_id_str = job
        .payload_json
        .get("storageSourceId")
        .and_then(|v| v.as_str())
        .ok_or_else(|| anyhow!("missing storageSourceId in scan payload"))?;
    let source_id = Uuid::parse_str(source_id_str)?;

    let source = sqlx::query_as::<_, StorageSourceRow>(
        "SELECT id, kind::text AS kind, config_json FROM storage_sources WHERE id = $1 AND org_id = $2",
    )
    .bind(source_id)
    .bind(job.org_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| anyhow!("storage source {source_id} not found"))?;

    if source.kind == "s3" {
        return handle_scan_s3_source(pool, job, &source).await;
    }

    let root_str = source
        .config_json
        .get("rootPath")
        .and_then(|v| v.as_str())
        .ok_or_else(|| anyhow!("storage source {source_id} missing configJson.rootPath"))?;
    let root = PathBuf::from(root_str);

    if !root.exists() {
        warn!(path = %root.display(), "storage source root path does not exist yet");
        return Ok(format!("Skipped missing path {}", root.display()));
    }

    update_job_progress(pool, job, 5, "Discovering files...").await?;

    let mut discovered: Vec<PathBuf> = Vec::new();
    for entry in WalkDir::new(&root)
        .follow_links(false)
        .into_iter()
        .filter_entry(|entry| {
            entry.depth() == 0
                || (entry.file_name() != ".enmesh-trash" && entry.file_name() != ".capture-staging")
        })
        .flatten()
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let fname = entry.file_name().to_string_lossy();
        if fname.starts_with('.') {
            continue;
        }
        let fmt = detect_format(&fname);
        if is_indexable_format(fmt) {
            discovered.push(entry.into_path());
        }
    }

    let total = discovered.len().max(1);
    let mut indexed_count = 0usize;

    for (idx, full_path) in discovered.iter().enumerate() {
        let rel_path = full_path
            .strip_prefix(&root)
            .unwrap_or(full_path)
            .to_string_lossy()
            .replace('\\', "/");
        let filename = full_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(&rel_path)
            .to_string();
        let format = detect_format(&filename);
        let category = classify_format(format);

        let mut tx = begin_org_tx(pool, job.org_id).await?;
        let existing = sqlx::query_scalar::<_, bool>(
            "SELECT trash_state IS NOT NULL FROM file_entries WHERE org_id = $1 AND storage_source_id = $2 AND relative_path = $3 AND inner_path IS NULL AND NOT relink_shadow FOR UPDATE",
        ).bind(job.org_id).bind(source.id).bind(&rel_path).fetch_optional(&mut *tx).await?;
        if existing == Some(true) {
            continue;
        }

        let meta = fs::metadata(full_path)?;
        let size_bytes = meta.len() as i64;
        let mtime_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64);

        let sha256 = sha256_reader(fs::File::open(full_path)?)?;

        let entry_id: Option<Uuid> = sqlx::query_scalar(
            r#"
            INSERT INTO file_entries (
                org_id, storage_source_id, relative_path, inner_path, filename,
                format, category, size_bytes, sha256, mtime_ms
            )
            VALUES ($1, $2, $3, NULL, $4, $5, $6, $7, $8, $9)
            ON CONFLICT (org_id, storage_source_id, relative_path, COALESCE(inner_path, '')) WHERE NOT relink_shadow
            DO UPDATE SET
                size_bytes = EXCLUDED.size_bytes,
                sha256 = EXCLUDED.sha256,
                mtime_ms = EXCLUDED.mtime_ms,
                updated_at = NOW()
            WHERE file_entries.trash_state IS NULL
            RETURNING id
            "#,
        )
        .bind(job.org_id)
        .bind(source.id)
        .bind(&rel_path)
        .bind(&filename)
        .bind(format)
        .bind(category)
        .bind(size_bytes)
        .bind(&sha256)
        .bind(mtime_ms)
        .fetch_optional(&mut *tx)
        .await?;
        tx.commit().await?;
        let Some(entry_id) = entry_id else { continue };

        indexed_count += 1;

        // In-place multi-format archive browsing (ZIP, RAR, 7Z, TAR, TGZ): index virtual members
        // without ever extracting or writing sidecars into source directories.
        if matches!(format, "zip" | "rar" | "7z" | "tar" | "tgz") {
            match inspect_archive_path(format, full_path) {
                Ok(members) => {
                    index_archive_members(
                        pool, job.org_id, source.id, entry_id, &rel_path, members,
                    )
                    .await?;
                }
                Err(err) => {
                    warn!(file = %rel_path, format = %format, error = %err, "failed to inspect archive headers");
                }
            }
        } else if is_geometry_processable(format) {
            enqueue_geometry_job(pool, job.org_id, entry_id).await?;
        }

        if idx % 10 == 0 || idx + 1 == total {
            let pct = 10 + (((idx + 1) * 85) / total) as i32;
            update_job_progress(
                pool,
                job,
                pct,
                &format!("Indexed {}/{} files", idx + 1, discovered.len()),
            )
            .await?;
        }
    }

    sqlx::query(
        "UPDATE storage_sources SET last_scanned_at = NOW(), file_count = (SELECT count(*)::int FROM file_entries WHERE storage_source_id = $1 AND NOT relink_shadow), updated_at = NOW() WHERE id = $1",
    )
    .bind(source.id)
    .execute(pool)
    .await?;

    info!(source_id = %source.id, indexed = indexed_count, "storage scan complete");
    Ok(format!("Indexed {indexed_count} files"))
}

fn is_geometry_processable(format: &str) -> bool {
    matches!(
        format,
        "gcode"
            | "bgcode"
            | "stl"
            | "3mf"
            | "obj"
            | "ply"
            | "glb"
            | "fbx"
            | "step"
            | "stp"
            | "iges"
            | "igs"
            | "3dm"
            | "f3d"
            | "f3z"
    )
}

/// Opens a PostgreSQL transaction with `app.current_org_id` bound so Row-Level Security
/// policies (`tenant_isolation`) are enforced on every tenant-scoped query.
pub(crate) async fn begin_org_tx(pool: &PgPool, org_id: Uuid) -> Result<Transaction<'_, Postgres>> {
    let mut tx = pool.begin().await?;
    sqlx::query("SELECT set_config('app.current_org_id', $1, true)")
        .bind(org_id.to_string())
        .execute(&mut *tx)
        .await?;
    Ok(tx)
}

async fn index_archive_members(
    pool: &PgPool,
    org_id: Uuid,
    storage_source_id: Uuid,
    archive_entry_id: Uuid,
    rel_path: &str,
    members: Vec<ArchiveMemberInfo>,
) -> Result<()> {
    let mut tx = begin_org_tx(pool, org_id).await?;
    let member_count = members.len() as i32;
    let manifest_hash = compute_archive_manifest_hash(&members);
    let archive_meta = json!({
        "archiveMemberCount": member_count,
        "archiveManifestHash": manifest_hash,
    });
    let updated = sqlx::query(
        "UPDATE file_entries SET extracted_meta_json = COALESCE(extracted_meta_json, '{}'::jsonb) || $1::jsonb WHERE id = $2 AND org_id = $3 AND trash_state IS NULL AND NOT relink_shadow AND storage_source_id = $4 AND relative_path = $5",
    )
    .bind(&archive_meta)
    .bind(archive_entry_id)
    .bind(org_id)
    .bind(storage_source_id)
    .bind(rel_path)
    .execute(&mut *tx)
    .await?;
    if updated.rows_affected() == 0 {
        return Ok(());
    }

    for member in members {
        let member_id: Uuid = sqlx::query_scalar(
            r#"
            INSERT INTO file_entries (
                org_id, storage_source_id, parent_archive_id, relative_path, inner_path,
                filename, format, category, size_bytes, compressed_size, byte_offset
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
            ON CONFLICT (org_id, storage_source_id, relative_path, COALESCE(inner_path, '')) WHERE NOT relink_shadow
            DO UPDATE SET
                size_bytes = EXCLUDED.size_bytes,
                compressed_size = EXCLUDED.compressed_size,
                byte_offset = EXCLUDED.byte_offset,
                updated_at = NOW()
            RETURNING id
            "#,
        )
        .bind(org_id)
        .bind(storage_source_id)
        .bind(archive_entry_id)
        .bind(rel_path)
        .bind(&member.inner_path)
        .bind(&member.filename)
        .bind(&member.format)
        .bind(&member.category)
        .bind(member.uncompressed_size)
        .bind(member.compressed_size)
        .bind(member.byte_offset)
        .fetch_one(&mut *tx)
        .await?;

        if is_geometry_processable(member.format.as_str()) {
            sqlx::query(
                r#"
                INSERT INTO jobs (org_id, job_type, lane, priority, payload_json, status)
                VALUES ($1, 'process_geometry', 'ingest', 150, $2, 'queued')
                "#,
            )
            .bind(org_id)
            .bind(json!({ "fileEntryId": member_id }))
            .execute(&mut *tx)
            .await?;
        }
    }

    tx.commit().await?;
    Ok(())
}

/// Scans an S3/R2 bucket source, inspecting remote ZIP archives via HTTP Range requests
/// (Central Directory only) without downloading multi-gigabyte archives.
async fn handle_scan_s3_source(
    pool: &PgPool,
    job: &ClaimedJob,
    source: &StorageSourceRow,
) -> Result<String> {
    let s3_cfg = S3SourceConfig::from_config_json(&source.config_json)?;
    update_job_progress(pool, job, 5, "Listing S3 objects...").await?;

    let objects = s3_cfg.list_objects().await?;
    let indexable: Vec<_> = objects
        .into_iter()
        .filter(|obj| {
            let fname = Path::new(&obj.relative_path)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or(&obj.relative_path);
            !obj.relative_path.starts_with(".capture-staging/")
                && !fname.starts_with('.')
                && is_indexable_format(detect_format(fname))
        })
        .collect();

    let total = indexable.len().max(1);
    let mut indexed_count = 0usize;

    for (idx, obj) in indexable.iter().enumerate() {
        let filename = Path::new(&obj.relative_path)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(&obj.relative_path)
            .to_string();
        let format = detect_format(&filename);
        let category = classify_format(format);

        let entry_id = {
            let mut tx = begin_org_tx(pool, job.org_id).await?;
            let id: Option<Uuid> = sqlx::query_scalar(
                r#"
                INSERT INTO file_entries (
                    org_id, storage_source_id, relative_path, inner_path, filename,
                    format, category, size_bytes
                )
                VALUES ($1, $2, $3, NULL, $4, $5, $6, $7)
                ON CONFLICT (org_id, storage_source_id, relative_path, COALESCE(inner_path, '')) WHERE NOT relink_shadow
                DO UPDATE SET
                    size_bytes = EXCLUDED.size_bytes,
                    updated_at = NOW()
                WHERE file_entries.trash_state IS NULL
                RETURNING id
                "#,
            )
            .bind(job.org_id)
            .bind(source.id)
            .bind(&obj.relative_path)
            .bind(&filename)
            .bind(format)
            .bind(category)
            .bind(obj.size_bytes)
            .fetch_optional(&mut *tx)
            .await?;
            tx.commit().await?;
            id
        };

        let Some(entry_id) = entry_id else { continue };
        indexed_count += 1;

        if format == "zip" {
            let reader = S3RangeReader::new(s3_cfg.clone(), &obj.relative_path)?;
            match inspect_zip_range(&reader).await {
                Ok(members) => {
                    index_archive_members(
                        pool,
                        job.org_id,
                        source.id,
                        entry_id,
                        &obj.relative_path,
                        members,
                    )
                    .await?;
                }
                Err(err) => {
                    warn!(file = %obj.relative_path, error = %err, "failed to inspect S3 ZIP via HTTP Range");
                }
            }
        } else if is_geometry_processable(format) {
            enqueue_geometry_job(pool, job.org_id, entry_id).await?;
        }

        if idx % 10 == 0 || idx + 1 == total {
            let pct = 10 + (((idx + 1) * 85) / total) as i32;
            update_job_progress(
                pool,
                job,
                pct,
                &format!("Indexed {}/{} S3 objects", idx + 1, indexable.len()),
            )
            .await?;
        }
    }

    let mut tx = begin_org_tx(pool, job.org_id).await?;
    sqlx::query(
        "UPDATE storage_sources SET last_scanned_at = NOW(), file_count = (SELECT count(*)::int FROM file_entries WHERE storage_source_id = $1 AND org_id = $2), updated_at = NOW() WHERE id = $1 AND org_id = $2",
    )
    .bind(source.id)
    .bind(job.org_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    Ok(format!("Indexed {indexed_count} S3 objects"))
}

async fn enqueue_geometry_job(pool: &PgPool, org_id: Uuid, file_entry_id: Uuid) -> Result<()> {
    sqlx::query(
        r#"
        INSERT INTO jobs (org_id, job_type, lane, priority, payload_json, status)
        VALUES ($1, 'process_geometry', 'ingest', 150, $2, 'queued')
        "#,
    )
    .bind(org_id)
    .bind(json!({ "fileEntryId": file_entry_id }))
    .execute(pool)
    .await?;
    Ok(())
}

/// Parses mesh geometry (STL, 3MF, OBJ, PLY, GLB), computes dimensions + canonical mesh hash,
/// renders a studio-lit PNG thumbnail into ENMESH_DERIVATIVES_DIR, and notifies live SSE clients.
async fn handle_process_geometry(
    pool: &PgPool,
    cfg: &WorkerConfig,
    job: &ClaimedJob,
) -> Result<String> {
    let entry_id_str = job
        .payload_json
        .get("fileEntryId")
        .and_then(|v| v.as_str())
        .ok_or_else(|| anyhow!("missing fileEntryId in process_geometry payload"))?;
    let entry_id = Uuid::parse_str(entry_id_str)?;

    let mut tx = begin_org_tx(pool, job.org_id).await?;
    // Archive indexing takes the parent lock before updating members.
    let parent_id = sqlx::query_scalar::<_, Option<Uuid>>(
        "SELECT parent_archive_id FROM file_entries WHERE id = $1 AND org_id = $2",
    )
    .bind(entry_id)
    .bind(job.org_id)
    .fetch_optional(&mut *tx)
    .await?
    .flatten();
    if let Some(parent_id) = parent_id {
        let parent = sqlx::query_scalar::<_, Uuid>(
            "SELECT id FROM file_entries WHERE id = $1 AND org_id = $2 AND trash_state IS NULL FOR SHARE",
        ).bind(parent_id).bind(job.org_id).fetch_optional(&mut *tx).await?;
        if parent.is_none() {
            return Ok("Archive is missing or in Trash".into());
        }
    }

    let entry = sqlx::query_as::<_, FileEntryRow>(
        r#"
        SELECT id, org_id, storage_source_id, parent_archive_id, relative_path, inner_path,
               filename, format, size_bytes, compressed_size, byte_offset
        FROM file_entries
        WHERE id = $1 AND org_id = $2 AND trash_state IS NULL
        FOR UPDATE
        "#,
    )
    .bind(entry_id)
    .bind(job.org_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(entry) = entry else {
        return Ok("File is missing or in Trash".into());
    };
    let source = sqlx::query_as::<_, StorageSourceRow>(
        "SELECT id, kind::text AS kind, config_json FROM storage_sources WHERE id = $1 AND org_id = $2",
    )
    .bind(entry.storage_source_id)
    .bind(job.org_id)
    .fetch_one(&mut *tx)
    .await?;

    let is_slice = matches!(entry.format.as_str(), "gcode" | "bgcode")
        || entry.filename.to_ascii_lowercase().ends_with(".gcode.3mf");
    if is_slice && entry.size_bytes > crate::gcode::MAX_BYTES as i64 {
        anyhow::bail!("G-code too large");
    }
    let bytes = if source.kind == "s3" {
        let s3_cfg = S3SourceConfig::from_config_json(&source.config_json)?;
        let reader = S3RangeReader::new(s3_cfg, &entry.relative_path)?;
        if entry.parent_archive_id.is_some() {
            let inner = entry
                .inner_path
                .as_deref()
                .ok_or_else(|| anyhow!("archive member entry missing inner_path"))?;
            let member = ArchiveMemberInfo {
                inner_path: inner.to_string(),
                filename: entry.filename.clone(),
                format: entry.format.clone(),
                category: classify_format(&entry.format).to_string(),
                compressed_size: entry.compressed_size.unwrap_or(0),
                uncompressed_size: entry.size_bytes,
                byte_offset: entry.byte_offset.unwrap_or(0),
            };
            read_zip_member_range(&reader, &member).await?
        } else {
            let len = reader.content_length().await?;
            if is_slice && len > crate::gcode::MAX_BYTES as u64 {
                anyhow::bail!("G-code too large");
            }
            if len == 0 {
                Vec::new()
            } else {
                reader.read_range(0, len - 1).await?
            }
        }
    } else {
        let root_str = source
            .config_json
            .get("rootPath")
            .and_then(|v| v.as_str())
            .ok_or_else(|| anyhow!("storage source {} missing rootPath", source.id))?;
        let full_path = Path::new(root_str).join(&entry.relative_path);

        if entry.parent_archive_id.is_some() {
            let inner = entry
                .inner_path
                .as_deref()
                .ok_or_else(|| anyhow!("archive member entry missing inner_path"))?;
            let archive_fmt = detect_format(&entry.relative_path);
            read_archive_member(archive_fmt, &full_path, inner)?
        } else {
            if is_slice {
                use std::io::Read;
                let mut bytes = Vec::new();
                fs::File::open(&full_path)?
                    .take(crate::gcode::MAX_BYTES as u64 + 1)
                    .read_to_end(&mut bytes)?;
                bytes
            } else {
                fs::read(&full_path)
                    .with_context(|| format!("failed reading model file {}", full_path.display()))?
            }
        }
    };

    let content_sha256 = hex::encode(Sha256::digest(&bytes));
    let is_cad = matches!(entry.format.as_str(), "step" | "stp" | "iges" | "igs");
    let mut slice_meta = None;
    let parsed = if is_slice {
        let slice = crate::gcode::parse(&entry.format, &bytes)?;
        let key = format!(
            "toolpaths/{}/{}-{}.json",
            entry.org_id, entry.id, content_sha256
        );
        let path = cfg.derivatives_dir.join(key);
        fs::create_dir_all(path.parent().context("Invalid derivative path")?)?;
        let tmp = path.with_extension(format!("{}.tmp", Uuid::new_v4()));
        let write = || -> Result<()> {
            let mut file = std::io::BufWriter::new(fs::File::create(&tmp)?);
            serde_json::to_writer(&mut file, &slice)?;
            std::io::Write::flush(&mut file)?;
            fs::rename(&tmp, &path)?;
            Ok(())
        };
        if let Err(err) = write() {
            let _ = fs::remove_file(tmp);
            return Err(err);
        }
        let mut parsed =
            crate::geometry::summarize_triangles(vec![], Some(entry.format == "bgcode"));
        parsed.slicer_name = slice.plates[0].info["slicerName"]
            .as_str()
            .map(str::to_owned);
        parsed.plates = slice
            .plates
            .iter()
            .enumerate()
            .map(|(i, p)| crate::geometry::PlateMetadata {
                index: i as i32,
                name: Some(p.name.clone()),
                object_count: None,
                print_time_seconds: p.info["printTimeSeconds"].as_f64(),
                filament_grams: p.info["filamentGrams"].as_f64(),
                filament_colors: None,
            })
            .collect();
        slice_meta = Some(
            json!({"sha256":content_sha256,"layerCount":slice.plates.iter().map(|p|p.layers.len()).sum::<usize>(),
            "plates":slice.plates.iter().map(|p|&p.info).collect::<Vec<_>>()}),
        );
        parsed.embedded_thumbnail_png = slice.png;
        parsed
    } else if is_cad {
        parse_cad_with_solidcraft(&cfg.solidcraft_bin, &entry.format, &bytes).await?
    } else {
        parse_format_bytes(&entry.format, &bytes)?
    };

    // Write optimized web .glb derivative for CAD and FBX assets into ENMESH_DERIVATIVES_DIR
    let web_derivative_key = if let Some(glb_bytes) = parsed.web_derivative_glb.as_ref() {
        let rel_key = format!("derivatives/{}/{}.glb", entry.org_id, entry.id);
        let out_path = cfg.derivatives_dir.join(&rel_key);
        if let Some(parent) = out_path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(&out_path, glb_bytes)?;
        debug!(derivative = %out_path.display(), "wrote web .glb derivative");
        Some(rel_key)
    } else {
        None
    };

    // Render thumbnail (prefer embedded 3MF plate_1.png; use WebP for CAD/FBX, PNG for legacy meshes)
    let prefer_webp = is_cad || entry.format == "fbx";
    let thumb_output: Option<(&'static str, Vec<u8>)> =
        if let Some(embedded) = parsed.embedded_thumbnail_png.as_ref() {
            Some(("png", embedded.clone()))
        } else if !parsed.triangles.is_empty() {
            if prefer_webp {
                Some(("webp", render_mesh_thumbnail_webp(&parsed.triangles, 512)?))
            } else {
                Some(("png", render_mesh_thumbnail_png(&parsed.triangles, 512)?))
            }
        } else {
            None
        };

    let thumbnail_key = if let Some((ext, thumb_bytes)) = thumb_output {
        let rel_key = format!("thumbnails/{}/{}.{ext}", entry.org_id, entry.id);
        let out_path = cfg.derivatives_dir.join(&rel_key);
        if let Some(parent) = out_path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(&out_path, &thumb_bytes)?;
        debug!(thumb = %out_path.display(), "wrote thumbnail derivative");
        Some(rel_key)
    } else {
        None
    };

    let plate_count: Option<i32> = if parsed.plates.is_empty() {
        None
    } else {
        Some(parsed.plates.len() as i32)
    };

    let part_count: Option<usize> = if parsed.assembly_parts.is_empty() {
        None
    } else {
        Some(parsed.assembly_parts.len())
    };

    let extracted_meta = json!({
        "gcode":slice_meta,
        "triangleCount": parsed.triangle_count,
        "vertexCount": parsed.vertex_count,
        "volumeMm3": parsed.volume_mm3,
        "surfaceAreaMm2": parsed.surface_area_mm2,
        "isBinary": parsed.is_binary,
        "plates": parsed.plates,
        "filaments": parsed.filaments,
        "slicerName": parsed.slicer_name,
        "webDerivativeKey": web_derivative_key,
        "assemblyParts": if parsed.assembly_parts.is_empty() { Value::Null } else { json!(parsed.assembly_parts) },
        "partCount": part_count,
        "cadEval": parsed.cad_eval,
        "layers": if parsed.layers.is_empty() { Value::Null } else { json!(parsed.layers) },
        "cadMetadata": parsed.cad_metadata,
    });

    {
        sqlx::query(
            r#"
            UPDATE file_entries
            SET sha256 = $1,
                dimensions_mm = COALESCE($2, dimensions_mm),
                plate_count = $3,
                thumbnail_key = CASE WHEN sha256 IS DISTINCT FROM $1 THEN $4 ELSE COALESCE($4, thumbnail_key) END,
                extracted_meta_json = COALESCE(extracted_meta_json, '{}'::jsonb) || jsonb_strip_nulls($5::jsonb),
                updated_at = NOW()
            WHERE id = $6 AND org_id = $7
            "#,
        )
        .bind(&content_sha256)
        .bind(parsed.dimensions_mm.as_ref().map(|d| json!(d)))
        .bind(plate_count)
        .bind(&thumbnail_key)
        .bind(&extracted_meta)
        .bind(entry.id)
        .bind(entry.org_id)
        .execute(&mut *tx)
        .await?;

        // Store Stage-4 canonical mesh hash & Stage-5 128-dim PCA/D2 pgvector shape descriptor,
        // or clear any stale fingerprint if reprocessing the current file yields no descriptor.
        if parsed.canonical_mesh_hash.is_some() || parsed.shape_vector.is_some() {
            let bbox_ratios = parsed.dimensions_mm.as_ref().map(|d| {
                let max_d = d.x.max(d.y).max(d.z).max(1e-6);
                json!([d.x / max_d, d.y / max_d, d.z / max_d])
            });
            let shape_vec_lit = parsed.shape_vector.as_ref().map(format_pgvector);

            sqlx::query(
                r#"
                INSERT INTO geometry_fingerprints (org_id, file_entry_id, canonical_mesh_hash, shape_vector, tri_count, volume_mm3, bbox_ratios)
                VALUES ($1, $2, $3, $4::vector(128), $5, $6, $7)
                ON CONFLICT (file_entry_id)
                DO UPDATE SET
                    canonical_mesh_hash = EXCLUDED.canonical_mesh_hash,
                    shape_vector = EXCLUDED.shape_vector,
                    tri_count = EXCLUDED.tri_count,
                    volume_mm3 = EXCLUDED.volume_mm3,
                    bbox_ratios = EXCLUDED.bbox_ratios
                "#,
            )
            .bind(entry.org_id)
            .bind(entry.id)
            .bind(parsed.canonical_mesh_hash.as_deref())
            .bind(shape_vec_lit.as_deref())
            .bind(parsed.triangle_count as i32)
            .bind(parsed.volume_mm3)
            .bind(bbox_ratios)
            .execute(&mut *tx)
            .await?;
        } else {
            sqlx::query(
                "DELETE FROM geometry_fingerprints WHERE org_id = $1 AND file_entry_id = $2",
            )
            .bind(entry.org_id)
            .bind(entry.id)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
    }

    if thumbnail_key.is_some() {
        if let Err(err) = crate::vision::queue_thumbnail(pool, entry.org_id, entry.id).await {
            warn!(file_entry_id = %entry.id, error = %err, "failed to queue thumbnail caption");
        }
        notify_event(
            pool,
            json!({
                "type": "thumbnail.ready",
                "orgId": entry.org_id,
                "fileEntryId": entry.id,
                "timestamp": Utc::now().to_rfc3339(),
            }),
        )
        .await?;

        // Refresh 2x2 contact-sheet thumbnail on the parent archive pack (stored in derivatives_dir)
        if let Some(parent_id) = entry.parent_archive_id {
            if let Err(err) =
                refresh_archive_contact_sheet(pool, cfg, entry.org_id, parent_id).await
            {
                warn!(archive_id = %parent_id, error = %err, "failed to update archive 2x2 contact sheet");
            }
        }
    }

    Ok(format!(
        "Processed {} ({} triangles)",
        entry.format.to_uppercase(),
        parsed.triangle_count
    ))
}

async fn refresh_archive_contact_sheet(
    pool: &PgPool,
    cfg: &WorkerConfig,
    org_id: Uuid,
    archive_id: Uuid,
) -> Result<()> {
    let thumb_keys: Vec<String> = {
        let mut tx = begin_org_tx(pool, org_id).await?;
        let keys = sqlx::query_scalar(
            r#"
            SELECT thumbnail_key
            FROM file_entries
            WHERE org_id = $1 AND parent_archive_id = $2 AND thumbnail_key IS NOT NULL
            ORDER BY filename ASC
            LIMIT 4
            "#,
        )
        .bind(org_id)
        .bind(archive_id)
        .fetch_all(&mut *tx)
        .await?;
        tx.commit().await?;
        keys
    };

    if thumb_keys.is_empty() {
        return Ok(());
    }

    let mut tiles = Vec::with_capacity(thumb_keys.len());
    for key in thumb_keys {
        let p = cfg.derivatives_dir.join(&key);
        if let Ok(bytes) = fs::read(&p) {
            tiles.push(bytes);
        }
    }
    if tiles.is_empty() {
        return Ok(());
    }

    let sheet_png = render_contact_sheet_2x2(&tiles, 512)?;
    let rel_key = format!("thumbnails/{org_id}/{archive_id}.png");
    let out_path = cfg.derivatives_dir.join(&rel_key);
    if let Some(parent) = out_path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(&out_path, &sheet_png)?;

    let mut tx = begin_org_tx(pool, org_id).await?;
    sqlx::query(
        "UPDATE file_entries SET thumbnail_key = $1, updated_at = NOW() WHERE id = $2 AND org_id = $3",
    )
    .bind(&rel_key)
    .bind(archive_id)
    .bind(org_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    notify_event(
        pool,
        json!({
            "type": "thumbnail.ready",
            "orgId": org_id,
            "fileEntryId": archive_id,
            "timestamp": Utc::now().to_rfc3339(),
        }),
    )
    .await?;

    Ok(())
}

#[cfg(test)]
mod hash_reader_tests {
    use super::sha256_reader;
    use std::io::{Error, ErrorKind, Read};

    struct InterruptedOnce(u8);

    impl Read for InterruptedOnce {
        fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
            match self.0 {
                0 => {
                    self.0 = 1;
                    Err(Error::from(ErrorKind::Interrupted))
                }
                1 => {
                    self.0 = 2;
                    "abc".as_bytes().read(buffer)
                }
                _ => Ok(0),
            }
        }
    }

    #[test]
    fn interrupted_file_read_retries_before_hashing() {
        let digest = sha256_reader(InterruptedOnce(0)).unwrap();
        assert_eq!(digest, sha256_reader("abc".as_bytes()).unwrap());
    }
}
