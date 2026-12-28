import { describe, expect, it } from 'vitest';

type DirentLike = {
  name: string;
  isDirectory: () => boolean;
  isFile: () => boolean;
};

type FsModule = {
  existsSync: (filePath: string) => boolean;
  readdirSync: (
    dirPath: string,
    options: { withFileTypes: true },
  ) => DirentLike[];
  readFileSync: (filePath: string, encoding: 'utf8') => string;
  statSync: (filePath: string) => { size: number };
};

type PathModule = {
  dirname: (filePath: string) => string;
  join: (...segments: string[]) => string;
  relative: (from: string, to: string) => string;
  resolve: (...segments: string[]) => string;
  sep: string;
};

type WalkResult = {
  files: string[];
  directories: string[];
};

type ModuleSpecifier = {
  specifier: string;
  kind: 'static' | 'dynamic' | 'require';
};

const SELF_RELATIVE_PATH = 'src/__test__/architectureFitness.test.ts';

const FORBIDDEN_DOMAIN_IMPORT_PATTERNS = [
  /^\.\.\/application(?:\/|$)/,
  /^\.\.\/infrastructure(?:\/|$)/,
  /^\.\.\/ui(?:\/|$)/,
  /^\.\.\/generated(?:\/|$)/,
  /^@\/(?:application|infrastructure|ui|generated)(?:\/|$)/,
  /^react(?:\/|$)/,
  /^react-dom(?:\/|$)/,
  /^@reduxjs\/toolkit(?:\/|$)/,
  /^react-redux(?:\/|$)/,
  /^radix-ui(?:\/|$)/,
  /^@radix-ui(?:\/|$)/,
] as const;

const FORBIDDEN_GENERIC_NAMES = new Set([
  'utils',
  'common',
  'constants',
  'helpers',
]);

const BANNED_PACKAGES = [
  '@tauri-apps',
  'react-dropzone',
  'class-variance-authority',
  'clsx',
  'tailwind-merge',
  'tailwindcss',
] as const;

const CONVERSATION_FILES = [
  'src/ui/conversation/Conversation.tsx',
  'src/ui/groups/GroupConversation.tsx',
  'src/ui/conversation/SavedMessagesConversation.tsx',
  'src/ui/conversation/ConversationShell.tsx',
  'src/ui/conversation/MessageBubbleRow.tsx',
] as const;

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

const toPosix = (filePath: string, sep: string): string =>
  sep === '/' ? filePath : filePath.split(sep).join('/');

const resolveFrontendRoot = (fs: FsModule, path: PathModule): string => {
  const cwd = (
    globalThis as unknown as { process: { cwd: () => string } }
  ).process.cwd();
  const candidates = [cwd, path.resolve(cwd, 'frontend')];
  const found = candidates.find(
    candidate =>
      fs.existsSync(path.join(candidate, 'package.json')) &&
      fs.existsSync(path.join(candidate, 'src')),
  );
  if (!found) {
    throw new Error(`Could not locate frontend root directory from ${cwd}`);
  }
  return found;
};

const walkDirectory = (
  fs: FsModule,
  path: PathModule,
  rootDir: string,
  subDir: string,
): WalkResult => {
  const files: string[] = [];
  const directories: string[] = [];

  const visit = (currentDir: string) => {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const relPath = toPosix(path.relative(rootDir, fullPath), path.sep);
      if (entry.isDirectory()) {
        directories.push(relPath);
        visit(fullPath);
      } else if (entry.isFile()) {
        files.push(relPath);
      }
    }
  };

  visit(path.join(rootDir, subDir));
  files.sort();
  directories.sort();
  return { files, directories };
};

const isTestFile = (relPath: string): boolean =>
  relPath.includes('/__test__/') ||
  /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(relPath);

const isTsOrTsxFile = (relPath: string): boolean => /\.[jt]sx?$/.test(relPath);

const isGeneratedFile = (relPath: string): boolean =>
  relPath.startsWith('src/generated/');

const stripJsComments = (source: string): string =>
  source.replace(
    /\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g,
    match => {
      if (match.startsWith('/*')) {
        return match.replace(/[^\n]/g, ' ');
      }
      if (match.startsWith('//')) {
        return '';
      }
      return match;
    },
  );

const stripJsCommentsAndStrings = (source: string): string =>
  source.replace(
    /\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g,
    match => match.replace(/[^\n]/g, ' '),
  );

const extractModuleSpecifiers = (source: string): ModuleSpecifier[] => {
  const withoutComments = stripJsComments(source);
  const specifiers: ModuleSpecifier[] = [];

  const sideEffectImportPattern = /\bimport\s+['"]([^'"]+)['"]/g;
  for (const match of withoutComments.matchAll(sideEffectImportPattern)) {
    specifiers.push({ specifier: match[1], kind: 'static' });
  }

  const fromImportPattern = /\bimport\s+[^;=]*?\bfrom\s*['"]([^'"]+)['"]/g;
  for (const match of withoutComments.matchAll(fromImportPattern)) {
    specifiers.push({ specifier: match[1], kind: 'static' });
  }

  const reExportPattern =
    /\bexport\s+(?:type\s+)?(?:\*(?:\s+as\s+[A-Za-z_$][\w$]*)?|\{[^}]*\})\s*from\s*['"]([^'"]+)['"]/g;
  for (const match of withoutComments.matchAll(reExportPattern)) {
    specifiers.push({ specifier: match[1], kind: 'static' });
  }

  const dynamicImportPattern =
    /(?<!\btypeof\s+)\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const match of withoutComments.matchAll(dynamicImportPattern)) {
    specifiers.push({ specifier: match[1], kind: 'dynamic' });
  }

  const requirePattern = /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const match of withoutComments.matchAll(requirePattern)) {
    specifiers.push({ specifier: match[1], kind: 'require' });
  }

  return specifiers;
};

const resolveImportTarget = (
  path: PathModule,
  frontendRoot: string,
  importerRelPath: string,
  specifier: string,
): string | undefined => {
  if (specifier.startsWith('@/')) {
    return `src/${specifier.slice(2)}`;
  }
  if (!specifier.startsWith('.')) {
    return undefined;
  }
  const importerDir = path.dirname(path.join(frontendRoot, importerRelPath));
  const resolvedAbs = path.resolve(importerDir, specifier);
  return toPosix(path.relative(frontendRoot, resolvedAbs), path.sep);
};

const fileStem = (relPath: string): string => {
  const base = relPath.slice(relPath.lastIndexOf('/') + 1);
  const firstDot = base.indexOf('.');
  return (firstDot === -1 ? base : base.slice(0, firstDot)).toLowerCase();
};

const dirBasename = (relPath: string): string =>
  relPath.slice(relPath.lastIndexOf('/') + 1).toLowerCase();

const MAX_CALL_SUBSYSTEM_FILE_LOC = 900;
const MAX_WASM_BINARY_BYTES = 665_600;

const resolveExistingProductionTarget = (
  resolvedBase: string,
  productionFileSet: ReadonlySet<string>,
): string | undefined => {
  const normalized = resolvedBase.replace(/\.js$/, '');
  const candidates = [
    resolvedBase,
    `${normalized}.ts`,
    `${normalized}.tsx`,
    `${normalized}/index.ts`,
    `${normalized}/index.tsx`,
  ];
  return candidates.find(candidate => productionFileSet.has(candidate));
};

const findStronglyConnectedCycles = (
  adjacency: ReadonlyMap<string, readonly string[]>,
): string[][] => {
  let currentIndex = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];

  const strongConnect = (node: string): void => {
    indices.set(node, currentIndex);
    lowlink.set(node, currentIndex);
    currentIndex += 1;
    stack.push(node);
    onStack.add(node);

    for (const neighbor of adjacency.get(node) ?? []) {
      if (neighbor === node) {
        cycles.push([node, node]);
      }
      if (!indices.has(neighbor)) {
        strongConnect(neighbor);
        lowlink.set(node, Math.min(lowlink.get(node)!, lowlink.get(neighbor)!));
      } else if (onStack.has(neighbor)) {
        lowlink.set(node, Math.min(lowlink.get(node)!, indices.get(neighbor)!));
      }
    }

    if (lowlink.get(node) === indices.get(node)) {
      const component: string[] = [];
      while (stack.length > 0) {
        const member = stack.pop()!;
        onStack.delete(member);
        component.push(member);
        if (member === node) break;
      }
      if (component.length > 1) {
        component.sort();
        cycles.push(component);
      }
    }
  };

  for (const node of adjacency.keys()) {
    if (!indices.has(node)) {
      strongConnect(node);
    }
  }
  return cycles;
};

describe('Automated Architectural Fitness Functions (Frontend)', () => {
  it('Fitness 1 — mantiene chiuso il layer domain/ senza dipendenze verso application, infrastructure, ui, generated o framework', async () => {
    // Given: tutti i file sorgente non-test sotto frontend/src/domain/
    const { fs, path } = await loadNodeModules();
    const frontendRoot = resolveFrontendRoot(fs, path);
    const { files } = walkDirectory(fs, path, frontendRoot, 'src/domain');
    const productionDomainFiles = files.filter(
      relPath => isTsOrTsxFile(relPath) && !isTestFile(relPath),
    );

    // When: si analizzano tutti gli import di ciascun modulo di dominio
    const violations: string[] = [];
    for (const relPath of productionDomainFiles) {
      const content = fs.readFileSync(path.join(frontendRoot, relPath), 'utf8');
      for (const { specifier } of extractModuleSpecifiers(content)) {
        const matchesForbiddenPattern = FORBIDDEN_DOMAIN_IMPORT_PATTERNS.some(
          pattern => pattern.test(specifier),
        );
        const resolved = resolveImportTarget(
          path,
          frontendRoot,
          relPath,
          specifier,
        );
        const escapesDomain =
          resolved !== undefined && !resolved.startsWith('src/domain/');
        if (matchesForbiddenPattern || escapesDomain) {
          violations.push(`${relPath} -> '${specifier}'`);
        }
      }
    }

    // Then: nessun file di dominio importa layer esterni o librerie UI/Redux/WASM
    expect(productionDomainFiles.length).toBeGreaterThan(0);
    expect(violations).toEqual([]);
  });

  it('Fitness 2 — garantisce la direzione aciclica di infrastructure/persistence/ senza dipendenze su application/store o identityProvider', async () => {
    // Given: tutti i file sorgente non-test sotto frontend/src/infrastructure/persistence/
    const { fs, path } = await loadNodeModules();
    const frontendRoot = resolveFrontendRoot(fs, path);
    const { files } = walkDirectory(
      fs,
      path,
      frontendRoot,
      'src/infrastructure/persistence',
    );
    const persistenceFiles = files.filter(
      relPath => isTsOrTsxFile(relPath) && !isTestFile(relPath),
    );

    // When: si ispezionano tutti gli import dei moduli di persistenza
    const violations: string[] = [];
    for (const relPath of persistenceFiles) {
      const content = fs.readFileSync(path.join(frontendRoot, relPath), 'utf8');
      for (const { specifier } of extractModuleSpecifiers(content)) {
        const resolved = resolveImportTarget(
          path,
          frontendRoot,
          relPath,
          specifier,
        );
        const importsStore =
          specifier.includes('application/store') ||
          (resolved?.startsWith('src/application/store') ?? false);
        const importsIdentityProvider =
          specifier.includes('identityProvider') ||
          (resolved?.includes('identityProvider') ?? false);
        if (importsStore || importsIdentityProvider) {
          violations.push(`${relPath} -> '${specifier}'`);
        }
      }
    }

    // Then: zero cicli o import verso application/store o identityProvider
    expect(persistenceFiles.length).toBeGreaterThan(0);
    expect(violations).toEqual([]);
  });

  it('Fitness 3 — isola il binding WASM generated/tacitus_protocol dietro il singolo seam infrastructure/protocol/', async () => {
    // Given: tutti i file TS/TSX (produzione e test) sotto frontend/src/
    const { fs, path } = await loadNodeModules();
    const frontendRoot = resolveFrontendRoot(fs, path);
    const { files } = walkDirectory(fs, path, frontendRoot, 'src');
    const codeFiles = files.filter(
      relPath => isTsOrTsxFile(relPath) && !isGeneratedFile(relPath),
    );

    // When: si controllano gli import di generated/tacitus_protocol in tutto frontend/src/
    const violations: string[] = [];
    let adapterImportsWasm = false;
    for (const relPath of codeFiles) {
      const content = fs.readFileSync(path.join(frontendRoot, relPath), 'utf8');
      for (const { specifier } of extractModuleSpecifiers(content)) {
        const resolved = resolveImportTarget(
          path,
          frontendRoot,
          relPath,
          specifier,
        );
        const targetsWasm =
          specifier.includes('generated/tacitus_protocol') ||
          (resolved?.startsWith('src/generated/tacitus_protocol') ?? false);
        if (!targetsWasm) continue;

        if (relPath.startsWith('src/infrastructure/protocol/')) {
          adapterImportsWasm = true;
        } else {
          violations.push(`${relPath} -> '${specifier}'`);
        }
      }
    }

    // Then: solo infrastructure/protocol/ importa generated/tacitus_protocol
    expect(adapterImportsWasm).toBe(true);
    expect(violations).toEqual([]);
  });

  it('Fitness 4 — isola generazione e lettura QR, radix-ui e ui/kit/vendor ed esclude i pacchetti banditi', async () => {
    // Given: package.json e tutti i file sotto frontend/src/
    const { fs, path } = await loadNodeModules();
    const frontendRoot = resolveFrontendRoot(fs, path);
    const packageJsonRaw = fs.readFileSync(
      path.join(frontendRoot, 'package.json'),
      'utf8',
    );
    const { files } = walkDirectory(fs, path, frontendRoot, 'src');
    const codeFiles = files.filter(
      relPath => isTsOrTsxFile(relPath) && !isGeneratedFile(relPath),
    );

    // When: si verificano gli import dei pacchetti e il caricamento su richiesta del lettore QR
    const uqrViolations: string[] = [];
    const qrDecoderImports: string[] = [];
    const radixViolations: string[] = [];
    const vendorViolations: string[] = [];
    const bannedPackageViolations: string[] = [];
    let qrAdapterImportsUqr = false;
    let kitImportsRadix = false;

    for (const relPath of codeFiles) {
      const content = fs.readFileSync(path.join(frontendRoot, relPath), 'utf8');
      const specifiers = extractModuleSpecifiers(content);

      for (const { specifier, kind } of specifiers) {
        const resolved = resolveImportTarget(
          path,
          frontendRoot,
          relPath,
          specifier,
        );

        const isUqr = specifier === 'uqr' || specifier.startsWith('uqr/');
        if (isUqr) {
          if (relPath === 'src/ui/kit/QrCode.tsx') {
            qrAdapterImportsUqr = true;
          } else if (
            relPath !== 'src/ui/kit/__test__/QrCode.test.tsx' &&
            (!isTestFile(relPath) || kind === 'static')
          ) {
            uqrViolations.push(`${relPath} -> '${specifier}'`);
          }
        }

        if (
          !isTestFile(relPath) &&
          (specifier === 'jsqr' || specifier.startsWith('jsqr/'))
        ) {
          qrDecoderImports.push(`${relPath} (${kind})`);
        }

        const isRadix =
          specifier === 'radix-ui' ||
          specifier.startsWith('radix-ui/') ||
          specifier.startsWith('@radix-ui/');
        if (isRadix) {
          if (relPath.startsWith('src/ui/kit/')) {
            kitImportsRadix = true;
          } else {
            radixViolations.push(`${relPath} -> '${specifier}'`);
          }
        }

        const isKitVendor =
          specifier.includes('ui/kit/vendor/') ||
          (resolved?.startsWith('src/ui/kit/vendor/') ?? false);
        if (isKitVendor && !relPath.startsWith('src/ui/kit/')) {
          vendorViolations.push(`${relPath} -> '${specifier}'`);
        }
      }
    }

    for (const banned of BANNED_PACKAGES) {
      if (packageJsonRaw.includes(banned)) {
        bannedPackageViolations.push(`package.json -> '${banned}'`);
      }
    }
    for (const relPath of files) {
      if (isGeneratedFile(relPath) || relPath === SELF_RELATIVE_PATH) continue;
      const content = fs.readFileSync(path.join(frontendRoot, relPath), 'utf8');
      for (const banned of BANNED_PACKAGES) {
        if (content.includes(banned)) {
          bannedPackageViolations.push(`${relPath} -> '${banned}'`);
        }
      }
    }

    // Then: zero violazioni di isolamento adapter e zero riferimenti ai pacchetti banditi
    expect(qrAdapterImportsUqr).toBe(true);
    expect(qrDecoderImports).toEqual([
      'src/infrastructure/devices/pairingQrScanner.ts (dynamic)',
    ]);
    expect(kitImportsRadix).toBe(true);
    expect(uqrViolations).toEqual([]);
    expect(radixViolations).toEqual([]);
    expect(vendorViolations).toEqual([]);
    expect(bannedPackageViolations).toEqual([]);
  });

  it('Fitness 5 — verifica le invarianti strutturali di AGENTS.md (naming, arrow functions, O(1) lookup messaggi, solo woff2)', async () => {
    // Given: l'albero sorgente di frontend/src/ e i componenti di conversazione
    const { fs, path } = await loadNodeModules();
    const frontendRoot = resolveFrontendRoot(fs, path);
    const { files, directories } = walkDirectory(fs, path, frontendRoot, 'src');

    // When: si controllano nomi generici, dichiarazioni function, messages.find() e riferimenti .woff non-woff2
    const genericNameViolations: string[] = [];
    for (const dirPath of directories) {
      if (FORBIDDEN_GENERIC_NAMES.has(dirBasename(dirPath))) {
        genericNameViolations.push(`dir: ${dirPath}`);
      }
    }
    for (const relPath of files) {
      if (FORBIDDEN_GENERIC_NAMES.has(fileStem(relPath))) {
        genericNameViolations.push(`file: ${relPath}`);
      }
    }

    const functionDeclViolations: string[] = [];
    const productionTsFiles = files.filter(
      relPath =>
        isTsOrTsxFile(relPath) &&
        !isTestFile(relPath) &&
        !isGeneratedFile(relPath),
    );
    for (const relPath of productionTsFiles) {
      const content = fs.readFileSync(path.join(frontendRoot, relPath), 'utf8');
      const codeOnly = stripJsCommentsAndStrings(content);
      const matches = codeOnly.match(
        /\bfunction(?:\s*\*?\s*\(|\s*\*?\s+[A-Za-z_$]|\s*\*\s*[A-Za-z_$])/g,
      );
      if (matches && matches.length > 0) {
        functionDeclViolations.push(`${relPath}: ${matches.join(', ')}`);
      }
    }

    const linearFindViolations: string[] = [];
    for (const relPath of CONVERSATION_FILES) {
      const fullPath = path.join(frontendRoot, relPath);
      expect(
        fs.existsSync(fullPath),
        `File di conversazione atteso mancante: ${relPath}`,
      ).toBe(true);
      const content = fs.readFileSync(fullPath, 'utf8');
      const codeOnly = stripJsComments(content);
      if (/\bmessag(?:es|gi)\s*\??\.\s*find\s*\(/.test(codeOnly)) {
        linearFindViolations.push(relPath);
      }
    }

    const woffViolations: string[] = [];
    const legacyWoffPattern = new RegExp('\\.woff[\'"]', 'i');
    for (const relPath of files) {
      if (isGeneratedFile(relPath) || relPath === SELF_RELATIVE_PATH) continue;
      const content = fs.readFileSync(path.join(frontendRoot, relPath), 'utf8');
      if (legacyWoffPattern.test(content)) {
        woffViolations.push(relPath);
      }
    }

    // Then: tutte e 4 le invarianti strutturali di AGENTS.md risultano rispettate
    expect(productionTsFiles.length).toBeGreaterThan(0);
    expect(genericNameViolations).toEqual([]);
    expect(functionDeclViolations).toEqual([]);
    expect(linearFindViolations).toEqual([]);
    expect(woffViolations).toEqual([]);
  });

  it('Fitness 6 — impedisce import verso src/application/ da qualsiasi file di produzione in src/infrastructure/', async () => {
    // Given: tutti i file sorgente non-test sotto frontend/src/infrastructure/
    const { fs, path } = await loadNodeModules();
    const frontendRoot = resolveFrontendRoot(fs, path);
    const { files } = walkDirectory(
      fs,
      path,
      frontendRoot,
      'src/infrastructure',
    );
    const infraFiles = files.filter(
      relPath => isTsOrTsxFile(relPath) && !isTestFile(relPath),
    );

    // When: si controllano tutti gli import dei moduli infrastrutturali
    const violations: string[] = [];
    for (const relPath of infraFiles) {
      const content = fs.readFileSync(path.join(frontendRoot, relPath), 'utf8');
      for (const { specifier } of extractModuleSpecifiers(content)) {
        const resolved = resolveImportTarget(
          path,
          frontendRoot,
          relPath,
          specifier,
        );
        const importsApplication =
          specifier.startsWith('@/application/') ||
          specifier === '@/application' ||
          (resolved?.startsWith('src/application/') ?? false) ||
          resolved === 'src/application';
        if (importsApplication) {
          violations.push(`${relPath} -> '${specifier}'`);
        }
      }
    }

    // Then: nessun modulo in src/infrastructure/ dipende da src/application/
    expect(infraFiles.length).toBeGreaterThan(0);
    expect(violations).toEqual([]);
  });

  it('Fitness 7 — verifica assenza di cicli di import circolari (Tarjan SCC) tra tutti i file di produzione TS/TSX in frontend/src/', async () => {
    // Given: il grafo completo delle dipendenze tra tutti i file di produzione TS/TSX
    const { fs, path } = await loadNodeModules();
    const frontendRoot = resolveFrontendRoot(fs, path);
    const { files } = walkDirectory(fs, path, frontendRoot, 'src');
    const productionFiles = files.filter(
      relPath =>
        isTsOrTsxFile(relPath) &&
        !isTestFile(relPath) &&
        !isGeneratedFile(relPath),
    );
    const productionFileSet = new Set(productionFiles);
    const adjacency = new Map<string, string[]>();

    // When: si costruiscono gli archi del grafo e si calcolano le componenti fortemente connesse
    for (const relPath of productionFiles) {
      const content = fs.readFileSync(path.join(frontendRoot, relPath), 'utf8');
      const neighbors = new Set<string>();
      for (const { specifier } of extractModuleSpecifiers(content)) {
        const resolvedBase = resolveImportTarget(
          path,
          frontendRoot,
          relPath,
          specifier,
        );
        if (!resolvedBase) continue;
        const target = resolveExistingProductionTarget(
          resolvedBase,
          productionFileSet,
        );
        if (target) {
          neighbors.add(target);
        }
      }
      adjacency.set(relPath, [...neighbors].sort());
    }
    const cycles = findStronglyConnectedCycles(adjacency);

    // Then: 0 cicli di import (nessuna SCC con dimensione > 1)
    expect(productionFiles.length).toBeGreaterThan(0);
    expect(cycles).toEqual([]);
  });

  it('Fitness 8 — vieta file *Manager.ts / *Helpers.ts e impone un limite <= 900 LOC ai moduli di chiamata', async () => {
    // Given: tutti i file sorgente di produzione in frontend/src/ e nei moduli calls/
    const { fs, path } = await loadNodeModules();
    const frontendRoot = resolveFrontendRoot(fs, path);
    const { files } = walkDirectory(fs, path, frontendRoot, 'src');
    const productionFiles = files.filter(
      relPath =>
        isTsOrTsxFile(relPath) &&
        !isTestFile(relPath) &&
        !isGeneratedFile(relPath),
    );

    // When: si controllano nomi *Manager.ts / *Helpers.ts e il conteggio righe di calls/
    const forbiddenFilenamePattern = /(?:Manager|Helpers)\.tsx?$/;
    const filenameViolations = productionFiles.filter(relPath =>
      forbiddenFilenamePattern.test(relPath),
    );
    const callFiles = productionFiles.filter(
      relPath =>
        relPath.startsWith('src/infrastructure/calls/') ||
        relPath.startsWith('src/ui/calls/'),
    );
    const locViolations: string[] = [];
    for (const relPath of callFiles) {
      const content = fs.readFileSync(path.join(frontendRoot, relPath), 'utf8');
      const loc = content.split('\n').length;
      if (loc > MAX_CALL_SUBSYSTEM_FILE_LOC) {
        locViolations.push(`${relPath}: ${loc} LOC`);
      }
    }

    // Then: 0 nomi vietati e ogni modulo calls/ rispetta il tetto di 900 righe
    expect(callFiles.length).toBeGreaterThan(0);
    expect(filenameViolations).toEqual([]);
    expect(locViolations).toEqual([]);
  });

  it('Fitness 9 — garantisce budget binario WASM <= 650 KiB e assenza totale di ECDH classico in security/ e secure-session/', async () => {
    // Given: il binario WASM generato e i moduli crittografici di produzione
    const { fs, path } = await loadNodeModules();
    const frontendRoot = resolveFrontendRoot(fs, path);
    const wasmPath = path.join(
      frontendRoot,
      'src/generated/tacitus_protocol_bg.wasm',
    );
    const securityWalk = walkDirectory(
      fs,
      path,
      frontendRoot,
      'src/infrastructure/security',
    );
    const secureSessionWalk = walkDirectory(
      fs,
      path,
      frontendRoot,
      'src/infrastructure/secure-session',
    );
    const cryptoFiles = [
      ...securityWalk.files,
      ...secureSessionWalk.files,
    ].filter(relPath => isTsOrTsxFile(relPath) && !isTestFile(relPath));

    // When: si misura la dimensione del binario WASM e si cercano utilizzi di 'ECDH' / "ECDH"
    expect(fs.existsSync(wasmPath), `Binario WASM mancante: ${wasmPath}`).toBe(
      true,
    );
    const wasmBytes = fs.statSync(wasmPath).size;

    const classicalEcdhPattern = /['"]ECDH['"]/;
    const ecdhViolations: string[] = [];
    for (const relPath of cryptoFiles) {
      const content = fs.readFileSync(path.join(frontendRoot, relPath), 'utf8');
      const withoutComments = stripJsComments(content);
      if (classicalEcdhPattern.test(withoutComments)) {
        ecdhViolations.push(relPath);
      }
    }

    // Then: il WASM non supera 650 KiB (665_600 B) e vi sono 0 usi di ECDH classico
    expect(wasmBytes).toBeGreaterThan(0);
    expect(wasmBytes).toBeLessThanOrEqual(MAX_WASM_BINARY_BYTES);
    expect(cryptoFiles.length).toBeGreaterThan(0);
    expect(ecdhViolations).toEqual([]);
  });
});
