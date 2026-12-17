use crate::geometry::{Triangle, Vec3};

const SAMPLE_POINTS: usize = 384;
const D2_PAIRS: usize = 4096;

/// Computes a 128-dimensional, translation/rotation/scale/remesh-invariant shape descriptor
/// combining PCA-normalized D2 pairwise surface distances (96 bins), D1 radial distances
/// (20 bins), PCA eigenvalue shape ratios (8 dims), and PCA-aligned aspect/compactness (4 dims).
/// The returned vector is L2-normalized for pgvector cosine similarity (`<=>`).
pub fn compute_shape_vector_128(triangles: &[Triangle]) -> Option<[f32; 128]> {
    if triangles.is_empty() {
        return None;
    }

    // Build area-weighted CDF so point sampling is invariant to mesh tessellation density.
    let mut cdf: Vec<f64> = Vec::with_capacity(triangles.len());
    let mut total_area = 0.0_f64;
    let mut signed_vol6 = 0.0_f64;
    for t in triangles {
        let ab = t.b.sub(t.a);
        let ac = t.c.sub(t.a);
        let area = 0.5 * (ab.cross(ac).len() as f64);
        if area.is_finite() && area > 0.0 {
            total_area += area;
        }
        cdf.push(total_area);
        let cross_bc = t.b.cross(t.c);
        signed_vol6 += t.a.dot(cross_bc) as f64;
    }
    if total_area <= 1e-12 || !total_area.is_finite() {
        return None;
    }

    // Deterministic Xorshift64 PRNG with fixed seed so identical/rotated meshes sample identically
    let mut rng = 0x9E37_79B9_7F4A_7C15_u64;
    let mut next_f64 = || -> f64 {
        rng ^= rng << 13;
        rng ^= rng >> 7;
        rng ^= rng << 17;
        ((rng >> 11) as f64) / ((1u64 << 53) as f64)
    };

    let mut points: Vec<[f64; 3]> = Vec::with_capacity(SAMPLE_POINTS);
    for _ in 0..SAMPLE_POINTS {
        let target = next_f64() * total_area;
        let tri_idx = cdf
            .partition_point(|&a| a < target)
            .min(triangles.len() - 1);
        let t = triangles[tri_idx];
        let mut r1 = next_f64().sqrt();
        let r2 = next_f64();
        if !r1.is_finite() {
            r1 = 0.5;
        }
        let u = 1.0 - r1;
        let v = r1 * (1.0 - r2);
        let w = r1 * r2;
        let px = u * (t.a.x as f64) + v * (t.b.x as f64) + w * (t.c.x as f64);
        let py = u * (t.a.y as f64) + v * (t.b.y as f64) + w * (t.c.y as f64);
        let pz = u * (t.a.z as f64) + v * (t.b.z as f64) + w * (t.c.z as f64);
        points.push([px, py, pz]);
    }

    // Centroid & centered coordinates
    let n = points.len() as f64;
    let mut mean = [0.0_f64; 3];
    for p in &points {
        mean[0] += p[0];
        mean[1] += p[1];
        mean[2] += p[2];
    }
    mean[0] /= n;
    mean[1] /= n;
    mean[2] /= n;

    let mut centered: Vec<[f64; 3]> = Vec::with_capacity(points.len());
    let mut cov = [[0.0_f64; 3]; 3];
    for p in &points {
        let c = [p[0] - mean[0], p[1] - mean[1], p[2] - mean[2]];
        centered.push(c);
        for i in 0..3 {
            for j in 0..3 {
                cov[i][j] += c[i] * c[j];
            }
        }
    }
    for row in &mut cov {
        for val in row.iter_mut() {
            *val /= n;
        }
    }

    let (eigvals, eigvecs) = jacobi_eigen_3x3(cov);
    let trace = (eigvals[0] + eigvals[1] + eigvals[2]).max(1e-12);
    let r_rms = trace.sqrt();

    let mut desc = [0.0_f64; 128];

    // 1. D2 pairwise distance histogram (dims 0..96, normalized by r_rms over [0.0, 3.6])
    let mut d2_bins = [0.0_f64; 96];
    let inv_r = 1.0 / r_rms;
    let max_d2 = 3.6_f64;
    for _ in 0..D2_PAIRS {
        let i = (next_f64() * (SAMPLE_POINTS as f64)) as usize % SAMPLE_POINTS;
        let j = (next_f64() * (SAMPLE_POINTS as f64)) as usize % SAMPLE_POINTS;
        if i == j {
            continue;
        }
        let a = centered[i];
        let b = centered[j];
        let dx = a[0] - b[0];
        let dy = a[1] - b[1];
        let dz = a[2] - b[2];
        let dist = (dx * dx + dy * dy + dz * dz).sqrt() * inv_r;
        add_smoothed_bin(&mut d2_bins, dist / max_d2);
    }
    normalize_slice(&mut d2_bins);
    for (idx, val) in d2_bins.iter().enumerate() {
        desc[idx] = val * 0.65;
    }

    // 2. D1 radial distance-from-centroid histogram (dims 96..116, normalized over [0.0, 2.4])
    let mut d1_bins = [0.0_f64; 20];
    let max_d1 = 2.4_f64;
    for c in &centered {
        let r = (c[0] * c[0] + c[1] * c[1] + c[2] * c[2]).sqrt() * inv_r;
        add_smoothed_bin(&mut d1_bins, r / max_d1);
    }
    normalize_slice(&mut d1_bins);
    for (idx, val) in d1_bins.iter().enumerate() {
        desc[96 + idx] = val * 0.25;
    }

    // 3. PCA eigenvalue shape descriptors (dims 116..124)
    let l1 = eigvals[0].max(1e-12);
    let l2 = eigvals[1].max(0.0);
    let l3 = eigvals[2].max(0.0);
    let s1 = l1.sqrt();
    let s2 = l2.sqrt();
    let s3 = l3.sqrt();
    let vol = (signed_vol6 / 6.0).abs();
    let sphere_vol = (4.0 / 3.0) * std::f64::consts::PI * r_rms * r_rms * r_rms;
    let vol_ratio = (vol / sphere_vol.max(1e-12)).clamp(0.0, 2.0) / 2.0;

    let mut pca_feats = [
        (s2 / s1).clamp(0.0, 1.0),
        (s3 / s1).clamp(0.0, 1.0),
        if s2 > 1e-9 {
            (s3 / s2).clamp(0.0, 1.0)
        } else {
            0.0
        },
        ((l1 - l2) / l1).clamp(0.0, 1.0), // linearity
        ((l2 - l3) / l1).clamp(0.0, 1.0), // planarity
        (l3 / l1).clamp(0.0, 1.0),        // sphericity
        ((l1 - l3) / l1).clamp(0.0, 1.0), // anisotropy
        vol_ratio,
    ];
    normalize_slice(&mut pca_feats);
    for (idx, val) in pca_feats.iter().enumerate() {
        desc[116 + idx] = val * 0.35;
    }

    // 4. PCA-aligned bounding-box aspect ratios & surface-area compactness (dims 124..128)
    let mut pmin = [f64::INFINITY; 3];
    let mut pmax = [f64::NEG_INFINITY; 3];
    for c in &centered {
        for axis in 0..3 {
            let proj = c[0] * eigvecs[0][axis] + c[1] * eigvecs[1][axis] + c[2] * eigvecs[2][axis];
            pmin[axis] = pmin[axis].min(proj);
            pmax[axis] = pmax[axis].max(proj);
        }
    }
    let mut spans = [
        (pmax[0] - pmin[0]).abs(),
        (pmax[1] - pmin[1]).abs(),
        (pmax[2] - pmin[2]).abs(),
    ];
    spans.sort_by(|a, b| b.partial_cmp(a).unwrap_or(std::cmp::Ordering::Equal));
    let span0 = spans[0].max(1e-9);
    let area_compact =
        ((total_area / (r_rms * r_rms).max(1e-12)).atan()) / (std::f64::consts::FRAC_PI_2);
    let mut aspect_feats = [
        (spans[1] / span0).clamp(0.0, 1.0),
        (spans[2] / span0).clamp(0.0, 1.0),
        if spans[1] > 1e-9 {
            (spans[2] / spans[1]).clamp(0.0, 1.0)
        } else {
            0.0
        },
        area_compact.clamp(0.0, 1.0),
    ];
    normalize_slice(&mut aspect_feats);
    for (idx, val) in aspect_feats.iter().enumerate() {
        desc[124 + idx] = val * 0.25;
    }

    // Final L2 normalization
    let norm = desc.iter().map(|v| v * v).sum::<f64>().sqrt();
    if norm <= 1e-12 || !norm.is_finite() {
        return None;
    }
    let mut out = [0.0_f32; 128];
    for (i, val) in desc.iter().enumerate() {
        out[i] = (*val / norm) as f32;
    }
    Some(out)
}

#[cfg(test)]
pub fn cosine_similarity(a: &[f32; 128], b: &[f32; 128]) -> f32 {
    let mut dot = 0.0_f32;
    let mut na = 0.0_f32;
    let mut nb = 0.0_f32;
    for i in 0..128 {
        dot += a[i] * b[i];
        na += a[i] * a[i];
        nb += b[i] * b[i];
    }
    let denom = (na.sqrt() * nb.sqrt()).max(1e-9);
    dot / denom
}

pub fn format_pgvector(vec: &[f32; 128]) -> String {
    let mut out = String::with_capacity(128 * 10);
    out.push('[');
    for (idx, v) in vec.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        let clean = if v.is_finite() { *v } else { 0.0 };
        out.push_str(&format!("{clean:.6}"));
    }
    out.push(']');
    out
}

fn add_smoothed_bin(bins: &mut [f64], t: f64) {
    let n = bins.len();
    if n == 0 {
        return;
    }
    let scaled = t.clamp(0.0, 0.999_999) * ((n - 1) as f64);
    let idx = scaled.floor() as usize;
    let frac = scaled - (idx as f64);
    bins[idx] += 1.0 - frac;
    if idx + 1 < n {
        bins[idx + 1] += frac;
    }
}

fn normalize_slice(slice: &mut [f64]) {
    let norm = slice.iter().map(|v| v * v).sum::<f64>().sqrt();
    if norm > 1e-12 && norm.is_finite() {
        for v in slice.iter_mut() {
            *v /= norm;
        }
    }
}

/// Jacobi eigendecomposition for a 3x3 real symmetric matrix, returning sorted eigenvalues
/// (`lambda0 >= lambda1 >= lambda2`) and corresponding eigenvector columns.
fn jacobi_eigen_3x3(mut a: [[f64; 3]; 3]) -> ([f64; 3], [[f64; 3]; 3]) {
    let mut v = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];

    for _ in 0..24 {
        let mut p = 0usize;
        let mut q = 1usize;
        let mut max_off = a[0][1].abs();
        if a[0][2].abs() > max_off {
            max_off = a[0][2].abs();
            p = 0;
            q = 2;
        }
        if a[1][2].abs() > max_off {
            max_off = a[1][2].abs();
            p = 1;
            q = 2;
        }
        if max_off < 1e-12 {
            break;
        }

        let app = a[p][p];
        let aqq = a[q][q];
        let apq = a[p][q];
        let phi = 0.5 * (2.0 * apq).atan2(aqq - app);
        let c = phi.cos();
        let s = phi.sin();

        let new_app = c * c * app - 2.0 * s * c * apq + s * s * aqq;
        let new_aqq = s * s * app + 2.0 * s * c * apq + c * c * aqq;
        a[p][p] = new_app;
        a[q][q] = new_aqq;
        a[p][q] = 0.0;
        a[q][p] = 0.0;

        for r in 0..3 {
            if r != p && r != q {
                let arp = a[r][p];
                let arq = a[r][q];
                a[r][p] = c * arp - s * arq;
                a[p][r] = a[r][p];
                a[r][q] = s * arp + c * arq;
                a[q][r] = a[r][q];
            }
        }

        for row in &mut v {
            let vrp = row[p];
            let vrq = row[q];
            row[p] = c * vrp - s * vrq;
            row[q] = s * vrp + c * vrq;
        }
    }

    let mut order = [0usize, 1, 2];
    order.sort_by(|&i, &j| {
        a[j][j]
            .partial_cmp(&a[i][i])
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let vals = [
        a[order[0]][order[0]].max(0.0),
        a[order[1]][order[1]].max(0.0),
        a[order[2]][order[2]].max(0.0),
    ];
    let mut vecs = [[0.0; 3]; 3];
    for row in 0..3 {
        for col in 0..3 {
            vecs[row][col] = v[row][order[col]];
        }
    }
    let _ = Vec3::new(0.0, 0.0, 0.0);
    (vals, vecs)
}
