import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { importedSessionDir, isSessionImported } from '../src/imported-session.js';
import { targetSessionsDir } from '../src/paths.js';

let targetHome: string;

beforeEach(async () => {
  targetHome = await mkdtemp(join(tmpdir(), 'imported-session-'));
});

afterEach(async () => {
  await rm(targetHome, { recursive: true, force: true });
});

async function seedImported(projectId: string, sessionId: string): Promise<void> {
  const dir = importedSessionDir(targetHome, projectId, sessionId);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'state.json'), '{}', 'utf-8');
}

describe('isSessionImported', () => {
  it('answers without blocking and reads the project list once', async () => {
    await seedImported('p1', 'ses_x');

    const pending = isSessionImported(targetHome, 'ses_x');
    expect(pending).toBeInstanceOf(Promise);
    expect(await pending).toBe(true);

    // A project directory created after the first read is not re-scanned.
    await seedImported('p2', 'ses_y');
    expect(await isSessionImported(targetHome, 'ses_y')).toBe(false);
    expect(await isSessionImported(targetHome, 'ses_missing')).toBe(false);
  });

  it('is false when the sessions root does not exist', async () => {
    expect(await isSessionImported(join(targetHome, 'absent'), 'ses_x')).toBe(false);
    expect(targetSessionsDir(targetHome).length).toBeGreaterThan(0);
  });
});
