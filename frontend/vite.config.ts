import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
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
  writeBundle({ dir }) {
    if (!dir) throw new Error('Missing output directory');
    const assets = [
      '/index.html',
      '/manifest.webmanifest',
      '/heic-licenses.txt',
    ];
    for (const folder of ['assets', 'icons']) {
      for (const file of readdirSync(join(dir, folder), {
        withFileTypes: true,
      })) {
        if (file.isFile() && !file.name.endsWith('.map'))
          assets.push(`/${folder}/${file.name}`);
      }
    }
    // The development worker handles push only. Production gets an allowlist
    // of this build's static files, including deferred components and WASM.
    const source = readFileSync(
      new URL('./public/sw.js', import.meta.url),
      'utf8',
    );
    writeFileSync(
      join(dir, 'sw.js'),
      `self.appShell = ${JSON.stringify({ buildId, assets })};\n${source}`,
    );
  },
});

// https://vite.dev/config/
export default defineConfig(({ command }) => {
  const appVersion = readAppVersion();
  const buildId =
    command === 'build' ? `${appVersion}-${Date.now()}` : `${appVersion}-dev`;

  return {
    plugins: [react(), versionManifestPlugin(appVersion, buildId)],
    define: {
      __APP_BUILD_ID__: JSON.stringify(buildId),
    },
    worker: { format: 'es' },
    build: {
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                name: 'vendor-react',
                test: /[\\/]node_modules[\\/](react|react-dom|scheduler|@reduxjs[\\/]toolkit|react-redux|redux|immer|reselect)[\\/]/,
                priority: 30,
              },
              {
                name: 'vendor-radix',
                test: /[\\/]node_modules[\\/](radix-ui|@radix-ui)[\\/]/,
                priority: 25,
              },
              {
                name: 'vendor-icons',
                test: /[\\/]node_modules[\\/]lucide-react[\\/]/,
                priority: 20,
              },
              {
                name: 'vendor-zoom',
                test: /[\\/]node_modules[\\/]react-zoom-pan-pinch[\\/]/,
                priority: 20,
              },
              {
                name: 'vendor-qr',
                test: /[\\/]node_modules[\\/]uqr[\\/]/,
                priority: 20,
              },
            ],
          },
        },
      },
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
        '/ws': { target: 'http://localhost:3000', ws: true },
        '/api': { target: 'http://localhost:3000' },
      },
    },
  };
});
