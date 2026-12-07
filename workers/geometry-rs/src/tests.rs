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

    let tmp_path = std::env::temp_dir().join(format!("enmesh-test-{}.tar.gz", uuid::Uuid::new_v4()));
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
        push_rar5_vint(&mut body, 0); // comp_info (method=0 stored)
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
    let rar_bytes = build_rar5_stored_fixture(&[("parts/bracket.stl", &stl), ("parts/info.md", b"# Hi")]);

    let members = inspect_rar_bytes(&rar_bytes).expect("inspect rar5");
    assert_eq!(members.len(), 2);
    assert_eq!(members[0].inner_path, "parts/bracket.stl");
    assert_eq!(members[0].format, "stl");
    assert_eq!(members[1].inner_path, "parts/info.md");

    let tmp_path = std::env::temp_dir().join(format!("enmesh-test-{}.rar", uuid::Uuid::new_v4()));
    std::fs::write(&tmp_path, &rar_bytes).unwrap();
    let extracted = read_rar_member(&tmp_path, "parts/bracket.stl").expect("read rar5 stored member");
    let _ = std::fs::remove_file(&tmp_path);
    assert_eq!(extracted, stl);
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
    assert_eq!(sanitize_archive_inner_path("__MACOSX/._cube.stl").unwrap(), None);
    assert_eq!(
        sanitize_archive_inner_path("nested\\folder/part.stl").unwrap().as_deref(),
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
        let stored = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        let deflated = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);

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

    let members = inspect_zip_range(&reader).await.expect("inspect s3 zip range");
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
