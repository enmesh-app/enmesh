use anyhow::Result;
use chrono::Utc;
use serde_json::{json, Value};
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

#[derive(Debug, Clone, FromRow)]
pub struct ClaimedJob {
    pub id: Uuid,
    pub org_id: Uuid,
    pub job_type: String,
    pub lane: String,
    pub payload_json: Value,
    pub attempts: i32,
    pub max_attempts: i32,
}

/// Atomically claims the next highest-priority runnable job using `FOR UPDATE SKIP LOCKED`,
/// respecting lane precedence (`interactive` > `ingest` > `analysis`).
pub async fn claim_next_job(pool: &PgPool, worker_id: &str) -> Result<Option<ClaimedJob>> {
    let job = sqlx::query_as::<_, ClaimedJob>(
        r#"
        WITH next_job AS (
            SELECT id
            FROM jobs
            WHERE status = 'queued'
              AND job_type <> 'analyze_workspace_thumbnail'
              AND run_after <= NOW()
            ORDER BY
              CASE lane
                WHEN 'interactive' THEN 1
                WHEN 'ingest' THEN 2
                WHEN 'analysis' THEN 3
                ELSE 4
              END ASC,
              priority ASC,
              created_at ASC
            FOR UPDATE SKIP LOCKED
            LIMIT 1
        )
        UPDATE jobs j
        SET status = 'running',
            locked_by = $1,
            locked_at = NOW(),
            attempts = attempts + 1,
            updated_at = NOW()
        FROM next_job
        WHERE j.id = next_job.id
        RETURNING j.id, j.org_id, j.job_type, j.lane::text AS lane, j.payload_json, j.attempts, j.max_attempts
        "#,
    )
    .bind(worker_id)
    .fetch_optional(pool)
    .await?;

    Ok(job)
}

pub async fn update_job_progress(
    pool: &PgPool,
    job: &ClaimedJob,
    progress: i32,
    message: &str,
) -> Result<()> {
    let mut tx = crate::handlers::begin_org_tx(pool, job.org_id).await?;
    sqlx::query(
        "UPDATE jobs SET progress = $1, progress_message = $2, updated_at = NOW() WHERE id = $3 AND org_id = $4",
    )
    .bind(progress.clamp(0, 100))
    .bind(message)
    .bind(job.id)
    .bind(job.org_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    notify_event(
        pool,
        json!({
            "type": "job.progress",
            "orgId": job.org_id,
            "jobId": job.id,
            "progress": progress.clamp(0, 100),
            "message": message,
            "timestamp": Utc::now().to_rfc3339(),
        }),
    )
    .await?;

    Ok(())
}

pub async fn complete_job(pool: &PgPool, job: &ClaimedJob, message: &str) -> Result<()> {
    sqlx::query(
        "UPDATE jobs SET status = 'completed', progress = 100, progress_message = $1, updated_at = NOW() WHERE id = $2",
    )
    .bind(message)
    .bind(job.id)
    .execute(pool)
    .await?;

    let mut event = json!({
        "type": "job.completed",
        "orgId": job.org_id,
        "jobId": job.id,
        "progress": 100,
        "message": message,
        "timestamp": Utc::now().to_rfc3339(),
    });
    if let Some(file_id) = job.payload_json.get("fileEntryId").and_then(Value::as_str) {
        event["fileEntryId"] = json!(file_id);
    }
    notify_event(pool, event).await?;

    Ok(())
}

pub async fn fail_job(pool: &PgPool, job: &ClaimedJob, error_msg: &str) -> Result<()> {
    let should_retry = job.attempts < job.max_attempts;
    if should_retry {
        let backoff_secs = (job.attempts as i64).pow(2) * 10;
        sqlx::query(
            r#"
            UPDATE jobs
            SET status = 'queued',
                locked_by = NULL,
                locked_at = NULL,
                last_error = $1,
                run_after = NOW() + make_interval(secs => $2),
                updated_at = NOW()
            WHERE id = $3
            "#,
        )
        .bind(error_msg)
        .bind(backoff_secs as f64)
        .bind(job.id)
        .execute(pool)
        .await?;
    } else {
        sqlx::query(
            "UPDATE jobs SET status = 'failed', last_error = $1, updated_at = NOW() WHERE id = $2",
        )
        .bind(error_msg)
        .bind(job.id)
        .execute(pool)
        .await?;

        notify_event(
            pool,
            json!({
                "type": "job.failed",
                "orgId": job.org_id,
                "jobId": job.id,
                "message": error_msg,
                "timestamp": Utc::now().to_rfc3339(),
            }),
        )
        .await?;
    }
    Ok(())
}

pub async fn notify_event(pool: &PgPool, payload: Value) -> Result<()> {
    sqlx::query("SELECT pg_notify('enmesh_events', $1)")
        .bind(payload.to_string())
        .execute(pool)
        .await?;
    Ok(())
}
