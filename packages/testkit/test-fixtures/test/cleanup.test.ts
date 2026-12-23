import { tmpdir } from 'node:os';

import { expect, it, vi } from 'vitest';

import * as home from '#/fixtures/home';

it('observes both removals after the test file finishes', () => {
  const temp = tmpdir();
  const root = process.env['HOME'];
  const fail = process.env['TEST_CLEANUP_FAILURES'];
  const remove = home.removeDirectory;
  const started = new Set<string>();
  vi.spyOn(home, 'removeDirectory').mockImplementation(async path => {
    started.add(path);
    await Promise.resolve();
    expect(started).toEqual(new Set([temp, root]));
    await remove(path);
    const directory = path === temp ? 'temp' : 'home';
    if (fail === 'both' || fail === directory) throw new Error(`${directory} removal failed`);
  });
});
