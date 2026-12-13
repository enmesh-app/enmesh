//! Paint is a postfix tree of hex digits. Each split names a corner and
//! partitions its triangle at one, two or three edge midpoints.
//! See PrusaSlicer's TriangleSelector::perform_split and ::serialize.
use super::*;

pub(super) fn mirror(mut paint: &str) -> Result<String> {
    if paint.is_empty() {
        return Ok(String::new());
    }
    let result = reflect(&mut paint, 0, 0)?;
    ensure!(
        paint.is_empty() && result.len() <= 65536,
        "Invalid or excessive mirrored paint"
    );
    Ok(result)
}

fn pop(input: &mut &str) -> Result<u8> {
    let (last, rest) = input
        .as_bytes()
        .split_last()
        .context("Incomplete paint tree")?;
    *input = &input[..rest.len()];
    Ok((*last as char)
        .to_digit(16)
        .context("Invalid paint digit")? as u8)
}

// The new corner i corresponds to old corner (first - i) mod 3.
// Read the last child first because the split marker follows its children.
fn reflect(input: &mut &str, first: u8, depth: usize) -> Result<String> {
    ensure!(depth < 64, "Paint tree too deep");
    let code = pop(input)?;
    let corner = code >> 2;
    let split = code & 3;
    if split == 0 {
        // A whole triangle uses one digit, or an extended filament number ending in C.
        if code != 12 {
            return Ok(format!("{code:X}"));
        }
        let slot = pop(input)?;
        return if slot == 15 {
            Ok(format!("{:X}FC", pop(input)?))
        } else {
            Ok(format!("{slot:X}C"))
        };
    }
    ensure!(
        corner < 3 && (split != 3 || corner == 0),
        "Invalid paint split"
    );
    let mut child = |start| reflect(input, start, depth + 1);
    let apex = (first + 3 - corner) % 3;
    match split {
        1 => {
            let right = child(2)?;
            let left = child(2)?;
            Ok(format!("{right}{left}{:X}", 4 * apex + 1))
        }
        2 => {
            // A two-edge split always uses the same diagonal. Reflect it as
            // two single splits to keep that diagonal and all three regions.
            let outer = child(2)?;
            let middle = child(2)?;
            let tip = child(1)?;
            Ok(format!(
                "{middle}{tip}9{outer}{:X}",
                4 * ((apex + 2) % 3) + 1
            ))
        }
        _ => {
            let center = child((first + 2) % 3)?;
            let corners = [child(first)?, child(first)?, child(first)?];
            let mut out = String::new();
            for i in 0..3 {
                out.push_str(&corners[(2 + i - first as usize) % 3]);
            }
            Ok(out + &center + "3")
        }
    }
}
