use std::collections::{HashMap, HashSet};

use anyhow::Result;
use serde_json::Value;
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

use crate::handlers::begin_org_tx;
use crate::queue::{update_job_progress, ClaimedJob};

#[derive(Debug, FromRow)]
struct FileDedupRow {
    id: Uuid,
    storage_source_id: Uuid,
    sha256: Option<String>,
    relative_path: String,
    filename: String,
    category: String,
    parent_archive_id: Option<Uuid>,
    extracted_meta_json: Option<Value>,
}

#[derive(Debug, FromRow)]
struct CanonicalHashRow {
    file_entry_id: Uuid,
    canonical_mesh_hash: String,
}

#[derive(Debug, FromRow)]
struct VectorPairRow {
    file_a: Uuid,
    file_b: Uuid,
    similarity: f64,
}

/// Runs the full 7-stage geometry-aware duplicate detection pipeline for a workspace inside
/// an org-scoped PostgreSQL RLS transaction (`begin_org_tx`):
/// - Stage 1/2: Exact SHA-256 byte matches (auto_grouped)
/// - Stage 3: Sorted archive manifest hash matches (auto_grouped)
/// - Stage 4: Canonical mesh hash matches across format conversions (auto_grouped)
/// - Stage 5: 128-dim pgvector PCA/D2 cosine similarity >= 0.96 (queued open for review)
/// - Stage 6: Multi-part assembly overlap Jaccard >= 0.5 (queued open for review)
/// - Stage 7: Folder / pack Jaccard similarity >= 0.6 (queued open for review)
pub async fn handle_run_dedup_scan(pool: &PgPool, job: &ClaimedJob) -> Result<String> {
    update_job_progress(pool, job, 10, "Loading workspace catalog & fingerprints").await?;

    let mut tx = begin_org_tx(pool, job.org_id).await?;

    let files: Vec<FileDedupRow> = sqlx::query_as(
        r#"
        SELECT id, storage_source_id, sha256, relative_path, filename, category, parent_archive_id, extracted_meta_json
        FROM file_entries
        WHERE org_id = $1
        ORDER BY created_at ASC
        "#,
    )
    .bind(job.org_id)
    .fetch_all(&mut *tx)
    .await?;

    let canonical_rows: Vec<CanonicalHashRow> = sqlx::query_as(
        r#"
        SELECT file_entry_id, canonical_mesh_hash
        FROM geometry_fingerprints
        WHERE org_id = $1 AND canonical_mesh_hash IS NOT NULL
        "#,
    )
    .bind(job.org_id)
    .fetch_all(&mut *tx)
    .await?;

    // Track already-existing pairs in duplicate_group_items for idempotency
    let existing_pairs: Vec<(Uuid, Uuid)> = sqlx::query_as(
        r#"
        SELECT a.file_entry_id, b.file_entry_id
        FROM duplicate_group_items a
        JOIN duplicate_group_items b
          ON a.group_id = b.group_id AND a.file_entry_id < b.file_entry_id
        JOIN duplicate_groups g ON g.id = a.group_id
        WHERE g.org_id = $1
        "#,
    )
    .bind(job.org_id)
    .fetch_all(&mut *tx)
    .await?;

    let mut seen_pairs: HashSet<(Uuid, Uuid)> = existing_pairs.into_iter().collect();
    let mut created_groups = 0usize;

    let mut register_group = |members: &[Uuid]| -> bool {
        if members.len() < 2 {
            return false;
        }
        let mut any_new = false;
        for i in 0..members.len() {
            for j in (i + 1)..members.len() {
                let pair = if members[i] < members[j] {
                    (members[i], members[j])
                } else {
                    (members[j], members[i])
                };
                if seen_pairs.insert(pair) {
                    any_new = true;
                }
            }
        }
        any_new
    };

    // Stage 1/2: Exact SHA-256 duplicates
    let mut by_sha: HashMap<String, Vec<Uuid>> = HashMap::new();
    for f in &files {
        if let Some(sha) = f.sha256.as_deref().filter(|s| !s.is_empty()) {
            by_sha.entry(sha.to_string()).or_default().push(f.id);
        }
    }
    for members in by_sha.values() {
        if members.len() >= 2 && register_group(members) {
            insert_group(&mut tx, job.org_id, 1, 1.0, "auto_grouped", members).await?;
            created_groups += 1;
        }
    }

    // Stage 3: Sorted archive manifest hash
    let mut by_manifest: HashMap<String, Vec<Uuid>> = HashMap::new();
    for f in &files {
        if let Some(hash) = f
            .extracted_meta_json
            .as_ref()
            .and_then(|m| m.get("archiveManifestHash"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
        {
            by_manifest.entry(hash.to_string()).or_default().push(f.id);
        }
    }
    for members in by_manifest.values() {
        if members.len() >= 2 && register_group(members) {
            insert_group(&mut tx, job.org_id, 3, 0.95, "open", members).await?;
            created_groups += 1;
        }
    }

    // Stage 4: Canonical mesh hash (cross-format exact geometry)
    let mut by_canonical: HashMap<String, Vec<Uuid>> = HashMap::new();
    for row in &canonical_rows {
        by_canonical
            .entry(row.canonical_mesh_hash.clone())
            .or_default()
            .push(row.file_entry_id);
    }
    for members in by_canonical.values() {
        if members.len() >= 2 && register_group(members) {
            insert_group(&mut tx, job.org_id, 4, 0.98, "auto_grouped", members).await?;
            created_groups += 1;
        }
    }

    // Stage 5: 128-dim pgvector PCA/D2 cosine similarity (>= 0.96), excluding already-grouped pairs before LIMIT
    let vector_pairs: Vec<VectorPairRow> = sqlx::query_as(
        r#"
        SELECT
            a.file_entry_id AS file_a,
            b.file_entry_id AS file_b,
            (1.0 - (a.shape_vector <=> b.shape_vector))::float8 AS similarity
        FROM geometry_fingerprints a
        JOIN geometry_fingerprints b
          ON a.org_id = b.org_id
         AND a.file_entry_id < b.file_entry_id
         AND a.shape_vector IS NOT NULL
         AND b.shape_vector IS NOT NULL
         AND (a.shape_vector <=> b.shape_vector) <= 0.04
        WHERE a.org_id = $1
          AND NOT EXISTS (
              SELECT 1
              FROM duplicate_group_items d1
              JOIN duplicate_group_items d2 ON d1.group_id = d2.group_id
              JOIN duplicate_groups g ON g.id = d1.group_id
              WHERE g.org_id = $1
                AND d1.file_entry_id = a.file_entry_id
                AND d2.file_entry_id = b.file_entry_id
          )
        ORDER BY similarity DESC
        LIMIT 500
        "#,
    )
    .bind(job.org_id)
    .fetch_all(&mut *tx)
    .await?;

    for vp in vector_pairs {
        let members = [vp.file_a, vp.file_b];
        if register_group(&members) {
            let conf = vp.similarity.clamp(0.0, 1.0);
            insert_group(&mut tx, job.org_id, 5, conf, "open", &members).await?;
            created_groups += 1;
        }
    }

    // Stage 6: Multi-part assembly overlap (Jaccard >= 0.5 over assemblyParts names)
    let mut assembly_sets: Vec<(Uuid, HashSet<String>)> = Vec::new();
    for f in &files {
        if let Some(parts) = f
            .extracted_meta_json
            .as_ref()
            .and_then(|m| m.get("assemblyParts"))
            .and_then(|v| v.as_array())
        {
            let names: HashSet<String> = parts
                .iter()
                .filter_map(|p| p.get("name").and_then(|n| n.as_str()))
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| !s.is_empty())
                .collect();
            if names.len() >= 2 {
                assembly_sets.push((f.id, names));
            }
        }
    }
    for i in 0..assembly_sets.len() {
        for j in (i + 1)..assembly_sets.len() {
            let inter = assembly_sets[i].1.intersection(&assembly_sets[j].1).count();
            let union = assembly_sets[i].1.union(&assembly_sets[j].1).count();
            if union > 0 {
                let jaccard = (inter as f64) / (union as f64);
                if jaccard >= 0.5 {
                    let members = [assembly_sets[i].0, assembly_sets[j].0];
                    if register_group(&members) {
                        insert_group(&mut tx, job.org_id, 6, jaccard, "open", &members).await?;
                        created_groups += 1;
                    }
                }
            }
        }
    }

    // Stage 7: Folder / pack Jaccard similarity (>= 0.6 over normalized filename stems)
    let mut packs: HashMap<String, (Uuid, HashSet<String>)> = HashMap::new();
    for f in &files {
        if f.category == "archive" {
            continue;
        }
        let stem = normalize_stem(&f.filename);
        if stem.is_empty() {
            continue;
        }
        let pack_key = if let Some(aid) = f.parent_archive_id {
            format!("archive:{aid}")
        } else if let Some(dir) = f.relative_path.rsplit_once('/').map(|(d, _)| d) {
            format!("folder:{}:{dir}", f.storage_source_id)
        } else {
            continue;
        };
        let entry = packs
            .entry(pack_key)
            .or_insert_with(|| (f.parent_archive_id.unwrap_or(f.id), HashSet::new()));
        entry.1.insert(stem);
    }
    let pack_list: Vec<(Uuid, HashSet<String>)> = packs
        .into_values()
        .filter(|(_, stems)| stems.len() >= 2)
        .collect();
    for i in 0..pack_list.len() {
        for j in (i + 1)..pack_list.len() {
            let inter = pack_list[i].1.intersection(&pack_list[j].1).count();
            let union = pack_list[i].1.union(&pack_list[j].1).count();
            if union > 0 {
                let jaccard = (inter as f64) / (union as f64);
                if jaccard >= 0.6 {
                    let members = [pack_list[i].0, pack_list[j].0];
                    if register_group(&members) {
                        insert_group(&mut tx, job.org_id, 7, jaccard, "open", &members).await?;
                        created_groups += 1;
                    }
                }
            }
        }
    }

    tx.commit().await?;
    Ok(format!(
        "Dedup scan complete: created {created_groups} duplicate groups across {} files",
        files.len()
    ))
}

async fn insert_group(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    org_id: Uuid,
    match_stage: i32,
    confidence: f64,
    resolution_status: &str,
    members: &[Uuid],
) -> Result<()> {
    let group_id: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO duplicate_groups (org_id, match_stage, confidence, resolution_status)
        VALUES ($1, $2, $3, $4)
        RETURNING id
        "#,
    )
    .bind(org_id)
    .bind(match_stage)
    .bind(confidence)
    .bind(resolution_status)
    .fetch_one(&mut **tx)
    .await?;

    for (idx, file_id) in members.iter().enumerate() {
        sqlx::query(
            r#"
            INSERT INTO duplicate_group_items (group_id, file_entry_id, is_primary)
            VALUES ($1, $2, $3)
            ON CONFLICT (group_id, file_entry_id) DO NOTHING
            "#,
        )
        .bind(group_id)
        .bind(file_id)
        .bind(idx == 0)
        .execute(&mut **tx)
        .await?;
    }

    Ok(())
}

fn normalize_stem(filename: &str) -> String {
    let base = filename
        .rsplit_once('.')
        .map(|(s, _)| s)
        .unwrap_or(filename);
    base.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect()
}
