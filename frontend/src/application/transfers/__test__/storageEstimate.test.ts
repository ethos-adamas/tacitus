import { afterEach, describe, it, expect, vi } from 'vitest';
import { parseTacitusId } from '../../../domain/tacitusId';
import type { LocalIdentity } from '../../../infrastructure/identity/localIdentityTypes';
import { stageUpload, transferBlocks } from '../attachmentBlocks';
import { estimateStorage } from '../../../infrastructure/persistence/storageEstimate';

const scopeId = parseTacitusId('2G2DX-6P175-0PJ6E-Q37T0-Q94YJC');
const target = { scope: 'contatto' as const, scopeId };
const identity = { tacitusId: scopeId, nickname: 'alice' } as LocalIdentity;

describe('Spazio per gli allegati', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('avvisa prima di leggere o caricare un file se manca spazio per i blocchi e la copia finale', async () => {
    // Given
    vi.stubGlobal('navigator', {
      storage: {
        estimate: async () => ({ quota: 3_000_000, usage: 1_000_000 }),
      },
    });
    const file = new File([new Uint8Array(1_000_000)], 'demo.zip');
    const read = vi.spyOn(file, 'arrayBuffer');

    // When
    const upload = stageUpload(
      identity,
      target,
      file,
      '',
      new AbortController().signal,
    );

    // Then
    await expect(upload).rejects.toMatchObject({ name: 'QuotaExceededError' });
    expect(read).not.toHaveBeenCalled();
  });

  it('non scarica blocchi se lo spazio non basta e non avanza il punto di ripresa', async () => {
    // Given
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('navigator', {
      storage: { estimate: async () => ({ quota: 1024, usage: 1023 }) },
    });
    const job = {
      ...target,
      fromId: scopeId,
      created: 1,
      expires: 2,
      accepted: true,
      nickname: 'bob',
      upload: false,
      next: 0,
      manifest: {
        type: 'chat.attachment' as const,
        id: crypto.randomUUID(),
        caption: '',
        sizes: [1000],
        blocks: [{ key: '', sha256: '', iv: '' }],
      },
    };

    // When
    const receive = transferBlocks(
      identity,
      job,
      new AbortController().signal,
      vi.fn(),
    );

    // Then
    await expect(receive).rejects.toMatchObject({ name: 'QuotaExceededError' });
    expect(fetch).not.toHaveBeenCalled();
    expect(job.next).toBe(0);
  });

  it('consente il trasferimento se il browser non fornisce una stima', async () => {
    // Given
    vi.stubGlobal('navigator', {
      storage: {
        estimate: async () => {
          throw new Error();
        },
      },
    });

    // When
    const estimated = await estimateStorage();

    // Then
    expect(estimated).toBeUndefined();
  });
});
