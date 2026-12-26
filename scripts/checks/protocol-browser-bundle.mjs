#!/usr/bin/env node

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { build } from 'tsdown';

const ROOT = resolve(import.meta.dirname, '../..');
const PROTOCOL_ENTRY = 'packages/agent-core-v2/src/kap/protocol/index.ts';

export async function bundleForBrowser(entry) {
  const outDir = mkdtempSync(join(tmpdir(), 'kimi-protocol-bundle-'));
  try {
    const { bundles } = await build({
      entry: [entry],
      cwd: dirname(entry),
      config: false,
      platform: 'browser',
      format: 'esm',
      outDir,
      dts: false,
      clean: false,
      report: false,
      logLevel: 'silent',
      deps: { alwaysBundle: [/.*/] },
    });
    const chunks = bundles.flatMap((bundle) => bundle.chunks).filter((chunk) => chunk.type === 'chunk');
    const emitted = new Set(chunks.map((chunk) => chunk.fileName));
    const external = new Set();
    let bytes = 0;
    for (const chunk of chunks) {
      bytes += Buffer.byteLength(chunk.code);
      for (const specifier of [...chunk.imports, ...chunk.dynamicImports]) {
        if (!emitted.has(specifier)) external.add(specifier);
      }
    }
    return { external: [...external].toSorted((a, b) => a.localeCompare(b)), bytes };
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

export function formatReport(external) {
  if (external.length === 0) return [];
  return [
    `✗ protocol-browser-bundle: the browser bundle of ${PROTOCOL_ENTRY} still imports ${external.map((specifier) => `"${specifier}"`).join(', ')}`,
    '  Why: browser clients and SDKs load the protocol schemas as they are. A module the bundler cannot inline is one a browser cannot load.',
    '  What to do: keep the protocol on zod and its own files. Move code that needs Node or the engine out of the protocol directory.',
  ];
}

export async function main(args) {
  if (args.length > 0) {
    process.stderr.write(`✗ protocol-browser-bundle: unsupported arguments ${args.join(' ')}. Run \`pnpm lint\`.\n`);
    return 2;
  }
  const { external, bytes } = await bundleForBrowser(join(ROOT, PROTOCOL_ENTRY));
  const report = formatReport(external);
  if (report.length > 0) {
    process.stderr.write(`${report.join('\n')}\n`);
    return 1;
  }
  process.stdout.write(`✓ protocol-browser-bundle: the protocol bundles for the browser with nothing left to import (${Math.round(bytes / 1024)} kB with zod)\n`);
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = await main(process.argv.slice(2));
}
