use std::io::{Cursor, Write};

use zip::write::SimpleFileOptions;
use zip::ZipWriter;

use crate::archive::inspect_zip_bytes;
use crate::geometry::parse_format_bytes;
use crate::geometry::render::render_mesh_thumbnail_png;

fn make_unit_cube_ascii_stl() -> Vec<u8> {
    // 12 triangles forming a 10x20x30 mm box
    let tris = [
        // Bottom (z=0)
        ([0.0, 0.0, 0.0], [10.0, 20.0, 0.0], [10.0, 0.0, 0.0]),
        ([0.0, 0.0, 0.0], [0.0, 20.0, 0.0], [10.0, 20.0, 0.0]),
        // Top (z=30)
        ([0.0, 0.0, 30.0], [10.0, 0.0, 30.0], [10.0, 20.0, 30.0]),
        ([0.0, 0.0, 30.0], [10.0, 20.0, 30.0], [0.0, 20.0, 30.0]),
        // Front (y=0)
        ([0.0, 0.0, 0.0], [10.0, 0.0, 0.0], [10.0, 0.0, 30.0]),
        ([0.0, 0.0, 0.0], [10.0, 0.0, 30.0], [0.0, 0.0, 30.0]),
        // Back (y=20)
        ([0.0, 20.0, 0.0], [10.0, 20.0, 30.0], [10.0, 20.0, 0.0]),
        ([0.0, 20.0, 0.0], [0.0, 20.0, 30.0], [10.0, 20.0, 30.0]),
        // Left (x=0)
        ([0.0, 0.0, 0.0], [0.0, 0.0, 30.0], [0.0, 20.0, 30.0]),
        ([0.0, 0.0, 0.0], [0.0, 20.0, 30.0], [0.0, 20.0, 0.0]),
        // Right (x=10)
        ([10.0, 0.0, 0.0], [10.0, 20.0, 30.0], [10.0, 0.0, 30.0]),
        ([10.0, 0.0, 0.0], [10.0, 20.0, 0.0], [10.0, 20.0, 30.0]),
    ];

    let mut out = String::from("solid box\n");
    for (a, b, c) in tris {
        out.push_str("  facet normal 0 0 0\n    outer loop\n");
        out.push_str(&format!("      vertex {} {} {}\n", a[0], a[1], a[2]));
        out.push_str(&format!("      vertex {} {} {}\n", b[0], b[1], b[2]));
        out.push_str(&format!("      vertex {} {} {}\n", c[0], c[1], c[2]));
        out.push_str("    endloop\n  endfacet\n");
    }
    out.push_str("endsolid box\n");
    out.into_bytes()
}

fn make_unit_cube_binary_stl(offset_x: f32) -> Vec<u8> {
    let tris = [
        ([0.0, 0.0, 0.0], [10.0, 20.0, 0.0], [10.0, 0.0, 0.0]),
        ([0.0, 0.0, 0.0], [0.0, 20.0, 0.0], [10.0, 20.0, 0.0]),
        ([0.0, 0.0, 30.0], [10.0, 0.0, 30.0], [10.0, 20.0, 30.0]),
        ([0.0, 0.0, 30.0], [10.0, 20.0, 30.0], [0.0, 20.0, 30.0]),
        ([0.0, 0.0, 0.0], [10.0, 0.0, 0.0], [10.0, 0.0, 30.0]),
        ([0.0, 0.0, 0.0], [10.0, 0.0, 30.0], [0.0, 0.0, 30.0]),
        ([0.0, 20.0, 0.0], [10.0, 20.0, 30.0], [10.0, 20.0, 0.0]),
        ([0.0, 20.0, 0.0], [0.0, 20.0, 30.0], [10.0, 20.0, 30.0]),
        ([0.0, 0.0, 0.0], [0.0, 0.0, 30.0], [0.0, 20.0, 30.0]),
        ([0.0, 0.0, 0.0], [0.0, 20.0, 30.0], [0.0, 20.0, 0.0]),
        ([10.0, 0.0, 0.0], [10.0, 20.0, 30.0], [10.0, 0.0, 30.0]),
        ([10.0, 0.0, 0.0], [10.0, 20.0, 0.0], [10.0, 20.0, 30.0]),
    ];

    let mut buf = vec![0u8; 80];
    buf.extend_from_slice(&(tris.len() as u32).to_le_bytes());
    for (a, b, c) in tris {
        buf.extend_from_slice(&[0u8; 12]); // normal
        for v in [a, b, c] {
            buf.extend_from_slice(&(v[0] + offset_x).to_le_bytes());
            buf.extend_from_slice(&v[1].to_le_bytes());
            buf.extend_from_slice(&v[2].to_le_bytes());
        }
        buf.extend_from_slice(&0u16.to_le_bytes());
    }
    buf
}

#[test]
fn parses_ascii_and_binary_stl_with_matching_canonical_hash() {
    let ascii = parse_format_bytes("stl", &make_unit_cube_ascii_stl()).expect("ascii stl");
    let binary = parse_format_bytes("stl", &make_unit_cube_binary_stl(125.0)).expect("binary stl");

    assert_eq!(ascii.triangle_count, 12);
    assert_eq!(binary.triangle_count, 12);

    let dims = ascii.dimensions_mm.as_ref().unwrap();
    assert_eq!((dims.x, dims.y, dims.z), (10.0, 20.0, 30.0));
    assert_eq!(ascii.volume_mm3, Some(6000.0));

    // Translated binary STL must produce the exact same Stage-4 canonical mesh hash as ASCII STL!
    assert_eq!(ascii.canonical_mesh_hash, binary.canonical_mesh_hash);

    // Software Phong rasterizer produces valid PNG header
    let png = render_mesh_thumbnail_png(&ascii.triangles, 128).expect("render png");
    assert_eq!(&png[0..8], b"\x89PNG\r\n\x1a\n");
}

#[test]
fn parses_multiplate_3mf_metadata_and_geometry() {
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cursor);
        let opts = SimpleFileOptions::default();

        zip.start_file("3D/3dmodel.model", opts).unwrap();
        zip.write_all(
            br#"<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter">
  <metadata name="Application">OrcaSlicer 2.3</metadata>
  <resources>
    <object id="1" type="model">
      <mesh>
        <vertices>
          <vertex x="0" y="0" z="0" />
          <vertex x="40" y="0" z="0" />
          <vertex x="0" y="40" z="0" />
          <vertex x="0" y="0" z="15" />
        </vertices>
        <triangles>
          <triangle v1="0" v2="1" v3="2" />
          <triangle v1="0" v2="1" v3="3" />
          <triangle v1="1" v2="2" v3="3" />
          <triangle v1="2" v2="0" v3="3" />
        </triangles>
      </mesh>
    </object>
  </resources>
</model>"#,
        )
        .unwrap();

        zip.start_file("Metadata/plate_1.json", opts).unwrap();
        zip.write_all(
            br##"{"name":"Plate 1 - Base","prediction":3600,"weight":42.5,"filament_colors":["#FF5500","#111111"],"bbox_objects":[{},{}]}"##,
        )
        .unwrap();

        zip.start_file("Metadata/plate_2.json", opts).unwrap();
        zip.write_all(
            br##"{"name":"Plate 2 - Lid","prediction":1800,"weight":19.0,"filament_colors":["#111111"],"bbox_objects":[{}]}"##,
        )
        .unwrap();

        zip.finish().unwrap();
    }

    let parsed = parse_format_bytes("3mf", &cursor.into_inner()).expect("parse 3mf");
    assert_eq!(parsed.triangle_count, 4);
    assert_eq!(parsed.plates.len(), 2);
    assert_eq!(parsed.plates[0].name.as_deref(), Some("Plate 1 - Base"));
    assert_eq!(parsed.plates[1].index, 2);
    assert_eq!(parsed.slicer_name.as_deref(), Some("OrcaSlicer 2.3"));
    let dims = parsed.dimensions_mm.as_ref().unwrap();
    assert_eq!((dims.x, dims.y, dims.z), (40.0, 40.0, 15.0));
}

#[test]
fn inspects_zip_archive_members_in_place() {
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cursor);
        let opts = SimpleFileOptions::default();

        zip.start_file("pack/body.stl", opts).unwrap();
        zip.write_all(&make_unit_cube_ascii_stl()).unwrap();

        zip.start_file("pack/readme.md", opts).unwrap();
        zip.write_all(b"# Pack Readme").unwrap();

        zip.start_file("__MACOSX/._body.stl", opts).unwrap();
        zip.write_all(b"junk").unwrap();

        zip.finish().unwrap();
    }

    let members = inspect_zip_bytes(&cursor.into_inner()).expect("inspect zip");
    assert_eq!(members.len(), 2);
    assert_eq!(members[0].inner_path, "pack/body.stl");
    assert_eq!(members[0].format, "stl");
    assert_eq!(members[1].inner_path, "pack/readme.md");
    assert_eq!(members[1].category, "document");
}
