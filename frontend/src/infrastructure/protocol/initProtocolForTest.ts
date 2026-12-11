import { initProtocolSync } from './protocolAdapter';

let cachedWasmBytes: Uint8Array | undefined;

const loadWasmBytes = (): Uint8Array => {
  if (cachedWasmBytes) return cachedWasmBytes;
  const proc = (
    globalThis as {
      process?: {
        cwd: () => string;
        getBuiltinModule: (id: string) => {
          existsSync: (path: string) => boolean;
          readFileSync: (path: string) => Uint8Array;
        };
      };
    }
  ).process;
  if (!proc) throw new Error('Node process unavailable in test.');
  const fs = proc.getBuiltinModule('node:fs');
  const localPath = `${proc.cwd()}/src/generated/tacitus_protocol_bg.wasm`;
  const wasmPath = fs.existsSync(localPath)
    ? localPath
    : `${proc.cwd()}/frontend/src/generated/tacitus_protocol_bg.wasm`;
  cachedWasmBytes = new Uint8Array(fs.readFileSync(wasmPath));
  return cachedWasmBytes;
};

export const initProtocolForTest = (): void => {
  initProtocolSync({ module: loadWasmBytes() });
};
