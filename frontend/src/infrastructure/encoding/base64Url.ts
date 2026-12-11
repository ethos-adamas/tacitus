const ENCODE_CHUNK_SIZE = 0x8000;

export const toBase64Url = (value: Uint8Array): string => {
  if (value.length === 0) return '';
  let binary: string;
  if (value.length <= ENCODE_CHUNK_SIZE) {
    binary = String.fromCharCode.apply(null, value as unknown as number[]);
  } else {
    const chunks: string[] = [];
    for (let i = 0; i < value.length; i += ENCODE_CHUNK_SIZE) {
      const end = Math.min(i + ENCODE_CHUNK_SIZE, value.length);
      chunks.push(
        String.fromCharCode.apply(
          null,
          value.subarray(i, end) as unknown as number[],
        ),
      );
    }
    binary = chunks.join('');
  }
  const encoded = btoa(binary).replaceAll('+', '-').replaceAll('/', '_');
  let trimEnd = encoded.length;
  while (trimEnd > 0 && encoded.charCodeAt(trimEnd - 1) === 61) {
    trimEnd -= 1;
  }
  return trimEnd === encoded.length ? encoded : encoded.slice(0, trimEnd);
};

export const fromBase64Url = (value: string): Uint8Array => {
  if (value.length === 0) return new Uint8Array(0);
  const base64 = value.replaceAll('-', '+').replaceAll('_', '/');
  const rem = base64.length & 3;
  const padded =
    rem === 0
      ? base64
      : rem === 2
        ? `${base64}==`
        : rem === 3
          ? `${base64}=`
          : `${base64}===`;
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
};

export const base64UrlDecodedByteLength = (
  value: string,
): number | undefined => {
  const len = value.length;
  const rem = len & 3;
  if (rem === 1) return undefined;
  for (let i = 0; i < len; i += 1) {
    const code = value.charCodeAt(i);
    const valid =
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      (code >= 48 && code <= 57) ||
      code === 45 ||
      code === 95;
    if (!valid) return undefined;
  }
  return ((len - rem) / 4) * 3 + (rem === 0 ? 0 : rem - 1);
};
