//! One outbound pass. No database, local state, external renderers or write handles.
use std::ffi::OsString;
use std::fs::File;
use std::io::{Cursor, Read};
use std::path::Path;
use std::time::{Duration, UNIX_EPOCH};

use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{redirect::Policy, Client, Url};
use rustix::fs::{open, openat, statat, AtFlags, Dir, FileType, Mode, OFlags};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::archive::{validate_member_bounds, MAX_ARCHIVE_MEMBERS};
use crate::formats::{detect_format, is_indexable_format};
use crate::geometry::{parse_format_bytes, render::render_mesh_thumbnail_png, DimensionsMm};

const USAGE: &str = "Usage: enmesh-geometry-worker sync-nas --hub https://hub.example.org /mounted/library\nSet ENMESH_NAS_KEY_FILE to a mounted secret file, or ENMESH_NAS_KEY for a direct run.";
const MAX_RENDER_BYTES: u64 = 16 * 1024 * 1024;

fn read_key_file(path: &Path) -> Result<String> {
    let key = std::fs::read_to_string(path).context("Cannot read NAS key file")?;
    Ok(key.trim_end_matches(['\r', '\n']).to_owned())
}

fn endpoint(origin: &str) -> Result<Url> {
    let url = Url::parse(origin)?;
    let local = matches!(url.host_str(), Some("127.0.0.1" | "[::1]" | "localhost"));
    ensure!(
        url.has_host()
            && (url.scheme() == "https" || (url.scheme() == "http" && local))
            && url.username().is_empty()
            && url.password().is_none()
            && url.path() == "/"
            && url.query().is_none()
            && url.fragment().is_none(),
        "Use an HTTPS Hub origin without credentials, a path, or a query."
    );
    Ok(url.join("/api/v1/nas-sync")?)
}

struct Hub {
    client: Client,
    url: Url,
    key: String,
}

impl Hub {
    async fn send(&self, request: Value) -> Result<Value> {
        let mut response = self
            .client
            .post(self.url.clone())
            .bearer_auth(&self.key)
            .header("Content-Type", "application/json")
            .body(serde_json::to_vec(&request)?)
            .send()
            .await?;
        ensure!(
            response.status().is_success(),
            "Hub rejected the {} request ({}).",
            request["action"],
            response.status()
        );
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            ensure!(
                bytes.len() + chunk.len() <= 4096,
                "Unexpected Hub response size"
            );
            bytes.extend_from_slice(&chunk);
        }
        Ok(serde_json::from_slice(&bytes)?)
    }
}

// Keep a handle to each parent. A renamed folder or a link swap cannot redirect
// a subsequent open into a different tree. Never open devices, pipes or links.
struct Folder {
    handle: File,
    entries: Dir,
    prefix: String,
}

impl Folder {
    fn new(handle: File, prefix: String) -> Result<Self> {
        Ok(Self {
            entries: Dir::read_from(&handle)?,
            handle,
            prefix,
        })
    }
}

const READ: OFlags = OFlags::RDONLY
    .union(OFlags::NOFOLLOW)
    .union(OFlags::CLOEXEC)
    .union(OFlags::NONBLOCK);

fn root(path: &Path) -> Result<Folder> {
    Folder::new(
        open(path, READ | OFlags::DIRECTORY, Mode::empty())?.into(),
        String::new(),
    )
}

fn next_file(stack: &mut Vec<Folder>) -> Result<Option<(String, File)>> {
    while let Some(folder) = stack.last_mut() {
        let Some(entry) = folder.entries.next() else {
            stack.pop();
            continue;
        };
        let entry = entry?;
        let name = entry.file_name();
        if name.to_bytes().starts_with(b".") {
            continue;
        }
        let status = statat(&folder.handle, name, AtFlags::SYMLINK_NOFOLLOW)?;
        let kind = FileType::from_raw_mode(status.st_mode);
        if !matches!(kind, FileType::Directory | FileType::RegularFile) {
            continue;
        }
        let filename = name.to_str().context("NAS paths must use UTF-8")?;
        let path = format!("{}{filename}", folder.prefix);
        if kind == FileType::Directory {
            let child = openat(
                &folder.handle,
                name,
                READ | OFlags::DIRECTORY,
                Mode::empty(),
            )?;
            ensure!(stack.len() < 128, "NAS directory tree too deep");
            stack.push(Folder::new(child.into(), format!("{path}/"))?);
        } else if is_indexable_format(detect_format(filename)) {
            let file: File = openat(&folder.handle, name, READ, Mode::empty())?.into();
            ensure!(file.metadata()?.is_file(), "NAS entry changed type");
            return Ok(Some((path, file)));
        }
    }
    Ok(None)
}

struct Entry {
    sha256: String,
    size: u64,
    mtime: i64,
    mesh: Option<Vec<u8>>,
}

fn index(mut file: File, format: &str) -> Result<Entry> {
    let before = file.metadata()?;
    let modified = before.modified()?;
    let mut mesh = (before.len() <= MAX_RENDER_BYTES && matches!(format, "stl" | "obj" | "3mf"))
        .then(Vec::new);
    let mut hash = Sha256::new();
    let mut buffer = vec![0; 64 * 1024];
    let mut size = 0;
    loop {
        let n = file.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        size += n as u64;
        ensure!(size <= before.len(), "File grew during the scan");
        hash.update(&buffer[..n]);
        if let Some(bytes) = mesh.as_mut() {
            bytes.extend_from_slice(&buffer[..n]);
        }
    }
    let after = file.metadata()?;
    ensure!(
        size == before.len() && size == after.len() && modified == after.modified()?,
        "File changed during the scan"
    );
    let mtime = match modified.duration_since(UNIX_EPOCH) {
        Ok(d) => d.as_millis() as i64,
        Err(e) => -(e.duration().as_millis() as i64),
    };
    Ok(Entry {
        sha256: hex::encode(hash.finalize()),
        size,
        mtime,
        mesh,
    })
}

fn preview(format: &str, bytes: &[u8]) -> Result<(DimensionsMm, String)> {
    if format == "3mf" {
        let mut zip = zip::ZipArchive::new(Cursor::new(bytes))?;
        ensure!(zip.len() <= MAX_ARCHIVE_MEMBERS, "Too many 3MF members");
        let mut remaining = MAX_RENDER_BYTES;
        for i in 0..zip.len() {
            let member = zip.by_index(i)?;
            validate_member_bounds(member.compressed_size(), member.size())?;
            remaining = remaining
                .checked_sub(member.size())
                .context("Expanded 3MF too large")?;
        }
    }
    let geometry = parse_format_bytes(format, bytes)?;
    let dims = geometry.dimensions_mm.context("No mesh dimensions")?;
    ensure!(
        !geometry.triangles.is_empty()
            && [dims.x, dims.y, dims.z]
                .iter()
                .all(|v| v.is_finite() && *v >= 0.),
        "Invalid mesh bounds"
    );
    let png = render_mesh_thumbnail_png(&geometry.triangles, 256)?;
    Ok((dims, STANDARD.encode(png)))
}

async fn scan(hub: Hub, folder: Folder) -> Result<()> {
    let mut stack = vec![folder];
    let start = hub.send(json!({"action":"start"})).await?;
    let run = Uuid::parse_str(start["runId"].as_str().context("Missing scan ID")?)?;
    let mut count = 0usize;
    let mut thumbnails = 0;
    while let Some((path, file)) = next_file(&mut stack)? {
        let format = detect_format(&path);
        let entry = index(file, format).with_context(|| format!("Cannot index {path}"))?;
        let reply = hub
            .send(json!({"action":"file","runId":run,"relativePath":path,
            "sizeBytes":entry.size,"mtimeMs":entry.mtime,"sha256":entry.sha256}))
            .await?;
        if reply["needsPreview"]
            .as_bool()
            .context("Invalid file response")?
        {
            if let Some(mesh) = entry.mesh {
                match preview(format, &mesh) {
                    Ok((dims, png)) => {
                        let ack = hub
                            .send(json!({"action":"preview","runId":run,"relativePath":path,
                            "sha256":entry.sha256,"png":png,"dimensionsMm":dims}))
                            .await?;
                        ensure!(ack["ok"] == true, "Hub did not accept the thumbnail");
                        thumbnails += 1;
                    }
                    Err(_) => {
                        eprintln!("Skipped preview for {path}. Hub still has the file details.")
                    }
                }
            }
        }
        count += 1;
    }
    let finish = hub
        .send(json!({"action":"finish","runId":run,"count":count}))
        .await?;
    ensure!(
        finish["count"] == count,
        "Hub did not confirm the file count"
    );
    println!("Indexed {count} files. Sent {thumbnails} thumbnails.");
    Ok(())
}

pub async fn run(args: Vec<OsString>) -> Result<()> {
    if args.len() == 1 && args[0] == "--help" {
        println!("{USAGE}");
        return Ok(());
    }
    ensure!(args.len() == 3 && args[0] == "--hub", "{USAGE}");
    let url = endpoint(args[1].to_str().context("Invalid Hub origin")?)?;
    let key = match std::env::var("ENMESH_NAS_KEY_FILE") {
        Ok(path) => read_key_file(Path::new(&path))?,
        Err(std::env::VarError::NotPresent) => {
            std::env::var("ENMESH_NAS_KEY").context("Set ENMESH_NAS_KEY_FILE or ENMESH_NAS_KEY")?
        }
        Err(error) => return Err(error.into()),
    };
    ensure!(
        key.starts_with("enm_")
            && key
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-')),
        "Invalid NAS key"
    );
    let client = Client::builder()
        .redirect(Policy::none())
        .timeout(Duration::from_secs(45))
        .build()?;
    let folder = root(Path::new(&args[2])).context("Cannot open NAS directory")?;
    scan(Hub { client, url, key }, folder).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn reads_mounted_key_without_newline() -> Result<()> {
        let path = std::env::temp_dir().join(format!("nas-key-{}", Uuid::new_v4()));
        std::fs::write(&path, "enm_test\r\n")?;
        assert_eq!(read_key_file(&path)?, "enm_test");
        std::fs::write(&path, "enm_test extra")?;
        assert!(read_key_file(&path)?.contains(' '));
        std::fs::remove_file(path)?;
        Ok(())
    }

    #[test]
    fn limits_transport_to_https_or_loopback() {
        for raw in [
            "http://nas.local",
            "https://user@hub.test",
            "https://hub.test/x",
            "https://hub.test/?secret",
            "file:///tmp/a",
            "http://127.0.0.1.example.com",
        ] {
            assert!(endpoint(raw).is_err());
        }
        for raw in [
            "https://hub.test",
            "http://127.0.0.1:3000",
            "http://[::1]:3000",
        ] {
            assert_eq!(endpoint(raw).unwrap().path(), "/api/v1/nas-sync");
        }
    }

    #[test]
    fn directory_handles_confine_a_scan_even_after_a_rename() -> Result<()> {
        let base = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let folder = base.join("library");
        std::fs::create_dir_all(&folder)?;
        std::fs::write(folder.join("original.txt"), b"abc")?;
        std::fs::write(folder.join(".hidden.stl"), b"hidden")?;
        std::fs::write(base.join("private.stl"), b"outside")?;
        symlink(base.join("private.stl"), folder.join("link.stl"))?;
        symlink(&base, folder.join("cycle"))?;
        let mut stack = vec![root(&folder)?];
        std::fs::rename(&folder, base.join("moved"))?;
        symlink(&base, &folder)?;
        assert!(root(&folder).is_err());
        let (name, file) = next_file(&mut stack)?.unwrap();
        assert_eq!(name, "original.txt");
        let entry = index(file, "txt")?;
        assert!(entry.mesh.is_none());
        assert_eq!(entry.sha256, hex::encode(Sha256::digest(b"abc")));
        assert!(next_file(&mut stack)?.is_none());
        std::fs::remove_dir_all(base)?;
        Ok(())
    }

    #[test]
    fn renders_only_valid_mesh_previews() {
        assert!(preview("3mf", b"bad zip").is_err());
        assert!(preview("stl", b"solid empty").is_err());
        let (dims, png) = preview("obj", b"v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n").unwrap();
        assert_eq!((dims.x, dims.y, dims.z), (1., 1., 0.));
        let image = image::load_from_memory(&STANDARD.decode(png).unwrap()).unwrap();
        assert_eq!((image.width(), image.height()), (256, 256));
    }
}
