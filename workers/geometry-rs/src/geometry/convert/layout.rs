//! Describe build instances in file order. Plate metadata indexes copies per object.
use super::*;
use sha2::{Digest, Sha256};
use std::collections::HashMap;

pub(super) fn select(p: &mut Project, id: u32) -> Result<()> {
    ensure!(p.plates.len() > 1, "No separate plates");
    ensure!(
        p.plates.iter().map(|x| x.instances.len()).sum::<usize>() == p.instances.len(),
        "Unknown plate membership"
    );
    p.plates.retain(|plate| plate.id == id);
    let plate = p.plates.first_mut().context("Unknown plate")?;
    let keep: HashSet<_> = plate.instances.drain(..).collect();
    ensure!(!keep.is_empty(), "Empty plate");
    let mut old = HashMap::new();
    let mut new = HashMap::new();
    p.instances.retain(|item| {
        let index = old.entry(item.object).or_insert(0u32);
        let include = keep.contains(&(item.object, *index));
        *index += 1;
        if include {
            let index = new.entry(item.object).or_insert(0u32);
            plate.instances.push((item.object, *index));
            *index += 1;
        }
        include
    });
    p.objects.retain(|key, _| new.contains_key(key));
    p.warnings.push("The copy keeps source coordinates. Arrange the plate inside the target bed before slicing.".into());
    Ok(())
}

#[derive(Serialize, Clone)]
pub(super) struct Item {
    object: u32,
    name: String,
    plate: Option<u32>,
    transform: [f64; 12],
    bounds: [f64; 4],
    printable: bool,
    slots: Vec<u16>,
    paint: String,
    assignment: String,
}

fn digest(values: impl Iterator<Item = impl AsRef<[u8]>>) -> String {
    let mut hash = Sha256::new();
    for v in values {
        hash.update(v.as_ref().len().to_le_bytes());
        hash.update(v);
    }
    format!("{:x}", hash.finalize())
}

pub(super) fn describe(p: &Project) -> Result<Vec<Item>> {
    let mut plates = HashMap::new();
    let palette = digest(p.materials.iter().chain(&p.colors));
    for plate in &p.plates {
        let map = digest(plate.filament_maps.iter().map(|n| n.to_le_bytes()));
        for &key in &plate.instances {
            plates.insert(key, (plate.id, map.clone()));
        }
    }
    let mut copies = HashMap::new();
    let mut cache = HashMap::new();
    let mut items = Vec::new();
    for i in p.instances.iter().take(200) {
        let obj = &p.objects[&i.object];
        let (low, high, paint, assignment, slots) = cache.entry(i.object).or_insert_with(|| {
            let mut low = [f64::INFINITY; 3];
            let mut high = [f64::NEG_INFINITY; 3];
            for v in obj.parts.iter().flat_map(|part| &part.mesh.vertices) {
                for axis in 0..3 {
                    low[axis] = low[axis].min(v[axis]);
                    high[axis] = high[axis].max(v[axis]);
                }
            }
            let paint = digest(
                obj.parts
                    .iter()
                    .flat_map(|part| &part.mesh.faces)
                    .map(|face| &face.paint),
            );
            let mut slots = vec![obj.attrs.slot];
            slots.extend(obj.parts.iter().map(|part| part.attrs.slot));
            let assignment = digest(slots.iter().map(|n| n.to_le_bytes()));
            slots.sort_unstable();
            slots.dedup();
            slots.truncate(64);
            (low, high, paint, assignment, slots)
        });
        let mut bounds = [
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ];
        for corner in 0..8 {
            let xyz = std::array::from_fn(|k| {
                if corner & (1 << k) == 0 {
                    low[k]
                } else {
                    high[k]
                }
            });
            let v = model::position(xyz, &[i.transform])?;
            for k in 0..2 {
                bounds[k] = bounds[k].min(v[k]);
                bounds[k + 2] = bounds[k + 2].max(v[k]);
            }
        }
        let n = copies.entry(i.object).or_insert(0u32);
        let plate = plates.get(&(i.object, *n));
        *n += 1;
        items.push(Item {
            object: i.object,
            name: obj.attrs.name.clone(),
            plate: plate.map(|x| x.0),
            transform: i.transform,
            bounds,
            printable: i.printable,
            slots: slots.clone(),
            paint: paint.clone(),
            assignment: format!(
                "{}:{}:{}",
                palette,
                assignment,
                plate.map_or("", |x| x.1.as_str())
            ),
        });
    }
    Ok(items)
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct Layout {
    choices: Vec<(u32, String, usize)>,
    before: Vec<Item>,
    after: Vec<Item>,
    printer: Option<String>,
    materials: Vec<String>,
}

impl Layout {
    pub(super) fn read(p: &mut Project, files: &Files) -> Self {
        let mut result = Self::default();
        if p.plates.len() > 1
            && p.plates.iter().map(|x| x.instances.len()).sum::<usize>() == p.instances.len()
        {
            result.choices = p
                .plates
                .iter()
                .filter(|x| !x.instances.is_empty())
                .take(256)
                .map(|x| (x.id, x.name.clone(), x.instances.len()))
                .collect();
            if p.plates.len() > 256 {
                p.warnings
                    .push("The list shows the first 256 plates with parts.".into());
            }
        }
        if let Some(value) = files
            .get("metadata/project_settings.config")
            .and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok())
        {
            result.printer = value["printer_settings_id"]
                .as_str()
                .and_then(|s| label(s).ok());
        }
        result.materials = p.materials.iter().take(64).cloned().collect();
        if p.materials.len() > 64 {
            p.warnings
                .push("The list shows the first 64 materials.".into());
        }
        result
    }

    pub(super) fn compare(&mut self, p: &mut Project, bytes: &[u8], original: bool) -> Result<()> {
        if p.instances.len() > 200 {
            p.warnings
                .push("The comparison shows the first 200 copies.".into());
        }
        self.before = match describe(p) {
            Ok(v) => v,
            Err(_) if original => {
                p.warnings
                    .push("Hub cannot show the original layout.".into());
                return Ok(());
            }
            Err(e) => return Err(e),
        };
        self.after = if original {
            self.before.clone()
        } else {
            let files = unpack(bytes)?;
            let mut output = model::read(&files)?;
            metadata::apply(&files, &mut output)?;
            describe(&output)?
        };
        Ok(())
    }
}
