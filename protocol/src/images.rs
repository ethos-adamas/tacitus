#[cfg(feature = "wasm")]
use wasm_bindgen::prelude::*;

#[cfg(feature = "wasm")]
use crate::wasm::js_error;
use crate::{ProtocolError, error};

const CLEAN_JFIF_APP0: [u8; 18] = [
    0xFF, 0xE0, 0x00, 0x10, b'J', b'F', b'I', b'F', 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01,
    0x00, 0x00,
];
const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];

pub fn encode_webp(rgba: &[u8], width: u32, height: u32) -> Result<Vec<u8>, ProtocolError> {
    if width == 0
        || height == 0
        || width > 2048
        || height > 2048
        || rgba.len() != width as usize * height as usize * 4
    {
        return Err(error("invalid image dimensions"));
    }
    let mut encoded = Vec::new();
    image_webp::WebPEncoder::new(&mut encoded)
        .encode(rgba, width, height, image_webp::ColorType::Rgba8)
        .map_err(|_| error("WebP encoding failed"))?;
    if encoded.len() > 5 * 1024 * 1024 {
        return Err(error("image exceeds 5 MiB"));
    }
    Ok(encoded)
}

#[cfg(feature = "wasm")]
#[wasm_bindgen(js_name = encodeWebP)]
pub fn encode_webp_js(rgba: &[u8], width: u32, height: u32) -> Result<Vec<u8>, JsValue> {
    encode_webp(rgba, width, height).map_err(js_error)
}

/// Strips non-structural metadata (EXIF, GPS, XMP, ICC, IPTC, comments, thumbnails, trailing bytes)
/// from JPEG, PNG, WebP, and GIF containers without re-encoding pixels.
pub fn strip_image_metadata(bytes: &[u8]) -> Result<Vec<u8>, String> {
    if bytes.len() >= 2 && bytes[0] == 0xFF && bytes[1] == 0xD8 {
        strip_jpeg(bytes)
    } else if bytes.len() >= PNG_SIGNATURE.len() && bytes[..PNG_SIGNATURE.len()] == PNG_SIGNATURE {
        strip_png(bytes)
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        strip_webp(bytes)
    } else if bytes.len() >= 6 && (&bytes[..6] == b"GIF87a" || &bytes[..6] == b"GIF89a") {
        strip_gif(bytes)
    } else {
        Err("unsupported or unrecognized image format".to_owned())
    }
}

#[cfg(feature = "wasm")]
#[wasm_bindgen(js_name = stripImageMetadata)]
pub fn strip_image_metadata_js(bytes: &[u8]) -> Result<Vec<u8>, JsValue> {
    strip_image_metadata(bytes).map_err(|err| JsValue::from_str(&err))
}

/// Reads the EXIF Orientation tag (`0x0112`) from a JPEG `APP1` Exif segment (supporting both
/// little-endian `II` and big-endian `MM` TIFF headers). Returns `1..=8`, or `1` if absent/invalid.
pub fn read_jpeg_exif_orientation(bytes: &[u8]) -> u8 {
    if bytes.len() < 4 || bytes[0] != 0xFF || bytes[1] != 0xD8 {
        return 1;
    }
    let mut pos = 2_usize;
    while pos < bytes.len() {
        if bytes[pos] != 0xFF {
            return 1;
        }
        while pos < bytes.len() && bytes[pos] == 0xFF {
            pos += 1;
        }
        if pos >= bytes.len() {
            return 1;
        }
        let marker = bytes[pos];
        pos += 1;
        if marker == 0xDA || marker == 0xD9 || marker == 0x00 || marker == 0xD8 {
            return 1;
        }
        if marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
            continue;
        }
        if pos + 2 > bytes.len() {
            return 1;
        }
        let seg_len = u16::from_be_bytes([bytes[pos], bytes[pos + 1]]) as usize;
        if seg_len < 2 {
            return 1;
        }
        let Some(seg_end) = pos.checked_add(seg_len) else {
            return 1;
        };
        if seg_end > bytes.len() {
            return 1;
        }
        let payload = &bytes[pos + 2..seg_end];
        if marker == 0xE1
            && let Some(orientation) = parse_exif_app1_orientation(payload)
        {
            return orientation;
        }
        pos = seg_end;
    }
    1
}

#[cfg(feature = "wasm")]
#[wasm_bindgen(js_name = readJpegExifOrientation)]
pub fn read_jpeg_exif_orientation_js(bytes: &[u8]) -> u8 {
    read_jpeg_exif_orientation(bytes)
}

fn parse_exif_app1_orientation(payload: &[u8]) -> Option<u8> {
    if payload.len() < 14 || &payload[..6] != b"Exif\0\0" {
        return None;
    }
    let tiff = &payload[6..];
    let little_endian = match tiff.get(0..2)? {
        b"II" => true,
        b"MM" => false,
        _ => return None,
    };
    if read_tiff_u16(tiff, 2, little_endian)? != 0x002A {
        return None;
    }
    let ifd0_offset = usize::try_from(read_tiff_u32(tiff, 4, little_endian)?).ok()?;
    let entry_count = usize::from(read_tiff_u16(tiff, ifd0_offset, little_endian)?);
    let entries_start = ifd0_offset.checked_add(2)?;
    for idx in 0..entry_count {
        let entry_off = entries_start.checked_add(idx.checked_mul(12)?)?;
        if entry_off.checked_add(12)? > tiff.len() {
            return None;
        }
        let tag = read_tiff_u16(tiff, entry_off, little_endian)?;
        if tag == 0x0112 {
            let field_type = read_tiff_u16(tiff, entry_off + 2, little_endian)?;
            let count = read_tiff_u32(tiff, entry_off + 4, little_endian)?;
            if field_type != 3 || count != 1 {
                return None;
            }
            let value = read_tiff_u16(tiff, entry_off + 8, little_endian)?;
            if (1..=8).contains(&value) {
                return Some(value as u8);
            }
            return None;
        }
    }
    None
}

fn read_tiff_u16(buf: &[u8], offset: usize, little_endian: bool) -> Option<u16> {
    let slice = buf.get(offset..offset.checked_add(2)?)?;
    let pair = [slice[0], slice[1]];
    Some(if little_endian {
        u16::from_le_bytes(pair)
    } else {
        u16::from_be_bytes(pair)
    })
}

fn read_tiff_u32(buf: &[u8], offset: usize, little_endian: bool) -> Option<u32> {
    let slice = buf.get(offset..offset.checked_add(4)?)?;
    let quad = [slice[0], slice[1], slice[2], slice[3]];
    Some(if little_endian {
        u32::from_le_bytes(quad)
    } else {
        u32::from_be_bytes(quad)
    })
}

fn strip_jpeg(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(bytes.len());
    out.extend_from_slice(&[0xFF, 0xD8]);

    let mut pos = 2_usize;
    let mut saw_sof = false;
    let mut saw_sos = false;
    let mut saw_eoi = false;
    let mut emitted_jfif = false;

    while pos < bytes.len() {
        if bytes[pos] != 0xFF {
            return Err("corrupted JPEG: expected 0xFF marker prefix".to_owned());
        }
        while pos < bytes.len() && bytes[pos] == 0xFF {
            pos += 1;
        }
        if pos >= bytes.len() {
            return Err("corrupted JPEG: truncated marker".to_owned());
        }
        let marker = bytes[pos];
        pos += 1;

        match marker {
            0x00 => return Err("corrupted JPEG: invalid 0xFF 0x00 marker".to_owned()),
            0xD8 => return Err("corrupted JPEG: unexpected repeated SOI".to_owned()),
            0xD9 => {
                out.extend_from_slice(&[0xFF, 0xD9]);
                saw_eoi = true;
                break;
            }
            0x01 => continue,
            0xD0..=0xD7 => {
                return Err("corrupted JPEG: unexpected restart marker outside scan".to_owned());
            }
            _ => {}
        }

        if pos + 2 > bytes.len() {
            return Err("corrupted JPEG: truncated segment length".to_owned());
        }
        let seg_len = u16::from_be_bytes([bytes[pos], bytes[pos + 1]]) as usize;
        if seg_len < 2 {
            return Err("corrupted JPEG: invalid segment length".to_owned());
        }
        let seg_end = pos
            .checked_add(seg_len)
            .ok_or_else(|| "corrupted JPEG: segment length overflow".to_owned())?;
        if seg_end > bytes.len() {
            return Err("corrupted JPEG: truncated segment payload".to_owned());
        }
        let payload = &bytes[pos + 2..seg_end];

        match marker {
            0xE0 => {
                if !emitted_jfif && payload.len() >= 14 && &payload[..5] == b"JFIF\0" {
                    out.extend_from_slice(&CLEAN_JFIF_APP0);
                    emitted_jfif = true;
                }
            }
            0xEE => {
                if seg_len == 14
                    && payload.len() == 12
                    && &payload[..5] == b"Adobe"
                    && payload[11] != 0
                {
                    out.extend_from_slice(&[0xFF, 0xEE]);
                    out.extend_from_slice(&bytes[pos..seg_end]);
                }
            }
            0xC0..=0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF => {
                saw_sof = true;
                out.extend_from_slice(&[0xFF, marker]);
                out.extend_from_slice(&bytes[pos..seg_end]);
            }
            0xC4 | 0xCC | 0xDB | 0xDD => {
                out.extend_from_slice(&[0xFF, marker]);
                out.extend_from_slice(&bytes[pos..seg_end]);
            }
            0xDA => {
                saw_sos = true;
                out.extend_from_slice(&[0xFF, 0xDA]);
                out.extend_from_slice(&bytes[pos..seg_end]);
                pos = seg_end;
                while pos < bytes.len() {
                    let byte = bytes[pos];
                    if byte != 0xFF {
                        out.push(byte);
                        pos += 1;
                        continue;
                    }
                    let next_pos = pos + 1;
                    if next_pos >= bytes.len() {
                        return Err("corrupted JPEG: truncated entropy-coded scan".to_owned());
                    }
                    let next = bytes[next_pos];
                    if next == 0x00 || (0xD0..=0xD7).contains(&next) {
                        out.push(0xFF);
                        out.push(next);
                        pos += 2;
                        continue;
                    }
                    if next == 0xFF {
                        let mut k = next_pos;
                        while k < bytes.len() && bytes[k] == 0xFF {
                            k += 1;
                        }
                        if k >= bytes.len() {
                            return Err("corrupted JPEG: truncated marker after scan".to_owned());
                        }
                        let after_fill = bytes[k];
                        if after_fill == 0x00 {
                            return Err(
                                "corrupted JPEG: invalid byte stuffing after 0xFF fill".to_owned()
                            );
                        }
                        if (0xD0..=0xD7).contains(&after_fill) {
                            out.push(0xFF);
                            out.push(after_fill);
                            pos = k + 1;
                            continue;
                        }
                        pos = k - 1;
                        break;
                    }
                    break;
                }
                continue;
            }
            _ => {
                // Strip APP1..APP13, APP15, COM, and any non-structural segments.
            }
        }

        pos = seg_end;
    }

    if !saw_sof || !saw_sos || !saw_eoi {
        return Err("corrupted JPEG: missing SOF, SOS, or EOI".to_owned());
    }
    Ok(out)
}

fn crc32_ieee(chunk_type: &[u8; 4], data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFF_u32;
    for &byte in chunk_type.iter().chain(data.iter()) {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

fn strip_png(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(bytes.len());
    out.extend_from_slice(&PNG_SIGNATURE);

    let mut pos = PNG_SIGNATURE.len();
    let mut saw_ihdr = false;
    let mut saw_idat = false;
    let mut saw_iend = false;

    while pos < bytes.len() {
        let header_end = pos
            .checked_add(8)
            .ok_or_else(|| "corrupted PNG: offset overflow".to_owned())?;
        if header_end > bytes.len() {
            return Err("corrupted PNG: truncated chunk header".to_owned());
        }
        let len_u32 =
            u32::from_be_bytes([bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]]);
        if len_u32 > 0x7FFF_FFFF {
            return Err("corrupted PNG: chunk length exceeds 2^31 - 1".to_owned());
        }
        let length = len_u32 as usize;
        let chunk_type = [
            bytes[pos + 4],
            bytes[pos + 5],
            bytes[pos + 6],
            bytes[pos + 7],
        ];
        if !chunk_type.iter().all(u8::is_ascii_alphabetic) {
            return Err("corrupted PNG: invalid chunk type".to_owned());
        }
        let data_end = header_end
            .checked_add(length)
            .ok_or_else(|| "corrupted PNG: chunk length overflow".to_owned())?;
        let chunk_end = data_end
            .checked_add(4)
            .ok_or_else(|| "corrupted PNG: chunk CRC offset overflow".to_owned())?;
        if chunk_end > bytes.len() {
            return Err("corrupted PNG: truncated chunk payload or CRC".to_owned());
        }
        let data = &bytes[header_end..data_end];
        let stored_crc = u32::from_be_bytes([
            bytes[data_end],
            bytes[data_end + 1],
            bytes[data_end + 2],
            bytes[data_end + 3],
        ]);

        let keep = matches!(&chunk_type, b"IHDR" | b"PLTE" | b"tRNS" | b"IDAT" | b"IEND");
        if !saw_ihdr {
            if &chunk_type != b"IHDR" || length != 13 {
                return Err("corrupted PNG: first chunk must be 13-byte IHDR".to_owned());
            }
            saw_ihdr = true;
        } else if &chunk_type == b"IHDR" {
            return Err("corrupted PNG: duplicate IHDR chunk".to_owned());
        }

        if keep {
            if crc32_ieee(&chunk_type, data) != stored_crc {
                return Err("corrupted PNG: CRC mismatch on structural chunk".to_owned());
            }
            if &chunk_type == b"IDAT" {
                saw_idat = true;
            }
            if &chunk_type == b"IEND" {
                if length != 0 {
                    return Err("corrupted PNG: non-empty IEND chunk".to_owned());
                }
                out.extend_from_slice(&bytes[pos..chunk_end]);
                saw_iend = true;
                break;
            }
            out.extend_from_slice(&bytes[pos..chunk_end]);
        }

        pos = chunk_end;
    }

    if !saw_ihdr || !saw_idat || !saw_iend {
        return Err("corrupted PNG: missing IHDR, IDAT, or IEND".to_owned());
    }
    Ok(out)
}

fn strip_webp(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let riff_size = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]) as usize;
    if riff_size < 4 {
        return Err("corrupted WebP: invalid RIFF size".to_owned());
    }
    let declared_end = 8_usize
        .checked_add(riff_size)
        .ok_or_else(|| "corrupted WebP: RIFF size overflow".to_owned())?;
    if declared_end > bytes.len() {
        return Err("corrupted WebP: truncated RIFF container".to_owned());
    }

    let mut pos = 12_usize;
    let mut vp8x: Option<[u8; 10]> = None;
    let mut kept: Vec<([u8; 4], &[u8])> = Vec::new();
    let mut has_alph = false;
    let mut has_anim = false;
    let mut has_anmf = false;
    let mut has_bitstream = false;

    while pos < declared_end {
        let header_end = pos
            .checked_add(8)
            .ok_or_else(|| "corrupted WebP: offset overflow".to_owned())?;
        if header_end > declared_end {
            return Err("corrupted WebP: truncated chunk header".to_owned());
        }
        let fourcc = [bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]];
        let chunk_size = u32::from_le_bytes([
            bytes[pos + 4],
            bytes[pos + 5],
            bytes[pos + 6],
            bytes[pos + 7],
        ]) as usize;
        let data_end = header_end
            .checked_add(chunk_size)
            .ok_or_else(|| "corrupted WebP: chunk length overflow".to_owned())?;
        if data_end > declared_end {
            return Err("corrupted WebP: truncated chunk payload".to_owned());
        }
        let payload = &bytes[header_end..data_end];
        let next_pos = if (chunk_size & 1) == 1 && data_end < declared_end {
            data_end + 1
        } else {
            data_end
        };

        match &fourcc {
            b"VP8X" => {
                if vp8x.is_some() || payload.len() != 10 {
                    return Err("corrupted WebP: invalid VP8X chunk".to_owned());
                }
                let mut arr = [0_u8; 10];
                arr.copy_from_slice(payload);
                vp8x = Some(arr);
            }
            b"VP8 " | b"VP8L" => {
                has_bitstream = true;
                kept.push((fourcc, payload));
            }
            b"ALPH" => {
                has_alph = true;
                kept.push((fourcc, payload));
            }
            b"ANIM" => {
                has_anim = true;
                kept.push((fourcc, payload));
            }
            b"ANMF" => {
                has_anmf = true;
                kept.push((fourcc, payload));
            }
            _ => {
                // Drop ICCP, EXIF, XMP , and any unknown chunks.
            }
        }

        pos = next_pos;
    }

    if has_anmf && !has_anim {
        return Err("corrupted WebP: ANMF chunk without ANIM".to_owned());
    }
    let has_valid_image = has_bitstream || (has_anim && has_anmf);
    if !has_valid_image {
        return Err("corrupted WebP: missing image bitstream chunk".to_owned());
    }

    let need_vp8x = has_alph || has_anim;
    let rebuilt_vp8x = if need_vp8x {
        let mut arr = vp8x.ok_or_else(|| "corrupted WebP: ALPH/ANIM without VP8X".to_owned())?;
        // Keep ONLY Alpha (0x10) and Animation (0x02); clear ICCP (0x20), EXIF (0x08), XMP (0x04), reserved bits.
        arr[0] &= 0x12;
        arr[1] = 0;
        arr[2] = 0;
        arr[3] = 0;
        Some(arr)
    } else {
        None
    };

    let mut out = Vec::with_capacity(declared_end);
    out.extend_from_slice(b"RIFF\0\0\0\0WEBP");
    if let Some(arr) = rebuilt_vp8x {
        out.extend_from_slice(b"VP8X");
        out.extend_from_slice(&(arr.len() as u32).to_le_bytes());
        out.extend_from_slice(&arr);
    }
    for (fourcc, data) in kept {
        out.extend_from_slice(&fourcc);
        let len_u32 = u32::try_from(data.len())
            .map_err(|_| "corrupted WebP: chunk exceeds 4 GiB".to_owned())?;
        out.extend_from_slice(&len_u32.to_le_bytes());
        out.extend_from_slice(data);
        if (data.len() & 1) == 1 {
            out.push(0);
        }
    }

    let new_riff_size = u32::try_from(out.len() - 8)
        .map_err(|_| "corrupted WebP: output exceeds RIFF size limit".to_owned())?;
    out[4..8].copy_from_slice(&new_riff_size.to_le_bytes());
    Ok(out)
}

fn skip_gif_sub_blocks(bytes: &[u8], start: usize) -> Result<usize, String> {
    let mut pos = start;
    loop {
        if pos >= bytes.len() {
            return Err("corrupted GIF: truncated sub-block".to_owned());
        }
        let block_size = usize::from(bytes[pos]);
        pos += 1;
        if block_size == 0 {
            return Ok(pos);
        }
        pos = pos
            .checked_add(block_size)
            .ok_or_else(|| "corrupted GIF: sub-block length overflow".to_owned())?;
        if pos > bytes.len() {
            return Err("corrupted GIF: sub-block extends past EOF".to_owned());
        }
    }
}

fn strip_gif(bytes: &[u8]) -> Result<Vec<u8>, String> {
    if bytes.len() < 13 {
        return Err("corrupted GIF: truncated logical screen descriptor".to_owned());
    }
    let packed = bytes[10];
    let gct_len = if (packed & 0x80) != 0 {
        3_usize * (1_usize << ((packed & 0x07) + 1))
    } else {
        0
    };
    let header_end = 13_usize + gct_len;
    if header_end > bytes.len() {
        return Err("corrupted GIF: truncated global color table".to_owned());
    }

    let mut out = Vec::with_capacity(bytes.len());
    out.extend_from_slice(&bytes[..header_end]);

    let mut pos = header_end;
    let mut saw_image = false;
    let mut saw_trailer = false;

    while pos < bytes.len() {
        match bytes[pos] {
            0x3B => {
                out.push(0x3B);
                saw_trailer = true;
                break;
            }
            0x2C => {
                let desc_end = pos
                    .checked_add(10)
                    .ok_or_else(|| "corrupted GIF: offset overflow".to_owned())?;
                if desc_end > bytes.len() {
                    return Err("corrupted GIF: truncated image descriptor".to_owned());
                }
                let img_packed = bytes[pos + 9];
                let lct_len = if (img_packed & 0x80) != 0 {
                    3_usize * (1_usize << ((img_packed & 0x07) + 1))
                } else {
                    0
                };
                let lzw_start = desc_end
                    .checked_add(lct_len)
                    .and_then(|v| v.checked_add(1))
                    .ok_or_else(|| "corrupted GIF: local color table overflow".to_owned())?;
                if lzw_start > bytes.len() {
                    return Err("corrupted GIF: truncated local color table or LZW byte".to_owned());
                }
                let end = skip_gif_sub_blocks(bytes, lzw_start)?;
                out.extend_from_slice(&bytes[pos..end]);
                saw_image = true;
                pos = end;
            }
            0x21 => {
                if pos + 2 > bytes.len() {
                    return Err("corrupted GIF: truncated extension introducer".to_owned());
                }
                let label = bytes[pos + 1];
                match label {
                    0xFE => {
                        pos = skip_gif_sub_blocks(bytes, pos + 2)?;
                    }
                    0xFF => {
                        if pos + 3 > bytes.len() {
                            return Err("corrupted GIF: truncated application extension".to_owned());
                        }
                        let app_size = usize::from(bytes[pos + 2]);
                        let app_data_start = pos + 3 + app_size;
                        if app_data_start > bytes.len() {
                            return Err(
                                "corrupted GIF: truncated application extension header".to_owned()
                            );
                        }
                        let app_id = &bytes[pos + 3..app_data_start];
                        let end = skip_gif_sub_blocks(bytes, app_data_start)?;
                        if app_size == 11 && (app_id == b"NETSCAPE2.0" || app_id == b"ANIMEXTS1.0")
                        {
                            out.extend_from_slice(&bytes[pos..end]);
                        }
                        pos = end;
                    }
                    0xF9 => {
                        let end = skip_gif_sub_blocks(bytes, pos + 2)?;
                        out.extend_from_slice(&bytes[pos..end]);
                        pos = end;
                    }
                    0x01 => {
                        if pos + 3 > bytes.len() {
                            return Err("corrupted GIF: truncated plain text extension".to_owned());
                        }
                        let pt_size = usize::from(bytes[pos + 2]);
                        let pt_data_start = pos + 3 + pt_size;
                        if pt_data_start > bytes.len() {
                            return Err(
                                "corrupted GIF: truncated plain text extension header".to_owned()
                            );
                        }
                        let end = skip_gif_sub_blocks(bytes, pt_data_start)?;
                        out.extend_from_slice(&bytes[pos..end]);
                        pos = end;
                    }
                    _ => {
                        pos = skip_gif_sub_blocks(bytes, pos + 2)?;
                    }
                }
            }
            _ => {
                return Err("corrupted GIF: unexpected block introducer".to_owned());
            }
        }
    }

    if !saw_image || !saw_trailer {
        return Err("corrupted GIF: missing image descriptor or trailer".to_owned());
    }
    Ok(out)
}
