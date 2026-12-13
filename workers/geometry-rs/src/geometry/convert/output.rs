use super::*;
use quick_xml::escape::escape;
use std::fmt::Write as _;
use zip::{write::SimpleFileOptions, ZipWriter};

const TYPES: &str = r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/><Default Extension="config" ContentType="application/octet-stream"/><Default Extension="json" ContentType="application/json"/></Types>"#;
const RELS: &str = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rel0" Target="/3D/3dmodel.model" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>"#;

fn header(p: &Project, target: Target) -> Result<String> {
    let mut model = String::from(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" "#,
    );
    // PrusaSlicer 3 expects printer presets in native projects. Use its model importer.
    // OrcaSlicer and Bambu Studio recognize their common project dialect by version.
    if target == Target::Prusa {
        model.push_str(
            r#"xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06">
<metadata name="Application">Enmesh</metadata>
<metadata name="slic3rpe:Version3mf">1</metadata>
<metadata name="slic3rpe:MmPaintingVersion">1</metadata>"#,
        );
    } else {
        model.push_str(
            r#"xmlns:BambuStudio="http://schemas.bambulab.com/package/2021">
<metadata name="Application">BambuStudio-02.00.00.00</metadata>
<metadata name="BambuStudio:3mfVersion">1</metadata>"#,
        );
        if target == Target::Orca {
            model.push_str(r#"<metadata name="OrcaSlicer">2.3.0</metadata>"#);
        }
    }
    model.push_str(r#"<metadata name="Converter">Enmesh</metadata>"#);
    for (key, value) in &p.metadata {
        write!(
            model,
            r#"<metadata name="{key}">{}</metadata>"#,
            escape(value)
        )?;
    }
    model.push_str("<resources>");
    Ok(model)
}

fn mesh(out: &mut String, id: u32, name: &str, parts: &[Part], paint: &str) -> Result<()> {
    write!(
        out,
        r#"<object id="{id}" type="model" name="{}"><mesh><vertices>"#,
        escape(name)
    )?;
    for part in parts {
        for [x, y, z] in &part.mesh.vertices {
            write!(out, r#"<vertex x="{x:e}" y="{y:e}" z="{z:e}"/>"#)?;
        }
        ensure!(
            out.len() as u64 <= MAX_MEMBER_UNCOMPRESSED_BYTES,
            "Output model too large"
        );
    }
    out.push_str("</vertices><triangles>");
    let mut offset = 0;
    for part in parts {
        for face in &part.mesh.faces {
            let [a, b, c] = face.indices.map(|v| v + offset);
            write!(out, r#"<triangle v1="{a}" v2="{b}" v3="{c}""#)?;
            if !face.paint.is_empty() {
                write!(out, r#" {paint}="{}""#, face.paint)?;
            }
            out.push_str("/>");
        }
        offset += part.mesh.vertices.len();
        ensure!(
            out.len() as u64 <= MAX_MEMBER_UNCOMPRESSED_BYTES,
            "Output model too large"
        );
    }
    out.push_str("</triangles></mesh></object>");
    Ok(())
}

fn attrs(out: &mut String, a: &Attributes, kind: &str) -> Result<()> {
    if !a.name.is_empty() {
        write!(
            out,
            r#"<metadata {kind}key="name" value="{}"/>"#,
            escape(&a.name)
        )?;
    }
    if a.slot != 0 {
        write!(
            out,
            r#"<metadata {kind}key="extruder" value="{}"/>"#,
            a.slot
        )?;
    }
    Ok(())
}

fn prusa(p: &Project, model: &mut String, config: &mut String) -> Result<()> {
    let mut counts = BTreeMap::new();
    for i in &p.instances {
        *counts.entry(i.object).or_insert(0) += 1;
    }
    for (&id, obj) in &p.objects {
        mesh(
            model,
            id,
            &obj.attrs.name,
            &obj.parts,
            "slic3rpe:mmu_segmentation",
        )?;
        write!(
            config,
            r#"<object id="{id}" instances_count="{}">"#,
            counts[&id]
        )?;
        attrs(config, &obj.attrs, r#"type="object" "#)?;
        let mut first = 0;
        for part in &obj.parts {
            let last = first + part.mesh.faces.len() - 1;
            write!(
                config,
                r#"<volume firstid="{first}" lastid="{last}"><metadata type="volume" key="volume_type" value="ModelPart"/>"#
            )?;
            attrs(config, &part.attrs, r#"type="volume" "#)?;
            config.push_str("</volume>");
            first = last + 1;
        }
        config.push_str("</object>");
    }
    Ok(())
}

fn join<T: ToString>(values: &[T]) -> String {
    values
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>()
        .join(" ")
}

fn bambu(p: &Project, model: &mut String, config: &mut String) -> Result<()> {
    let mut next = *p.objects.keys().next_back().context("No objects")?;
    for (&id, obj) in &p.objects {
        write!(config, r#"<object id="{id}">"#)?;
        attrs(config, &obj.attrs, "")?;
        let mut components = String::new();
        for part in &obj.parts {
            next = next.checked_add(1).context("Part ID overflow")?;
            mesh(
                model,
                next,
                &part.attrs.name,
                std::slice::from_ref(part),
                "paint_color",
            )?;
            write!(components, r#"<component objectid="{next}"/>"#)?;
            write!(config, r#"<part id="{next}" subtype="normal_part">"#)?;
            attrs(config, &part.attrs, "")?;
            config.push_str("</part>");
        }
        write!(
            model,
            r#"<object id="{id}" type="model" name="{}"><components>{components}</components></object>"#,
            escape(&obj.attrs.name)
        )?;
        config.push_str("</object>");
    }
    for plate in &p.plates {
        write!(
            config,
            r#"<plate><metadata key="plater_id" value="{}"/><metadata key="plater_name" value="{}"/>"#,
            plate.id,
            escape(&plate.name)
        )?;
        if !plate.filament_maps.is_empty() {
            write!(
                config,
                r#"<metadata key="filament_maps" value="{}"/>"#,
                join(&plate.filament_maps)
            )?;
        }
        for (id, index) in &plate.instances {
            write!(
                config,
                r#"<model_instance><metadata key="object_id" value="{id}"/><metadata key="instance_id" value="{index}"/></model_instance>"#
            )?;
        }
        config.push_str("</plate>");
    }
    Ok(())
}

pub(super) fn write(p: &Project, target: Target) -> Result<Vec<u8>> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let mut add = |name: &str, data: &str| -> Result<()> {
        ensure!(
            data.len() as u64 <= MAX_MEMBER_UNCOMPRESSED_BYTES
                && (name.ends_with(".model") || data.len() <= MAX_METADATA),
            "Output member too large"
        );
        zip.start_file(name, SimpleFileOptions::default())?;
        zip.write_all(data.as_bytes())?;
        Ok(())
    };
    add("[Content_Types].xml", TYPES)?;
    add("_rels/.rels", RELS)?;
    let mut model = header(p, target)?;
    let mut config = String::from(r#"<?xml version="1.0" encoding="UTF-8"?><config>"#);
    if target == Target::Prusa {
        prusa(p, &mut model, &mut config)?;
        config.push_str("</config>");
        add("Metadata/Slic3r_PE_model.config", &config)?;
        let mut palette = String::from("; generated by Enmesh\n\n");
        for (key, values) in [
            ("filament_colour", &p.colors),
            ("filament_type", &p.materials),
        ] {
            if !values.is_empty() {
                writeln!(palette, "; {key} = {}", values.join(";"))?;
            }
        }
        if !p.colors.is_empty() || !p.materials.is_empty() {
            add("Metadata/Slic3r_PE.config", &palette)?;
        }
        add(PLATES, &serde_json::to_string(&p.plates)?)?;
    } else {
        bambu(p, &mut model, &mut config)?;
        config.push_str("</config>");
        add("Metadata/model_settings.config", &config)?;
        let mut palette = serde_json::json!({});
        if !p.colors.is_empty() {
            palette["filament_colour"] = serde_json::json!(p.colors);
        }
        if !p.materials.is_empty() {
            palette["filament_type"] = serde_json::json!(p.materials);
        }
        add("Metadata/project_settings.config", &palette.to_string())?;
    }
    model.push_str("</resources><build>");
    for i in &p.instances {
        write!(
            model,
            r#"<item objectid="{}" transform="{}" printable="{}"/>"#,
            i.object,
            join(&i.transform),
            u8::from(i.printable)
        )?;
    }
    model.push_str("</build></model>");
    add("3D/3dmodel.model", &model)?;
    Ok(zip.finish()?.into_inner())
}
