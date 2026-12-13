//! Prusa BGCode v1. All offsets are in the input slice. Cap both decoding stages.
use anyhow::{bail, ensure, Context, Result};
use flate2::read::ZlibDecoder;
use std::io::Read;

use super::gcode::{Slice, MAX_BYTES};

fn take<'a>(input: &mut &'a [u8], n: usize) -> Result<&'a [u8]> {
    ensure!(input.len() >= n, "Truncated BGCode");
    let (head, tail) = input.split_at(n);
    *input = tail;
    Ok(head)
}
fn word(input: &mut &[u8]) -> Result<u16> {
    Ok(u16::from_le_bytes(take(input, 2)?.try_into()?))
}
fn long(input: &mut &[u8]) -> Result<u32> {
    Ok(u32::from_le_bytes(take(input, 4)?.try_into()?))
}

// Heatshrink stores a literal or a window distance and a 4-bit run length, MSB first.
fn heatshrink(input: &[u8], window: usize, size: usize) -> Result<Vec<u8>> {
    let mut offset = 0;
    let mut bits = |n: usize| -> Result<usize> {
        let mut value = 0;
        for _ in 0..n {
            let byte = input
                .get(offset / 8)
                .context("Truncated Heatshrink stream")?;
            value = (value << 1) | ((byte >> (7 - offset % 8)) & 1) as usize;
            offset += 1;
        }
        Ok(value)
    };
    let mut out = Vec::new();
    while out.len() < size {
        if bits(1)? == 1 {
            out.push(bits(8)? as u8);
        } else {
            let distance = bits(window)? + 1;
            let count = bits(4)? + 1;
            ensure!(out.len() + count <= size, "Invalid Heatshrink run");
            for _ in 0..count {
                // The initial history window contains zeroes.
                out.push(if distance > out.len() {
                    0
                } else {
                    out[out.len() - distance]
                });
            }
        }
    }
    ensure!(offset.div_ceil(8) == input.len(), "Excess Heatshrink data");
    Ok(out)
}

fn meatpack(mut bytes: &[u8], out: &mut Vec<u8>) -> Result<()> {
    let mut packed = false;
    let mut table = *b"0123456789. \nGX";
    while !bytes.is_empty() {
        let byte = take(&mut bytes, 1)?[0];
        if byte == 255 && bytes.first() == Some(&255) {
            match take(&mut bytes, 2)?[1] {
                251 => packed = true,
                250 => packed = false,
                249 => {
                    packed = false;
                    table[11] = b' ';
                }
                247 => table[11] = b'E',
                246 => table[11] = b' ',
                248 => (),
                _ => bail!("Unknown MeatPack command"),
            }
        } else if packed {
            for index in [byte & 15, byte >> 4] {
                let ch = if index == 15 {
                    take(&mut bytes, 1)?[0]
                } else {
                    table[index as usize]
                };
                out.push(ch);
                if ch == b'\n' {
                    break;
                }
            }
        } else {
            out.push(byte);
        }
        ensure!(out.len() <= MAX_BYTES, "Expanded G-code too large");
    }
    Ok(())
}

pub fn decode(mut input: &[u8], slice: &mut Slice) -> Result<Vec<u8>> {
    ensure!(
        take(&mut input, 4)? == b"GCDE" && long(&mut input)? == 1,
        "Expected BGCode v1"
    );
    let checksum = word(&mut input)?;
    ensure!(checksum <= 1, "Unknown BGCode checksum");
    let mut total = 0;
    let mut text = Vec::new();
    let mut blocks = 0;
    while !input.is_empty() {
        blocks += 1;
        ensure!(blocks <= 16384, "Too many BGCode blocks");
        let start = input;
        let kind = word(&mut input)?;
        let compression = word(&mut input)?;
        let size = long(&mut input)? as usize;
        total += size;
        ensure!(total <= MAX_BYTES && kind <= 5, "Invalid BGCode block");
        let stored = if compression == 0 {
            size
        } else {
            long(&mut input)? as usize
        };
        let encoding = word(&mut input)?;
        if kind == 5 {
            take(&mut input, 4)?;
        }
        let payload = take(&mut input, stored)?;
        if checksum == 1 {
            let crc = crc32fast::hash(&start[..start.len() - input.len()]);
            ensure!(crc == long(&mut input)?, "BGCode checksum mismatch");
        }
        let inflated;
        let bytes = match compression {
            0 => payload,
            1 => {
                let mut data = Vec::new();
                ZlibDecoder::new(payload)
                    .take(size as u64 + 1)
                    .read_to_end(&mut data)?;
                ensure!(data.len() == size, "Invalid deflated block");
                inflated = data;
                &inflated
            }
            2 | 3 => {
                inflated = heatshrink(payload, 9 + compression as usize, size)?;
                &inflated
            }
            _ => bail!("Unknown BGCode compression"),
        };
        match (kind, encoding) {
            (5, _) => slice.thumbnail(bytes),
            (1, 0) => {
                ensure!(text.len() + bytes.len() <= MAX_BYTES, "G-code too large");
                text.extend_from_slice(bytes)
            }
            (1, 1 | 2) => meatpack(bytes, &mut text)?,
            (0 | 2 | 3 | 4, 0) => {
                for line in std::str::from_utf8(bytes)?.lines() {
                    slice.metadata(line);
                }
            }
            _ => bail!("Unsupported BGCode encoding"),
        }
    }
    ensure!(!text.is_empty(), "No G-code blocks");
    Ok(text)
}
