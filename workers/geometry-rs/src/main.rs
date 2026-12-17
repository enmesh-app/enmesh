mod archive;
mod bgcode;
mod config;
mod dedup;
mod formats;
mod gcode;
mod geometry;
mod handlers;
#[cfg(unix)]
mod nas_sync;
mod queue;
mod s3_range;
mod vision;

#[cfg(test)]
mod tests;

use std::sync::Arc;
use std::time::Duration;

use anyhow::Result;
use sqlx::postgres::{PgListener, PgPoolOptions};
use tokio::sync::Notify;
use tracing::{error, info, warn};

use crate::config::WorkerConfig;
use crate::handlers::dispatch_job;
use crate::queue::{claim_next_job, complete_job, fail_job};

#[tokio::main]
async fn main() -> Result<()> {
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("convert-3mf")) {
        return geometry::convert::run(std::env::args_os().skip(2).collect());
    }
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("sync-nas")) {
        #[cfg(unix)]
        return nas_sync::run(std::env::args_os().skip(2).collect()).await;
        #[cfg(not(unix))]
        anyhow::bail!("Run NAS sync on Linux or macOS.");
    }
    let _ = dotenvy::dotenv();
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,enmesh_geometry_worker=debug".into()),
        )
        .init();

    let cfg = Arc::new(WorkerConfig::from_env());
    std::fs::create_dir_all(&cfg.derivatives_dir)?;

    info!(
        worker_id = %cfg.worker_id,
        concurrency = cfg.concurrency,
        derivatives_dir = %cfg.derivatives_dir.display(),
        f3d_bin = %cfg.f3d_bin,
        "Starting Enmesh Rust geometry & archive worker"
    );

    let pool = PgPoolOptions::new()
        .max_connections((cfg.concurrency as u32 + 4).max(8))
        .connect(&cfg.database_url)
        .await?;

    let wake = Arc::new(Notify::new());

    // Dedicated PostgreSQL LISTEN task (wakes workers immediately on INSERT into jobs)
    {
        let pool = pool.clone();
        let wake = wake.clone();
        tokio::spawn(async move {
            loop {
                match PgListener::connect_with(&pool).await {
                    Ok(mut listener) => {
                        if let Err(err) = listener.listen("enmesh_jobs").await {
                            warn!(error = %err, "failed LISTEN enmesh_jobs");
                            tokio::time::sleep(Duration::from_secs(2)).await;
                            continue;
                        }
                        info!("Listening on PostgreSQL channel 'enmesh_jobs'");
                        loop {
                            match listener.recv().await {
                                Ok(_) => wake.notify_waiters(),
                                Err(err) => {
                                    warn!(error = %err, "PgListener disconnected, reconnecting...");
                                    break;
                                }
                            }
                        }
                    }
                    Err(err) => {
                        warn!(error = %err, "PgListener connect failed, retrying in 3s...");
                        tokio::time::sleep(Duration::from_secs(3)).await;
                    }
                }
            }
        });
    }

    // Spawn worker loop tasks
    let mut handles = Vec::with_capacity(cfg.concurrency);
    for slot in 0..cfg.concurrency {
        let pool = pool.clone();
        let cfg = cfg.clone();
        let wake = wake.clone();
        let slot_id = format!("{}-slot-{}", cfg.worker_id, slot + 1);

        handles.push(tokio::spawn(async move {
            let poll_dur = Duration::from_millis(cfg.poll_interval_ms);
            loop {
                match claim_next_job(&pool, &slot_id).await {
                    Ok(Some(job)) => {
                        info!(job_id = %job.id, job_type = %job.job_type, lane = %job.lane, "claimed job");
                        match dispatch_job(&pool, &cfg, &job).await {
                            Ok(msg) => {
                                if let Err(err) = complete_job(&pool, &job, &msg).await {
                                    error!(job_id = %job.id, error = %err, "failed to mark job complete");
                                }
                            }
                            Err(err) => {
                                error!(job_id = %job.id, error = %err, "job execution failed");
                                let _ = fail_job(&pool, &job, &err.to_string()).await;
                            }
                        }
                    }
                    Ok(None) => {
                        let _ = tokio::time::timeout(poll_dur, wake.notified()).await;
                    }
                    Err(err) => {
                        warn!(error = %err, "error claiming job, backing off");
                        tokio::time::sleep(poll_dur).await;
                    }
                }
            }
        }));
    }

    tokio::signal::ctrl_c().await?;
    info!("Shutdown signal received, stopping Enmesh geometry worker");
    for h in handles {
        h.abort();
    }
    Ok(())
}
