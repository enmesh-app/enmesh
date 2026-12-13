pub mod cad;
pub mod convert;
pub mod descriptor;
pub mod fbx;
pub mod fusion;
pub mod glb;
pub mod glb_writer;
pub mod obj;
pub mod ply;
pub mod render;
pub mod rhino3dm;
pub mod stl;
pub mod threemf;

use anyhow::{bail, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, Copy)]
pub struct Vec3 {
    pub x: f32,
    pub y: f32,
    pub z: f32,
}

impl Vec3 {
    pub const fn new(x: f32, y: f32, z: f32) -> Self {
        Self { x, y, z }
    }

    pub fn sub(self, other: Self) -> Self {
        Self::new(self.x - other.x, self.y - other.y, self.z - other.z)
    }

    pub fn cross(self, other: Self) -> Self {
        Self::new(
            self.y * other.z - self.z * other.y,
            self.z * other.x - self.x * other.z,
            self.x * other.y - self.y * other.x,
        )
    }

    pub fn dot(self, other: Self) -> f32 {
        self.x * other.x + self.y * other.y + self.z * other.z
    }

    pub fn len(self) -> f32 {
        self.dot(self).sqrt()
    }

    pub fn normalize(self) -> Self {
        let l = self.len();
        if l > 1e-9 {
            Self::new(self.x / l, self.y / l, self.z / l)
        } else {
            Self::new(0.0, 0.0, 1.0)
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Triangle {
    pub a: Vec3,
    pub b: Vec3,
    pub c: Vec3,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DimensionsMm {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlateMetadata {
    pub index: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub object_count: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub print_time_seconds: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub filament_grams: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub filament_colors: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilamentSlot {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slot: Option<i32>,
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    pub material_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub used_grams: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssemblyPart {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color_hex: Option<String>,
    pub triangle_count: usize,
    pub visible_by_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CadEvalSummary {
    pub engine: String,
    pub body_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_faces: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_edges: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub closed: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CadSourceMetadata {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_app: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub format_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub design_name: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub components: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ParsedGeometry {
    pub triangles: Vec<Triangle>,
    pub dimensions_mm: Option<DimensionsMm>,
    pub triangle_count: usize,
    pub vertex_count: usize,
    pub volume_mm3: Option<f64>,
    pub surface_area_mm2: Option<f64>,
    pub canonical_mesh_hash: Option<String>,
    pub shape_vector: Option<[f32; 128]>,
    pub is_binary: Option<bool>,
    pub plates: Vec<PlateMetadata>,
    pub filaments: Vec<FilamentSlot>,
    pub slicer_name: Option<String>,
    pub embedded_thumbnail_png: Option<Vec<u8>>,
    pub assembly_parts: Vec<AssemblyPart>,
    pub web_derivative_glb: Option<Vec<u8>>,
    pub cad_eval: Option<CadEvalSummary>,
    pub layers: Vec<String>,
    pub cad_metadata: Option<CadSourceMetadata>,
}

pub fn summarize_triangles(triangles: Vec<Triangle>, is_binary: Option<bool>) -> ParsedGeometry {
    if triangles.is_empty() {
        return ParsedGeometry {
            triangles,
            dimensions_mm: None,
            triangle_count: 0,
            vertex_count: 0,
            volume_mm3: None,
            surface_area_mm2: None,
            canonical_mesh_hash: None,
            shape_vector: None,
            is_binary,
            plates: Vec::new(),
            filaments: Vec::new(),
            slicer_name: None,
            embedded_thumbnail_png: None,
            assembly_parts: Vec::new(),
            web_derivative_glb: None,
            cad_eval: None,
            layers: Vec::new(),
            cad_metadata: None,
        };
    }

    let mut min = Vec3::new(f32::INFINITY, f32::INFINITY, f32::INFINITY);
    let mut max = Vec3::new(f32::NEG_INFINITY, f32::NEG_INFINITY, f32::NEG_INFINITY);
    let mut signed_vol6 = 0.0_f64;
    let mut surface_area = 0.0_f64;

    for t in &triangles {
        for v in [t.a, t.b, t.c] {
            min.x = min.x.min(v.x);
            min.y = min.y.min(v.y);
            min.z = min.z.min(v.z);
            max.x = max.x.max(v.x);
            max.y = max.y.max(v.y);
            max.z = max.z.max(v.z);
        }

        let ab = t.b.sub(t.a);
        let ac = t.c.sub(t.a);
        surface_area += 0.5 * (ab.cross(ac).len() as f64);

        let cross_bc = t.b.cross(t.c);
        signed_vol6 += t.a.dot(cross_bc) as f64;
    }

    let dx = (max.x - min.x).max(0.0) as f64;
    let dy = (max.y - min.y).max(0.0) as f64;
    let dz = (max.z - min.z).max(0.0) as f64;
    let scale = dx.max(dy).max(dz).max(1e-6);

    // Stage-4 Canonical Mesh Hash: translation/scale-normalized, quantized, sorted triangle hash.
    // Catches ASCII<->Binary STL conversions and STL<->3MF re-exports.
    let mut quantized_tris: Vec<[(i32, i32, i32); 3]> = Vec::with_capacity(triangles.len());
    let quant = |v: Vec3| -> (i32, i32, i32) {
        let qx = (((v.x - min.x) as f64 / scale) * 10_000.0).round() as i32;
        let qy = (((v.y - min.y) as f64 / scale) * 10_000.0).round() as i32;
        let qz = (((v.z - min.z) as f64 / scale) * 10_000.0).round() as i32;
        (qx, qy, qz)
    };
    for t in &triangles {
        let mut verts = [quant(t.a), quant(t.b), quant(t.c)];
        verts.sort_unstable();
        quantized_tris.push(verts);
    }
    quantized_tris.sort_unstable();

    let mut hasher = Sha256::new();
    for tri in &quantized_tris {
        for (x, y, z) in tri {
            hasher.update(x.to_le_bytes());
            hasher.update(y.to_le_bytes());
            hasher.update(z.to_le_bytes());
        }
    }
    let canonical_hash = hex::encode(hasher.finalize());

    let round2 = |v: f64| (v * 100.0).round() / 100.0;
    let shape_vector = descriptor::compute_shape_vector_128(&triangles);

    ParsedGeometry {
        triangle_count: triangles.len(),
        vertex_count: triangles.len() * 3,
        triangles,
        dimensions_mm: Some(DimensionsMm {
            x: round2(dx),
            y: round2(dy),
            z: round2(dz),
        }),
        volume_mm3: Some(round2((signed_vol6 / 6.0).abs())),
        surface_area_mm2: Some(round2(surface_area)),
        canonical_mesh_hash: Some(canonical_hash),
        shape_vector,
        is_binary,
        plates: Vec::new(),
        filaments: Vec::new(),
        slicer_name: None,
        embedded_thumbnail_png: None,
        assembly_parts: Vec::new(),
        web_derivative_glb: None,
        cad_eval: None,
        layers: Vec::new(),
        cad_metadata: None,
    }
}

pub fn parse_format_bytes(format: &str, bytes: &[u8]) -> Result<ParsedGeometry> {
    match format {
        "stl" => stl::parse_stl(bytes),
        "obj" => obj::parse_obj(bytes),
        "ply" => ply::parse_ply(bytes),
        "glb" => glb::parse_glb(bytes),
        "3mf" => threemf::parse_3mf(bytes),
        "fbx" => fbx::parse_fbx(bytes),
        "3dm" => rhino3dm::parse_3dm(bytes),
        "f3d" | "f3z" => fusion::parse_fusion(bytes),
        other => bail!("geometry parser not yet enabled for format '{other}'"),
    }
}
