import {
  MAX_GROUP_ROLE_CHANGES,
  MAX_GROUP_ROLE_CHANGES_PER_FRAME,
} from '../../../domain/ruoliGruppo';
import { describe, expect, it } from 'vitest';
import {
  MAX_ACTIVE_GROUPS,
  MAX_GROUP_MEMBERS,
  MAX_GROUP_NAME_LENGTH,
  MAX_GROUP_PENDING_INVITES,
  MAX_GROUP_REVOCATIONS,
  MAX_GROUP_REVOCATIONS_PER_FRAME,
  MIN_GROUP_NAME_LENGTH,
} from '../../../domain/gruppi';
import {
  MAX_GROUP_CALL_PARTICIPANTS,
  MAX_MESSAGE_LENGTH,
  MAX_PINNED_MESSAGES_PER_CHAT,
  MAX_VOICE_BLOB_BYTES,
  VOICE_BLOB_TTL_SECS,
} from '../../../domain/messaggi';
import {
  MASSIMO_BLOCCHI_PER_IDENTITA,
  MAX_RECONNECT_RECEIPTS,
  MAX_RECONNECT_RECEIPTS_PER_FRAME,
} from '../../../domain/relazioni';
import {
  MAX_PAIRING_PREKEY_BYTES,
  PAIRING_PREKEY_TTL_SECS,
} from '../../../domain/sincronizzazioneDispositivi';
import {
  HYBRID_PUBLIC_KEY_BYTES,
  HYBRID_SIGNATURE_BYTES,
} from '../../protocol/protocolAdapter';
import {
  MAX_OFFLINE_PAYLOAD_BYTES,
  MAX_RELAY_BODY_BYTES,
  MAX_WS_FRAME_BYTES,
  parseRelayFrame,
  PROTOCOL_VERSION,
  RELAY_ERROR_LABELS,
} from '../relayFrame';

type FsModule = {
  existsSync: (filePath: string) => boolean;
  readFileSync: (filePath: string, encoding: 'utf8') => string;
};

type PathModule = {
  resolve: (...segments: string[]) => string;
};

type GoldenLimits = {
  maxMessageLength: number;
  maxReconnectReceipts: number;
  maxReconnectReceiptsPerFrame: number;
  maxBlocksPerIdentity: number;
  groupNameMin: number;
  groupNameMax: number;
  maxActiveGroups: number;
  maxGroupMembers: number;
  maxGroupPendingInvites: number;
  maxGroupRevocations: number;
  maxGroupRoleChanges: number;
  maxGroupRoleChangesPerFrame: number;
  maxGroupRevocationsPerFrame: number;
  wsCloseDeviceRevokedCode: number;
  wsCloseDeviceRevokedReason: string;
  wsCloseSessionReplacedReason: string;
  maxVoiceBlobBytes: number;
  voiceBlobTtlSecs: number;
  maxGroupCallParticipants: number;
  maxPinnedMessagesPerChat: number;
  hybridPublicKeyBytes: number;
  hybridSignatureBytes: number;
  maxRelayBodyBytes: number;
  maxOfflinePayloadBytes: number;
  maxWsFrameBytes: number;
  maxPairingPrekeyBytes: number;
  pairingPrekeyTtlSecs: number;
};

type GoldenFrameEntry = {
  name: string;
  expectedType: string;
  json: Record<string, unknown>;
};

type WireV5GoldenContract = {
  version: number;
  limits: GoldenLimits;
  errorCodes: string[];
  clientFrames: GoldenFrameEntry[];
  serverFrames: GoldenFrameEntry[];
};

const loadNodeModules = async (): Promise<{
  fs: FsModule;
  path: PathModule;
}> => {
  const fsSpecifier = 'node:fs';
  const pathSpecifier = 'node:path';
  const [fs, path] = (await Promise.all([
    import(/* @vite-ignore */ fsSpecifier),
    import(/* @vite-ignore */ pathSpecifier),
  ])) as [FsModule, PathModule];
  return { fs, path };
};

const readExistingFile = async (
  candidateRelativePaths: readonly string[],
): Promise<string> => {
  const { fs, path } = await loadNodeModules();
  const cwd = (
    globalThis as unknown as { process: { cwd: () => string } }
  ).process.cwd();
  const candidates = candidateRelativePaths.map(relativePath =>
    path.resolve(cwd, relativePath),
  );
  const resolved = candidates.find(candidate => fs.existsSync(candidate));
  if (!resolved) {
    throw new Error(
      `Could not locate any of [${candidateRelativePaths.join(', ')}] from ${cwd}`,
    );
  }
  return fs.readFileSync(resolved, 'utf8');
};

const loadGoldenContract = async (): Promise<WireV5GoldenContract> => {
  const raw = await readExistingFile([
    '../protocol/contracts/wire_v5_golden.json',
    'protocol/contracts/wire_v5_golden.json',
  ]);
  return JSON.parse(raw) as WireV5GoldenContract;
};

const loadRelayConnectionSource = async (): Promise<string> =>
  readExistingFile([
    'src/infrastructure/relay/relayConnection.ts',
    'frontend/src/infrastructure/relay/relayConnection.ts',
  ]);

const extractEmittedClientWireTypes = (source: string): Set<string> => {
  const emitted = new Set<string>();
  for (const match of source.matchAll(
    /\b(?:send|sendGroup|sendCall)\(\s*['"]([^'"]+)['"]/g,
  )) {
    emitted.add(match[1]);
  }
  for (const match of source.matchAll(/\btype:\s*['"]([^'"]+)['"]/g)) {
    emitted.add(match[1]);
  }
  return emitted;
};

describe('Cross-language Wire v5 Golden Contract (Frontend)', () => {
  it('parsa tutti i 62 serverFrames del contratto golden v5 in FrameRelay tipizzati', async () => {
    // Given: il contratto golden v5 condiviso con il backend Rust
    const golden = await loadGoldenContract();
    const seenTypes = new Set<string>();

    // When: ogni entry di serverFrames viene serializzata e passata a parseRelayFrame
    const parsedFrames = golden.serverFrames.map(entry => {
      expect(
        entry.name.trim().length,
        `Nome vuoto per ${entry.expectedType}`,
      ).toBeGreaterThan(0);
      expect(
        entry.json.v,
        `Versione v non valida per ${entry.expectedType}`,
      ).toBe(PROTOCOL_VERSION);
      expect(entry.json.type, `Campo type incoerente per ${entry.name}`).toBe(
        entry.expectedType,
      );
      expect(
        seenTypes.has(entry.expectedType),
        `Server frame duplicato nel contratto golden: ${entry.expectedType}`,
      ).toBe(false);
      seenTypes.add(entry.expectedType);

      const parsed = parseRelayFrame(JSON.stringify(entry.json));
      return { entry, parsed };
    });

    // Then: tutti e 62 i serverFrames producono un RelayFrame definito e tipizzato
    expect(golden.version).toBe(5);
    expect(golden.serverFrames).toHaveLength(62);
    expect(seenTypes.size).toBe(62);
    for (const { entry, parsed } of parsedFrames) {
      expect(
        parsed,
        `parseRelayFrame ha restituito undefined per '${entry.expectedType}' (${entry.name})`,
      ).toBeDefined();
      expect(
        parsed.tipo.trim().length,
        `tipo vuoto per '${entry.expectedType}'`,
      ).toBeGreaterThan(0);
    }
  });

  it('mappa tutti i 15 errorCodes del contratto golden in RELAY_ERROR_LABELS con etichette italiane non vuote', async () => {
    // Given: la lista esaustiva dei 15 codici errore nel contratto golden e la mappa frontend
    const golden = await loadGoldenContract();
    const uniqueGoldenCodes = new Set(golden.errorCodes);

    // When: si confrontano i codici errore del contratto con le chiavi di RELAY_ERROR_LABELS
    const frontendErrorCodes = Object.keys(RELAY_ERROR_LABELS).sort();
    const sortedGoldenCodes = [...golden.errorCodes].sort();

    // Then: tutti i 15 codici esistono in RELAY_ERROR_LABELS con testo italiano non vuoto e senza drift
    expect(golden.errorCodes).toHaveLength(15);
    expect(uniqueGoldenCodes.size).toBe(15);
    for (const code of golden.errorCodes) {
      expect(
        Object.hasOwn(RELAY_ERROR_LABELS, code),
        `Manca etichetta italiana in RELAY_ERROR_LABELS per '${code}'`,
      ).toBe(true);
      const label = RELAY_ERROR_LABELS[code];
      expect(
        typeof label === 'string' && label.trim().length > 0,
        `Etichetta vuota o non valida in RELAY_ERROR_LABELS per '${code}'`,
      ).toBe(true);
    }
    expect(frontendErrorCodes).toEqual(sortedGoldenCodes);
  });

  it('allinea tutti i 27 limiti condivisi e motivi di chiusura WebSocket tra contratto golden v5 e frontend', async () => {
    // Given: i limiti del contratto golden v5, le costanti di dominio/adapter TS e relayConnection.ts
    const [golden, relayConnectionSource] = await Promise.all([
      loadGoldenContract(),
      loadRelayConnectionSource(),
    ]);

    // When: si estraggono i 27 limiti dal contratto golden
    const { limits } = golden;

    // Then: tutte e 27 le voci del contratto coincidono con le costanti TS e la gestione close in relayConnection.ts
    expect(Object.keys(limits)).toHaveLength(27);
    expect(limits.maxMessageLength).toBe(MAX_MESSAGE_LENGTH);
    expect(limits.maxReconnectReceipts).toBe(MAX_RECONNECT_RECEIPTS);
    expect(limits.maxReconnectReceiptsPerFrame).toBe(
      MAX_RECONNECT_RECEIPTS_PER_FRAME,
    );
    expect(limits.maxBlocksPerIdentity).toBe(MASSIMO_BLOCCHI_PER_IDENTITA);
    expect(limits.groupNameMin).toBe(MIN_GROUP_NAME_LENGTH);
    expect(limits.groupNameMax).toBe(MAX_GROUP_NAME_LENGTH);
    expect(limits.maxActiveGroups).toBe(MAX_ACTIVE_GROUPS);
    expect(limits.maxGroupMembers).toBe(MAX_GROUP_MEMBERS);
    expect(limits.maxGroupPendingInvites).toBe(MAX_GROUP_PENDING_INVITES);
    expect(limits.maxGroupRevocations).toBe(MAX_GROUP_REVOCATIONS);
    expect(limits.maxGroupRoleChanges).toBe(MAX_GROUP_ROLE_CHANGES);
    expect(limits.maxGroupRoleChangesPerFrame).toBe(
      MAX_GROUP_ROLE_CHANGES_PER_FRAME,
    );
    expect(limits.maxGroupRevocationsPerFrame).toBe(
      MAX_GROUP_REVOCATIONS_PER_FRAME,
    );
    expect(limits.maxVoiceBlobBytes).toBe(MAX_VOICE_BLOB_BYTES);
    expect(limits.voiceBlobTtlSecs).toBe(VOICE_BLOB_TTL_SECS);
    expect(limits.maxGroupCallParticipants).toBe(MAX_GROUP_CALL_PARTICIPANTS);
    expect(limits.maxPinnedMessagesPerChat).toBe(MAX_PINNED_MESSAGES_PER_CHAT);
    expect(limits.hybridPublicKeyBytes).toBe(HYBRID_PUBLIC_KEY_BYTES);
    expect(limits.hybridSignatureBytes).toBe(HYBRID_SIGNATURE_BYTES);
    expect(limits.maxRelayBodyBytes).toBe(MAX_RELAY_BODY_BYTES);
    expect(limits.maxOfflinePayloadBytes).toBe(MAX_OFFLINE_PAYLOAD_BYTES);
    expect(limits.maxWsFrameBytes).toBe(MAX_WS_FRAME_BYTES);
    expect(limits.maxPairingPrekeyBytes).toBe(MAX_PAIRING_PREKEY_BYTES);
    expect(limits.pairingPrekeyTtlSecs).toBe(PAIRING_PREKEY_TTL_SECS);

    expect(relayConnectionSource).toContain(
      `closeCode === ${limits.wsCloseDeviceRevokedCode}`,
    );
    expect(relayConnectionSource).toContain(
      `closeReason === '${limits.wsCloseDeviceRevokedReason}'`,
    );
    expect(relayConnectionSource).toContain(
      `closeReason === '${limits.wsCloseSessionReplacedReason}'`,
    );
  });

  it('copre in relayConnection.ts tutti e soli i 42 tipi unici di clientFrames del contratto golden v5', async () => {
    // Given: i 42 clientFrames del contratto golden v5 e il sorgente di relayConnection.ts
    const [golden, relayConnectionSource] = await Promise.all([
      loadGoldenContract(),
      loadRelayConnectionSource(),
    ]);
    const uniqueClientTypes = new Set<string>();

    // When: si raccolgono i tipi client dal contratto golden e quelli emessi da relayConnection.ts
    for (const entry of golden.clientFrames) {
      expect(
        entry.name.trim().length,
        `Nome vuoto per client frame ${entry.expectedType}`,
      ).toBeGreaterThan(0);
      expect(
        entry.json.v,
        `Versione v non valida per client frame ${entry.expectedType}`,
      ).toBe(PROTOCOL_VERSION);
      expect(entry.json.type, `Campo type incoerente per ${entry.name}`).toBe(
        entry.expectedType,
      );
      uniqueClientTypes.add(entry.expectedType);
    }
    const emittedClientTypes = extractEmittedClientWireTypes(
      relayConnectionSource,
    );

    // Then: esistono esattamente 42 tipi unici e ogni tipo è presente ed emesso in relayConnection.ts
    expect(golden.clientFrames).toHaveLength(42);
    expect(uniqueClientTypes.size).toBe(42);
    for (const wireType of uniqueClientTypes) {
      expect(
        relayConnectionSource.includes(`'${wireType}'`) ||
          relayConnectionSource.includes(`"${wireType}"`),
        `Tipo client '${wireType}' assente da relayConnection.ts`,
      ).toBe(true);
      expect(
        emittedClientTypes.has(wireType),
        `Tipo client '${wireType}' non emesso da relayConnection.ts`,
      ).toBe(true);
    }
    expect([...emittedClientTypes].sort()).toEqual(
      [...uniqueClientTypes].sort(),
    );
  });
});

it('verifica la delega golden firmata in Rust e rifiuta azioni o revisioni alterate', async () => {
  // Given
  const { initProtocolForTest } =
    await import('../../protocol/initProtocolForTest');
  initProtocolForTest();
  const { verificaCambiRuolo } = await import('../../protocol/ruoliGruppo');
  const contract = await loadGoldenContract();
  const example = contract.serverFrames.find(
    f => f.expectedType === 'group.roles.updated',
  )!;
  const frame = parseRelayFrame(JSON.stringify(example.json));
  if (frame.tipo !== 'ruoli-gruppo-aggiornati')
    throw new Error('Ruoli mancanti');
  const [change] = frame.cambi;
  // When
  const roles = verificaCambiRuolo(
    frame.groupId,
    change.proprietario.id,
    undefined,
    frame.cambi,
  );
  // Then
  expect(roles?.amministratori[change.destinatario.id]).toBe(1);
  expect(
    verificaCambiRuolo(frame.groupId, change.proprietario.id, undefined, [
      { ...change, azione: 'transfer' },
    ]),
  ).toBeUndefined();
  expect(
    verificaCambiRuolo(frame.groupId, change.proprietario.id, undefined, [
      { ...change, revisione: 2 },
    ]),
  ).toBeUndefined();
});
