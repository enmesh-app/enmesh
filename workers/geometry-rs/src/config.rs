use std::env;
use std::path::PathBuf;

#[derive(Debug, Clone)]
pub struct WorkerConfig {
    pub database_url: String,
    pub worker_id: String,
    pub concurrency: usize,
    pub poll_interval_ms: u64,
    pub derivatives_dir: PathBuf,
    pub solidcraft_bin: String,
    pub f3d_bin: String,
}

impl WorkerConfig {
    pub fn from_env() -> Self {
        let database_url = env::var("DATABASE_URL")
            .unwrap_or_else(|_| "postgres://enmesh:enmesh_dev_password@localhost:5432/enmesh".into());
        let worker_id = env::var("WORKER_ID").unwrap_or_else(|_| "geometry-worker-1".into());
        let concurrency = env::var("WORKER_CONCURRENCY")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(4);
        let poll_interval_ms = env::var("WORKER_POLL_INTERVAL_MS")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(2000);
        let derivatives_dir = PathBuf::from(
            env::var("ENMESH_DERIVATIVES_DIR").unwrap_or_else(|_| "./data/derivatives".into()),
        );
        let solidcraft_bin =
            env::var("SOLIDCRAFT_BIN").unwrap_or_else(|_| "solidcraft-cli".into());
        let f3d_bin = env::var("F3D_BIN").unwrap_or_else(|_| "f3d".into());

        Self {
            database_url,
            worker_id,
            concurrency,
            poll_interval_ms,
            derivatives_dir,
            solidcraft_bin,
            f3d_bin,
        }
    }
}
