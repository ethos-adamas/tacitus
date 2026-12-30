import { test as base } from '@playwright/test';
import { mkdtemp, rename, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type Preview = {
  url: string;
  publish: (dist: string) => Promise<void>;
};

// Each browser origin keeps its relay, local data and service worker through upgrades.
const serve = async (
  { bundle }: { bundle: string },
  provide: (app: Preview) => Promise<void>,
) => {
  const { preview } = await import('vite');
  // Independent local runners may use separate relays, just as on CI.
  const port = Number(process.env.TACITUS_TEST_RELAY_PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65_535)
    throw new Error('Porta relay non valida');
  const target = `http://127.0.0.1:${port}`;
  const root = await mkdtemp(join(tmpdir(), 'tacitus-origin-'));
  const dist = join(root, 'dist');
  const publish = async (version: string) => {
    const next = join(root, 'next');
    await symlink(version, next, 'junction');
    await rename(next, dist);
  };
  try {
    await publish(bundle);
    const server = await preview({
      build: { outDir: dist },
      preview: {
        host: '127.0.0.1',
        port: 0,
        proxy: { '/api': { target }, '/ws': { target, ws: true } },
        headers: { 'Cache-Control': 'no-cache' },
      },
      logLevel: 'error',
    });
    try {
      const address = server.httpServer.address();
      if (!address || typeof address === 'string')
        throw Error('Anteprima non disponibile');
      await provide({ url: `http://127.0.0.1:${address.port}`, publish });
    } finally {
      await server.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

export const test = base.extend<
  { app: Preview; otherApp: Preview },
  { bundle: string }
>({
  // Playwright's dev server has already built the protocol before workers start.
  bundle: [
    async ({ browserName }, provide) => {
      const { build } = await import('vite');
      const outDir = await mkdtemp(
        join(tmpdir(), `tacitus-${browserName}-build-`),
      );
      try {
        await build({ build: { outDir }, logLevel: 'error' });
        await provide(outDir);
      } finally {
        await rm(outDir, { recursive: true, force: true });
      }
    },
    { scope: 'worker' },
  ],
  app: serve,
  otherApp: serve,
  baseURL: async ({ app }, provide) => provide(app.url),
});
