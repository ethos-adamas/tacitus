import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_VOICE_BLOB_BYTES } from '../../../domain/messaggi';
import {
  azzeraMediaToken,
  impostaMediaToken,
  leggiMediaToken,
} from '../mediaSessionToken';
import {
  downloadEncryptedVoiceBlob,
  uploadEncryptedVoiceBlob,
  VOICE_MEDIA_ENDPOINT,
} from '../voiceBlobClient';

const VALID_BLOB_ID = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';

describe('mediaSessionToken e voiceBlobClient', () => {
  afterEach(() => {
    azzeraMediaToken();
    vi.restoreAllMocks();
  });

  it('gestisce il token media effimero in memoria fuori da Redux', () => {
    // Given / When
    expect(leggiMediaToken()).toBeUndefined();
    impostaMediaToken('  tok_abc123  ');

    // Then
    expect(leggiMediaToken()).toBe('tok_abc123');

    // When
    impostaMediaToken('   ');
    expect(leggiMediaToken()).toBeUndefined();

    impostaMediaToken('tok_xyz');
    azzeraMediaToken();
    expect(leggiMediaToken()).toBeUndefined();
  });

  it('carica un blob cifrato su POST /ws/media/voice con Bearer token e valida la risposta', async () => {
    // Given
    impostaMediaToken('media-secret-token');
    const ciphertext = new Uint8Array([1, 2, 3, 4, 5, 6]);
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          blob_id: VALID_BLOB_ID,
          expires_at: 1_800_000_000,
          size_bytes: ciphertext.byteLength,
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    // When
    const uploaded = await uploadEncryptedVoiceBlob(ciphertext, {
      fetchImpl: fetchMock,
    });

    // Then
    expect(uploaded).toEqual({
      blobId: VALID_BLOB_ID,
      expiresAt: 1_800_000_000,
      sizeBytes: 6,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(VOICE_MEDIA_ENDPOINT);
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({
      Authorization: 'Bearer media-secret-token',
      'Content-Type': 'application/octet-stream',
    });
    expect(init?.body).toBeInstanceOf(Uint8Array);
    expect(Array.from(init?.body as Uint8Array)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('traduce gli errori HTTP e di rete durante il caricamento in messaggi italiani chiari', async () => {
    // Given
    const payload = new Uint8Array([9, 8, 7]);
    const cases: Array<[number, RegExp]> = [
      [401, /connessione scaduta/i],
      [413, /troppo grande/i],
      [429, /troppi messaggi vocali/i],
      [503, /temporaneamente non disponibile/i],
      [507, /archivio temporaneo.*pieno/i],
    ];

    // When / Then
    for (const [status, pattern] of cases) {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response(null, { status }));
      await expect(
        uploadEncryptedVoiceBlob(payload, {
          token: 'tok',
          fetchImpl: fetchMock,
        }),
      ).rejects.toThrow(pattern);
    }

    const failingFetch = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(
      uploadEncryptedVoiceBlob(payload, {
        token: 'tok',
        fetchImpl: failingFetch,
      }),
    ).rejects.toThrow(/errore di rete/i);
  });

  it('rifiuta upload senza token, vuoti, oltre il limite o con risposta JSON invalida', async () => {
    // Given
    const fetchMock = vi.fn<typeof fetch>();

    // When / Then
    await expect(
      uploadEncryptedVoiceBlob(new Uint8Array(0), {
        token: 'tok',
        fetchImpl: fetchMock,
      }),
    ).rejects.toThrow(/vuoto/i);

    await expect(
      uploadEncryptedVoiceBlob(new Uint8Array(MAX_VOICE_BLOB_BYTES + 1), {
        token: 'tok',
        fetchImpl: fetchMock,
      }),
    ).rejects.toThrow(/troppo grande/i);

    await expect(
      uploadEncryptedVoiceBlob(new Uint8Array([1, 2]), {
        fetchImpl: fetchMock,
      }),
    ).rejects.toThrow(/connessione non attiva/i);
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          blob_id: 'bad',
          expires_at: 100,
          size_bytes: 2,
        }),
        { status: 201 },
      ),
    );
    await expect(
      uploadEncryptedVoiceBlob(new Uint8Array([1, 2]), {
        token: 'tok',
        fetchImpl: fetchMock,
      }),
    ).rejects.toThrow(/risposta del server non valida/i);
  });

  it('scarica un blob cifrato su GET /ws/media/voice/:blobId e gestisce 404 e dimensioni non valide', async () => {
    // Given
    const expected = new Uint8Array([11, 22, 33, 44]);
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(expected, {
          status: 200,
          headers: { 'Content-Type': 'application/octet-stream' },
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(new Uint8Array(0), { status: 200 }));

    // When
    const downloaded = await downloadEncryptedVoiceBlob(VALID_BLOB_ID, {
      token: 'tok-download',
      fetchImpl: fetchMock,
    });

    // Then
    expect(downloaded).toEqual(expected);
    expect(fetchMock).toHaveBeenCalledWith(
      `${VOICE_MEDIA_ENDPOINT}/${VALID_BLOB_ID}`,
      expect.objectContaining({
        method: 'GET',
        headers: { Authorization: 'Bearer tok-download' },
      }),
    );

    await expect(
      downloadEncryptedVoiceBlob(VALID_BLOB_ID, {
        token: 'tok-download',
        fetchImpl: fetchMock,
      }),
    ).rejects.toThrow('Messaggio vocale scaduto o non più disponibile.');

    await expect(
      downloadEncryptedVoiceBlob(VALID_BLOB_ID, {
        token: 'tok-download',
        fetchImpl: fetchMock,
      }),
    ).rejects.toThrow(/dimensione/i);

    await expect(
      downloadEncryptedVoiceBlob('../invalid', {
        token: 'tok-download',
        fetchImpl: fetchMock,
      }),
    ).rejects.toThrow(/identificativo/i);
  });
});
