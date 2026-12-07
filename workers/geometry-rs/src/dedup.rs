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
    dimensions_mm: Option<Value>,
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

    // Serialize concurrent dedup scans for the same workspace until transaction commit
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext('enmesh_dedup_scan:' || $1))")
        .bind(job.org_id.to_string())
        .execute(&mut *tx)
        .await?;

    let files: Vec<FileDedupRow> = sqlx::query_as(
        r#"
        SELECT id, storage_source_id, sha256, relative_path, filename, category, parent_archive_id, dimensions_mm, extracted_meta_json
        FROM visible_file_entries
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
          AND file_entry_id IN (SELECT id FROM visible_file_entries WHERE org_id = $1)
        "#,
    )
    .bind(job.org_id)
    .fetch_all(&mut *tx)
    .await?;

    let file_by_id: HashMap<Uuid, &FileDedupRow> = files.iter().map(|f| (f.id, f)).collect();
    let canonical_by_file: HashMap<Uuid, &str> = canonical_rows
        .iter()
        .map(|r| (r.file_entry_id, r.canonical_mesh_hash.as_str()))
        .collect();
    let dims_by_id: HashMap<Uuid, [f64; 3]> = files
        .iter()
        .filter_map(|f| parse_sorted_dims(f.dimensions_mm.as_ref()).map(|d| (f.id, d)))
        .collect();

    // Revalidate existing active hash-bucket groups (Stages 1-4, auto_grouped or open)
    // against current file hashes/manifests/fingerprints so replaced files never linger
    // or cause stale open groups to be reused across unrelated buckets.
    let existing_active_bucket_groups: Vec<(Uuid, i32, String)> = sqlx::query_as(
        r#"
        SELECT id, match_stage, resolution_status
        FROM duplicate_groups
        WHERE org_id = $1
          AND match_stage <= 4
          AND resolution_status IN ('auto_grouped', 'open')
        "#,
    )
    .bind(job.org_id)
    .fetch_all(&mut *tx)
    .await?;

    if !existing_active_bucket_groups.is_empty() {
        let bucket_items: Vec<(Uuid, Uuid)> = sqlx::query_as(
            r#"
            SELECT i.group_id, i.file_entry_id
            FROM duplicate_group_items i
            JOIN duplicate_groups g ON g.id = i.group_id
            WHERE g.org_id = $1
              AND g.match_stage <= 4
              AND g.resolution_status IN ('auto_grouped', 'open')
            "#,
        )
        .bind(job.org_id)
        .fetch_all(&mut *tx)
        .await?;

        let mut bucket_members: HashMap<Uuid, Vec<Uuid>> = HashMap::new();
        for (gid, fid) in bucket_items {
            bucket_members.entry(gid).or_default().push(fid);
        }

        let manifest_hash_of = |id: &Uuid| -> Option<&str> {
            file_by_id
                .get(id)
                .and_then(|f| f.extracted_meta_json.as_ref())
                .and_then(|m| m.get("archiveManifestHash"))
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
        };

        let mut stale_ids: Vec<Uuid> = Vec::new();
        for (gid, stage, status) in existing_active_bucket_groups {
            let members = bucket_members.get(&gid).map(Vec::as_slice).unwrap_or(&[]);
            let valid = if members.len() < 2 {
                false
            } else {
                match stage {
                    1 => file_by_id
                        .get(&members[0])
                        .and_then(|f| f.sha256.as_deref())
                        .map(|first_sha| {
                            members.iter().all(|id| {
                                file_by_id.get(id).is_some_and(|f| {
                                    f.parent_archive_id.is_none()
                                        && f.sha256.as_deref() == Some(first_sha)
                                })
                            })
                        })
                        .unwrap_or(false),
                    2 => file_by_id
                        .get(&members[0])
                        .and_then(|f| f.sha256.as_deref())
                        .map(|first_sha| {
                            let has_archived = members.iter().any(|id| {
                                file_by_id
                                    .get(id)
                                    .and_then(|f| f.parent_archive_id)
                                    .is_some()
                            });
                            has_archived
                                && members.iter().all(|id| {
                                    file_by_id
                                        .get(id)
                                        .and_then(|f| f.sha256.as_deref())
                                        == Some(first_sha)
                                })
                        })
                        .unwrap_or(false),
                    3 => manifest_hash_of(&members[0])
                        .map(|first_manifest| {
                            members
                                .iter()
                                .all(|id| manifest_hash_of(id) == Some(first_manifest))
                        })
                        .unwrap_or(false),
                    4 => canonical_by_file
                        .get(&members[0])
                        .copied()
                        .map(|first_hash| {
                            let same_canonical = members
                                .iter()
                                .all(|id| canonical_by_file.get(id).copied() == Some(first_hash));
                            if !same_canonical {
                                false
                            } else if status == "auto_grouped" {
                                all_same_physical_scale(members, &dims_by_id)
                            } else {
                                true
                            }
                        })
                        .unwrap_or(false),
                    _ => true,
                }
            };
            if !valid {
                stale_ids.push(gid);
            }
        }

        if !stale_ids.is_empty() {
            sqlx::query(
                r#"
                DELETE FROM duplicate_groups
                WHERE org_id = $1 AND id = ANY($2)
                "#,
            )
            .bind(job.org_id)
            .bind(&stale_ids)
            .execute(&mut *tx)
            .await?;
        }
    }

    // Revalidate open Stage 5 vector groups against current shape vectors so replaced
    // meshes that no longer meet the similarity threshold are retired automatically.
    sqlx::query(
        r#"
        DELETE FROM duplicate_groups g
        WHERE g.org_id = $1
          AND g.match_stage = 5
          AND g.resolution_status = 'open'
          AND NOT EXISTS (
              SELECT 1
              FROM duplicate_group_items d1
              JOIN duplicate_group_items d2
                ON d1.group_id = d2.group_id AND d1.file_entry_id < d2.file_entry_id
              JOIN geometry_fingerprints a
                ON a.org_id = g.org_id AND a.file_entry_id = d1.file_entry_id
              JOIN geometry_fingerprints b
                ON b.org_id = g.org_id AND b.file_entry_id = d2.file_entry_id
              WHERE d1.group_id = g.id
                AND a.shape_vector IS NOT NULL
                AND b.shape_vector IS NOT NULL
                AND (a.shape_vector <=> b.shape_vector) <= 0.04
          )
        "#,
    )
    .bind(job.org_id)
    .execute(&mut *tx)
    .await?;

    // Track already-existing pairs with strongest stage/status + open group IDs for upgrades
    let existing_pairs: Vec<(Uuid, Uuid, Uuid, i32, String)> = sqlx::query_as(
        r#"
        SELECT g.id, a.file_entry_id, b.file_entry_id, g.match_stage, g.resolution_status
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

    struct SeenPairMeta {
        match_stage: i32,
        resolution_status: String,
        open_group_ids: HashSet<Uuid>,
    }
    let mut seen_pairs: HashMap<(Uuid, Uuid), SeenPairMeta> = HashMap::new();
    let mut same_stage_group_by_file: HashMap<(i32, Uuid), Uuid> = HashMap::new();
    for (gid, fa, fb, stage, status) in existing_pairs {
        if stage <= 4 && (status == "auto_grouped" || status == "open") {
            same_stage_group_by_file.entry((stage, fa)).or_insert(gid);
            same_stage_group_by_file.entry((stage, fb)).or_insert(gid);
        }
        let entry = seen_pairs.entry((fa, fb)).or_insert_with(|| SeenPairMeta {
            match_stage: stage,
            resolution_status: status.clone(),
            open_group_ids: HashSet::new(),
        });
        if status == "open" {
            entry.open_group_ids.insert(gid);
        }
        if stage < entry.match_stage {
            entry.match_stage = stage;
            entry.resolution_status = status;
        }
    }
    let mut created_groups = 0usize;

    // Checks whether `members` introduces a new pair or upgrades an open weaker-stage pair.
    // Returns Some((superseded_open_group_ids, existing_same_stage_group_ids)) when action is needed.
    let prepare_group = |seen: &HashMap<(Uuid, Uuid), SeenPairMeta>,
                         same_stage: &HashMap<(i32, Uuid), Uuid>,
                         match_stage: i32,
                         members: &[Uuid]|
     -> Option<(Vec<Uuid>, Vec<Uuid>)> {
        if members.len() < 2 {
            return None;
        }
        let mut any_new_or_upgraded = false;
        let mut superseded: HashSet<Uuid> = HashSet::new();
        for i in 0..members.len() {
            for j in (i + 1)..members.len() {
                let pair = if members[i] < members[j] {
                    (members[i], members[j])
                } else {
                    (members[j], members[i])
                };
                match seen.get(&pair) {
                    None => any_new_or_upgraded = true,
                    Some(prev) => {
                        if prev.resolution_status == "open" && match_stage < prev.match_stage {
                            superseded.extend(prev.open_group_ids.iter().copied());
                            any_new_or_upgraded = true;
                        }
                    }
                }
            }
        }
        if !any_new_or_upgraded {
            return None;
        }
        let mut existing_same_stage: Vec<Uuid> = Vec::new();
        if match_stage <= 4 {
            let mut seen_gid: HashSet<Uuid> = HashSet::new();
            for &fid in members {
                if let Some(&gid) = same_stage.get(&(match_stage, fid)) {
                    if seen_gid.insert(gid) {
                        existing_same_stage.push(gid);
                    }
                }
            }
        }
        Some((superseded.into_iter().collect(), existing_same_stage))
    };

    let record_seen = |seen: &mut HashMap<(Uuid, Uuid), SeenPairMeta>,
                       same_stage: &mut HashMap<(i32, Uuid), Uuid>,
                       retired_ids: &[Uuid],
                       merged_extra_ids: &[Uuid],
                       group_id: Uuid,
                       match_stage: i32,
                       status: &str,
                       members: &[Uuid]| {
        if !retired_ids.is_empty() || !merged_extra_ids.is_empty() {
            let deleted: HashSet<Uuid> = retired_ids
                .iter()
                .chain(merged_extra_ids.iter())
                .copied()
                .collect();
            same_stage.retain(|_, gid| !deleted.contains(gid));
            seen.retain(|_, meta| {
                for gid in &deleted {
                    meta.open_group_ids.remove(gid);
                }
                !(meta.resolution_status == "open" && meta.open_group_ids.is_empty())
            });
        }
        if match_stage <= 4 {
            for &fid in members {
                same_stage.insert((match_stage, fid), group_id);
            }
        }
        for i in 0..members.len() {
            for j in (i + 1)..members.len() {
                let pair = if members[i] < members[j] {
                    (members[i], members[j])
                } else {
                    (members[j], members[i])
                };
                let mut open_group_ids = HashSet::new();
                if status == "open" {
                    open_group_ids.insert(group_id);
                }
                seen.insert(
                    pair,
                    SeenPairMeta {
                        match_stage,
                        resolution_status: status.to_string(),
                        open_group_ids,
                    },
                );
            }
        }
    };

    // Stage 1 (loose-to-loose) & Stage 2 (archive-member / cross-archive) exact SHA-256 duplicates
    let mut by_sha: HashMap<String, Vec<Uuid>> = HashMap::new();
    for f in &files {
        if let Some(sha) = f.sha256.as_deref().filter(|s| !s.is_empty()) {
            by_sha.entry(sha.to_string()).or_default().push(f.id);
        }
    }
    for members in by_sha.values() {
        if members.len() >= 2 {
            let has_archived = members.iter().any(|id| {
                file_by_id
                    .get(id)
                    .and_then(|f| f.parent_archive_id)
                    .is_some()
            });
            let stage = if has_archived { 2 } else { 1 };
            if let Some((superseded, existing_same)) =
                prepare_group(&seen_pairs, &same_stage_group_by_file, stage, members)
            {
                retire_open_groups(&mut tx, job.org_id, &superseded).await?;
                let (gid, created) = upsert_group(
                    &mut tx,
                    job.org_id,
                    stage,
                    1.0,
                    "auto_grouped",
                    members,
                    &existing_same,
                )
                .await?;
                record_seen(
                    &mut seen_pairs,
                    &mut same_stage_group_by_file,
                    &superseded,
                    existing_same.get(1..).unwrap_or(&[]),
                    gid,
                    stage,
                    "auto_grouped",
                    members,
                );
                if created {
                    created_groups += 1;
                }
            }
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
        if members.len() >= 2 {
            if let Some((superseded, existing_same)) =
                prepare_group(&seen_pairs, &same_stage_group_by_file, 3, members)
            {
                retire_open_groups(&mut tx, job.org_id, &superseded).await?;
                let (gid, created) = upsert_group(
                    &mut tx,
                    job.org_id,
                    3,
                    0.95,
                    "open",
                    members,
                    &existing_same,
                )
                .await?;
                record_seen(
                    &mut seen_pairs,
                    &mut same_stage_group_by_file,
                    &superseded,
                    existing_same.get(1..).unwrap_or(&[]),
                    gid,
                    3,
                    "open",
                    members,
                );
                if created {
                    created_groups += 1;
                }
            }
        }
    }

    // Stage 4: Canonical mesh hash (auto_grouped only when physical dimensions also match within 1%)
    let mut by_canonical: HashMap<String, Vec<Uuid>> = HashMap::new();
    for row in &canonical_rows {
        by_canonical
            .entry(row.canonical_mesh_hash.clone())
            .or_default()
            .push(row.file_entry_id);
    }
    for members in by_canonical.values() {
        if members.len() >= 2 {
            let same_scale = all_same_physical_scale(members, &dims_by_id);
            let status = if same_scale { "auto_grouped" } else { "open" };
            if let Some((superseded, existing_same)) =
                prepare_group(&seen_pairs, &same_stage_group_by_file, 4, members)
            {
                retire_open_groups(&mut tx, job.org_id, &superseded).await?;
                let (gid, created) = upsert_group(
                    &mut tx,
                    job.org_id,
                    4,
                    0.98,
                    status,
                    members,
                    &existing_same,
                )
                .await?;
                record_seen(
                    &mut seen_pairs,
                    &mut same_stage_group_by_file,
                    &superseded,
                    existing_same.get(1..).unwrap_or(&[]),
                    gid,
                    4,
                    status,
                    members,
                );
                if created {
                    created_groups += 1;
                }
            }
        }
    }

    // Stage 5: 128-dim pgvector HNSW-backed top-K nearest neighbors (>= 0.96 cosine similarity),
    // excluding already-covered or resolved pairs before LIMIT
    let vector_pairs: Vec<VectorPairRow> = sqlx::query_as(
        r#"
        SELECT
            a.file_entry_id AS file_a,
            nn.file_entry_id AS file_b,
            (1.0 - nn.dist)::float8 AS similarity
        FROM geometry_fingerprints a
        JOIN visible_file_entries fa ON fa.id = a.file_entry_id AND fa.org_id = a.org_id
        CROSS JOIN LATERAL (
            SELECT
                b.file_entry_id,
                (b.shape_vector <=> a.shape_vector) AS dist
            FROM geometry_fingerprints b
            JOIN visible_file_entries fb ON fb.id = b.file_entry_id AND fb.org_id = b.org_id
            WHERE b.org_id = a.org_id
              AND b.shape_vector IS NOT NULL
              AND b.file_entry_id <> a.file_entry_id
              AND NOT EXISTS (
                  SELECT 1
                  FROM duplicate_group_items d1
                  JOIN duplicate_group_items d2 ON d1.group_id = d2.group_id
                  JOIN duplicate_groups g ON g.id = d1.group_id
                  WHERE g.org_id = $1
                    AND d1.file_entry_id = a.file_entry_id
                    AND d2.file_entry_id = b.file_entry_id
                    AND (g.match_stage <= 5 OR g.resolution_status <> 'open')
              )
            ORDER BY b.shape_vector <=> a.shape_vector
            LIMIT 10
        ) nn
        WHERE a.org_id = $1
          AND a.shape_vector IS NOT NULL
          AND a.file_entry_id < nn.file_entry_id
          AND nn.dist <= 0.04
        ORDER BY similarity DESC
        LIMIT 500
        "#,
    )
    .bind(job.org_id)
    .fetch_all(&mut *tx)
    .await?;

    for vp in vector_pairs {
        let members = [vp.file_a, vp.file_b];
        if let Some((superseded, existing_same)) =
            prepare_group(&seen_pairs, &same_stage_group_by_file, 5, &members)
        {
            retire_open_groups(&mut tx, job.org_id, &superseded).await?;
            let conf = vp.similarity.clamp(0.0, 1.0);
            let (gid, created) = upsert_group(
                &mut tx,
                job.org_id,
                5,
                conf,
                "open",
                &members,
                &existing_same,
            )
            .await?;
            record_seen(
                &mut seen_pairs,
                &mut same_stage_group_by_file,
                &superseded,
                existing_same.get(1..).unwrap_or(&[]),
                gid,
                5,
                "open",
                &members,
            );
            if created {
                created_groups += 1;
            }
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
                    if let Some((superseded, existing_same)) =
                        prepare_group(&seen_pairs, &same_stage_group_by_file, 6, &members)
                    {
                        retire_open_groups(&mut tx, job.org_id, &superseded).await?;
                        let (gid, created) = upsert_group(
                            &mut tx,
                            job.org_id,
                            6,
                            jaccard,
                            "open",
                            &members,
                            &existing_same,
                        )
                        .await?;
                        record_seen(
                            &mut seen_pairs,
                            &mut same_stage_group_by_file,
                            &superseded,
                            existing_same.get(1..).unwrap_or(&[]),
                            gid,
                            6,
                            "open",
                            &members,
                        );
                        if created {
                            created_groups += 1;
                        }
                    }
                }
            }
        }
    }

    // Stage 7: Folder / pack Jaccard similarity (>= 0.6 over normalized filename stems)
    struct PackInfo {
        archive_id: Option<Uuid>,
        stems: HashMap<String, Uuid>,
    }
    let mut packs: HashMap<String, PackInfo> = HashMap::new();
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
        let entry = packs.entry(pack_key).or_insert_with(|| PackInfo {
            archive_id: f.parent_archive_id,
            stems: HashMap::new(),
        });
        entry.stems.entry(stem).or_insert(f.id);
    }
    let pack_list: Vec<PackInfo> = packs
        .into_values()
        .filter(|p| p.stems.len() >= 2)
        .collect();
    for i in 0..pack_list.len() {
        for j in (i + 1)..pack_list.len() {
            let shared_stems: Vec<&String> = pack_list[i]
                .stems
                .keys()
                .filter(|k| pack_list[j].stems.contains_key(*k))
                .collect();
            let inter = shared_stems.len();
            let union = pack_list[i].stems.len() + pack_list[j].stems.len() - inter;
            if union > 0 {
                let jaccard = (inter as f64) / (union as f64);
                if jaccard >= 0.6 {
                    match (pack_list[i].archive_id, pack_list[j].archive_id) {
                        (Some(a), Some(b)) => {
                            let members = [a, b];
                            if let Some((superseded, existing_same)) =
                                prepare_group(&seen_pairs, &same_stage_group_by_file, 7, &members)
                            {
                                retire_open_groups(&mut tx, job.org_id, &superseded).await?;
                                let (gid, created) = upsert_group(
                                    &mut tx,
                                    job.org_id,
                                    7,
                                    jaccard,
                                    "open",
                                    &members,
                                    &existing_same,
                                )
                                .await?;
                                record_seen(
                                    &mut seen_pairs,
                                    &mut same_stage_group_by_file,
                                    &superseded,
                                    existing_same.get(1..).unwrap_or(&[]),
                                    gid,
                                    7,
                                    "open",
                                    &members,
                                );
                                if created {
                                    created_groups += 1;
                                }
                            }
                        }
                        _ => {
                            // Emit one per-model pair per shared stem so unrelated parts are never conflated
                            for stem in &shared_stems {
                                if let (Some(&id_a), Some(&id_b)) = (
                                    pack_list[i].stems.get(*stem),
                                    pack_list[j].stems.get(*stem),
                                ) {
                                    if id_a != id_b {
                                        let members = [id_a, id_b];
                                        if let Some((superseded, existing_same)) = prepare_group(
                                            &seen_pairs,
                                            &same_stage_group_by_file,
                                            7,
                                            &members,
                                        ) {
                                            retire_open_groups(&mut tx, job.org_id, &superseded).await?;
                                            let (gid, created) = upsert_group(
                                                &mut tx,
                                                job.org_id,
                                                7,
                                                jaccard,
                                                "open",
                                                &members,
                                                &existing_same,
                                            )
                                            .await?;
                                            record_seen(
                                                &mut seen_pairs,
                                                &mut same_stage_group_by_file,
                                                &superseded,
                                                existing_same.get(1..).unwrap_or(&[]),
                                                gid,
                                                7,
                                                "open",
                                                &members,
                                            );
                                            if created {
                                                created_groups += 1;
                                            }
                                        }
                                    }
                                }
                            }
                        }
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

async fn retire_open_groups(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    org_id: Uuid,
    superseded_ids: &[Uuid],
) -> Result<()> {
    if superseded_ids.is_empty() {
        return Ok(());
    }
    sqlx::query(
        r#"
        DELETE FROM duplicate_groups
        WHERE org_id = $1 AND resolution_status = 'open' AND id = ANY($2)
        "#,
    )
    .bind(org_id)
    .bind(superseded_ids)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn upsert_group(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    org_id: Uuid,
    match_stage: i32,
    confidence: f64,
    resolution_status: &str,
    members: &[Uuid],
    existing_same_stage_ids: &[Uuid],
) -> Result<(Uuid, bool)> {
    if let Some(&target_id) = existing_same_stage_ids.first() {
        if existing_same_stage_ids.len() > 1 {
            sqlx::query(
                r#"
                DELETE FROM duplicate_groups
                WHERE org_id = $1 AND id = ANY($2)
                "#,
            )
            .bind(org_id)
            .bind(&existing_same_stage_ids[1..])
            .execute(&mut **tx)
            .await?;
        }
        sqlx::query(
            r#"
            UPDATE duplicate_groups
            SET resolution_status = $1, confidence = $2
            WHERE org_id = $3 AND id = $4
            "#,
        )
        .bind(resolution_status)
        .bind(confidence)
        .bind(org_id)
        .bind(target_id)
        .execute(&mut **tx)
        .await?;
        for file_id in members {
            sqlx::query(
                r#"
                INSERT INTO duplicate_group_items (group_id, file_entry_id, is_primary)
                VALUES ($1, $2, FALSE)
                ON CONFLICT (group_id, file_entry_id) DO NOTHING
                "#,
            )
            .bind(target_id)
            .bind(file_id)
            .execute(&mut **tx)
            .await?;
        }
        return Ok((target_id, false));
    }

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

    Ok((group_id, true))
}

fn parse_sorted_dims(val: Option<&Value>) -> Option<[f64; 3]> {
    let obj = val?.as_object()?;
    let mut d = [
        obj.get("x")?.as_f64()?,
        obj.get("y")?.as_f64()?,
        obj.get("z")?.as_f64()?,
    ];
    if !d.iter().all(|v| v.is_finite() && *v >= 0.0) {
        return None;
    }
    d.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    Some(d)
}

fn all_same_physical_scale(members: &[Uuid], dims: &HashMap<Uuid, [f64; 3]>) -> bool {
    let mut reference: Option<[f64; 3]> = None;
    for id in members {
        if let Some(&d) = dims.get(id) {
            if let Some(r) = reference {
                for axis in 0..3 {
                    let denom = r[axis].max(d[axis]).max(1e-3);
                    if (r[axis] - d[axis]).abs() / denom > 0.01 {
                        return false;
                    }
                }
            } else {
                reference = Some(d);
            }
        }
    }
    true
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
