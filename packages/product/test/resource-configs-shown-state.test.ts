import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  emptyResourceConfigShownState,
  markResourceConfigItemShown,
  readResourceConfigShownState,
  resourceConfigShownStateFile,
  shouldDisplayResourceConfigItem,
  writeResourceConfigShownState,
  type ResourceConfigShownState,
} from '#/resource-configs/node/index';

const definition = { name: 'example_config', client: 'desktop' as const };

let cacheDir: string;
let file: string;

beforeEach(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), 'kimi-resource-configs-'));
  file = resourceConfigShownStateFile(definition, cacheDir);
});

afterEach(async () => {
  await rm(cacheDir, { recursive: true, force: true });
});

async function writeRaw(content: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content, 'utf-8');
}

describe('resource config shown state', () => {
  it('lives at cache/resource-configs/<client>/<name>.json', () => {
    expect(file).toBe(join(cacheDir, 'resource-configs', 'desktop', 'example_config.json'));
  });

  it('returns an empty state when the file is missing', async () => {
    await expect(readResourceConfigShownState(file)).resolves.toEqual(emptyResourceConfigShownState());
  });

  it('falls back to an empty state when the file is corrupt', async () => {
    await writeRaw('{"broken"');
    await expect(readResourceConfigShownState(file)).resolves.toEqual(emptyResourceConfigShownState());
  });

  it('falls back to an empty state for an unknown future version', async () => {
    await writeRaw(JSON.stringify({ version: 2, shown: {} }));
    await expect(readResourceConfigShownState(file)).resolves.toEqual(emptyResourceConfigShownState());
  });

  it('writes and reads back the state', async () => {
    const state: ResourceConfigShownState = {
      version: 1,
      shown: { active: { lastShownAt: '2026-06-16T00:00:00.000Z' } },
    };
    await writeResourceConfigShownState(file, state);
    await expect(readResourceConfigShownState(file)).resolves.toEqual(state);
  });

  it('drops invalid shown records when reading', async () => {
    await writeRaw(
      JSON.stringify({
        version: 1,
        shown: {
          valid: { lastShownAt: '2026-06-16T00:00:00.000Z' },
          invalid: { lastShownAt: 'not-a-date' },
          malformed: { shownAt: '2026-06-16T00:00:00.000Z' },
        },
      }),
    );
    await expect(readResourceConfigShownState(file)).resolves.toEqual({
      version: 1,
      shown: { valid: { lastShownAt: '2026-06-16T00:00:00.000Z' } },
    });
  });

  it('records a shown item next to the existing records', async () => {
    await writeResourceConfigShownState(file, {
      version: 1,
      shown: { earlier: { lastShownAt: '2026-06-15T00:00:00.000Z' } },
    });
    await markResourceConfigItemShown(definition, 'latest', {
      cacheDir,
      now: new Date('2026-06-16T08:00:00.000Z'),
    });
    expect(JSON.parse(await readFile(file, 'utf-8'))).toEqual({
      version: 1,
      shown: {
        earlier: { lastShownAt: '2026-06-15T00:00:00.000Z' },
        latest: { lastShownAt: '2026-06-16T08:00:00.000Z' },
      },
    });
  });
});

describe('shouldDisplayResourceConfigItem', () => {
  const now = new Date('2026-06-16T12:00:00.000Z');

  function shownAt(id: string, lastShownAt: string): ResourceConfigShownState {
    return { version: 1, shown: { [id]: { lastShownAt } } };
  }

  it('returns true for always items even when they were shown before', () => {
    expect(
      shouldDisplayResourceConfigItem('a', { display: 'always' }, shownAt('a', '2026-06-16T11:59:59.000Z'), now),
    ).toBe(true);
  });

  it('returns true for once items without a shown record', () => {
    expect(shouldDisplayResourceConfigItem('once', { display: 'once' }, emptyResourceConfigShownState(), now)).toBe(true);
  });

  it('returns false for once items with a shown record', () => {
    expect(
      shouldDisplayResourceConfigItem('once', { display: 'once' }, shownAt('once', '2026-06-16T11:59:59.000Z'), now),
    ).toBe(false);
  });

  it('treats an invalid shown record as not shown', () => {
    expect(shouldDisplayResourceConfigItem('once', { display: 'once' }, shownAt('once', 'not-a-date'), now)).toBe(true);
  });

  it('returns false during the cooldown ttl', () => {
    expect(
      shouldDisplayResourceConfigItem(
        'c',
        { display: 'cooldown', ttlHours: 24 },
        shownAt('c', '2026-06-16T00:00:00.000Z'),
        now,
      ),
    ).toBe(false);
  });

  it('returns true at the cooldown ttl boundary', () => {
    expect(
      shouldDisplayResourceConfigItem(
        'c',
        { display: 'cooldown', ttlHours: 24 },
        shownAt('c', '2026-06-15T12:00:00.000Z'),
        now,
      ),
    ).toBe(true);
  });

  it('supports custom cooldown ttl values', () => {
    expect(
      shouldDisplayResourceConfigItem(
        'c',
        { display: 'cooldown', ttlHours: 1 },
        shownAt('c', '2026-06-16T11:30:00.000Z'),
        now,
      ),
    ).toBe(false);
    expect(
      shouldDisplayResourceConfigItem(
        'c',
        { display: 'cooldown', ttlHours: 168 },
        shownAt('c', '2026-06-09T12:00:01.000Z'),
        now,
      ),
    ).toBe(false);
  });

  it('defaults the cooldown ttl to 24 hours', () => {
    expect(
      shouldDisplayResourceConfigItem('c', { display: 'cooldown' }, shownAt('c', '2026-06-15T13:00:00.000Z'), now),
    ).toBe(false);
  });
});
