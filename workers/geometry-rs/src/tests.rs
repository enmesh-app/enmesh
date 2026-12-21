use std::io::{Cursor, Write};
use std::sync::atomic::{AtomicU64, Ordering};

use anyhow::Result;
use async_trait::async_trait;
use flate2::write::GzEncoder;
use flate2::Compression;
use sevenz_rust::{SevenZArchiveEntry, SevenZWriter};
use tar::Builder as TarBuilder;
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

use crate::archive::{
    inspect_7z_bytes, inspect_rar_bytes, inspect_tar_bytes, inspect_zip_bytes, inspect_zip_range,
    read_7z_member_bytes, read_rar_member, read_tar_member, read_zip_member_range,
    resolve_zip64_extra, sanitize_archive_inner_path, validate_member_bounds,
    MAX_MEMBER_UNCOMPRESSED_BYTES,
};
use crate::geometry::parse_format_bytes;
use crate::geometry::render::{render_contact_sheet_2x2, render_mesh_thumbnail_png};
use crate::s3_range::RangeReader;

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

#[test]
fn inspects_and_reads_tar_and_tgz_archives() {
    let stl = make_unit_cube_ascii_stl();
    let mut tar_buf = Vec::new();
    {
        let mut builder = TarBuilder::new(&mut tar_buf);
        let mut header = tar::Header::new_gnu();
        header.set_size(stl.len() as u64);
        header.set_mode(0o644);
        header.set_cksum();
        builder
            .append_data(&mut header, "kit/cube.stl", Cursor::new(&stl))
            .unwrap();

        let readme = b"Kit instructions";
        let mut rheader = tar::Header::new_gnu();
        rheader.set_size(readme.len() as u64);
        rheader.set_mode(0o644);
        rheader.set_cksum();
        builder
            .append_data(&mut rheader, "kit/notes.txt", Cursor::new(&readme[..]))
            .unwrap();
        builder.finish().unwrap();
    }

    let tar_members = inspect_tar_bytes(&tar_buf, false).expect("inspect tar");
    assert_eq!(tar_members.len(), 2);
    assert_eq!(tar_members[0].inner_path, "kit/cube.stl");
    assert_eq!(tar_members[1].inner_path, "kit/notes.txt");

    let mut gz_encoder = GzEncoder::new(Vec::new(), Compression::default());
    gz_encoder.write_all(&tar_buf).unwrap();
    let tgz_bytes = gz_encoder.finish().unwrap();

    let tgz_members = inspect_tar_bytes(&tgz_bytes, true).expect("inspect tgz");
    assert_eq!(tgz_members.len(), 2);
    assert_eq!(tgz_members[0].inner_path, "kit/cube.stl");

    let tmp_path =
        std::env::temp_dir().join(format!("enmesh-test-{}.tar.gz", uuid::Uuid::new_v4()));
    std::fs::write(&tmp_path, &tgz_bytes).unwrap();
    let extracted = read_tar_member(&tmp_path, "kit/cube.stl", true).expect("read tgz member");
    let _ = std::fs::remove_file(&tmp_path);
    assert_eq!(extracted, stl);
}

#[test]
fn inspects_and_reads_7z_archive() {
    let stl = make_unit_cube_ascii_stl();
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut sz = SevenZWriter::new(&mut cursor).expect("create 7z writer");
        let mut entry = SevenZArchiveEntry::default();
        entry.name = "models/box.stl".to_string();
        entry.has_stream = true;
        entry.size = stl.len() as u64;
        sz.push_archive_entry(entry, Some(Cursor::new(stl.clone())))
            .expect("push 7z entry");
        sz.finish().expect("finish 7z");
    }
    let bytes = cursor.into_inner();
    let members = inspect_7z_bytes(&bytes).expect("inspect 7z");
    assert_eq!(members.len(), 1);
    assert_eq!(members[0].inner_path, "models/box.stl");
    assert_eq!(members[0].format, "stl");

    let extracted = read_7z_member_bytes(&bytes, "models/box.stl").expect("read 7z member");
    assert_eq!(extracted, stl);
}

fn push_rar5_vint(out: &mut Vec<u8>, mut val: u64) {
    loop {
        let mut byte = (val & 0x7f) as u8;
        val >>= 7;
        if val != 0 {
            byte |= 0x80;
        }
        out.push(byte);
        if val == 0 {
            break;
        }
    }
}

fn build_rar5_stored_fixture(files: &[(&str, &[u8])]) -> Vec<u8> {
    build_rar5_fixture(files, false)
}

fn build_rar5_fixture(files: &[(&str, &[u8])], compressed: bool) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(b"Rar!\x1a\x07\x01\x00");
    // Main archive header (type 1, flags 0, archive_flags 0)
    let mut main_body = Vec::new();
    push_rar5_vint(&mut main_body, 1);
    push_rar5_vint(&mut main_body, 0);
    push_rar5_vint(&mut main_body, 0);
    out.extend_from_slice(&0u32.to_le_bytes());
    push_rar5_vint(&mut out, main_body.len() as u64);
    out.extend_from_slice(&main_body);

    for (name, data) in files {
        let mut body = Vec::new();
        push_rar5_vint(&mut body, 2); // FILE header
        push_rar5_vint(&mut body, 0x0002); // DATA_AREA flag
        push_rar5_vint(&mut body, data.len() as u64); // data_size
        push_rar5_vint(&mut body, 0); // file_flags (regular file)
        push_rar5_vint(&mut body, data.len() as u64); // unpacked_size
        push_rar5_vint(&mut body, 0); // attributes
        push_rar5_vint(&mut body, if compressed { 1 << 7 } else { 0 }); // method
        push_rar5_vint(&mut body, 0); // host_os
        push_rar5_vint(&mut body, name.len() as u64);
        body.extend_from_slice(name.as_bytes());

        out.extend_from_slice(&0u32.to_le_bytes());
        push_rar5_vint(&mut out, body.len() as u64);
        out.extend_from_slice(&body);
        out.extend_from_slice(data);
    }

    // End of archive header (type 5)
    let mut end_body = Vec::new();
    push_rar5_vint(&mut end_body, 5);
    push_rar5_vint(&mut end_body, 0);
    push_rar5_vint(&mut end_body, 0);
    out.extend_from_slice(&0u32.to_le_bytes());
    push_rar5_vint(&mut out, end_body.len() as u64);
    out.extend_from_slice(&end_body);
    out
}

#[test]
fn inspects_and_reads_rar5_archive_in_place() {
    let stl = make_unit_cube_ascii_stl();
    let rar_bytes =
        build_rar5_stored_fixture(&[("parts/bracket.stl", &stl), ("parts/info.md", b"# Hi")]);

    let members = inspect_rar_bytes(&rar_bytes).expect("inspect rar5");
    assert_eq!(members.len(), 2);
    assert_eq!(members[0].inner_path, "parts/bracket.stl");
    assert_eq!(members[0].format, "stl");
    assert_eq!(members[1].inner_path, "parts/info.md");

    let tmp_path = std::env::temp_dir().join(format!("enmesh-test-{}.rar", uuid::Uuid::new_v4()));
    std::fs::write(&tmp_path, &rar_bytes).unwrap();
    let extracted =
        read_rar_member(&tmp_path, "parts/bracket.stl").expect("read rar5 stored member");
    let _ = std::fs::remove_file(&tmp_path);
    assert_eq!(extracted, stl);
}

#[test]
fn render_check_rejects_the_studio_gradient_without_geometry() {
    let webp = crate::geometry::render::render_mesh_thumbnail_webp(&[], 128).unwrap();
    let image = image::load_from_memory(&webp).unwrap().to_rgb8();
    assert_ne!(image.get_pixel(0, 0), image.get_pixel(0, 127));
    assert!(!crate::has_foreground(&image));
}

#[test]
fn compressed_rar_uses_an_explicit_helper_opt_in() {
    assert!(!super::archive::external_archive_enabled(None));
    assert!(!super::archive::external_archive_enabled(Some("true")));
    assert!(super::archive::external_archive_enabled(Some("1")));

    let rar = build_rar5_fixture(&[("part.stl", b"compressed")], true);
    let members = inspect_rar_bytes(&rar).expect("inspect compressed rar");
    assert_eq!(members[0].inner_path, "part.stl");
    let path = std::env::temp_dir().join(format!("enmesh-test-{}.rar", uuid::Uuid::new_v4()));
    std::fs::write(&path, rar).expect("write test archive");
    if std::env::var("ENMESH_EXTERNAL_ARCHIVES").as_deref() != Ok("1") {
        let err = read_rar_member(&path, "part.stl").unwrap_err().to_string();
        assert!(err.contains("ENMESH_EXTERNAL_ARCHIVES=1"), "{err}");
    }
    let _ = std::fs::remove_file(path);
}

#[test]
fn compressed_rar_helper_reads_a_test_only_model_member() {
    let rar = include_bytes!("../../../tests/fixtures/libarchive-rar5-compressed-model.rar");
    let entries = inspect_rar_bytes(rar).expect("inspect compressed RAR5");
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].inner_path, "test.stl");
    let path =
        std::env::temp_dir().join(format!("enmesh-rar-fixture-{}.rar", uuid::Uuid::new_v4()));
    std::fs::write(&path, rar).expect("write test archive");
    let result = read_rar_member(&path, "test.stl");
    std::fs::remove_file(path).expect("remove test archive");
    if std::env::var("ENMESH_EXTERNAL_ARCHIVES").as_deref() == Ok("1") {
        assert_eq!(result.expect("extract compressed RAR5").len(), 1200);
    } else {
        assert!(result
            .unwrap_err()
            .to_string()
            .contains("ENMESH_EXTERNAL_ARCHIVES=1"));
    }
}

#[test]
fn rejects_zip_slip_path_traversal_and_decompression_bombs() {
    for evil in [
        "../escape.stl",
        "models/../../etc/passwd",
        "/absolute/path.stl",
        "\\windows\\abs.stl",
        "C:\\drive\\model.stl",
        "bad\0null.stl",
    ] {
        assert!(
            sanitize_archive_inner_path(evil).is_err(),
            "expected path '{evil}' to be rejected"
        );
    }
    assert_eq!(
        sanitize_archive_inner_path("__MACOSX/._cube.stl").unwrap(),
        None
    );
    assert_eq!(
        sanitize_archive_inner_path("nested\\folder/part.stl")
            .unwrap()
            .as_deref(),
        Some("nested/folder/part.stl")
    );

    // Malicious RAR5 traversal entry must be rejected
    let evil_rar = build_rar5_stored_fixture(&[("../escape.stl", b"solid x\nendsolid x\n")]);
    assert!(inspect_rar_bytes(&evil_rar).is_err());

    // Decompression bomb checks
    assert!(validate_member_bounds(100, MAX_MEMBER_UNCOMPRESSED_BYTES + 1).is_err());
    assert!(validate_member_bounds(1024, 500 * 1024 * 1024).is_err());
    assert!(validate_member_bounds(10_000, 10_000 * 250).is_err());
    assert!(validate_member_bounds(10_000, 100_000).is_ok());
}

struct MockRangeReader {
    data: Vec<u8>,
    bytes_read: AtomicU64,
}

#[async_trait]
impl RangeReader for MockRangeReader {
    async fn content_length(&self) -> Result<u64> {
        Ok(self.data.len() as u64)
    }

    async fn read_range(&self, start: u64, end_inclusive: u64) -> Result<Vec<u8>> {
        let s = start as usize;
        let e = (end_inclusive as usize + 1).min(self.data.len());
        let slice = self.data[s..e].to_vec();
        self.bytes_read
            .fetch_add(slice.len() as u64, Ordering::Relaxed);
        Ok(slice)
    }
}

#[tokio::test]
async fn inspects_and_extracts_s3_zip_via_range_requests_without_full_download() {
    let stl = make_unit_cube_ascii_stl();
    let big_padding = vec![0x42u8; 512 * 1024]; // 512 KiB stored blob we never want to download
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cursor);
        let stored =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        let deflated =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);

        zip.start_file("pack/large-unused.bin", stored).unwrap();
        zip.write_all(&big_padding).unwrap();

        zip.start_file("pack/hero.stl", deflated).unwrap();
        zip.write_all(&stl).unwrap();

        zip.finish().unwrap();
    }
    let zip_bytes = cursor.into_inner();
    let total_size = zip_bytes.len() as u64;
    let reader = MockRangeReader {
        data: zip_bytes,
        bytes_read: AtomicU64::new(0),
    };

    let members = inspect_zip_range(&reader)
        .await
        .expect("inspect s3 zip range");
    assert_eq!(members.len(), 1);
    assert_eq!(members[0].inner_path, "pack/hero.stl");

    let extracted = read_zip_member_range(&reader, &members[0])
        .await
        .expect("read s3 zip member via range");
    assert_eq!(extracted, stl);

    let read_total = reader.bytes_read.load(Ordering::Relaxed);
    assert!(
        read_total < total_size / 4,
        "expected HTTP Range extraction to read far less than full archive ({read_total} vs {total_size})"
    );
}

#[test]
fn renders_2x2_contact_sheet_thumbnail() {
    let stl = parse_format_bytes("stl", &make_unit_cube_ascii_stl()).unwrap();
    let tile = render_mesh_thumbnail_png(&stl.triangles, 128).unwrap();
    let sheet = render_contact_sheet_2x2(&[tile.clone(), tile.clone(), tile], 512).unwrap();
    assert_eq!(&sheet[0..8], b"\x89PNG\r\n\x1a\n");
    let decoded = image::load_from_memory(&sheet).expect("decode contact sheet");
    assert_eq!((decoded.width(), decoded.height()), (512, 512));
}

#[test]
fn resolves_zip64_per_entry_extra_fields_and_rejects_rar5_overflow() {
    let mut extra = Vec::new();
    extra.extend_from_slice(&0x0001u16.to_le_bytes()); // ZIP64 extra ID
    extra.extend_from_slice(&24u16.to_le_bytes()); // 3 x u64
    extra.extend_from_slice(&12_345u64.to_le_bytes()); // uncompressed
    extra.extend_from_slice(&6_789u64.to_le_bytes()); // compressed
    extra.extend_from_slice(&5_000_000_000u64.to_le_bytes()); // local offset > 4 GiB

    let mut uncomp = 0xFFFF_FFFFu64;
    let mut comp = 0xFFFF_FFFFu64;
    let mut offset = 0xFFFF_FFFFu64;
    resolve_zip64_extra(&extra, &mut uncomp, &mut comp, &mut offset).expect("resolve zip64");
    assert_eq!(uncomp, 12_345);
    assert_eq!(comp, 6_789);
    assert_eq!(offset, 5_000_000_000);

    // Crafted RAR5 header with huge filename vint (u64::MAX) must fail cleanly without panic
    let mut crafted = Vec::new();
    crafted.extend_from_slice(b"Rar!\x1a\x07\x01\x00");
    let mut body = Vec::new();
    push_rar5_vint(&mut body, 2); // FILE
    push_rar5_vint(&mut body, 0); // flags
    push_rar5_vint(&mut body, 0); // file_flags
    push_rar5_vint(&mut body, 0); // unpacked
    push_rar5_vint(&mut body, 0); // attrs
    push_rar5_vint(&mut body, 0); // comp
    push_rar5_vint(&mut body, 0); // host_os
    push_rar5_vint(&mut body, u64::MAX); // malicious huge name_len
    crafted.extend_from_slice(&0u32.to_le_bytes());
    push_rar5_vint(&mut crafted, body.len() as u64);
    crafted.extend_from_slice(&body);
    assert!(inspect_rar_bytes(&crafted).is_err());
}

#[test]
fn writes_and_roundtrips_multi_part_glb_and_renders_webp_thumbnail() {
    use crate::geometry::cad::extract_glb_assembly_parts;
    use crate::geometry::glb_writer::{write_glb, GlbPart};
    use crate::geometry::render::render_mesh_thumbnail_webp;

    let stl = parse_format_bytes("stl", &make_unit_cube_ascii_stl()).unwrap();
    let glb_bytes = write_glb(&[
        GlbPart {
            name: "Housing Base",
            triangles: &stl.triangles[..6],
            color_rgba: [0.2, 0.5, 0.9, 1.0],
        },
        GlbPart {
            name: "Top Lid",
            triangles: &stl.triangles[6..],
            color_rgba: [0.9, 0.4, 0.2, 1.0],
        },
    ])
    .expect("write glb");

    let parsed = parse_format_bytes("glb", &glb_bytes).expect("parse glb");
    assert_eq!(parsed.triangle_count, 12);
    assert!(parsed.canonical_mesh_hash.is_some());
    assert_eq!(parsed.canonical_mesh_hash, stl.canonical_mesh_hash);

    let parts = extract_glb_assembly_parts(&glb_bytes);
    assert_eq!(parts.len(), 2);
    assert_eq!(parts[0].name, "Housing Base");
    assert_eq!(parts[0].color_hex.as_deref(), Some("#3380e6"));
    assert_eq!(parts[0].triangle_count, 6);
    assert_eq!(parts[1].name, "Top Lid");
    assert_eq!(parts[1].color_hex.as_deref(), Some("#e66633"));

    let webp = render_mesh_thumbnail_webp(&parsed.triangles, 256).expect("render webp");
    assert_eq!(&webp[0..4], b"RIFF");
    assert_eq!(&webp[8..12], b"WEBP");
}

#[test]
fn glb_triangle_modes_only_emit_complete_triangles() {
    let positions = [
        [0.0_f32, 0.0, 0.0],
        [1.0, 0.0, 0.0],
        [1.0, 1.0, 0.0],
        [0.0, 1.0, 0.0],
    ];
    let bin: Vec<u8> = positions
        .into_iter()
        .flatten()
        .flat_map(f32::to_le_bytes)
        .collect();
    // Four vertices leave one unused in a triangle list. Strips and fans use all four.
    for (mode, expected) in [(3, 0), (4, 1), (5, 2), (6, 2), (7, 0)] {
        let mut json = serde_json::json!({
            "asset": {"version": "2.0"},
            "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "mode": mode}]}],
            "accessors": [{"bufferView": 0, "componentType": 5126, "count": 4, "type": "VEC3"}],
            "bufferViews": [{"buffer": 0, "byteLength": bin.len()}],
            "buffers": [{"byteLength": bin.len()}]
        })
        .to_string()
        .into_bytes();
        json.resize(json.len().next_multiple_of(4), b' ');
        let mut glb = b"glTF".to_vec();
        glb.extend(2_u32.to_le_bytes());
        glb.extend(((28 + json.len() + bin.len()) as u32).to_le_bytes());
        glb.extend((json.len() as u32).to_le_bytes());
        glb.extend(b"JSON");
        glb.extend(json);
        glb.extend((bin.len() as u32).to_le_bytes());
        glb.extend(b"BIN\0");
        glb.extend(&bin);
        let parsed = parse_format_bytes("glb", &glb).unwrap();
        assert_eq!(parsed.triangles.len(), expected, "mode {mode}");
    }
}

#[test]
fn parses_ascii_fbx_into_assembly_parts_and_glb_derivative() {
    let fbx_ascii = r#"
; FBX 7.4.0 project file
Objects:  {
    Geometry: 1001, "Geometry::Bracket_Body", "Mesh" {
        Vertices: *12 {
            a: 0,0,0, 10,0,0, 10,10,0, 0,10,0
        }
        PolygonVertexIndex: *4 {
            a: 0,1,2,-4
        }
    }
    Geometry: 1002, "Geometry::Mounting_Pin", "Mesh" {
        Vertices: *9 {
            a: 0,0,5, 10,0,5, 5,10,5
        }
        PolygonVertexIndex: *3 {
            a: 0,1,-3
        }
    }
}
"#;

    let parsed = parse_format_bytes("fbx", fbx_ascii.as_bytes()).expect("parse ascii fbx");
    assert_eq!(parsed.triangle_count, 3);
    assert_eq!(parsed.assembly_parts.len(), 2);
    assert_eq!(parsed.assembly_parts[0].name, "Bracket_Body");
    assert_eq!(parsed.assembly_parts[1].name, "Mounting_Pin");
    assert!(parsed.canonical_mesh_hash.is_some());
    let glb = parsed.web_derivative_glb.expect("fbx glb derivative");
    let glb_parsed = parse_format_bytes("glb", &glb).expect("parse fbx glb");
    assert_eq!(glb_parsed.triangle_count, 3);

    // Concave U-shaped polygon with exact area 7.0 (fan triangulation would yield 11.0)
    let concave_fbx = r#"
Objects:  {
    Geometry: 2001, "Geometry::Concave_Notch", "Mesh" {
        Vertices: *24 {
            a: 0,0,0, 3,0,0, 3,3,0, 2,3,0, 2,1,0, 1,1,0, 1,3,0, 0,3,0
        }
        PolygonVertexIndex: *8 {
            a: 0,1,2,3,4,5,6,-8
        }
    }
}
"#;
    let concave = parse_format_bytes("fbx", concave_fbx.as_bytes()).expect("parse concave fbx");
    assert_eq!(concave.surface_area_mm2, Some(7.0));
}

#[cfg(unix)]
#[tokio::test]
async fn parses_step_and_iges_via_solidcraft_and_handles_malformed_cad() {
    use std::os::unix::fs::PermissionsExt;

    use crate::geometry::cad::parse_cad_with_solidcraft;
    use crate::geometry::glb_writer::{write_glb, GlbPart};

    let stl = parse_format_bytes("stl", &make_unit_cube_ascii_stl()).unwrap();
    let sample_glb = write_glb(&[
        GlbPart {
            name: "Part 1",
            triangles: &stl.triangles[..6],
            color_rgba: [0.3, 0.6, 0.85, 1.0],
        },
        GlbPart {
            name: "Part 2",
            triangles: &stl.triangles[6..],
            color_rgba: [0.85, 0.5, 0.3, 1.0],
        },
    ])
    .unwrap();

    let dir = std::env::temp_dir().join(format!("enmesh-sc-mock-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let glb_fixture = dir.join("fixture.glb");
    std::fs::write(&glb_fixture, &sample_glb).unwrap();

    let mock_bin = dir.join("mock-solidcraft-cli.sh");
    let script = format!(
        r#"#!/bin/sh
set -e
IN_FILE=""
OUT_GLB=""
OUT_JSON=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --in) IN_FILE="$2"; shift 2 ;;
    --out) OUT_GLB="$2"; shift 2 ;;
    --json-out) OUT_JSON="$2"; shift 2 ;;
    *) shift ;;
  esac
done
if grep -q "MALFORMED" "$IN_FILE"; then
  echo "invalid STEP entity header" >&2
  exit 1
fi
cp "{}" "$OUT_GLB"
cat <<'JSON' > "$OUT_JSON"
{{
  "body_count": 2,
  "bodies": [
    {{ "name": "Drive Flange", "closed": true, "bbox": {{ "min": [0.0, 0.0, 0.0], "max": [20.0, 10.0, 5.0] }} }},
    {{ "name": "Retainer Ring", "closed": true, "bbox": {{ "min": [0.0, 0.0, 5.0], "max": [20.0, 10.0, 12.0] }} }}
  ],
  "total": {{ "volume_mm3": 1450.25, "area_mm2": 980.5, "faces": 14, "edges": 32 }}
}}
JSON
"#,
        glb_fixture.display()
    );
    std::fs::write(&mock_bin, script).unwrap();
    let mut perms = std::fs::metadata(&mock_bin).unwrap().permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&mock_bin, perms).unwrap();

    let parsed = parse_cad_with_solidcraft(
        mock_bin.to_str().unwrap(),
        "step",
        b"ISO-10303-21;\nHEADER;\nEND-ISO-10303-21;\n",
    )
    .await
    .expect("parse valid STEP via mock solidcraft");

    let dims = parsed.dimensions_mm.expect("cad dims");
    assert_eq!((dims.x, dims.y, dims.z), (20.0, 10.0, 12.0));
    assert_eq!(parsed.volume_mm3, Some(1450.25));
    assert_eq!(parsed.assembly_parts.len(), 2);
    assert_eq!(parsed.assembly_parts[0].name, "Drive Flange");
    assert_eq!(parsed.assembly_parts[1].name, "Retainer Ring");
    let eval = parsed.cad_eval.expect("cad eval");
    assert_eq!(eval.engine, "solidcraft");
    assert_eq!(eval.body_count, 2);
    assert_eq!(eval.total_faces, Some(14));
    assert_eq!(eval.closed, Some(true));
    assert!(parsed.web_derivative_glb.is_some());

    let err = parse_cad_with_solidcraft(mock_bin.to_str().unwrap(), "iges", b"MALFORMED")
        .await
        .expect_err("malformed IGES must fail cleanly");
    assert!(err.to_string().contains("invalid STEP entity header"));

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn extracts_rhino_3dm_preview_layers_bbox_and_render_mesh() {
    let stl = parse_format_bytes("stl", &make_unit_cube_ascii_stl()).unwrap();
    let sample_png = render_mesh_thumbnail_png(&stl.triangles, 64).unwrap();

    let push_chunk = |buf: &mut Vec<u8>, tcode: u32, payload: &[u8]| {
        let has_crc = (tcode & 0x0000_8000) != 0;
        let len = payload.len() + if has_crc { 4 } else { 0 };
        buf.extend_from_slice(&tcode.to_le_bytes());
        buf.extend_from_slice(&(len as i64).to_le_bytes());
        buf.extend_from_slice(payload);
        if has_crc {
            buf.extend_from_slice(&0u32.to_le_bytes());
        }
    };
    let on_string = |s: &str| -> Vec<u8> {
        let mut v = Vec::new();
        v.extend_from_slice(&(s.len() as i32).to_le_bytes());
        v.extend_from_slice(s.as_bytes());
        v
    };

    // Spec-compliant 32-byte OpenNURBS start header: 24-byte banner + 8-byte version at 24..32
    let mut raw = Vec::new();
    raw.extend_from_slice(b"3D Geometry File Format ");
    raw.extend_from_slice(b"       7");
    assert_eq!(raw.len(), 32);

    // Skip the broken preview, then keep the first usable image across both chunk types.
    let mut previews = raw.clone();
    let mut compressed = flate2::write::ZlibEncoder::new(Vec::new(), Compression::default());
    compressed.write_all(&sample_png).unwrap();
    let other_png = render_mesh_thumbnail_png(&stl.triangles, 32).unwrap();
    push_chunk(&mut previews, 0x2000_8023, b"bad");
    push_chunk(&mut previews, 0x2000_8025, &compressed.finish().unwrap());
    push_chunk(&mut previews, 0x2000_8023, &other_png);
    push_chunk(&mut previews, 0x2000_8025, &other_png);
    let parsed = parse_format_bytes("3dm", &previews).unwrap();
    assert_eq!(parsed.embedded_thumbnail_png.as_ref(), Some(&sample_png));

    // TCODE_PROPERTIES_TABLE (0x10000014) with nested preview (0x20008023) and app (0x20008024)
    let mut props_table = Vec::new();
    push_chunk(&mut props_table, 0x2000_8023, &sample_png);
    let mut app_payload = vec![1u8, 0u8];
    app_payload.extend_from_slice(&on_string("Rhinoceros 7.36"));
    push_chunk(&mut props_table, 0x2000_8024, &app_payload);
    props_table.extend_from_slice(&0xFFFF_FFFFu32.to_le_bytes());
    push_chunk(&mut raw, 0x1000_0014, &props_table);

    // TCODE_LAYER_TABLE (0x10000011) with nested TCODE_LAYER_RECORD (0x20008050)
    let mut layer_table = Vec::new();
    for (idx, name) in [(0i32, "Chassis"), (1i32, "Fasteners")] {
        let mut layer_data = vec![1u8, 0u8];
        layer_data.extend_from_slice(&idx.to_le_bytes());
        layer_data.extend_from_slice(&on_string(name));
        let mut class_chunk = Vec::new();
        push_chunk(&mut class_chunk, 0x0002_FFFC, &layer_data);
        let mut rec = Vec::new();
        push_chunk(&mut rec, 0x0002_7FFA, &class_chunk);
        push_chunk(&mut layer_table, 0x2000_8050, &rec);
    }
    layer_table.extend_from_slice(&0xFFFF_FFFFu32.to_le_bytes());
    push_chunk(&mut raw, 0x1000_0011, &layer_table);

    // TCODE_OBJECT_TABLE (0x10000013) with nested TCODE_OBJECT_RECORD (0x20008070) -> ON_Mesh
    let mut mesh_data = vec![1u8, 0u8];
    mesh_data.extend_from_slice(&4u32.to_le_bytes());
    for (x, y, z) in [
        (0.0f32, 0.0f32, 0.0f32),
        (40.0, 0.0, 0.0),
        (40.0, 20.0, 0.0),
        (0.0, 20.0, 0.0),
    ] {
        mesh_data.extend_from_slice(&x.to_le_bytes());
        mesh_data.extend_from_slice(&y.to_le_bytes());
        mesh_data.extend_from_slice(&z.to_le_bytes());
    }
    mesh_data.extend_from_slice(&1u32.to_le_bytes());
    for idx in [0u32, 1, 2, 3] {
        mesh_data.extend_from_slice(&idx.to_le_bytes());
    }
    let mut obj_rec = Vec::new();
    push_chunk(&mut obj_rec, 0x0010_0015, &mesh_data);
    let mut obj_table = Vec::new();
    push_chunk(&mut obj_table, 0x2000_8070, &obj_rec);
    obj_table.extend_from_slice(&0xFFFF_FFFFu32.to_le_bytes());
    push_chunk(&mut raw, 0x1000_0013, &obj_table);
    raw.extend_from_slice(&0x0000_7FFFu32.to_le_bytes());

    let parsed = parse_format_bytes("3dm", &raw).expect("parse OpenNURBS 3dm");
    assert_eq!(parsed.triangle_count, 2);
    assert_eq!(parsed.layers, vec!["Chassis", "Fasteners"]);
    assert!(parsed.embedded_thumbnail_png.as_deref() == Some(sample_png.as_slice()));
    assert!(parsed.web_derivative_glb.is_some());
    let meta = parsed.cad_metadata.expect("3dm cad metadata");
    assert_eq!(meta.source_app.as_deref(), Some("Rhinoceros 7.36"));
    assert_eq!(meta.format_version.as_deref(), Some("3DM v7"));
}

#[test]
fn extracts_fusion_f3d_and_f3z_preview_and_component_manifest() {
    let stl = parse_format_bytes("stl", &make_unit_cube_ascii_stl()).unwrap();
    let sample_png = render_mesh_thumbnail_png(&stl.triangles, 64).unwrap();

    // Build synthetic .f3d ZIP archive
    let mut f3d_cursor = Cursor::new(Vec::new());
    {
        let mut zw = zip::ZipWriter::new(&mut f3d_cursor);
        let opts = zip::write::SimpleFileOptions::default();
        zw.start_file("Previews/Thumbnail.png", opts).unwrap();
        zw.write_all(&sample_png).unwrap();
        zw.start_file("Manifest.dat", opts).unwrap();
        zw.write_all(
            br#"{
                "designName": "Planetary Gearbox",
                "applicationVersion": "2.0.19440",
                "components": ["Sun Gear", "Carrier Plate", "Ring Housing"]
            }"#,
        )
        .unwrap();
        zw.finish().unwrap();
    }
    let f3d_bytes = f3d_cursor.into_inner();

    let parsed_f3d = parse_format_bytes("f3d", &f3d_bytes).expect("parse synthetic f3d");
    assert!(parsed_f3d.embedded_thumbnail_png.as_deref() == Some(sample_png.as_slice()));
    let meta = parsed_f3d.cad_metadata.expect("f3d metadata");
    assert_eq!(meta.design_name.as_deref(), Some("Planetary Gearbox"));
    assert_eq!(meta.format_version.as_deref(), Some("2.0.19440"));
    assert_eq!(
        meta.components,
        vec!["Sun Gear", "Carrier Plate", "Ring Housing"]
    );
    assert_eq!(parsed_f3d.assembly_parts.len(), 3);

    // Build synthetic .f3z distributed archive wrapping the .f3d
    let mut f3z_cursor = Cursor::new(Vec::new());
    {
        let mut zw = zip::ZipWriter::new(&mut f3z_cursor);
        let opts = zip::write::SimpleFileOptions::default();
        zw.start_file("RootAssembly.f3d", opts).unwrap();
        zw.write_all(&f3d_bytes).unwrap();
        zw.start_file("SubComponents/Bracket.f3d", opts).unwrap();
        zw.write_all(&f3d_bytes).unwrap();
        zw.finish().unwrap();
    }
    let parsed_f3z = parse_format_bytes("f3z", &f3z_cursor.into_inner()).expect("parse f3z");
    assert!(parsed_f3z.embedded_thumbnail_png.as_deref() == Some(sample_png.as_slice()));
    let f3z_meta = parsed_f3z.cad_metadata.expect("f3z metadata");
    assert!(f3z_meta.components.contains(&"RootAssembly".to_string()));
    assert!(f3z_meta.components.contains(&"Bracket".to_string()));
    assert_eq!(f3z_meta.design_name.as_deref(), Some("Planetary Gearbox"));
}

#[test]
fn computes_order_independent_stage3_manifest_hash_and_stage5_pca_d2_similarity() {
    use crate::archive::{compute_archive_manifest_hash, ArchiveMemberInfo};
    use crate::geometry::descriptor::{compute_shape_vector_128, cosine_similarity};
    use crate::geometry::{Triangle, Vec3};

    // Stage 3: sorted archive manifest hash is identical regardless of member order
    let m1 = ArchiveMemberInfo {
        inner_path: "Models/Body.stl".into(),
        filename: "Body.stl".into(),
        format: "stl".into(),
        category: "mesh".into(),
        compressed_size: 500,
        uncompressed_size: 2048,
        byte_offset: 0,
    };
    let m2 = ArchiveMemberInfo {
        inner_path: "Models/Lid.stl".into(),
        filename: "Lid.stl".into(),
        format: "stl".into(),
        category: "mesh".into(),
        compressed_size: 300,
        uncompressed_size: 1024,
        byte_offset: 600,
    };
    assert_eq!(
        compute_archive_manifest_hash(&[m1.clone(), m2.clone()]),
        compute_archive_manifest_hash(&[m2, m1]),
    );

    // Stage 5: build a 40x20x10 mm box mesh
    let make_box = |lx: f32, ly: f32, lz: f32| -> Vec<Triangle> {
        let v = [
            Vec3::new(0.0, 0.0, 0.0),
            Vec3::new(lx, 0.0, 0.0),
            Vec3::new(lx, ly, 0.0),
            Vec3::new(0.0, ly, 0.0),
            Vec3::new(0.0, 0.0, lz),
            Vec3::new(lx, 0.0, lz),
            Vec3::new(lx, ly, lz),
            Vec3::new(0.0, ly, lz),
        ];
        let idx = [
            (0, 2, 1),
            (0, 3, 2),
            (4, 5, 6),
            (4, 6, 7),
            (0, 1, 5),
            (0, 5, 4),
            (2, 3, 7),
            (2, 7, 6),
            (0, 4, 7),
            (0, 7, 3),
            (1, 2, 6),
            (1, 6, 5),
        ];
        idx.iter()
            .map(|&(a, b, c)| Triangle {
                a: v[a],
                b: v[b],
                c: v[c],
            })
            .collect()
    };

    let base_box = make_box(40.0, 20.0, 10.0);

    // Create a rotated, translated, scaled, AND 4x-subdivided (remeshed) variant of the same box
    let angle = 0.73_f32;
    let (sa, ca) = angle.sin_cos();
    let xform = |p: Vec3| -> Vec3 {
        let sx = p.x * 2.5;
        let sy = p.y * 2.5;
        let sz = p.z * 2.5;
        Vec3::new(
            sx * ca - sy * sa + 125.0,
            sx * sa + sy * ca - 40.0,
            sz + 15.0,
        )
    };
    let mut remeshed_rotated = Vec::new();
    for t in &base_box {
        let a = xform(t.a);
        let b = xform(t.b);
        let c = xform(t.c);
        let mid =
            |u: Vec3, v: Vec3| Vec3::new((u.x + v.x) * 0.5, (u.y + v.y) * 0.5, (u.z + v.z) * 0.5);
        let ab = mid(a, b);
        let bc = mid(b, c);
        let ca_m = mid(c, a);
        remeshed_rotated.push(Triangle { a, b: ab, c: ca_m });
        remeshed_rotated.push(Triangle { a: ab, b, c: bc });
        remeshed_rotated.push(Triangle { a: ca_m, b: bc, c });
        remeshed_rotated.push(Triangle {
            a: ab,
            b: bc,
            c: ca_m,
        });
    }

    // Create an unrelated thin needle/rod shape (200x2x2 mm)
    let thin_rod = make_box(200.0, 2.0, 2.0);

    let v_base = compute_shape_vector_128(&base_box).expect("base descriptor");
    let v_rot_remesh = compute_shape_vector_128(&remeshed_rotated).expect("remeshed descriptor");
    let v_rod = compute_shape_vector_128(&thin_rod).expect("rod descriptor");

    let sim_same = cosine_similarity(&v_base, &v_rot_remesh);
    let sim_diff = cosine_similarity(&v_base, &v_rod);
    assert!(
        sim_same >= 0.96,
        "rotated+remeshed variant should match with high cosine similarity (got {sim_same})"
    );
    assert!(
        sim_diff < 0.85,
        "unrelated thin rod shape should stay distinct (got {sim_diff})"
    );
}

#[test]
fn orca_extrusions_and_embedded_png() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let mesh = parse_format_bytes("stl", &make_unit_cube_ascii_stl()).unwrap();
    let png = STANDARD.encode(render_mesh_thumbnail_png(&mesh.triangles, 32).unwrap());
    let text = format!(
        "; generated by OrcaSlicer 2.3 on 2026-01-01
; thumbnail begin 32x32 {}
; {png}
; thumbnail end
; print_settings_id = 0.20mm Standard
; layer_height = 0.2
; total filament used [g] = 3.5, 2.5
; model printing time: 1h 2m; total estimated time: 1h 3m 4s
M104 S215
M140 S60
G90
M83
G1 X100 Y-2 E2
; CHANGE_LAYER
G0 X10 Y10 Z0.2
G1X20Y10E1
G1 E-1
G1 Z0.6
G1 Z0.2
G1 Y20 E1
; CHANGE_LAYER
G1 Z0.4
G92 E0
G91
G1 X-10 E1",
        png.len()
    );
    let slice = crate::gcode::parse("gcode", text.as_bytes()).unwrap();
    let plate = &slice.plates[0];
    assert!(slice.png.unwrap().starts_with(b"\x89PNG"));
    assert_eq!(plate.info["slicerName"], "OrcaSlicer 2.3");
    assert_eq!(plate.info["profile"], "0.20mm Standard");
    assert_eq!(plate.info["printTimeSeconds"], 3784);
    assert_eq!(plate.info["nozzleC"], 215.0);
    assert_eq!(plate.info["bedC"], 60.0);
    assert_eq!(plate.info["filamentGrams"], 6.0);
    assert_eq!(plate.layers.len(), 2);
    assert_eq!(plate.layers[0].lines.len(), 2);
    assert_eq!(plate.layers[1].lines, [[20., 20., 10., 20.]]);
}

#[test]
fn bambu_multi_plate_3mf_and_unsafe_member() {
    let archive = |name: &str| {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        for path in [name, "Metadata/plate_2.gcode"] {
            zip.start_file(path, SimpleFileOptions::default()).unwrap();
            zip.write_all(b"; generated by BambuStudio 1.9\n; filament used [mm]: 101.5\n; filament_type = PLA\n; CHANGE_LAYER\nG1 Z.2\nG1 X20 E1\nG3 X30 Y10 E2 I5\n").unwrap();
        }
        zip.finish().unwrap().into_inner()
    };
    let slice = crate::gcode::parse("3mf", &archive("Metadata/plate_1.gcode")).unwrap();
    assert_eq!(slice.plates.len(), 2);
    assert_eq!(slice.plates[1].info["material"], "PLA");
    assert_eq!(slice.plates[1].info["filamentMm"], 101.5);
    assert_eq!(slice.plates[1].layers[0].lines[0], [0., 0., 20., 0.]);
    assert!(slice.simplified);
    assert!(crate::gcode::parse("3mf", &archive("../escape.gcode")).is_err());
}

#[test]
fn prusa_bgcode_checks_blocks_and_decodes_meatpack() {
    let mut bytes = b"GCDE\x01\0\0\0\x01\0".to_vec();
    let mut block = |kind: u16, encoding: u16, payload: &[u8]| {
        let start = bytes.len();
        let mut encoder = flate2::write::ZlibEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(payload).unwrap();
        let packed = encoder.finish().unwrap();
        bytes.extend(kind.to_le_bytes());
        bytes.extend(1u16.to_le_bytes());
        bytes.extend((payload.len() as u32).to_le_bytes());
        bytes.extend((packed.len() as u32).to_le_bytes());
        bytes.extend(encoding.to_le_bytes());
        bytes.extend(packed);
        bytes.extend(crc32fast::hash(&bytes[start..]).to_le_bytes());
    };
    block(0, 0, b"Producer=PrusaSlicer 2.8.1\n");
    block(
        4,
        0,
        b"layer_height=0.25\nestimated printing time (normal mode)=2m 8s\n",
    );
    // MeatPack enable, omit spaces, G1X2E1 followed by a newline.
    block(
        1,
        2,
        &[255, 255, 251, 255, 255, 247, 0x1d, 0x2e, 0x1b, 0xcc],
    );
    let slice = crate::gcode::parse("bgcode", &bytes).unwrap();
    assert_eq!(slice.plates[0].info["slicerName"], "PrusaSlicer 2.8.1");
    assert_eq!(slice.plates[0].info["layerHeightMm"], 0.25);
    assert_eq!(slice.plates[0].info["printTimeSeconds"], 128);
    assert_eq!(slice.plates[0].layers[0].lines, [[0., 0., 2., 0.]]);
    *bytes.last_mut().unwrap() ^= 1;
    assert!(crate::gcode::parse("bgcode", &bytes).is_err());
    assert!(crate::gcode::parse("bgcode", &bytes[..14]).is_err());
    assert!(
        crate::gcode::parse("bgcode", b"GCDE\x01\0\0\0\0\0\x01\0\0\0\xff\xff\xff\xff").is_err()
    );
    assert!(crate::gcode::parse("gcode", b"G1 XNaN E2").is_err());
    assert!(crate::gcode::parse("gcode", b"G1 X99999999 E2").is_err());
}

#[test]
fn gear_preview_reference() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/assets");
    let mesh =
        parse_format_bytes("stl", &std::fs::read(root.join("enmesh-gear.stl")).unwrap()).unwrap();
    let png = render_mesh_thumbnail_png(&mesh.triangles, 384).unwrap();
    let image = image::load_from_memory(&png).unwrap().to_rgb8();
    let teal = image
        .pixels()
        .filter(|p| p[1] > 75 && p[1] > p[0].saturating_add(35) && p[1] > p[2])
        .count();
    if let Ok(dir) = std::env::var("ENMESH_VISUAL_FIXTURES") {
        let dir = std::path::PathBuf::from(dir);
        std::fs::write(dir.join("gear.png"), png).unwrap();
        let gcode = std::fs::read(dir.join("plate_1.gcode")).unwrap();
        let preview = crate::gcode::parse("gcode", &gcode).unwrap();
        assert!(preview.plates[0].layers.len() > 1);
        std::fs::write(
            dir.join("layers.json"),
            serde_json::to_vec(&preview).unwrap(),
        )
        .unwrap();
    }
    assert!((18000..70000).contains(&teal), "{teal} lit teal pixels");
}
