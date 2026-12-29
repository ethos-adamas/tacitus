import { afterEach, describe, expect, it, vi } from 'vitest';
import { encryptVoiceBlob } from '../voiceCrypto';
import {
  putAttachmentBlock,
  fetchAttachmentBlock,
} from '../attachmentTransport';
import { azzeraMediaToken, impostaMediaToken } from '../mediaSessionToken';

describe('trasporto dei blocchi di allegato', () => {
  afterEach(() => {
    azzeraMediaToken();
    vi.unstubAllGlobals();
  });
  it('invia solo il blocco cifrato senza esporre chiavi e rileva modifiche prima di salvarlo', async () => {
    // Given
    const encoder = new TextEncoder();
    const { ciphertext, ...ref } = await encryptVoiceBlob(
      encoder.encode('contenuto riservato'),
    );
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(new Uint8Array(ciphertext)))
      .mockResolvedValueOnce(new Response(new Uint8Array(ciphertext.length)));
    vi.stubGlobal('fetch', fetch);
    impostaMediaToken('sessione');
    const signal = new AbortController().signal;
    // When
    await putAttachmentBlock(ref, ciphertext, signal);
    const downloaded = await fetchAttachmentBlock(
      ref,
      ciphertext.length,
      signal,
    );
    // Then
    expect(downloaded).toEqual(ciphertext);
    const [url, request] = fetch.mock.calls[0];
    expect(url).toBe('/ws/media/attachment/' + ref.sha256);
    expect(JSON.stringify(request)).not.toContain(ref.key);
    expect(request.body).toEqual(ciphertext);
    expect(request.headers.Authorization).toBe('Bearer sessione');
    expect(request.redirect).toBe('error');
    expect(request.cache).toBe('no-store');
    await expect(
      fetchAttachmentBlock(ref, ciphertext.length, signal),
    ).rejects.toThrow();
  });
});
