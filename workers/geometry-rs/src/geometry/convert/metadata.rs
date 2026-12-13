use super::model::{children, number};
use super::*;
use roxmltree::Node;
use serde_json::Value;
use std::collections::HashMap;

fn meta<'a, 'i>(n: Node<'a, 'i>, key: &str) -> Option<&'a str> {
    children(n, "metadata")
        .find(|m| m.attribute("key") == Some(key))?
        .attribute("value")
}

fn attributes(n: Node<'_, '_>, attrs: &mut Attributes) -> Result<()> {
    if let Some(name) = meta(n, "name") {
        attrs.name = label(name)?;
    }
    if let Some(slot) = meta(n, "extruder") {
        attrs.slot = slot.parse()?;
    }
    Ok(())
}

// Legacy Prusa projects index volumes by inclusive triangle ranges in one mesh.
fn volumes(n: Node<'_, '_>, object: &mut Object) -> Result<()> {
    let mut ranges = children(n, "volume")
        .map(|v| {
            Ok((
                number::<usize>(v, "firstid")?,
                number::<usize>(v, "lastid")?,
                v,
            ))
        })
        .collect::<Result<Vec<_>>>()?;
    if ranges.is_empty() {
        return Ok(());
    }
    ensure!(
        object.parts.len() == 1 && ranges.len() <= 32768,
        "Unsupported Prusa volume layout"
    );
    ranges.sort_by_key(|r| r.0);
    let mut source = object.parts.pop().unwrap();
    let mut start = 0;
    for (first, last, v) in ranges {
        ensure!(
            first == start && first <= last && last < source.mesh.faces.len(),
            "Invalid Prusa volume range"
        );
        ensure!(
            meta(v, "volume_type").is_none_or(|kind| kind == "ModelPart")
                && meta(v, "modifier").is_none_or(|m| m == "0"),
            "Unsupported Prusa modifier"
        );
        let mut attrs = Attributes::default();
        attributes(v, &mut attrs)?;
        let mut mesh = Mesh::default();
        let mut local = HashMap::new();
        for face in &mut source.mesh.faces[first..=last] {
            let indices = face.indices.map(|i| {
                *local.entry(i).or_insert_with(|| {
                    mesh.vertices.push(source.mesh.vertices[i]);
                    mesh.vertices.len() - 1
                })
            });
            mesh.faces.push(Face {
                indices,
                paint: std::mem::take(&mut face.paint),
            });
        }
        object.parts.push(Part {
            source_id: source.source_id,
            attrs,
            mesh,
        });
        start = last + 1;
    }
    ensure!(
        start == source.mesh.faces.len(),
        "Incomplete Prusa volume ranges"
    );
    Ok(())
}

fn read_config(text: &str, project: &mut Project) -> Result<()> {
    let doc = xml(text)?;
    let root = doc.root_element();
    ensure!(root.has_tag_name("config"), "Invalid model configuration");
    let mut seen = HashSet::new();
    for node in children(root, "object") {
        let id = number::<u32>(node, "id")?;
        ensure!(seen.insert(id), "Duplicate object configuration");
        let Some(object) = project.objects.get_mut(&id) else {
            continue;
        };
        attributes(node, &mut object.attrs)?;
        volumes(node, object)?;
        let mut parts = HashMap::new();
        for part in children(node, "part") {
            ensure!(
                part.attribute("subtype").is_none_or(|s| s == "normal_part"),
                "Unsupported part modifier"
            );
            ensure!(
                parts.insert(number::<u32>(part, "id")?, part).is_none(),
                "Duplicate part configuration"
            );
        }
        for part in &mut object.parts {
            if let Some(&v) = parts.get(&part.source_id) {
                attributes(v, &mut part.attrs)?;
            }
        }
    }
    for n in children(root, "plate") {
        let mut plate = Plate {
            id: meta(n, "plater_id").context("Missing plate ID")?.parse()?,
            name: label(meta(n, "plater_name").unwrap_or_default())?,
            filament_maps: meta(n, "filament_maps")
                .unwrap_or_default()
                .split_whitespace()
                .map(str::parse)
                .collect::<Result<_, _>>()?,
            ..Plate::default()
        };
        for instance in children(n, "model_instance") {
            plate.instances.push((
                meta(instance, "object_id")
                    .context("Missing plate object")?
                    .parse()?,
                meta(instance, "instance_id")
                    .context("Missing plate instance")?
                    .parse()?,
            ));
        }
        project.plates.push(plate);
    }
    Ok(())
}

fn palette(data: &Value, project: &mut Project) -> Result<()> {
    for (key, dest) in [
        ("filament_colour", &mut project.colors),
        ("filament_type", &mut project.materials),
    ] {
        if let Some(list) = data[key].as_array() {
            *dest = list
                .iter()
                .map(|v| {
                    v.as_str()
                        .map(str::to_owned)
                        .context("Invalid filament list")
                })
                .collect::<Result<_>>()?;
        }
    }
    Ok(())
}

fn prusa3(data: &Value, project: &mut Project) -> Result<()> {
    let mut seen = HashSet::new();
    for item in data["objects"]
        .as_array()
        .context("Missing Prusa objects")?
    {
        let id = serde_json::from_value::<u32>(item["id"].clone())?;
        ensure!(seen.insert(id), "Duplicate Prusa object");
        let Some(object) = project.objects.get_mut(&id) else {
            continue;
        };
        if let Some(slot) = item["object_settings"].get("extruder") {
            object.attrs.slot = serde_json::from_value(slot.clone())?;
        }
        let mut slots = HashMap::new();
        for v in item["volumes"]
            .as_array()
            .context("Missing Prusa volumes")?
        {
            ensure!(v["type"] == "ModelPart", "Unsupported Prusa modifier");
            if let Some(slot) = v["volume_settings"].get("extruder") {
                slots.insert(
                    serde_json::from_value::<u32>(v["id"].clone())?,
                    serde_json::from_value::<u16>(slot.clone())?,
                );
            }
        }
        for part in &mut object.parts {
            if let Some(slot) = slots.get(&part.source_id) {
                part.attrs.slot = *slot;
            }
        }
    }
    let containers = data["config_containers"]
        .as_array()
        .context("Missing Prusa configurations")?;
    if containers.len() > 1
        || containers
            .first()
            .and_then(|c| c["beds"].as_array())
            .is_some_and(|beds| beds.len() > 1)
    {
        project.warnings.push("PrusaSlicer 3 uses multiple beds or configurations. Conversion keeps build coordinates and the first palette. Review the plates.".into());
    }
    if let Some(c) = containers.first() {
        palette(&c["configuration"]["filament_settings"], project)?;
        if let Some(colors) = c["configuration"]["project_settings"]["extruder_colour"].as_array() {
            for (color, fallback) in project.colors.iter_mut().zip(colors) {
                if color.is_empty() {
                    *color = fallback.as_str().unwrap_or_default().to_owned();
                }
            }
        }
    }
    Ok(())
}

fn plates(project: &mut Project) -> Result<()> {
    let mut counts = HashMap::new();
    let mut instances = Vec::new();
    for item in &project.instances {
        let index = counts.entry(item.object).or_insert(0u32);
        instances.push((item.object, *index));
        *index += 1;
    }
    if project.plates.is_empty() {
        project.plates.push(Plate {
            id: 1,
            instances,
            ..Plate::default()
        });
        return Ok(());
    }
    let mut ids = HashSet::new();
    let mut placed = HashSet::new();
    for plate in &project.plates {
        ensure!(
            plate.id > 0 && ids.insert(plate.id),
            "Invalid or duplicate plate ID"
        );
        label(&plate.name)?;
        for &(id, index) in &plate.instances {
            ensure!(
                counts.get(&id).is_some_and(|&n| index < n) && placed.insert((id, index)),
                "Invalid or duplicate plate instance"
            );
        }
    }
    if placed.len() != instances.len() {
        project
            .warnings
            .push("Some build items have no plate. Review their positions.".into());
    }
    Ok(())
}

pub(super) fn apply(files: &Files, project: &mut Project) -> Result<()> {
    if let Some(text) = files.get("metadata/model_settings.config") {
        read_config(text, project)?;
        if let Some(json) = files.get("metadata/project_settings.config") {
            palette(&serde_json::from_str(json)?, project)?;
        }
    } else if let Some(text) = files.get("metadata/prusaslicer3_project.json") {
        prusa3(&serde_json::from_str(text)?, project)?;
    } else {
        if let Some(text) = files.get("metadata/slic3r_pe_model.config") {
            read_config(text, project)?;
        }
        if let Some(text) = files.get("metadata/slic3r_pe.config") {
            for line in text.lines() {
                let Some((k, v)) = line.trim_start_matches([';', ' ']).split_once('=') else {
                    continue;
                };
                let dest = match k.trim() {
                    "filament_colour" => &mut project.colors,
                    "filament_type" => &mut project.materials,
                    _ => continue,
                };
                *dest = v.trim().split(';').map(|s| s.trim().to_owned()).collect();
            }
        }
        if let Some(text) = files.get(&PLATES.to_ascii_lowercase()) {
            project.plates = serde_json::from_str(text)?;
        }
    }
    ensure!(
        project.colors.iter().all(|c| c.is_empty()
            || matches!(c.len(), 7 | 9)
                && c.starts_with('#')
                && c[1..].bytes().all(|b| b.is_ascii_hexdigit())),
        "Invalid filament color"
    );
    ensure!(
        project.materials.iter().all(|m| m.len() <= 80
            && m.chars()
                .all(|c| c.is_alphanumeric() || " -_+./()".contains(c))),
        "Invalid filament type"
    );
    plates(project)
}
