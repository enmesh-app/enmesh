//! Pipe protocol for a single on-demand Hub request. No file paths or credentials.
use super::*;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Review {
    source: &'static str,
    original: bool,
    objects: Option<usize>,
    instances: Option<usize>,
    plates: Option<usize>,
    painted_faces: Option<usize>,
    filament_slots: Option<usize>,
    layout: layout::Layout,
    warnings: Vec<String>,
}

fn detect(files: &Files) -> Result<&'static str> {
    let root = xml(files.get(MAIN).context("Missing main model")?)?;
    let mut orca = false;
    let mut bambu = false;
    let mut prusa = files.contains_key("metadata/prusaslicer3_project.json")
        || files.contains_key("metadata/slic3r_pe_model.config")
        || files.contains_key("metadata/slic3r_pe.config");
    for meta in model::children(root.root_element(), "metadata") {
        let key = meta
            .attribute("name")
            .unwrap_or_default()
            .to_ascii_lowercase();
        let value = meta.text().unwrap_or_default().trim().to_ascii_lowercase();
        if key == "application" {
            orca |= value.starts_with("orcaslicer");
            bambu |= value.starts_with("bambustudio") || value.starts_with("bambu studio");
            prusa |= value.starts_with("prusaslicer");
        }
        orca |= key == "orcaslicer";
    }
    // Orca projects can include BambuStudio's Application marker as well.
    Ok(match (orca, bambu, prusa) {
        (true, _, false) => "orcaslicer",
        (false, true, false) => "bambustudio",
        (false, false, true) if !files.contains_key("metadata/model_settings.config") => {
            "prusaslicer"
        }
        _ => "unknown",
    })
}

pub(super) fn prepare(bytes: &[u8], target: Target) -> Result<(Vec<u8>, Review)> {
    prepare_plate(bytes, target, None)
}

pub(super) fn prepare_plate(
    bytes: &[u8],
    target: Target,
    plate: Option<u32>,
) -> Result<(Vec<u8>, Review)> {
    let files = unpack(bytes)?;
    let source = detect(&files)?;
    let original = plate.is_none()
        && matches!(
            (source, target),
            ("orcaslicer", Target::Orca)
                | ("bambustudio", Target::Bambu)
                | ("prusaslicer", Target::Prusa)
        );
    // The archive gates and source detection above are mandatory. Reading the
    // conversion model is only a best-effort summary for a native handoff.
    let inspection = model::read(&files).and_then(|mut project| {
        metadata::apply(&files, &mut project)?;
        Ok(project)
    });
    let mut project = match inspection {
        Ok(project) => project,
        Err(_) if original => {
            return Ok((bytes.to_vec(), Review {
                source,
                original,
                layout: layout::Layout::default(),
                objects: None,
                instances: None,
                plates: None,
                painted_faces: None,
                filament_slots: None,
                warnings: vec!["Hub cannot summarize this project. Review all parts and modifiers in the original slicer.".into()],
            }));
        }
        Err(error) => return Err(error),
    };
    let mut layout = layout::Layout::read(&mut project, &files);
    if let Some(id) = plate {
        layout::select(&mut project, id)?;
    }
    let mut slots = HashSet::new();
    let mut painted_faces = 0;
    for object in project.objects.values() {
        slots.insert(object.attrs.slot);
        for part in &object.parts {
            slots.insert(part.attrs.slot);
            painted_faces += part
                .mesh
                .faces
                .iter()
                .filter(|f| !f.paint.is_empty())
                .count();
        }
    }
    slots.remove(&0);
    let output = if original {
        bytes.to_vec()
    } else {
        write_project(&mut project, target)?
    };
    layout.compare(&mut project, &output, original)?;
    Ok((
        output,
        Review {
            source,
            original,
            layout,
            objects: Some(project.objects.len()),
            instances: Some(project.instances.len()),
            plates: Some(project.plates.len()),
            painted_faces: Some(painted_faces),
            filament_slots: Some(slots.len()),
            warnings: project.warnings,
        },
    ))
}

pub(super) fn pipe(target: Target, plate: Option<u32>) -> Result<()> {
    let mut bytes = Vec::new();
    std::io::stdin()
        .take(MAX_TOTAL + 1)
        .read_to_end(&mut bytes)?;
    let (output, report) = if plate.is_some() {
        prepare_plate(&bytes, target, plate)?
    } else {
        prepare(&bytes, target)?
    };
    serde_json::to_writer(std::io::stderr().lock(), &report)?;
    std::io::stdout().lock().write_all(&output)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_evidence_is_conservative() {
        for (name, expected) in [
            ("Unknown", "unknown"),
            ("PrusaSlicer-2.9", "prusaslicer"),
            ("OrcaSlicer 2.3", "orcaslicer"),
            ("BambuStudio-2", "bambustudio"),
        ] {
            let mut files = Files::from([(
                MAIN.to_string(),
                format!(r#"<model><metadata name="Application">{name}</metadata></model>"#),
            )]);
            assert_eq!(detect(&files).unwrap(), expected);
            files.insert("metadata/model_settings.config".into(), String::new());
            files.insert("metadata/prusaslicer3_project.json".into(), String::new());
            assert_eq!(detect(&files).unwrap(), "unknown");
        }
    }
}
