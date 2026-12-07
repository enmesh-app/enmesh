pub fn detect_format(filename: &str) -> &'static str {
    let lower = filename.to_ascii_lowercase();
    if lower.ends_with(".tar.gz") {
        return "tgz";
    }
    if lower.ends_with(".gcode.3mf") {
        return "3mf";
    }
    let Some(ext) = lower.rsplit('.').next() else {
        return "unknown";
    };
    if !lower.contains('.') {
        return "unknown";
    }
    match ext {
        "stl" => "stl",
        "3mf" => "3mf",
        "obj" => "obj",
        "glb" => "glb",
        "gltf" => "gltf",
        "ply" => "ply",
        "step" => "step",
        "stp" => "stp",
        "iges" => "iges",
        "igs" => "igs",
        "fbx" => "fbx",
        "3dm" => "3dm",
        "f3d" => "f3d",
        "f3z" => "f3z",
        "zip" => "zip",
        "rar" => "rar",
        "7z" => "7z",
        "tar" => "tar",
        "tgz" => "tgz",
        "gcode" => "gcode",
        "bgcode" => "bgcode",
        "png" => "png",
        "jpg" => "jpg",
        "jpeg" => "jpeg",
        "webp" => "webp",
        "pdf" => "pdf",
        "md" => "md",
        "txt" => "txt",
        "mp4" => "mp4",
        _ => "unknown",
    }
}

pub fn classify_format(format: &str) -> &'static str {
    match format {
        "stl" | "3mf" | "obj" | "glb" | "gltf" | "ply" | "fbx" => "mesh",
        "step" | "stp" | "iges" | "igs" | "3dm" | "f3d" | "f3z" => "cad",
        "zip" | "rar" | "7z" | "tar" | "tgz" => "archive",
        "gcode" | "bgcode" => "gcode",
        "png" | "jpg" | "jpeg" | "webp" | "mp4" => "media",
        "pdf" | "md" | "txt" => "document",
        _ => "other",
    }
}

pub fn is_indexable_format(format: &str) -> bool {
    format != "unknown"
}
