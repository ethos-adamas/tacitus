import { readFileSync } from 'node:fs';
import { type Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';

const readAppVersion = (): string => {
  const raw = readFileSync(new URL('./package.json', import.meta.url), 'utf8');
  const parsed: unknown = JSON.parse(raw);
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('version' in parsed) ||
    typeof parsed.version !== 'string' ||
    !parsed.version.trim()
  ) {
    throw new Error('Missing valid version in frontend/package.json');
  }
  return parsed.version.trim();
};

const versionManifestPlugin = (version: string, buildId: string): Plugin => ({
  name: 'tacitus-version-manifest',
  apply: 'build',
  generateBundle() {
    this.emitFile({
      type: 'asset',
      fileName: 'version.json',
      source: `${JSON.stringify({ version, buildId }, null, 2)}\n`,
    });
  },
});

// https://vite.dev/config/
export default defineConfig(({ command }) => {
  const appVersion = readAppVersion();
  const buildId =
    command === 'build' ? `${appVersion}-${Date.now()}` : `${appVersion}-dev`;

  return {
    plugins: [
      react(),
      tailwindcss(),
      versionManifestPlugin(appVersion, buildId),
    ],
    define: {
      __APP_BUILD_ID__: JSON.stringify(buildId),
    },
    resolve: {
      alias: [
        {
          find: '@',
          replacement: fileURLToPath(new URL('./src', import.meta.url)),
        },
        {
          find: /^@changelog(\?.*)?$/,
          replacement: `${fileURLToPath(
            new URL('../CHANGELOG.md', import.meta.url),
          )}$1`,
        },
      ],
    },
    test: {
      environment: 'jsdom',
      include: ['src/**/__test__/*.test.{ts,tsx}'],
    },
    server: {
      fs: {
        allow: ['..'],
      },
      proxy: {
        '/ws': { target: 'ws://localhost:3000', ws: true },
      },
    },
  };
});
