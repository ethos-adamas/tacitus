import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_IMAGES } from '../../album/album';
import {
  downloadAndDecryptSyncBlob,
  downloadEncryptedSyncBlob,
  encryptAndUploadSyncBlob,
  encryptSyncBlob,
  decryptSyncBlob,
  isSyncBlobNotFoundError,
  MAX_SYNC_BLOB_BYTES,
  packAlbumImages,
  SYNC_MEDIA_ENDPOINT,
  unpackAlbumImages,
  uploadEncryptedSyncBlob,
} from '../syncBlobClient';

const makeValidWebP = (totalBytes = 28): Uint8Array => {
  const evenTotal = totalBytes % 2 === 0 ? totalBytes : totalBytes + 1;
  const bytes = new Uint8Array(evenTotal);
  const view = new DataView(bytes.buffer);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  view.setUint32(4, evenTotal - 8, true);
  bytes.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  bytes.set([0x56, 0x50, 0x38, 0x4c], 12); // VP8L
  view.setUint32(16, evenTotal - 20, true);
  bytes[20] = 0x2f;
  return bytes;
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('syncBlobClient', () => {
  it('cifra con AES-256-GCM + SHA-256, carica su POST /ws/media/sync e scarica/decifra da GET /ws/media/sync/{blobId}', async () => {
    // Given
    const plaintext = new TextEncoder().encode(
      'payload-binario-sync-zero-knowledge',
    );
    const stored = new Map<string, Uint8Array>();
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const headers = init?.headers as Record<string, string> | undefined;
        expect(headers?.Authorization).toBe('Bearer media-tok-sync-1');
        if (init?.method === 'POST' && url === SYNC_MEDIA_ENDPOINT) {
          const bodyBytes = new Uint8Array(init.body as Uint8Array);
          const blobId = 'sync_blob_id_0123456789abcdef';
          stored.set(blobId, bodyBytes);
          return new Response(
            JSON.stringify({
              blob_id: blobId,
              expires_at: 1_900_000_000,
              size_bytes: bodyBytes.byteLength,
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (
          init?.method === 'GET' &&
          url.startsWith(`${SYNC_MEDIA_ENDPOINT}/`)
        ) {
          const blobId = decodeURIComponent(
            url.slice(`${SYNC_MEDIA_ENDPOINT}/`.length),
          );
          const found = stored.get(blobId);
          if (!found) {
            return new Response(null, { status: 404 });
          }
          return new Response(new Uint8Array(found), { status: 200 });
        }
        return new Response(null, { status: 400 });
      },
    ) as unknown as typeof fetch;

    // When
    const uploaded = await encryptAndUploadSyncBlob(plaintext, {
      token: 'media-tok-sync-1',
      fetchImpl: fetchMock,
    });
    const decrypted = await downloadAndDecryptSyncBlob(
      uploaded.blobId,
      { key: uploaded.key, iv: uploaded.iv, sha256: uploaded.sha256 },
      { token: 'media-tok-sync-1', fetchImpl: fetchMock },
    );

    // Then
    expect(uploaded.blobId).toBe('sync_blob_id_0123456789abcdef');
    expect(Array.from(decrypted)).toEqual(Array.from(plaintext));
    const rawOnServer = stored.get(uploaded.blobId)!;
    expect(new TextDecoder().decode(rawOnServer)).not.toContain(
      'zero-knowledge',
    );
  });

  it('rifiuta ciphertext manomesso (SHA-256 mismatch), blob oltre 5 MiB e segnala 404 con isSyncBlobNotFoundError', async () => {
    // Given
    const encrypted = await encryptSyncBlob(new Uint8Array([1, 2, 3, 4, 5]));
    const tampered = new Uint8Array(encrypted.ciphertext);
    tampered[0] ^= 0xff;

    // When / Then: SHA-256 mismatch rifiutato
    await expect(
      decryptSyncBlob(tampered, {
        key: encrypted.key,
        iv: encrypted.iv,
        sha256: encrypted.sha256,
      }),
    ).rejects.toThrow('Verifica integrità');

    // And: limite 5 MiB enforced sia in cifratura sia in upload
    await expect(
      encryptSyncBlob(new Uint8Array(MAX_SYNC_BLOB_BYTES)),
    ).rejects.toThrow(/massima/);
    await expect(
      uploadEncryptedSyncBlob(new Uint8Array(MAX_SYNC_BLOB_BYTES + 1), {
        token: 'tok',
      }),
    ).rejects.toThrow(/5 MB/);

    // And: HTTP 404 viene riconosciuto da isSyncBlobNotFoundError
    const fetch404 = vi.fn(
      async () => new Response(null, { status: 404 }),
    ) as unknown as typeof fetch;
    let caught: unknown;
    try {
      await downloadEncryptedSyncBlob('missing_blob_id_0123456789abcdef', {
        token: 'tok',
        fetchImpl: fetch404,
      });
    } catch (err) {
      caught = err;
    }
    expect(isSyncBlobNotFoundError(caught)).toBe(true);
  });

  it('impacchetta e spacchetta album WebP con prefissi u32 validando MAX_IMAGES e validateWebP', () => {
    // Given
    const img1 = makeValidWebP(26);
    const img2 = makeValidWebP(34);

    // When
    const packed = packAlbumImages([img1, img2]);
    const unpacked = unpackAlbumImages(packed);

    // Then
    expect(unpacked).toHaveLength(2);
    expect(Array.from(unpacked[0])).toEqual(Array.from(img1));
    expect(Array.from(unpacked[1])).toEqual(Array.from(img2));

    // And: rifiuta troppi elementi, byte finali extra o payload non-WebP
    expect(() =>
      packAlbumImages(Array.from({ length: MAX_IMAGES + 1 }, () => img1)),
    ).toThrow();
    const withTrailing = new Uint8Array(packed.length + 1);
    withTrailing.set(packed);
    expect(() => unpackAlbumImages(withTrailing)).toThrow();
    const corrupt = new Uint8Array(packed);
    corrupt[10] = 0x00; // corrompe RIFF
    expect(() => unpackAlbumImages(corrupt)).toThrow();
  });
});
