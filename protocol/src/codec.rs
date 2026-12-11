#[cfg(any(feature = "client-crypto", feature = "wasm"))]
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
#[cfg(feature = "client-crypto")]
use p256::elliptic_curve::zeroize::Zeroize;

use crate::{ProtocolError, error};

const CROCKFORD: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CROCKFORD_DECODE: [u8; 128] = {
    let mut table = [0xFF_u8; 128];
    let mut i = 0;
    while i < CROCKFORD.len() {
        let upper = CROCKFORD[i];
        table[upper as usize] = i as u8;
        if upper >= b'A' && upper <= b'Z' {
            table[(upper + 32) as usize] = i as u8;
        }
        i += 1;
    }
    table[b'O' as usize] = 0;
    table[b'o' as usize] = 0;
    table[b'I' as usize] = 1;
    table[b'i' as usize] = 1;
    table[b'L' as usize] = 1;
    table[b'l' as usize] = 1;
    table
};

pub fn format_tacitus_id(id: &[u8; 16]) -> String {
    let mut value = u128::from_be_bytes(*id);
    let mut code = [b'0'; 26];
    for character in code.iter_mut().rev() {
        *character = CROCKFORD[(value & 31) as usize];
        value >>= 5;
    }
    let raw = std::str::from_utf8(&code).expect("Crockford alphabet is UTF-8");
    let mut out = String::with_capacity(30);
    out.push_str(&raw[0..5]);
    out.push('-');
    out.push_str(&raw[5..10]);
    out.push('-');
    out.push_str(&raw[10..15]);
    out.push('-');
    out.push_str(&raw[15..20]);
    out.push('-');
    out.push_str(&raw[20..26]);
    out
}

pub fn parse_tacitus_id(value: &str) -> Result<[u8; 16], ProtocolError> {
    let mut digits = [0_u8; 26];
    let mut len = 0_usize;
    for byte in value.bytes() {
        if byte == b'-' || byte.is_ascii_whitespace() {
            continue;
        }
        if len >= 26 || byte >= 128 {
            return Err(error("invalid Tacitus ID"));
        }
        let digit = CROCKFORD_DECODE[usize::from(byte)];
        if digit == 0xFF {
            return Err(error("invalid Tacitus ID"));
        }
        digits[len] = digit;
        len += 1;
    }
    if len != 26 || digits[0] > 7 {
        return Err(error("invalid Tacitus ID"));
    }
    let mut acc = 0_u128;
    for digit in digits {
        acc = (acc << 5) | u128::from(digit);
    }
    Ok(acc.to_be_bytes())
}

pub(crate) fn put_bytes(target: &mut Vec<u8>, bytes: &[u8]) -> Result<(), ProtocolError> {
    let length = u16::try_from(bytes.len()).map_err(|_| error("field too large"))?;
    target.extend_from_slice(&length.to_be_bytes());
    target.extend_from_slice(bytes);
    Ok(())
}

#[cfg(feature = "client-crypto")]
pub(crate) fn take_bytes(bytes: &[u8]) -> Result<(&[u8], &[u8]), ProtocolError> {
    if bytes.len() < 2 {
        return Err(error("truncated field"));
    }
    let length = usize::from(u16::from_be_bytes([bytes[0], bytes[1]]));
    if bytes.len() < 2 + length {
        return Err(error("truncated field"));
    }
    Ok((&bytes[2..2 + length], &bytes[2 + length..]))
}

#[cfg(feature = "client-crypto")]
pub(crate) fn encode(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

#[cfg(any(feature = "client-crypto", feature = "wasm"))]
pub(crate) fn decode(value: &str, message: &'static str) -> Result<Vec<u8>, ProtocolError> {
    URL_SAFE_NO_PAD.decode(value).map_err(|_| error(message))
}

#[cfg(any(feature = "client-crypto", feature = "wasm"))]
pub(crate) fn decode_fixed<const N: usize>(
    value: &str,
    message: &'static str,
) -> Result<[u8; N], ProtocolError> {
    fixed(&decode(value, message)?, message)
}

#[cfg(feature = "client-crypto")]
pub(crate) fn decode_secret_fixed<const N: usize>(
    value: &str,
    message: &'static str,
) -> Result<[u8; N], ProtocolError> {
    let mut raw = decode(value, message)?;
    let parsed = fixed(&raw, message);
    raw.zeroize();
    parsed
}

pub(crate) fn fixed<const N: usize>(
    bytes: &[u8],
    message: &'static str,
) -> Result<[u8; N], ProtocolError> {
    bytes.try_into().map_err(|_| error(message))
}

#[cfg(feature = "client-crypto")]
pub(crate) fn random_array<const N: usize>() -> Result<[u8; N], ProtocolError> {
    let mut bytes = [0_u8; N];
    getrandom::fill(&mut bytes).map_err(|_| error("random generator unavailable"))?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_tacitus_id_lookup_table_handles_roundtrip_aliases_case_whitespace_and_rejects_invalid()
    {
        // Given: boundary 128-bit IDs (zero, max, mixed pattern)
        let samples = [
            [0x00_u8; 16],
            [0xFF_u8; 16],
            [
                0x01, 0x23, 0x45, 0x67, 0x89, 0xAB, 0xCD, 0xEF, 0xFE, 0xDC, 0xBA, 0x98, 0x76, 0x54,
                0x32, 0x10,
            ],
        ];

        // When / Then: roundtrip, lowercase, hyphens/whitespace, and Crockford aliases (O->0, I/L->1) all match
        for raw in samples {
            let formatted = format_tacitus_id(&raw);
            assert_eq!(parse_tacitus_id(&formatted).unwrap(), raw);
            assert_eq!(
                parse_tacitus_id(&format!("  {} \n", formatted.to_ascii_lowercase())).unwrap(),
                raw
            );
            let aliased = formatted
                .replace('0', "o")
                .replace('1', "l")
                .replace('-', " ");
            assert_eq!(parse_tacitus_id(&aliased).unwrap(), raw);
            let aliased_i = formatted.replace('1', "I");
            assert_eq!(parse_tacitus_id(&aliased_i).unwrap(), raw);
        }

        // Invalid inputs: first digit > 7 (130-bit overflow), forbidden 'U', wrong length, non-ASCII
        assert!(parse_tacitus_id("80000-00000-00000-00000-000000").is_err());
        assert!(parse_tacitus_id("00000-00000-00000-00000-00000U").is_err());
        assert!(parse_tacitus_id("00000-00000-00000-00000-00000").is_err());
        assert!(parse_tacitus_id("00000-00000-00000-00000-0000000").is_err());
        assert!(parse_tacitus_id("00000-00000-00000-00000-00000é").is_err());
    }
}
