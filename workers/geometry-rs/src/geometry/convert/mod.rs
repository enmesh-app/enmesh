//! Offline project conversion. Only rebuild known model data, never printer commands or presets.
mod layout;
mod metadata;
mod model;
mod output;
mod paint;
mod review;

use std::collections::{BTreeMap, HashSet};
use std::ffi::OsString;
use std::fs::{File, OpenOptions};
use std::io::{Cursor, Read, Write};
use std::path::Path;

use anyhow::{bail, ensure, Context, Result};
use roxmltree::{Document, ParsingOptions};
use serde::{Deserialize, Serialize};
use zip::ZipArchive;

use crate::archive::{
    sanitize_archive_inner_path, validate_member_bounds, MAX_ARCHIVE_MEMBERS,
    MAX_MEMBER_UNCOMPRESSED_BYTES,
};

const MAIN: &str = "3d/3dmodel.model";
const MAX_TOTAL: u64 = 256 * 1024 * 1024;
const MAX_METADATA: usize = 8 * 1024 * 1024;
const PLATES: &str = "Metadata/Enmesh_plates.json";
const USAGE: &str =
    "Usage: enmesh-geometry-worker convert-3mf --to bambu|orca|prusa INPUT.3mf NEW.3mf";

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Target {
    Bambu,
    Orca,
    Prusa,
}

#[derive(Default)]
struct Mesh {
    vertices: Vec<[f64; 3]>,
    faces: Vec<Face>,
}
struct Face {
    indices: [usize; 3],
    paint: String,
}

#[derive(Default, Clone)]
struct Attributes {
    name: String,
    slot: u16,
}

struct Part {
    source_id: u32,
    attrs: Attributes,
    mesh: Mesh,
}

struct Object {
    attrs: Attributes,
    parts: Vec<Part>,
}

struct Instance {
    object: u32,
    transform: [f64; 12],
    printable: bool,
}

#[derive(Default, Serialize, Deserialize)]
struct Plate {
    id: u32,
    name: String,
    instances: Vec<(u32, u32)>,
    #[serde(default)]
    filament_maps: Vec<u16>,
}

#[derive(Default)]
struct Project {
    objects: BTreeMap<u32, Object>,
    instances: Vec<Instance>,
    plates: Vec<Plate>,
    colors: Vec<String>,
    materials: Vec<String>,
    metadata: BTreeMap<String, String>,
    warnings: Vec<String>,
}

type Files = BTreeMap<String, String>;

fn label(s: &str) -> Result<String> {
    ensure!(
        s.len() <= 1024 && !s.chars().any(char::is_control),
        "Invalid project label"
    );
    Ok(s.to_owned())
}

fn xml(text: &str) -> Result<Document<'_>> {
    Ok(Document::parse_with_options(
        text,
        ParsingOptions {
            allow_dtd: false,
            nodes_limit: 2_000_000,
            ..Default::default()
        },
    )?)
}

fn unpack(bytes: &[u8]) -> Result<Files> {
    ensure!(bytes.len() as u64 <= MAX_TOTAL, "3MF input too large");
    let mut zip = ZipArchive::new(Cursor::new(bytes))?;
    ensure!(zip.len() <= MAX_ARCHIVE_MEMBERS, "Too many archive members");
    let mut total = 0;
    let mut files = Files::new();
    let mut names = HashSet::new();
    for i in 0..zip.len() {
        let entry = zip.by_index(i)?;
        let Some(path) = sanitize_archive_inner_path(&entry.name()?)? else {
            continue;
        };
        ensure!(
            !entry.is_symlink() && !entry.encrypted(),
            "Unsupported archive entry"
        );
        if entry.is_dir() {
            continue;
        }
        ensure!(path.len() <= 1024, "Archive path too long");
        let path = path.to_ascii_lowercase();
        ensure!(names.insert(path.clone()), "Duplicate archive path");
        validate_member_bounds(entry.compressed_size(), entry.size())?;
        total += entry.size();
        ensure!(total <= MAX_TOTAL, "Expanded project too large");
        if !path.ends_with(".model")
            && !matches!(
                path.as_str(),
                "metadata/model_settings.config"
                    | "metadata/project_settings.config"
                    | "metadata/slic3r_pe_model.config"
                    | "metadata/slic3r_pe.config"
                    | "metadata/prusaslicer3_project.json"
                    | "metadata/enmesh_plates.json"
            )
        {
            continue;
        }
        let size = entry.size();
        ensure!(
            path.ends_with(".model") || size <= MAX_METADATA as u64,
            "Metadata too large"
        );
        let mut text = String::new();
        entry.take(size + 1).read_to_string(&mut text)?;
        ensure!(text.len() as u64 == size, "Incorrect member length");
        files.insert(path, text);
    }
    Ok(files)
}

pub fn convert(bytes: &[u8], target: Target) -> Result<(Vec<u8>, Vec<String>)> {
    let files = unpack(bytes)?;
    let mut project = model::read(&files)?;
    metadata::apply(&files, &mut project)?;
    let output = write_project(&mut project, target)?;
    Ok((output, project.warnings))
}

fn write_project(project: &mut Project, target: Target) -> Result<Vec<u8>> {
    let output = output::write(project, target)?;
    if target == Target::Prusa {
        project.warnings.push("PrusaSlicer 3 can discard slots or paint from PrusaSlicer 2 files. Review the colors and materials.".into());
    }
    if target == Target::Prusa && project.plates.len() > 1 {
        project.warnings.push("PrusaSlicer uses build positions. Enmesh stores plate names and membership in Metadata/Enmesh_plates.json. Review bed boundaries.".into());
    }
    project.warnings.push("Select printer and material presets in the target slicer. Review placement before slicing.".into());
    Ok(output)
}

pub fn run(args: Vec<OsString>) -> Result<()> {
    if args.len() == 1 && args[0] == "--help" {
        println!("{USAGE}");
        return Ok(());
    }
    let pipe = (3..=4).contains(&args.len()) && args[2] == "--pipe";
    ensure!((pipe || args.len() == 4) && args[0] == "--to", "{USAGE}");
    let target = match args[1].to_str() {
        Some("bambu") => Target::Bambu,
        Some("orca") => Target::Orca,
        Some("prusa") => Target::Prusa,
        _ => bail!("{USAGE}"),
    };
    if pipe {
        return review::pipe(
            target,
            args.get(3)
                .map(|arg| arg.to_string_lossy().parse())
                .transpose()?,
        );
    }
    let input = Path::new(&args[2]);
    let output = Path::new(&args[3]);
    ensure!(
        [input, output].iter().all(|path| path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("3mf"))),
        "{USAGE}"
    );
    let mut bytes = Vec::new();
    File::open(input)?
        .take(MAX_TOTAL + 1)
        .read_to_end(&mut bytes)?;
    let (converted, warnings) = convert(&bytes, target)?;
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(output)
        .context("Choose a new output file in a writable directory")?;
    file.write_all(&converted)?;
    for message in warnings {
        eprintln!("Warning: {message}");
    }
    Ok(())
}

#[cfg(test)]
mod tests;
