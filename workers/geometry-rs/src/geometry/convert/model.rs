use super::*;
use roxmltree::Node;
use std::collections::HashMap;

type Matrix = [f64; 12];
const IDENTITY: Matrix = [1., 0., 0., 0., 1., 0., 0., 0., 1., 0., 0., 0.];

pub(super) fn children<'a, 'i>(
    node: Node<'a, 'i>,
    tag: &'static str,
) -> impl Iterator<Item = Node<'a, 'i>> {
    node.children()
        .filter(move |n| n.is_element() && n.tag_name().name() == tag)
}

pub(super) fn number<T: std::str::FromStr>(n: Node<'_, '_>, key: &str) -> Result<T> {
    n.attribute(key)
        .and_then(|s| s.parse().ok())
        .with_context(|| format!("Invalid or missing {key}"))
}

fn transform(n: Node<'_, '_>) -> Result<Matrix> {
    let Some(raw) = n.attribute("transform") else {
        return Ok(IDENTITY);
    };
    let mut m = IDENTITY;
    let mut values = raw.split_whitespace();
    for v in &mut m {
        *v = values.next().context("Short 3MF transform")?.parse()?;
        ensure!(v.is_finite(), "Non-finite transform");
    }
    ensure!(values.next().is_none(), "Long 3MF transform");
    Ok(m)
}

pub(super) fn position(mut xyz: [f64; 3], stack: &[Matrix]) -> Result<[f64; 3]> {
    // 3MF uses row vectors. Apply the innermost component first.
    for m in stack.iter().rev() {
        xyz = std::array::from_fn(|i| {
            xyz[0] * m[i] + xyz[1] * m[i + 3] + xyz[2] * m[i + 6] + m[i + 9]
        });
    }
    ensure!(xyz.iter().all(|x| x.is_finite()), "Non-finite vertex");
    Ok(xyz)
}

// A reflection reverses winding. Build transforms stay in the output, so
// only the baked component transforms contribute to this parity.
fn reflected(m: &Matrix) -> Result<bool> {
    let [a, b, c, d, e, f, g, h, i, _, _, _] = *m;
    let det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
    ensure!(det.is_finite() && det != 0., "Invalid component transform");
    Ok(det < 0.)
}

fn read_mesh(n: Node<'_, '_>, stack: &[Matrix], budget: &mut usize) -> Result<Mesh> {
    let mut mesh = Mesh::default();
    let mut mirrored = false;
    for m in stack {
        mirrored ^= reflected(m)?;
    }
    let vertices = children(n, "vertices").next().context("Missing vertices")?;
    for v in children(vertices, "vertex") {
        mesh.vertices.push(position(
            [number(v, "x")?, number(v, "y")?, number(v, "z")?],
            stack,
        )?);
    }
    let triangles = children(n, "triangles")
        .next()
        .context("Missing triangles")?;
    for t in children(triangles, "triangle") {
        let mut indices = [number(t, "v1")?, number(t, "v2")?, number(t, "v3")?];
        ensure!(
            indices.iter().all(|&i| i < mesh.vertices.len()),
            "Invalid triangle index"
        );
        let paint = t
            .attributes()
            .find(|a| matches!(a.name(), "paint_color" | "mmu_segmentation"))
            .map(|a| a.value())
            .unwrap_or_default();
        ensure!(
            paint.len() <= 65536 && paint.bytes().all(|b| b.is_ascii_hexdigit()),
            "Invalid paint encoding"
        );
        let paint = if mirrored {
            indices.swap(1, 2);
            paint::mirror(paint)?
        } else {
            paint.to_owned()
        };
        *budget = budget
            .checked_sub(64 + paint.len())
            .context("Expanded paint data too large")?;
        mesh.faces.push(Face { indices, paint });
    }
    ensure!(!mesh.faces.is_empty(), "Empty 3MF mesh");
    *budget = budget
        .checked_sub(mesh.vertices.len() * 48)
        .context("Expanded mesh too large")?;
    Ok(mesh)
}

struct Scene<'a, 'i> {
    resources: HashMap<(&'a str, u32), Node<'a, 'i>>,
    remaining: usize,
    visits: usize,
}

impl Scene<'_, '_> {
    fn expand(
        &mut self,
        path: &str,
        id: u32,
        part_id: u32,
        stack: &mut Vec<Matrix>,
        parts: &mut Vec<Part>,
    ) -> Result<()> {
        self.visits += 1;
        ensure!(
            stack.len() <= 32 && self.visits <= 32768,
            "Cyclic or excessive 3MF components"
        );
        let object = *self
            .resources
            .get(&(path, id))
            .context("Unresolved 3MF component")?;
        ensure!(
            object.attribute("type").is_none_or(|kind| kind == "model"),
            "Unsupported non-model object"
        );
        if let Some(mesh) = children(object, "mesh").next() {
            let attrs = Attributes {
                name: label(object.attribute("name").unwrap_or_default())?,
                slot: 0,
            };
            parts.push(Part {
                source_id: part_id,
                attrs,
                mesh: read_mesh(mesh, stack, &mut self.remaining)?,
            });
        } else {
            let group = children(object, "components")
                .next()
                .context("Object has no geometry")?;
            let count = parts.len();
            for c in children(group, "component") {
                let child: u32 = number(c, "objectid")?;
                let raw = c
                    .attributes()
                    .find(|a| a.name() == "path")
                    .map(|a| a.value());
                let next = if let Some(raw) = raw {
                    ensure!(raw.len() <= 1025, "Component path too long");
                    let clean = sanitize_archive_inner_path(raw.strip_prefix('/').unwrap_or(raw))?
                        .context("Invalid component path")?;
                    ensure!(
                        clean.to_ascii_lowercase().starts_with("3d/"),
                        "Invalid component path"
                    );
                    clean.to_ascii_lowercase()
                } else {
                    path.to_owned()
                };
                let part = if stack.is_empty() { child } else { part_id };
                stack.push(transform(c)?);
                self.expand(&next, child, part, stack, parts)?;
                stack.pop();
            }
            ensure!(parts.len() > count, "Empty component group");
        }
        Ok(())
    }
}

pub(super) fn read(files: &Files) -> Result<Project> {
    let mut docs = BTreeMap::new();
    let mut nodes = 2_000_000usize;
    for (path, text) in files.iter().filter(|(name, _)| name.ends_with(".model")) {
        let doc = xml(text)?;
        nodes = nodes
            .checked_sub(doc.descendants().count())
            .context("Too many 3MF nodes")?;
        docs.insert(path.as_str(), doc);
    }
    let root = docs
        .get(MAIN)
        .context("Missing 3D/3dmodel.model")?
        .root_element();
    let mut project = Project::default();
    for meta in children(root, "metadata") {
        let key = meta.attribute("name").unwrap_or_default();
        if matches!(
            key,
            "Title"
                | "Designer"
                | "Description"
                | "License"
                | "Copyright"
                | "Attribution"
                | "DesignerUserId"
                | "CreativeCommonsLicense"
        ) {
            project
                .metadata
                .insert(key.into(), meta.text().unwrap_or_default().to_owned());
        }
    }
    ensure!(
        project.metadata.values().map(String::len).sum::<usize>() <= MAX_METADATA,
        "Too much project metadata"
    );
    let mut scene = Scene {
        resources: HashMap::new(),
        remaining: MAX_MEMBER_UNCOMPRESSED_BYTES as usize,
        visits: 0,
    };
    for (path, doc) in &docs {
        let model = doc.root_element();
        ensure!(
            model.tag_name().name() == "model"
                && model.attribute("unit").unwrap_or("millimeter") == "millimeter",
            "Only millimeter 3MF models are supported"
        );
        let resources = children(model, "resources")
            .next()
            .context("Missing 3MF resources")?;
        for object in children(resources, "object") {
            let id = number(object, "id")?;
            ensure!(
                id > 0 && scene.resources.insert((*path, id), object).is_none(),
                "Invalid or duplicate object ID"
            );
        }
    }
    let build = children(root, "build")
        .next()
        .context("Missing project build")?;
    for item in children(build, "item") {
        ensure!(
            project.instances.len() < 100_000,
            "Too many build instances"
        );
        ensure!(
            !item.attributes().any(|a| a.name() == "path"),
            "External build items are unsupported"
        );
        let id = number(item, "objectid")?;
        if let std::collections::btree_map::Entry::Vacant(entry) = project.objects.entry(id) {
            let mut parts = Vec::new();
            scene.expand(MAIN, id, id, &mut Vec::new(), &mut parts)?;
            let node = scene.resources[&(MAIN, id)];
            let name = label(node.attribute("name").unwrap_or_default())?;
            entry.insert(Object {
                attrs: Attributes { name, slot: 0 },
                parts,
            });
        }
        project.instances.push(Instance {
            object: id,
            transform: transform(item)?,
            printable: !matches!(item.attribute("printable"), Some("false" | "0")),
        });
    }
    ensure!(
        !project.instances.is_empty(),
        "No printable geometry in build"
    );
    Ok(project)
}
