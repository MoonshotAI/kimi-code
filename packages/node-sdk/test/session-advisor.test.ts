import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { call, createFakeModel, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { afterAll, afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';

import { createKimiHarness, type Event, type KimiHarness } from '#/index';

import { TEST_IDENTITY } from './test-identity';

const ADVISOR_SYSTEM_MARKER = 'You are an advisor to a coding agent';

async function configure(harness: KimiHarness): Promise<void> {
  await harness.setConfig({
    providers: {
      local: {
        type: 'kimi',
        baseUrl: 'https://model.example.test/v1',
        apiKey: 'sk-test',
      },
    },
    models: {
      'main-model': {
        provider: 'local',
        model: 'main-model',
        maxContextSize: 262144,
      },
      'advisor-model': {
        provider: 'local',
        model: 'advisor-model',
        maxContextSize: 262144,
      },
    },
    defaultModel: 'main-model',
    advisor: {
      enabled: true,
      model: 'advisor-model',
      effort: 'high',
    },
  });
}

function waitForTurn(session: {
  onEvent(listener: (event: Event) => void): () => void;
}): Promise<Event> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error('Timed out waiting for turn.ended'));
    }, 15_000);
    const unsubscribe = session.onEvent((event) => {
      if (event.type !== 'turn.ended') return;
      clearTimeout(timer);
      unsubscribe();
      resolve(event);
    });
  });
}

function collectToolResults(session: {
  onEvent(listener: (event: Event) => void): () => void;
}): { readonly results: string[]; readonly unsubscribe: () => void } {
  const results: string[] = [];
  const unsubscribe = session.onEvent((event) => {
    if (event.type !== 'tool.result') return;
    results.push(typeof event.output === 'string' ? event.output : JSON.stringify(event.output));
  });
  return { results, unsubscribe };
}

async function stripToolsFromPersistedProfile(
  homeDir: string,
  sessionId: string,
  names: readonly string[],
): Promise<boolean> {
  const sessionsRoot = join(homeDir, 'sessions');
  for (const workspace of await readdir(sessionsRoot)) {
    const file = join(sessionsRoot, workspace, sessionId, 'agents', 'main', 'wire.jsonl');
    let text: string;
    try {
      text = await readFile(file, 'utf-8');
    } catch {
      continue;
    }
    let patched = false;
    const strip = (list: string[]): string[] => {
      const kept = list.filter((name) => !names.includes(name));
      if (kept.length !== list.length) patched = true;
      return kept;
    };
    const records = text
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    for (const record of records) {
      if (record['type'] === 'profile.bind' && Array.isArray(record['activeToolNames'])) {
        record['activeToolNames'] = strip(record['activeToolNames'] as string[]);
      }
      if (record['type'] === 'tools.set_active_tools' && Array.isArray(record['names'])) {
        record['names'] = strip(record['names'] as string[]);
      }
    }
    await writeFile(file, `${records.map((record) => JSON.stringify(record)).join('\n')}\n`, 'utf-8');
    return patched;
  }
  return false;
}

describe('session advisor', () => {
  const tempDirs: string[] = [];
  let harness: KimiHarness | undefined;
  let model: FakeModel | undefined;
  let fetchStub: ReturnType<typeof spyOn> | undefined;

  beforeEach(() => {
    model = createFakeModel();
    model.route(
      'advisor',
      (request) => request.texts('system').some((text) => text.includes(ADVISOR_SYSTEM_MARKER)),
    );
    fetchStub = spyOn(globalThis, 'fetch').mockImplementation(model.fetch);
  });

  afterEach(async () => {
    fetchStub?.mockRestore();
    fetchStub = undefined;
    try {
      model?.verify();
    } finally {
      await model?.close();
      model = undefined;
    }
    await harness?.close().catch(() => undefined);
    harness = undefined;
  });

  afterAll(async () => {
    for (const dir of tempDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true, maxRetries: 25, retryDelay: 50 }).catch(
        () => undefined,
      );
    }
  });

  async function makeHarness(): Promise<string> {
    const homeDir = await mkdtemp(join(tmpdir(), 'kimi-advisor-'));
    tempDirs.push(homeDir);
    harness = createKimiHarness({ homeDir, identity: TEST_IDENTITY });
    await configure(harness);
    return homeDir;
  }

  it('offers advisor in a new session and executes it', async () => {
    const homeDir = await makeHarness();
    const session = await harness!.createSession({ workDir: homeDir, permission: 'yolo' });
    const { results, unsubscribe } = collectToolResults(session);
    model!.lane('main').script(
      call('advisor', {}, { id: 'advisor-call' }),
      say('Followed the advice.'),
    );
    model!.lane('advisor').script(say('Fix the failing test before widening the change.'));

    const turn = waitForTurn(session);
    await session.prompt('Consult the advisor before editing.');
    expect(await turn).toMatchObject({ reason: 'completed' });

    expect(model!.requests('main')[0]!.tools).toContain('advisor');
    expect(model!.requests('advisor')).toHaveLength(1);
    expect(model!.requests('advisor')[0]!.tools).toEqual([]);
    expect(results[0]).toContain('Fix the failing test before widening the change.');
    unsubscribe();
  });

  it('offers advisor on the first turn after resuming a session whose persisted tools predate it', async () => {
    const homeDir = await makeHarness();
    const created = await harness!.createSession({ workDir: homeDir, permission: 'yolo' });
    const sessionId = created.id;
    await harness!.close();
    harness = undefined;

    expect(await stripToolsFromPersistedProfile(homeDir, sessionId, ['advisor', 'WebSearch'])).toBe(
      true,
    );

    harness = createKimiHarness({ homeDir, identity: TEST_IDENTITY });
    model!.lane('main').script(
      call('advisor', {}, { id: 'advisor-resume-call' }),
      say('Followed the advice after resume.'),
    );
    model!.lane('advisor').script(say('Keep the resumed change minimal.'));

    const session = await harness.resumeSession({ id: sessionId });
    const { results, unsubscribe } = collectToolResults(session);
    const turn = waitForTurn(session);
    await session.prompt('Consult the advisor on the first turn after resume.');
    expect(await turn).toMatchObject({ reason: 'completed' });

    expect(model!.requests('main')[0]!.tools).toContain('advisor');
    expect(model!.requests('main')[0]!.tools).toContain('WebSearch');
    expect(model!.requests('advisor')).toHaveLength(1);
    expect(results[0]).toContain('Keep the resumed change minimal.');
    unsubscribe();
  });
});
