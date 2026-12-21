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

fn has_foreground(image: &image::RgbImage) -> bool {
    // Each row of the studio gradient has one color. Compare within a row
    // so a perfectly valid WebP with only the backdrop fails the smoke test.
    image.rows().any(|mut row| {
        let first = row.next();
        row.any(|pixel| Some(pixel) != first)
    })
}

#[tokio::main]
async fn main() -> Result<()> {
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("self-test")) {
        let stl = b"solid triangle\n facet normal 0 0 1\n  outer loop\n   vertex 0 0 0\n   vertex 10 0 0\n   vertex 0 10 0\n  endloop\n endfacet\nendsolid triangle\n";
        let mesh = match std::env::args().nth(2).as_deref() {
            Some("--cad") => {
                // Exercise the same STEP reader as a library scan. The fixture
                // comes from the installed CLI, so no sample model is shipped.
                let dir =
                    std::env::temp_dir().join(format!("enmesh-check-{}", uuid::Uuid::new_v4()));
                std::fs::create_dir(&dir)?;
                let fixture = async {
                    std::fs::write(dir.join("box.json"), br#"{"commands":[{"command":"solid.box","params":{"length":20,"width":10,"height":3,"operation":"new_body"}}]}"#)?;
                    let output = tokio::time::timeout(Duration::from_secs(30),
                        tokio::process::Command::new("solidcraft-cli")
                            .args(["run", "box.json", "--out", "box.step", "--quiet"])
                            .current_dir(&dir).kill_on_drop(true).output()).await??;
                    anyhow::ensure!(output.status.success(), "STEP fixture creation failed");
                    Ok::<_, anyhow::Error>(std::fs::read(dir.join("box.step"))?)
                }.await;
                let _ = std::fs::remove_dir_all(&dir);
                let mesh =
                    geometry::cad::parse_cad_with_solidcraft("solidcraft-cli", "step", &fixture?)
                        .await?;
                let size = mesh
                    .dimensions_mm
                    .as_ref()
                    .ok_or_else(|| anyhow::anyhow!("missing dimensions"))?;
                anyhow::ensure!(
                    (size.x - 20.).abs() < 0.01
                        && (size.y - 10.).abs() < 0.01
                        && (size.z - 3.).abs() < 0.01,
                    "unexpected STEP dimensions"
                );
                mesh
            }
            None => {
                let mesh = geometry::parse_format_bytes("stl", stl)?;
                anyhow::ensure!(mesh.triangle_count == 1, "mesh self-test failed");
                mesh
            }
            Some(_) => anyhow::bail!("usage: enmesh-geometry-worker self-test [--cad]"),
        };
        let webp = geometry::render::render_mesh_thumbnail_webp(&mesh.triangles, 128)?;
        anyhow::ensure!(
            webp.starts_with(b"RIFF") && webp.get(8..12) == Some(b"WEBP"),
            "render self-test failed"
        );
        let image = image::load_from_memory(&webp)?.to_rgb8();
        anyhow::ensure!(has_foreground(&image), "empty render self-test");
        println!("geometry and WebP render ok");
        return Ok(());
    }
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
