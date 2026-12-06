use std::fs;
use std::path::{Path, PathBuf};

use anyhow::{anyhow, Context, Result};
use chrono::Utc;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::{FromRow, PgPool};
use tracing::{debug, info, warn};
use uuid::Uuid;
use walkdir::WalkDir;

use crate::archive::{inspect_zip_bytes, read_zip_member};
use crate::config::WorkerConfig;
use crate::formats::{classify_format, detect_format, is_indexable_format};
use crate::geometry::parse_format_bytes;
use crate::geometry::render::render_mesh_thumbnail_png;
use crate::queue::{notify_event, update_job_progress, ClaimedJob};

#[derive(Debug, FromRow)]
struct StorageSourceRow {
    id: Uuid,
    kind: String,
    config_json: Value,
}

#[derive(Debug, FromRow)]
struct FileEntryRow {
    id: Uuid,
    org_id: Uuid,
    storage_source_id: Uuid,
    parent_archive_id: Option<Uuid>,
    relative_path: String,
    inner_path: Option<String>,
    format: String,
}

pub async fn dispatch_job(pool: &PgPool, cfg: &WorkerConfig, job: &ClaimedJob) -> Result<String> {
    match job.job_type.as_str() {
        "scan_storage_source" => handle_scan_storage_source(pool, job).await,
        "process_geometry" => handle_process_geometry(pool, cfg, job).await,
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
        return Ok("S3 remote scan queued (Milestone 1 S3 listing runs via API driver)".into());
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
    for entry in WalkDir::new(&root).follow_links(false).into_iter().flatten() {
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

        let meta = fs::metadata(full_path)?;
        let size_bytes = meta.len() as i64;
        let mtime_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64);

        let bytes = fs::read(full_path)?;
        let sha256 = hex::encode(Sha256::digest(&bytes));

        let entry_id: Uuid = sqlx::query_scalar(
            r#"
            INSERT INTO file_entries (
                org_id, storage_source_id, relative_path, inner_path, filename,
                format, category, size_bytes, sha256, mtime_ms
            )
            VALUES ($1, $2, $3, NULL, $4, $5, $6, $7, $8, $9)
            ON CONFLICT (org_id, storage_source_id, relative_path, COALESCE(inner_path, ''))
            DO UPDATE SET
                size_bytes = EXCLUDED.size_bytes,
                sha256 = EXCLUDED.sha256,
                mtime_ms = EXCLUDED.mtime_ms,
                updated_at = NOW()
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
        .fetch_one(pool)
        .await?;

        indexed_count += 1;

        // In-place ZIP archive browsing: index virtual members without unpacking archive
        if format == "zip" {
            match inspect_zip_bytes(&bytes) {
                Ok(members) => {
                    let member_count = members.len() as i32;
                    sqlx::query(
                        "UPDATE file_entries SET extracted_meta_json = jsonb_set(extracted_meta_json, '{archiveMemberCount}', to_jsonb($1::int)) WHERE id = $2",
                    )
                    .bind(member_count)
                    .bind(entry_id)
                    .execute(pool)
                    .await?;

                    for member in members {
                        let member_id: Uuid = sqlx::query_scalar(
                            r#"
                            INSERT INTO file_entries (
                                org_id, storage_source_id, parent_archive_id, relative_path, inner_path,
                                filename, format, category, size_bytes, compressed_size, byte_offset
                            )
                            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
                            ON CONFLICT (org_id, storage_source_id, relative_path, COALESCE(inner_path, ''))
                            DO UPDATE SET
                                size_bytes = EXCLUDED.size_bytes,
                                compressed_size = EXCLUDED.compressed_size,
                                byte_offset = EXCLUDED.byte_offset,
                                updated_at = NOW()
                            RETURNING id
                            "#,
                        )
                        .bind(job.org_id)
                        .bind(source.id)
                        .bind(entry_id)
                        .bind(&rel_path)
                        .bind(&member.inner_path)
                        .bind(&member.filename)
                        .bind(&member.format)
                        .bind(&member.category)
                        .bind(member.uncompressed_size)
                        .bind(member.compressed_size)
                        .bind(member.byte_offset)
                        .fetch_one(pool)
                        .await?;

                        if matches!(member.format.as_str(), "stl" | "3mf" | "obj" | "ply" | "glb") {
                            enqueue_geometry_job(pool, job.org_id, member_id).await?;
                        }
                    }
                }
                Err(err) => {
                    warn!(file = %rel_path, error = %err, "failed to inspect ZIP central directory");
                }
            }
        } else if matches!(format, "stl" | "3mf" | "obj" | "ply" | "glb") {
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
        "UPDATE storage_sources SET last_scanned_at = NOW(), file_count = (SELECT count(*)::int FROM file_entries WHERE storage_source_id = $1), updated_at = NOW() WHERE id = $1",
    )
    .bind(source.id)
    .execute(pool)
    .await?;

    info!(source_id = %source.id, indexed = indexed_count, "storage scan complete");
    Ok(format!("Indexed {indexed_count} files"))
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

    let entry = sqlx::query_as::<_, FileEntryRow>(
        r#"
        SELECT id, org_id, storage_source_id, parent_archive_id, relative_path, inner_path, format
        FROM file_entries
        WHERE id = $1 AND org_id = $2
        "#,
    )
    .bind(entry_id)
    .bind(job.org_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| anyhow!("file entry {entry_id} not found"))?;

    let source = sqlx::query_as::<_, StorageSourceRow>(
        "SELECT id, kind::text AS kind, config_json FROM storage_sources WHERE id = $1",
    )
    .bind(entry.storage_source_id)
    .fetch_one(pool)
    .await?;

    let root_str = source
        .config_json
        .get("rootPath")
        .and_then(|v| v.as_str())
        .ok_or_else(|| anyhow!("storage source {} missing rootPath", source.id))?;
    let full_path = Path::new(root_str).join(&entry.relative_path);

    let bytes = if entry.parent_archive_id.is_some() {
        let inner = entry
            .inner_path
            .as_deref()
            .ok_or_else(|| anyhow!("archive member entry missing inner_path"))?;
        read_zip_member(&full_path, inner)?
    } else {
        fs::read(&full_path)
            .with_context(|| format!("failed reading model file {}", full_path.display()))?
    };

    let parsed = parse_format_bytes(&entry.format, &bytes)?;

    // Render thumbnail (prefer embedded 3MF plate_1.png when present, otherwise software Phong rasterizer)
    let thumb_bytes = if let Some(embedded) = parsed.embedded_thumbnail_png.as_ref() {
        Some(embedded.clone())
    } else if !parsed.triangles.is_empty() {
        Some(render_mesh_thumbnail_png(&parsed.triangles, 512)?)
    } else {
        None
    };

    let thumbnail_key = if let Some(png_bytes) = thumb_bytes {
        let rel_key = format!("thumbnails/{}/{}.png", entry.org_id, entry.id);
        let out_path = cfg.derivatives_dir.join(&rel_key);
        if let Some(parent) = out_path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(&out_path, &png_bytes)?;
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

    let extracted_meta = json!({
        "triangleCount": parsed.triangle_count,
        "vertexCount": parsed.vertex_count,
        "volumeMm3": parsed.volume_mm3,
        "surfaceAreaMm2": parsed.surface_area_mm2,
        "isBinary": parsed.is_binary,
        "plates": parsed.plates,
        "filaments": parsed.filaments,
        "slicerName": parsed.slicer_name,
    });

    sqlx::query(
        r#"
        UPDATE file_entries
        SET dimensions_mm = COALESCE($1, dimensions_mm),
            plate_count = $2,
            thumbnail_key = COALESCE($3, thumbnail_key),
            extracted_meta_json = COALESCE(extracted_meta_json, '{}'::jsonb) || $4::jsonb,
            updated_at = NOW()
        WHERE id = $5
        "#,
    )
    .bind(parsed.dimensions_mm.as_ref().map(|d| json!(d)))
    .bind(plate_count)
    .bind(&thumbnail_key)
    .bind(&extracted_meta)
    .bind(entry.id)
    .execute(pool)
    .await?;

    // Store Stage-4 canonical mesh hash & bounding-box ratios for Milestone 2 dedup
    if let Some(canonical_hash) = parsed.canonical_mesh_hash.as_deref() {
        let bbox_ratios = parsed.dimensions_mm.as_ref().map(|d| {
            let max_d = d.x.max(d.y).max(d.z).max(1e-6);
            json!([d.x / max_d, d.y / max_d, d.z / max_d])
        });

        sqlx::query(
            r#"
            INSERT INTO geometry_fingerprints (org_id, file_entry_id, canonical_mesh_hash, tri_count, volume_mm3, bbox_ratios)
            VALUES ($1, $2, $3, $4, $5, $6)
            ON CONFLICT (file_entry_id)
            DO UPDATE SET
                canonical_mesh_hash = EXCLUDED.canonical_mesh_hash,
                tri_count = EXCLUDED.tri_count,
                volume_mm3 = EXCLUDED.volume_mm3,
                bbox_ratios = EXCLUDED.bbox_ratios
            "#,
        )
        .bind(entry.org_id)
        .bind(entry.id)
        .bind(canonical_hash)
        .bind(parsed.triangle_count as i32)
        .bind(parsed.volume_mm3)
        .bind(bbox_ratios)
        .execute(pool)
        .await?;
    }

    if thumbnail_key.is_some() {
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
    }

    Ok(format!(
        "Processed {} ({} triangles)",
        entry.format.to_uppercase(),
        parsed.triangle_count
    ))
}
