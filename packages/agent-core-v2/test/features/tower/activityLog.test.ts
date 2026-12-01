import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  ACTIVITY_LOG,
  MAX_ACTIVITY_LOG_BYTES,
  TowerStore,
} from '../../../src/features/tower/protocol';

let root: string;
let store: TowerStore;
let logPath: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'tower-activity-log-'));
  logPath = join(root, ACTIVITY_LOG);
  await mkdir(dirname(logPath), { recursive: true });
  store = new TowerStore(root);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function scanRef(action: string, rel: string): Promise<boolean> {
  return (
    store as unknown as {
      hasActivityLogRef(action: string, rel: string): Promise<boolean>;
    }
  ).hasActivityLogRef(action, rel);
}

describe('tower activity log', () => {
  it('rotates the log once it grows past the size cap', async () => {
    await writeFile(logPath, 'x'.repeat(MAX_ACTIVITY_LOG_BYTES), 'utf8');

    await store.appendLog('tower', 'probe', { n: 1 }, 'reviews/probe.md');

    const rotated = await readFile(`${logPath}.1`, 'utf8');
    expect(rotated).toHaveLength(MAX_ACTIVITY_LOG_BYTES);
    const current = await readFile(logPath, 'utf8');
    expect(current).toContain('ref=reviews/probe.md');
    expect((await store.recentLog(5)).at(-1)).toContain('probe');
  });

  it('finds refs appended after a missed scan and keeps earlier refs visible', async () => {
    await store.appendLog('tower', 'review.write', {}, 'reviews/one.md');
    expect(await scanRef('review.write', 'reviews/missing.md')).toBe(false);

    await store.appendLog('tower', 'review.write', {}, 'reviews/two.md');
    expect(await scanRef('review.write', 'reviews/two.md')).toBe(true);
    expect(await scanRef('review.write', 'reviews/one.md')).toBe(true);
    expect(await scanRef('review.write', 'reviews/missing.md')).toBe(false);
  });
});
