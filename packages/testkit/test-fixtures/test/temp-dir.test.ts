import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { expect, it } from 'vitest';

const CHILD_SCRIPT = "process.stdout.write(require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'left-by-child-')))";

it('leaves folders in the temp dir, from the test and from a child process', () => {
  const testFolder = mkdtempSync(join(tmpdir(), 'left-by-test-'));
  writeFileSync(join(testFolder, 'kept.txt'), 'kept');
  const childFolder = execFileSync(process.execPath, ['-e', CHILD_SCRIPT], { encoding: 'utf8' });
  expect(dirname(childFolder)).toBe(dirname(testFolder));
});
