import { Script } from 'node:vm';

import { describe, expect, it } from 'vitest';

import { SEA_EXEC_ARGV, seaCodeCacheEnabled } from '../../scripts/native/sea-options.mjs';
import { wrapStartupSource } from '../../scripts/native/startup-assets.mjs';

describe('sea-options', () => {
  it('bakes a bounded young generation into the binary', () => {
    expect(SEA_EXEC_ARGV).toEqual(['--max-semi-space-size=16']);
    expect(Object.isFrozen(SEA_EXEC_ARGV)).toBe(true);
  });

  it('only enables the V8 code cache when the target matches the build host', () => {
    expect(seaCodeCacheEnabled('darwin-arm64', 'darwin-arm64')).toBe(true);
    expect(seaCodeCacheEnabled('linux-x64', 'darwin-arm64')).toBe(false);
  });
});

describe('wrapStartupSource', () => {
  it('sends every dynamic import to the loader and leaves the same text in strings alone', async () => {
    const source = wrapStartupSource(
      "#!/usr/bin/env node\nconst label = '测试 import(text)';\nmodule.exports = async (name) => [label, await import(name), await import('b')];",
    );
    const module = { exports: async (_name: string): Promise<unknown[]> => [] };
    const run = new Script(source).runInThisContext() as (...args: unknown[]) => void;

    run(module.exports, undefined, module, '', '', async (specifier: string) => `loaded ${specifier}`);

    await expect(module.exports('a')).resolves.toEqual(['测试 import(text)', 'loaded a', 'loaded b']);
  });
});
