use std::io::Cursor;

use anyhow::Result;
use image::imageops::{self, FilterType};
use image::{ImageFormat, Rgb, RgbImage};

use super::{Triangle, Vec3};

/// Fast pure-Rust headless isometric software Phong-shaded thumbnail rasterizer.
/// Renders crisp studio-lit 512x512 PNG previews without requiring X11, EGL, or a GPU.
pub fn render_mesh_thumbnail_png(triangles: &[Triangle], size: u32) -> Result<Vec<u8>> {
    let w = size as usize;
    let h = size as usize;
    let mut img = RgbImage::new(size, size);

    // Subtle dark studio gradient backdrop
    for y in 0..size {
        let t = y as f32 / size as f32;
        let r = (24.0 - t * 10.0) as u8;
        let g = (26.0 - t * 10.0) as u8;
        let b = (34.0 - t * 12.0) as u8;
        for x in 0..size {
            img.put_pixel(x, y, Rgb([r, g, b]));
        }
    }

    if triangles.is_empty() {
        let mut out = Vec::new();
        img.write_to(&mut Cursor::new(&mut out), ImageFormat::Png)?;
        return Ok(out);
    }

    // Compute centroid & bounding radius
    let mut min = Vec3::new(f32::INFINITY, f32::INFINITY, f32::INFINITY);
    let mut max = Vec3::new(f32::NEG_INFINITY, f32::NEG_INFINITY, f32::NEG_INFINITY);
    for t in triangles {
        for v in [t.a, t.b, t.c] {
            min.x = min.x.min(v.x);
            min.y = min.y.min(v.y);
            min.z = min.z.min(v.z);
            max.x = max.x.max(v.x);
            max.y = max.y.max(v.y);
            max.z = max.z.max(v.z);
        }
    }
    let center = Vec3::new(
        (min.x + max.x) * 0.5,
        (min.y + max.y) * 0.5,
        (min.z + max.z) * 0.5,
    );

    // Match the reference camera in print coordinates (Z up), including its roll.
    let forward = Vec3::new(8.0, -12.0, 11.0).normalize();
    let horizontal = Vec3::new(12.0, 8.0, 0.0).normalize();
    let vertical = forward.cross(horizontal);
    let (sin, cos) = (-0.44_f32).sin_cos();
    let right = Vec3::new(
        horizontal.x * cos + vertical.x * sin,
        horizontal.y * cos + vertical.y * sin,
        vertical.z * sin,
    );
    let up = forward.cross(right);

    let project = |v: Vec3| -> (f32, f32, f32) {
        let p = v.sub(center);
        (p.dot(right), p.dot(up), p.dot(forward))
    };

    let mut pmin_x = f32::INFINITY;
    let mut pmax_x = f32::NEG_INFINITY;
    let mut pmin_y = f32::INFINITY;
    let mut pmax_y = f32::NEG_INFINITY;
    for t in triangles {
        for v in [t.a, t.b, t.c] {
            let (px, py, _) = project(v);
            pmin_x = pmin_x.min(px);
            pmax_x = pmax_x.max(px);
            pmin_y = pmin_y.min(py);
            pmax_y = pmax_y.max(py);
        }
    }

    let span = (pmax_x - pmin_x).max(pmax_y - pmin_y).max(1e-5);
    let scale = (size as f32 * 0.82) / span;
    let mid_x = (pmin_x + pmax_x) * 0.5;
    let mid_y = (pmin_y + pmax_y) * 0.5;

    let to_screen = |v: Vec3| -> (f32, f32, f32) {
        let (px, py, pz) = project(v);
        let sx = (px - mid_x) * scale + (size as f32 * 0.5);
        let sy = (size as f32 * 0.5) - (py - mid_y) * scale;
        (sx, sy, pz)
    };

    let mut zbuf = vec![f32::NEG_INFINITY; w * h];
    let key_light = Vec3::new(-4.0, -5.0, 9.0).normalize();
    let rim_light = Vec3::new(3.0, 5.0, 4.0).normalize();
    let highlight = Vec3::new(
        rim_light.x + forward.x,
        rim_light.y + forward.y,
        rim_light.z + forward.z,
    )
    .normalize();

    for t in triangles {
        let normal = t.b.sub(t.a).cross(t.c.sub(t.a)).normalize();
        // Orient two-sided triangles toward the camera, including reversed imports.
        let side = normal.dot(forward).signum();
        let key = (side * normal.dot(key_light)).max(0.0);
        let rim = (side * normal.dot(rim_light)).max(0.0);
        let gloss = (side * normal.dot(highlight)).max(0.0).powi(32);
        let intensity = 0.25 + 0.58 * key + 0.37 * rim;
        let color = Rgb([
            (38.0 * intensity + 114.0 * gloss) as u8,
            (202.0 * intensity + 72.0 * gloss) as u8,
            (182.0 * intensity + 76.0 * gloss) as u8,
        ]);

        let (x0, y0, z0) = to_screen(t.a);
        let (x1, y1, z1) = to_screen(t.b);
        let (x2, y2, z2) = to_screen(t.c);

        let min_x = x0.min(x1).min(x2).floor().max(0.0) as usize;
        let max_x = x0.max(x1).max(x2).ceil().min((w - 1) as f32) as usize;
        let min_y = y0.min(y1).min(y2).floor().max(0.0) as usize;
        let max_y = y0.max(y1).max(y2).ceil().min((h - 1) as f32) as usize;

        let denom = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
        if denom.abs() < 1e-6 {
            continue;
        }
        let inv_denom = 1.0 / denom;

        for py in min_y..=max_y {
            let fy = py as f32 + 0.5;
            for px in min_x..=max_x {
                let fx = px as f32 + 0.5;
                let w0 = ((y1 - y2) * (fx - x2) + (x2 - x1) * (fy - y2)) * inv_denom;
                let w1 = ((y2 - y0) * (fx - x2) + (x0 - x2) * (fy - y2)) * inv_denom;
                let w2 = 1.0 - w0 - w1;
                if w0 >= 0.0 && w1 >= 0.0 && w2 >= 0.0 {
                    let z = w0 * z0 + w1 * z1 + w2 * z2;
                    let idx = py * w + px;
                    if z > zbuf[idx] {
                        zbuf[idx] = z;
                        img.put_pixel(px as u32, py as u32, color);
                    }
                }
            }
        }
    }

    let mut out = Vec::new();
    img.write_to(&mut Cursor::new(&mut out), ImageFormat::Png)?;
    Ok(out)
}

/// Renders a software Phong-shaded WebP thumbnail for CAD and FBX derivatives.
pub fn render_mesh_thumbnail_webp(triangles: &[Triangle], size: u32) -> Result<Vec<u8>> {
    let png_bytes = render_mesh_thumbnail_png(triangles, size)?;
    let decoded = image::load_from_memory(&png_bytes)?;
    let mut out = Vec::new();
    decoded.write_to(&mut Cursor::new(&mut out), ImageFormat::WebP)?;
    Ok(out)
}

/// Composites 1 to 4 member thumbnails (PNG/WebP bytes) into a 2x2 contact-sheet PNG
/// for archive pack cards without ever touching the source archive directory.
pub fn render_contact_sheet_2x2(tiles: &[Vec<u8>], size: u32) -> Result<Vec<u8>> {
    let size = size.max(64);
    let mut canvas = RgbImage::from_pixel(size, size, Rgb([19, 22, 28]));

    let decoded: Vec<RgbImage> = tiles
        .iter()
        .take(4)
        .filter_map(|raw| image::load_from_memory(raw).ok().map(|img| img.to_rgb8()))
        .collect();

    if decoded.is_empty() {
        let mut out = Vec::new();
        canvas.write_to(&mut Cursor::new(&mut out), ImageFormat::Png)?;
        return Ok(out);
    }

    let gap = 2u32;
    let cell = (size.saturating_sub(gap)) / 2;
    let offsets = [
        (0u32, 0u32),
        (cell + gap, 0u32),
        (0u32, cell + gap),
        (cell + gap, cell + gap),
    ];

    for (idx, tile) in decoded.iter().enumerate() {
        let (ox, oy) = offsets[idx];
        let resized = imageops::resize(tile, cell, cell, FilterType::Triangle);
        imageops::overlay(&mut canvas, &resized, ox as i64, oy as i64);
    }

    let mut out = Vec::new();
    canvas.write_to(&mut Cursor::new(&mut out), ImageFormat::Png)?;
    Ok(out)
}
