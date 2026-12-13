use super::*;
use zip::{write::SimpleFileOptions, ZipWriter};

const ROOT: &str = "3D/3dmodel.model";
const TRIANGLE: &str = r#"<mesh><vertices><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/><vertex x="0" y="0" z="0"/></vertices>
<triangles><triangle v1="0" v2="1" v3="2" paint_color="4"/></triangles></mesh>"#;
const BUILD: &str = r#"<build><item objectid="8" transform="1 0 0 0 1 0 0 0 1 10 20 3"/>
<item objectid="8" transform="0 1 0 -1 0 0 0 0 1 310 20 3" printable="0"/></build>"#;
const CONFIG: &str = r#"<config><object id="8"><metadata key="name" value="Bolt &amp; nut"/><metadata key="extruder" value="1"/>
<part id="3" subtype="normal_part"><metadata key="name" value="Top"/><metadata key="extruder" value="2"/></part>
<part id="4" subtype="normal_part"><metadata key="extruder" value="1"/></part></object>
<plate><metadata key="plater_id" value="1"/><metadata key="plater_name" value="A &amp; B"/>
<metadata key="filament_maps" value="2 1"/><model_instance><metadata key="object_id" value="8"/><metadata key="instance_id" value="0"/></model_instance></plate>
<plate><metadata key="plater_id" value="2"/><model_instance><metadata key="object_id" value="8"/><metadata key="instance_id" value="1"/></model_instance></plate></config>"#;

fn archive(entries: &[(&str, &str)]) -> Vec<u8> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    for &(path, data) in entries {
        zip.start_file(path, SimpleFileOptions::default()).unwrap();
        zip.write_all(data.as_bytes()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn vendor(orca: bool, config: &str) -> Vec<u8> {
    let marker = if orca {
        r#"<metadata name="OrcaSlicer">2.3.0</metadata>"#
    } else {
        ""
    };
    let sub = format!(
        r#"<model><resources><object id="3">{TRIANGLE}</object>
        <object id="4">{}</object></resources></model>"#,
        TRIANGLE.replace("\"4\"", "\"8\"")
    );
    let path = if orca {
        r#"p:path="/3D/Objects/part.model""#
    } else {
        ""
    };
    let inline = if orca {
        String::new()
    } else {
        sub.replace("<model><resources>", "")
            .replace("</resources></model>", "")
    };
    let root = format!(
        r#"<model xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06">
        <metadata name="Application">BambuStudio-02.00.00.00</metadata>{marker}<metadata name="License">CC BY</metadata>
        <resources>{inline}<object id="8"><components><component {path} objectid="3" transform="0 1 0 -1 0 0 0 0 1 5 0 0"/>
        <component {path} objectid="4"/></components></object></resources>{BUILD}</model>"#
    );
    let mut files = vec![
        (ROOT, root.as_str()),
        ("Metadata/model_settings.config", config),
        (
            "Metadata/project_settings.config",
            r##"{"filament_colour":["#ff0000","#112233"],"filament_type":["PLA","PETG"],"start_gcode":"DROP"}"##,
        ),
        ("Metadata/plate_1.gcode", "DROP"),
    ];
    if orca {
        files.push(("3D/Objects/part.model", &sub));
    }
    archive(&files)
}

fn read(bytes: &[u8]) -> Project {
    let files = unpack(bytes).unwrap();
    let mut p = model::read(&files).unwrap();
    metadata::apply(&files, &mut p).unwrap();
    p
}

fn assert_project(bytes: &[u8]) {
    let p = read(bytes);
    assert_eq!(p.metadata["License"], "CC BY");
    assert_eq!(p.instances.len(), 2);
    assert_eq!(&p.instances[0].transform[9..], &[10., 20., 3.]);
    assert_eq!(
        p.instances[1].transform,
        [0., 1., 0., -1., 0., 0., 0., 0., 1., 310., 20., 3.]
    );
    assert!(!p.instances[1].printable);
    assert_eq!(p.plates.len(), 2);
    assert_eq!(p.plates[0].name, "A & B");
    assert_eq!(p.plates[0].filament_maps, [2, 1]);
    assert_eq!(p.plates[1].instances, [(8, 1)]);
    assert_eq!(p.colors, ["#ff0000", "#112233"]);
    assert_eq!(p.materials, ["PLA", "PETG"]);
    let obj = &p.objects[&8];
    assert_eq!(obj.attrs.name, "Bolt & nut");
    assert_eq!(obj.attrs.slot, 1);
    assert_eq!(obj.parts.len(), 2);
    assert_eq!(obj.parts[0].attrs.name, "Top");
    for (part, (slot, paint, point)) in obj
        .parts
        .iter()
        .zip([(2, "4", [5., 1., 0.]), (1, "8", [1., 0., 0.])])
    {
        assert_eq!(part.attrs.slot, slot);
        let face = &part.mesh.faces[0];
        assert_eq!(face.paint, paint);
        assert_eq!(part.mesh.vertices[face.indices[0]], point);
    }
}

#[test]
fn translates_bambu_and_orca_plates_to_prusa_and_back() {
    for orca in [true, false] {
        let input = vendor(orca, CONFIG);
        let (prusa, warnings) = convert(&input, Target::Prusa).unwrap();
        assert!(warnings.iter().any(|w| w.contains(PLATES)));
        assert_project(&prusa);
        let files = unpack(&prusa).unwrap();
        assert!(files[MAIN].contains(r#"v1="3" v2="4" v3="5" slic3rpe:mmu_segmentation="8""#));
        assert!(files["metadata/slic3r_pe_model.config"].contains(r#"firstid="1" lastid="1""#));
        assert!(files["metadata/slic3r_pe.config"].contains("; filament_type = PLA;PETG"));
        for source in [&input, &prusa] {
            let target = if orca { Target::Bambu } else { Target::Orca };
            let (out, _) = convert(source, target).unwrap();
            assert_project(&out);
            let mut zip = ZipArchive::new(Cursor::new(&out)).unwrap();
            assert!(zip.by_name("Metadata/plate_1.gcode").is_err());
            assert!(zip.by_name("_rels/.rels").is_ok());
            let names = unpack(&out).unwrap();
            assert!(names[MAIN].contains(r#"paint_color="4""#));
            assert_eq!(names[MAIN].contains("OrcaSlicer"), !orca);
            assert!(!names["metadata/project_settings.config"].contains("DROP"));
            assert!(names["metadata/model_settings.config"]
                .contains(r#"key="plater_name" value="A &amp; B""#));
        }
    }
}

#[test]
fn prusa_legacy_splits_shared_vertices_and_validates_ranges() {
    let mesh = TRIANGLE
        .replace("paint_color", "slic3rpe:mmu_segmentation")
        .replace(
            "</triangles>",
            r#"<triangle v1="1" v2="2" v3="0"/></triangles>"#,
        );
    let root = format!(
        r#"<model xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06"><resources><object id="8">{mesh}</object></resources>{BUILD}</model>"#
    );
    let config = r#"<config><object id="8"><volume firstid="0" lastid="0"/><volume firstid="1" lastid="1">
    <metadata type="volume" key="extruder" value="2"/></volume></object></config>"#;
    let fixture = |s: &str| {
        archive(&[
            (ROOT, &root),
            ("Metadata/Slic3r_PE_model.config", s),
            (
                "Metadata/Slic3r_PE.config",
                "; filament_colour = #112233;#FFFFFF\n; start_gcode = DROP\n",
            ),
        ])
    };
    for target in [Target::Bambu, Target::Orca] {
        let (out, _) = convert(&fixture(config), target).unwrap();
        let p = read(&out);
        let parts = &p.objects[&8].parts;
        assert_eq!(parts[0].mesh.faces[0].paint, "4");
        assert_eq!(parts[1].mesh.faces[0].indices, [0, 1, 2]);
        assert_eq!(parts[1].mesh.vertices[0], [0., 1., 0.]);
        assert_eq!(parts[1].attrs.slot, 2);
        assert_eq!(p.colors, ["#112233", "#FFFFFF"]);
    }
    assert!(convert(
        &fixture(&config.replace("firstid=\"1\"", "firstid=\"0\"")),
        Target::Orca
    )
    .is_err());
}

#[test]
fn reads_prusa3_nested_components_and_slot_overrides() {
    let root = format!(
        r#"<model><resources><object id="1">{TRIANGLE}</object>
    <object id="2"><components><component objectid="1" transform="1 0 0 0 1 0 0 0 1 3 0 0"/></components></object>
    <object id="8"><components><component objectid="2" transform="0 1 0 -1 0 0 0 0 1 0 2 0"/></components></object></resources>{BUILD}</model>"#
    );
    let json = r##"{"objects":[{"id":8,"object_settings":{"extruder":1},"volumes":[{"id":2,"type":"ModelPart","volume_settings":{"extruder":2}}]}],
    "config_containers":[{"configuration":{"filament_settings":{"filament_colour":["","#112233"]},"project_settings":{"extruder_colour":["#ff0000"]}}}]}"##;
    let (out, _) = convert(
        &archive(&[(ROOT, &root), ("Metadata/PrusaSlicer3_project.json", json)]),
        Target::Bambu,
    )
    .unwrap();
    let p = read(&out);
    assert_eq!(p.objects[&8].attrs.slot, 1);
    let part = &p.objects[&8].parts[0];
    assert_eq!(part.attrs.slot, 2);
    assert_eq!(part.mesh.vertices[0], [0., 6., 0.]);
    assert_eq!(p.colors, ["#ff0000", "#112233"]);
}

#[test]
fn rejects_unsafe_or_ambiguous_projects() {
    let model = format!(
        r#"<model><resources><object id="8">{TRIANGLE}</object></resources>{BUILD}</model>"#
    );
    for invalid in [
        model.replace("v3=\"2\"", "v3=\"6\""),
        model.replace("x=\"1\"", "x=\"NaN\""),
        model.replace(
            TRIANGLE,
            r#"<components><component objectid="8"/></components>"#,
        ),
        model.replace(
            TRIANGLE,
            r#"<components><component xmlns:p="urn:p" p:path="../bad" objectid="3"/></components>"#,
        ),
        format!("<!DOCTYPE model [<!ENTITY foo 'test'>]>{model}"),
    ] {
        assert!(convert(&archive(&[(ROOT, &invalid)]), Target::Prusa).is_err());
    }
    for name in ["../file", "3D/3DMODEL.MODEL"] {
        assert!(convert(&archive(&[(ROOT, &model), (name, "x")]), Target::Prusa).is_err());
    }
    for bad in [
        CONFIG.replace("normal_part", "negative_part"),
        CONFIG.replace(
            "key=\"instance_id\" value=\"1\"",
            "key=\"instance_id\" value=\"5\"",
        ),
    ] {
        assert!(convert(&vendor(true, &bad), Target::Prusa).is_err());
    }
}

#[test]
fn cli_never_overwrites_or_writes_beside_source() {
    let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    let library = dir.join("library");
    std::fs::create_dir_all(&library).unwrap();
    let input = library.join("original.3mf");
    let output = dir.join("output.3mf");
    let original = vendor(false, CONFIG);
    std::fs::write(&input, &original).unwrap();
    let invoke = |dest: &Path| {
        run(vec![
            "--to".into(),
            "orca".into(),
            input.clone().into(),
            dest.into(),
        ])
    };
    assert!(invoke(&input).is_err());
    invoke(&output).unwrap();
    assert!(invoke(&output).is_err());
    assert_eq!(std::fs::read_dir(&library).unwrap().count(), 1);
    assert_eq!(std::fs::read(input).unwrap(), original);
    assert_project(&std::fs::read(output).unwrap());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn mirrored_components_keep_outward_faces_and_paint_regions() {
    let root = format!(
        r#"<model><resources>
    <object id="1"><mesh><vertices>
    <vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/>
    <vertex x="0" y="1" z="0"/><vertex x="0" y="0" z="1"/>
    </vertices><triangles>
    <triangle v1="1" v2="2" v3="3" paint_color="481"/>
    <triangle v1="0" v2="2" v3="1" paint_color="4082"/>
    <triangle v1="0" v2="1" v3="3" paint_color="4801C3"/>
    <triangle v1="0" v2="3" v3="2" paint_color="8"/>
    </triangles></mesh></object>
    <object id="2"><components><component objectid="1" transform="-1 0 0 0 1 0 0 0 1 0 0 0"/></components></object>
    <object id="8"><components><component objectid="1"/><component objectid="2"/>
    <component objectid="2" transform="1 0 0 0 -1 0 0 0 1 0 0 0"/></components></object>
    </resources>{BUILD}</model>"#
    );
    for target in [Target::Orca, Target::Bambu, Target::Prusa] {
        let (bytes, _) = convert(&archive(&[(ROOT, &root)]), target).unwrap();
        let p = read(&bytes);
        let parts = &p.objects[&8].parts;
        assert_eq!(parts.len(), 3);
        for (i, part) in parts.iter().enumerate() {
            let mesh = &part.mesh;
            let volume_times_six: f64 = mesh
                .faces
                .iter()
                .map(|face| {
                    let [a, b, c] = face.indices.map(|v| mesh.vertices[v]);
                    a[0] * (b[1] * c[2] - b[2] * c[1])
                        + a[1] * (b[2] * c[0] - b[0] * c[2])
                        + a[2] * (b[0] * c[1] - b[1] * c[0])
                })
                .sum();
            assert_eq!(volume_times_six, 1.);
            let paint = mesh
                .faces
                .iter()
                .map(|f| f.paint.as_str())
                .collect::<Vec<_>>();
            if i == 1 {
                assert_eq!(paint, ["841", "04989", "4081C3", "8"]);
            } else {
                assert_eq!(paint, ["481", "4082", "4801C3", "8"]);
            }
        }
    }
}

#[test]
fn mirrored_nested_paint_preserves_regions_and_rejects_incomplete_trees() {
    // A split at corner 1 moves to corner 2. Its children reverse.
    assert_eq!(paint::mirror("1C85").unwrap(), "81C9");
    let nested = "48184FC03";
    assert_eq!(
        paint::mirror(&paint::mirror(nested).unwrap()).unwrap(),
        nested
    );
    for invalid in ["1", "C", "4F", "88D", "44443F", "888888"] {
        assert!(paint::mirror(invalid).is_err());
    }
}

#[test]
fn review_keeps_native_bytes_and_reports_converted_project() {
    for (orca, target, source) in [
        (true, Target::Orca, "orcaslicer"),
        (false, Target::Bambu, "bambustudio"),
    ] {
        let input = vendor(orca, CONFIG);
        let (bytes, native) = review::prepare(&input, target).unwrap();
        assert_eq!(bytes, input);
        let data = serde_json::to_value(native).unwrap();
        assert_eq!(data["original"], true);
        assert_eq!(data["source"], source);
        let (converted, report) = review::prepare(&input, Target::Prusa).unwrap();
        let report = serde_json::to_value(report).unwrap();
        assert_eq!(report["original"], false);
        assert_eq!(report["instances"], 2);
        assert_eq!(report["plates"], 2);
        assert_eq!(report["filamentSlots"], 2);
        assert_eq!(report["paintedFaces"], 2);
        assert!(report["warnings"].as_array().unwrap().len() >= 3);
        assert_eq!(read(&converted).plates.len(), 2);
        assert_eq!(converted, convert(&input, Target::Prusa).unwrap().0);
    }
}

#[test]
fn native_modifiers_survive_without_weakening_conversion_or_archive_checks() {
    let negative = vendor(true, &CONFIG.replace("normal_part", "negative_part"));
    let (original, report) = review::prepare(&negative, Target::Orca).unwrap();
    assert_eq!(original, negative);
    let data = serde_json::to_value(report).unwrap();
    assert_eq!(data["original"], true);
    assert!(data["instances"].is_null());
    assert!(data["warnings"][0].as_str().unwrap().contains("modifiers"));
    assert!(review::prepare(&negative, Target::Bambu).is_err());
    assert!(review::prepare(&negative, Target::Prusa).is_err());

    let files = unpack(&negative).unwrap();
    let unsafe_archive = archive(&[(ROOT, &files[MAIN]), ("../escape", "bad")]);
    assert!(review::prepare(&unsafe_archive, Target::Orca).is_err());
}

#[test]
fn extracts_one_plate_and_compares_the_actual_copy() {
    let input = vendor(true, CONFIG);
    for target in [Target::Orca, Target::Bambu, Target::Prusa] {
        let (bytes, report) = review::prepare_plate(&input, target, Some(2)).unwrap();
        let result = read(&bytes);
        assert_eq!(result.instances.len(), 1);
        assert_eq!(
            result.instances[0].transform,
            read(&input).instances[1].transform
        );
        assert_eq!(result.plates[0].instances, [(8, 0)]);
        assert_eq!(result.plates[0].id, 2);
        let report = serde_json::to_value(report).unwrap();
        assert_eq!(report["original"], false);
        assert_eq!(report["layout"]["choices"][0][1], "A & B");
        assert_eq!(
            report["layout"]["after"],
            serde_json::to_value(layout::describe(&result).unwrap()).unwrap()
        );
        assert_eq!(report["layout"]["after"][0]["plate"], 2);
        assert!(!report.to_string().contains("DROP"));
    }
    assert!(review::prepare_plate(&input, Target::Orca, Some(3)).is_err());
    let partial = vendor(true,&CONFIG.replace(r#"<model_instance><metadata key="object_id" value="8"/><metadata key="instance_id" value="1"/></model_instance>"#,""));
    assert!(review::prepare_plate(&partial, Target::Orca, Some(1)).is_err());
    assert_eq!(read(&input).instances.len(), 2);
}
