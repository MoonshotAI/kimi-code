import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { MIN_NATIVE_NODE_VERSION, nativeNodeVersionProblem, nodeVersionAtLeast } from '../../../scripts/native/node-version.mjs';
import { appRoot } from '../../../scripts/native/paths.mjs';

const repoRoot = resolve(appRoot, '..', '..');

function repoFile(name: string): string {
  return readFileSync(resolve(repoRoot, name), 'utf8');
}

describe('nativeNodeVersionProblem', () => {
  it('rejects Node.js releases whose libuv crashes on Windows TCP connects', () => {
    for (const version of ['24.15.0', 'v24.15.0', '24.0.0', '22.23.5', '23.11.0']) {
      expect(nativeNodeVersionProblem(version)).toContain(`requires Node.js >=${MIN_NATIVE_NODE_VERSION}`);
    }
  });

  it('accepts Node.js releases with the libuv fix', () => {
    for (const version of ['24.16.0', 'v24.23.0', '25.0.0', '26.1.0']) {
      expect(nativeNodeVersionProblem(version)).toBeUndefined();
    }
  });
});

describe('nodeVersionAtLeast', () => {
  it('compares major, minor and patch numerically', () => {
    expect(nodeVersionAtLeast('24.16.10', '24.16.9')).toBe(true);
    expect(nodeVersionAtLeast('24.9.0', '24.16.0')).toBe(false);
    expect(nodeVersionAtLeast('24.16.0', '24.16.0')).toBe(true);
  });
});

describe('the Node.js version the repository builds with', () => {
  it('pins .nvmrc, which CI and the native build use, to a release the native build accepts', () => {
    expect(nativeNodeVersionProblem(repoFile('.nvmrc').trim())).toBeUndefined();
  });

  it('keeps the root engines and the Nix floor at the native build floor', () => {
    const rootPackage = JSON.parse(repoFile('package.json')) as { engines: { node: string } };
    expect(rootPackage.engines.node).toBe(`>=${MIN_NATIVE_NODE_VERSION}`);
    expect(repoFile('flake.nix')).toContain(`minNodeVersion = "${MIN_NATIVE_NODE_VERSION}";`);
  });
});
