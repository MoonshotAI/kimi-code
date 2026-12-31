import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { startServer, type RunningServer } from '@moonshot-ai/kap-server';
import { slashPathOf, writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { KapClient, type KapSocket } from '@moonshot-ai/testkit/kap';
import { fakeModelConfig, say } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

const test = base.extend({ ...modelFixtures(), ...homeFixtures() });

type SeedKind =
  | 'legacy'
  | 'desktop'
  | 'desktop/rc'
  | 'cli/web'
  | 'cli/rc'
  | 'cli'
  | 'vscode'
  | 'acp';

const VISIBILITY_BY_KIND: Record<Exclude<SeedKind, 'legacy'>, readonly string[]> = {
  desktop: ['desktop', 'cli'],
  'desktop/rc': ['desktop', 'cli'],
  'cli/web': ['desktop', 'cli'],
  'cli/rc': ['desktop', 'cli'],
  cli: ['cli'],
  vscode: ['vscode'],
  acp: ['acp'],
};

const CLI_VISIBLE_KINDS: readonly SeedKind[] = [
  'legacy',
  'desktop',
  'desktop/rc',
  'cli/web',
  'cli/rc',
  'cli',
];

const DESKTOP_VISIBLE_KINDS: readonly SeedKind[] = [
  'legacy',
  'desktop',
  'desktop/rc',
  'cli/web',
  'cli/rc',
];

interface SeededSession {
  readonly kind: SeedKind;
  readonly id: string;
  readonly workspaceId: string;
  readonly workDir: string;
  readonly marker: string;
}

interface StartedClient {
  readonly server: RunningServer;
  readonly client: KapClient;
  readonly sockets: KapSocket[];
  close(): Promise<void>;
}

async function startClientServer(
  homeDir: string,
  clientKind: 'cli' | 'desktop',
): Promise<StartedClient> {
  const server = await startServer({
    hostIdentity: {
      productName: clientKind === 'desktop' ? 'kimi-code-desktop' : 'kimi-code-cli',
      version: '0.0.0-test',
      platform: clientKind === 'desktop' ? 'kimi_code_desktop' : 'kimi_code_cli',
    },
    clientKind,
    homeDir,
    host: '127.0.0.1',
    port: 0,
    logLevel: 'silent',
    telemetry: false,
    skipInstanceRegistry: true,
    env: { ...process.env, KIMI_CODE_GLOBAL_SEARCH: '1', KIMI_DISABLE_TELEMETRY: '1' },
  });
  const client = new KapClient({
    origin: () => `http://127.0.0.1:${server.port}`,
    token: () => server.authTokenService.getToken(),
  });
  const sockets: KapSocket[] = [];
  return {
    server,
    client,
    sockets,
    close: async () => {
      await Promise.all(sockets.splice(0).map((socket) => socket.close()));
      await server.close();
    },
  };
}

async function postWithRc<T>(
  started: StartedClient,
  path: string,
  body: unknown,
): Promise<T> {
  return started.client.rest.request<T>(path, {
    method: 'POST',
    body,
    headers: { 'x-kimi-access-channel': 'rc' },
  });
}

function directoryGroupKeyOf(workDir: string): string {
  const dir = slashPathOf(workDir);
  return process.platform === 'win32' ? dir.toLowerCase() : dir;
}

function workspaceKeyOf(workDir: string): string {
  const normalized = workDir.replaceAll('\\', '/').replace(/\/+$/, '');
  const base = normalized.split('/').pop() ?? normalized;
  const slug =
    base
      .toLowerCase()
      .replaceAll(/[^a-z0-9._-]+/g, '-')
      .replaceAll(/^-+|-+$/g, '')
      .slice(0, 40)
      .replaceAll(/^-+|-+$/g, '') || 'workspace';
  const hash = createHash('sha256').update(normalized).digest('hex').slice(0, 12);
  return `wd_${slug}_${hash}`;
}

async function seedMatrixSessions(
  homeDir: string,
  rootDir: string,
): Promise<SeededSession[]> {
  const kinds: readonly (SeedKind | 'cli')[] = [
    'legacy',
    'desktop',
    'desktop/rc',
    'cli/web',
    'cli/rc',
    'cli',
    'vscode',
    'acp',
    'cli',
  ];
  const now = Date.now();
  const seeded: SeededSession[] = [];
  const indexLines: Record<string, unknown>[] = [];
  for (const [index, kind] of kinds.entries()) {
    const workDir = join(rootDir, `ws-${kind.replace('/', '-')}`);
    await mkdir(workDir, { recursive: true });
    const workspaceId = workspaceKeyOf(workDir);
    const id = `session_${randomUUID()}`;
    const sessionDir = join(homeDir, 'sessions', workspaceId, id);
    const mainAgentDir = join(sessionDir, 'agents', 'main');
    await mkdir(mainAgentDir, { recursive: true });
    const marker = `visibility_marker_${kind.replace('/', '_')}`;
    const tags =
      kind === 'legacy'
        ? {}
        : { clientKind: kind, visibility: [...VISIBILITY_BY_KIND[kind]] };
    const createdAt = now - (index + 1) * 1000;
    await writeFile(
      join(sessionDir, 'state.json'),
      JSON.stringify({
        id,
        version: 2,
        cwd: workDir,
        title: `${marker} session`,
        lastPrompt: `${marker} prompt`,
        createdAt,
        updatedAt: createdAt,
        archived: false,
        agents: { main: { homedir: mainAgentDir, type: 'main' } },
        custom: {},
        ...tags,
      }),
      'utf8',
    );
    const wireRecords = [
      {
        type: 'metadata',
        protocol_version: '1.5',
        created_at: createdAt,
        min_protocol_version: '1.5',
      },
      {
        type: 'profile.bind',
        agentId: 'main',
        modelAlias: 'testkit',
        profileName: 'agent',
        thinkingEffort: 'off',
        systemPrompt: 'You are a helpful assistant.',
        disallowedTools: [],
        time: createdAt,
      },
    ];
    await writeFile(
      join(mainAgentDir, 'wire.jsonl'),
      `${wireRecords.map((record) => JSON.stringify(record)).join('\n')}\n`,
      'utf8',
    );
    indexLines.push({ sessionId: id, sessionDir, workDir, ...tags });
    seeded.push({ kind, id, workspaceId, workDir, marker });
  }
  await writeFile(
    join(homeDir, 'session_index.jsonl'),
    `${indexLines.map((line) => JSON.stringify(line)).join('\n')}\n`,
    'utf8',
  );
  return seeded;
}

function idsOf(seeded: readonly SeededSession[], kinds: readonly SeedKind[]): string[] {
  return seeded.filter((s) => kinds.includes(s.kind)).map((s) => s.id).toSorted();
}

async function listSessionIds(client: KapClient, query: Record<string, string> = {}): Promise<string[]> {
  const page = await client.rest.get<{ items: { id: string }[] }>('/api/v1/sessions', query);
  return page.items.map((item) => item.id).toSorted();
}

test('desktop and CLI hosts enforce the full client visibility matrix', async ({ testHome, model }) => {
  const homeDir = testHome.dataDir;
  await model.listen();
  await writeKimiConfig(homeDir, { ...fakeModelConfig(model), promptPrediction: { enabled: false } });
  const seeded = await seedMatrixSessions(homeDir, testHome.root);

  const desktop = await startClientServer(homeDir, 'desktop');
  try {
    expect(await listSessionIds(desktop.client)).toEqual(idsOf(seeded, DESKTOP_VISIBLE_KINDS));
    const flat = await desktop.client.rest.get<{ total: number }>('/api/v1/sessions');
    expect(flat.total).toBe(DESKTOP_VISIBLE_KINDS.length);

    const workspaces = await desktop.client.rest.get<{
      items: { id: string; root: string; session_count: number; visibility?: string[] }[];
    }>('/api/v1/workspaces');
    expect(workspaces.items.map((w) => w.root).toSorted()).toEqual(
      seeded.filter((s) => DESKTOP_VISIBLE_KINDS.includes(s.kind)).map((s) => slashPathOf(s.workDir)).toSorted(),
    );
    expect(workspaces.items.find((w) => w.root.endsWith('ws-cli'))).toBeUndefined();

    for (const hidden of seeded.filter((s) => !DESKTOP_VISIBLE_KINDS.includes(s.kind))) {
      const direct = await desktop.client.session(hidden.id);
      expect(direct.id).toBe(hidden.id);
      expect(direct['client_kind']).toBe(hidden.kind);
      expect(direct['visibility']).toEqual([...VISIBILITY_BY_KIND[hidden.kind as Exclude<SeedKind, 'legacy'>]]);
    }
  } finally {
    await desktop.close();
  }

  const cliWeb = await startClientServer(homeDir, 'cli');
  try {
    expect(await listSessionIds(cliWeb.client)).toEqual(idsOf(seeded, CLI_VISIBLE_KINDS));
    const workspaces = await cliWeb.client.rest.get<{
      items: { root: string; session_count: number }[];
    }>('/api/v1/workspaces');
    expect(workspaces.items).toHaveLength(CLI_VISIBLE_KINDS.length);
    expect(workspaces.items.find((w) => w.root.endsWith('ws-cli'))?.session_count).toBe(2);
    expect(workspaces.items.some((w) => w.root.endsWith('ws-vscode'))).toBe(false);
    expect(workspaces.items.some((w) => w.root.endsWith('ws-acp'))).toBe(false);
  } finally {
    await cliWeb.close();
  }
}, 60_000);

test('lists and imports sessions for an explicit target with server grouping, search, pagination, and WS updates', async ({ testHome, model }) => {
  const homeDir = testHome.dataDir;
  await model.listen();
  await writeKimiConfig(homeDir, { ...fakeModelConfig(model), promptPrediction: { enabled: false } });
  const seeded = await seedMatrixSessions(homeDir, testHome.root);
  const [cliA, cliB] = seeded.filter((s) => s.kind === 'cli');
  type CandidatePage = {
    total: number;
    groups: {
      key: string;
      cwd?: string;
      total: number;
      items: { id: string; client_kind?: string; cwd?: string; archived: boolean }[];
    }[];
    next_cursor?: string;
  };
  const listImportable = (client: KapClient, query: Record<string, string>) =>
    client.rest.get<CandidatePage>('/api/v1/sessions:importable', query);
  const errorCodeOf = async (response: Response) => ((await response.json()) as { code: number }).code;

  const desktop = await startClientServer(homeDir, 'desktop');
  try {
    const p1 = await listImportable(desktop.client, { target: 'desktop', limit: '1' });
    expect(p1.total).toBe(2);
    expect(p1.groups).toHaveLength(1);
    expect(p1.groups[0]).toMatchObject({ key: directoryGroupKeyOf(cliA!.workDir), cwd: slashPathOf(cliA!.workDir), total: 2 });
    expect(p1.groups[0]!.items).toMatchObject([{ id: cliA!.id, client_kind: 'cli' }]);
    expect(p1.next_cursor).toBeDefined();

    const p2 = await listImportable(desktop.client, { target: 'desktop', limit: '1', cursor: p1.next_cursor! });
    expect(p2.groups).toHaveLength(1);
    expect(p2.groups[0]!.key).toBe(directoryGroupKeyOf(cliB!.workDir));
    expect(p2.groups[0]!.items.map((item) => item.id)).toEqual([cliB!.id]);
    expect(p2.next_cursor).toBeUndefined();

    expect((await listImportable(desktop.client, { target: 'desktop', q: 'WS-CLI' })).total).toBe(2);
    expect((await listImportable(desktop.client, { target: 'desktop', q: 'visibility_marker_cli' })).total).toBe(2);
    expect((await listImportable(desktop.client, { target: 'desktop', client_kinds: 'cli' })).total).toBe(2);
    const byId = await listImportable(desktop.client, { target: 'desktop', session_id: cliA!.id });
    expect(byId.total).toBe(1);
    expect(byId.groups[0]!.items.map((item) => item.id)).toEqual([cliA!.id]);

    expect(await errorCodeOf(await desktop.client.rest.raw('/api/v1/sessions:importable?target=desktop&cursor=%%%invalid'))).toBe(40922);
    expect(await errorCodeOf(await desktop.client.rest.raw('/api/v1/sessions:importable'))).toBe(40001);
    expect(await errorCodeOf(await desktop.client.rest.raw('/api/v1/sessions:importable?target=desktop&client_kinds=vscode'))).toBe(40001);
    expect(
      await errorCodeOf(
        await desktop.client.rest.raw('/api/v1/sessions:import', { method: 'POST', body: { ids: [cliA!.id] } }),
      ),
    ).toBe(40001);

    const socket = await desktop.client.connect();
    desktop.sockets.push(socket);

    const imported = await desktop.client.rest.post<{
      succeeded: number;
      failed: number;
      results: { id: string; ok: boolean; error?: { code: number } }[];
    }>('/api/v1/sessions:import', { ids: [cliA!.id, 'missing-session'], target: 'desktop' });
    expect(imported.succeeded).toBe(1);
    expect(imported.failed).toBe(1);
    expect(imported.results).toMatchObject([
      { id: cliA!.id, ok: true },
      { id: 'missing-session', ok: false, error: { code: 40401 } },
    ]);

    await socket.waitFor(
      (frame) =>
        frame.type === 'session' &&
        frame['change'] === 'updated' &&
        (frame['session'] as { id?: string } | undefined)?.id === cliA!.id,
    );
    await socket.waitFor(
      (frame) =>
        frame.type === 'workspace' &&
        frame['change'] === 'updated' &&
        (frame['workspace'] as { id?: string } | undefined)?.id === cliA!.workspaceId,
    );

    expect(await listSessionIds(desktop.client)).toContain(cliA!.id);
    expect(await listSessionIds(desktop.client)).not.toContain(cliB!.id);
    const workspaces = await desktop.client.rest.get<{
      items: { root: string; session_count: number; visibility?: string[] }[];
    }>('/api/v1/workspaces');
    const wsCli = workspaces.items.find((w) => w.root === slashPathOf(cliA!.workDir));
    expect(wsCli?.session_count).toBe(1);
    expect(wsCli?.visibility).toEqual(['cli', 'desktop']);

    const remaining = await listImportable(desktop.client, { target: 'desktop' });
    expect(remaining.total).toBe(1);
    expect(remaining.groups.flatMap((group) => group.items.map((item) => item.id))).toEqual([cliB!.id]);
  } finally {
    await desktop.close();
  }

  const cliWeb = await startClientServer(homeDir, 'cli');
  try {
    const forDesktop = await listImportable(cliWeb.client, { target: 'desktop' });
    expect(forDesktop.groups.flatMap((group) => group.items.map((item) => item.id))).toEqual([cliB!.id]);
    expect(await listImportable(cliWeb.client, { target: 'cli' })).toEqual({ total: 0, groups: [] });

    const intoCli = await cliWeb.client.rest.post<{ succeeded: number; failed: number }>('/api/v1/sessions:import', {
      ids: [cliB!.id],
      target: 'cli',
    });
    expect(intoCli).toMatchObject({ succeeded: 1, failed: 0 });
    expect((await cliWeb.client.session(cliB!.id))['visibility']).toEqual(['cli']);
  } finally {
    await cliWeb.close();
  }
}, 60_000);

test('only desktop-host prompts widen CLI sessions, and web/RC creates and forks stay desktop-visible', async ({ testHome, model }) => {
  const homeDir = testHome.dataDir;
  await model.listen();
  await writeKimiConfig(homeDir, { ...fakeModelConfig(model), promptPrediction: { enabled: false } });
  model.script(
    say('ack cli web prompt'),
    say('ack cli rc prompt'),
    say('ack desktop rc prompt'),
    say('ack desktop local prompt'),
    say('ack web created'),
  );
  const seeded = await seedMatrixSessions(homeDir, testHome.root);
  const cliSessions = seeded.filter((s) => s.kind === 'cli');
  const [cliA, cliB] = [cliSessions[0]!, cliSessions[1]!];
  const vscodeSession = seeded.find((s) => s.kind === 'vscode')!;
  let forkedByDesktopRcId: string;
  let webCreatedId: string;
  let rcCreatedId: string;

  const cliWeb = await startClientServer(homeDir, 'cli');
  try {
    await cliWeb.client.prompt(cliA.id, 'follow up from cli web');
    await cliWeb.client.waitIdle(cliA.id);
    const cliTurns = await cliWeb.client.turns(cliA.id);
    expect(cliTurns[0]?.['error']).toBeUndefined();
    expect(cliTurns).toMatchObject([
      { status: 'ended', outcome: 'completed' },
    ]);
    await postWithRc(cliWeb, `/api/v1/sessions/${cliB.id}/prompts`, {
      content: [{ type: 'text', text: 'follow up from cli rc' }],
    });
    await cliWeb.client.waitIdle(cliB.id);
    for (const s of cliSessions) {
      expect((await cliWeb.client.session(s.id))['visibility']).toEqual(['cli']);
    }
  } finally {
    await cliWeb.close();
  }

  const desktop = await startClientServer(homeDir, 'desktop');
  try {
    expect(await listSessionIds(desktop.client)).toEqual(idsOf(seeded, DESKTOP_VISIBLE_KINDS));

    const socket = await desktop.client.connect();
    desktop.sockets.push(socket);
    await socket.subscribe(cliA.id);
    expect(socket.turns(cliA.id)).toHaveLength(1);

    await postWithRc(desktop, `/api/v1/sessions/${cliA.id}/prompts`, {
      content: [{ type: 'text', text: 'follow up from desktop rc' }],
    });
    await desktop.client.waitIdle(cliA.id);
    await socket.waitFor(
      (frame) =>
        frame.type === 'session' &&
        frame['change'] === 'updated' &&
        (frame['session'] as { id?: string } | undefined)?.id === cliA.id,
    );

    expect((await desktop.client.session(cliA.id))['visibility']).toEqual(['cli', 'desktop']);
    expect(await listSessionIds(desktop.client)).toContain(cliA.id);
    expect(await listSessionIds(desktop.client)).not.toContain(cliB.id);

    const workspaces = await desktop.client.rest.get<{
      items: { id: string; root: string; session_count: number; visibility?: string[] }[];
    }>('/api/v1/workspaces');
    const wsCli = workspaces.items.find((w) => w.root === slashPathOf(cliA.workDir));
    expect(wsCli?.session_count).toBe(1);
    expect(wsCli?.visibility).toEqual(['cli', 'desktop']);

    await desktop.client.prompt(vscodeSession.id, 'follow up from desktop local');
    await desktop.client.waitIdle(vscodeSession.id);
    expect((await desktop.client.session(vscodeSession.id))['visibility']).toEqual(['vscode', 'desktop']);
    expect(await listSessionIds(desktop.client)).toContain(vscodeSession.id);

    const forkedByDesktopRc = await postWithRc<{ id: string; client_kind?: string; visibility?: string[] }>(
      desktop,
      `/api/v1/sessions/${cliB.id}:fork`,
      {},
    );
    expect(forkedByDesktopRc).toMatchObject({ client_kind: 'desktop/rc', visibility: ['desktop', 'cli'] });
    forkedByDesktopRcId = forkedByDesktopRc.id;
    expect((await desktop.client.session(cliB.id))['visibility']).toEqual(['cli']);
  } finally {
    await desktop.close();
  }

  const cliWebAgain = await startClientServer(homeDir, 'cli');
  try {
    const webCreated = await cliWebAgain.client.createSession({ cwd: cliA.workDir, title: 'from cli web' });
    await cliWebAgain.client.prompt(webCreated.id, 'hello from cli web');
    await cliWebAgain.client.waitIdle(webCreated.id);
    expect(webCreated).toMatchObject({ client_kind: 'cli/web', visibility: ['desktop', 'cli'] });
    webCreatedId = webCreated.id;

    const rcCreated = await postWithRc<{ id: string; client_kind?: string; visibility?: string[] }>(
      cliWebAgain,
      '/api/v1/sessions',
      { cwd: cliA.workDir, title: 'from cli rc' },
    );
    expect(rcCreated).toMatchObject({ client_kind: 'cli/rc', visibility: ['desktop', 'cli'] });
    rcCreatedId = rcCreated.id;
  } finally {
    await cliWebAgain.close();
  }

  const restartedDesktop = await startClientServer(homeDir, 'desktop');
  try {
    const ids = await listSessionIds(restartedDesktop.client);
    expect(ids).toContain(cliA.id);
    expect(ids).toContain(vscodeSession.id);
    expect(ids).not.toContain(cliB.id);
    expect(ids).toEqual(expect.arrayContaining([forkedByDesktopRcId, webCreatedId, rcCreatedId]));
  } finally {
    await restartedDesktop.close();
  }
}, 60_000);

test('first-class visibility: [] sessions preserve creator client_kind, stay hidden across prompts, skills, and :fork, and support ?visibility=hidden|all across restarts', async ({ testHome, model }) => {
  const homeDir = testHome.dataDir;
  await model.listen();
  await writeKimiConfig(homeDir, { ...fakeModelConfig(model), promptPrediction: { enabled: false } });
  model.script(
    say('hidden turn 1 reply'),
    say('hidden skill reply'),
    say('cli hidden reply'),
  );

  const workDir = join(testHome.root, 'ws-hidden-first-class');
  const skillDir = join(workDir, '.agents', 'skills', 'bg-check');
  await mkdir(skillDir, { recursive: true });
  await writeFile(
    join(skillDir, 'SKILL.md'),
    '---\nname: bg-check\ndescription: Background check skill\n---\nRun background check.\n',
    'utf8',
  );

  let explicitHiddenId = '';
  let sugarHiddenId = '';
  let forkedHiddenId = '';
  let visibleSessionId = '';

  const desktop = await startClientServer(homeDir, 'desktop');
  try {
    const socket = await desktop.client.connect();
    desktop.sockets.push(socket);

    const explicitHidden = await desktop.client.rest.post<{
      id: string;
      client_kind?: string;
      visibility?: string[];
    }>('/api/v1/sessions', {
      workspace_root: workDir,
      title: 'Explicit empty visibility',
      visibility: [],
    });
    expect(explicitHidden.client_kind).toBe('desktop');
    expect(explicitHidden.visibility).toEqual([]);
    explicitHiddenId = explicitHidden.id;

    const sugarHidden = await desktop.client.rest.post<{
      id: string;
      client_kind?: string;
      visibility?: string[];
    }>('/api/v1/sessions', {
      workspace_root: workDir,
      title: 'Sugar hidden true',
      hidden: true,
    });
    expect(sugarHidden.client_kind).toBe('desktop');
    expect(sugarHidden.visibility).toEqual([]);
    sugarHiddenId = sugarHidden.id;

    const initialWorkspaces = await desktop.client.rest.get<{ items: { root: string }[] }>('/api/v1/workspaces');
    expect(initialWorkspaces.items.find((w) => w.root === slashPathOf(workDir))).toBeUndefined();
    expect(await listSessionIds(desktop.client)).toEqual([]);

    await desktop.client.prompt(explicitHiddenId, 'run background task');
    await desktop.client.waitIdle(explicitHiddenId);
    expect((await desktop.client.session(explicitHiddenId))['visibility']).toEqual([]);

    await desktop.client.rest.post(`/api/v1/sessions/${encodeURIComponent(explicitHiddenId)}/skills/bg-check:activate`, {
      args: 'check status',
    });
    await desktop.client.waitIdle(explicitHiddenId);
    expect((await desktop.client.session(explicitHiddenId))['visibility']).toEqual([]);

    const forkedHidden = await desktop.client.rest.post<{
      id: string;
      client_kind?: string;
      visibility?: string[];
    }>(`/api/v1/sessions/${encodeURIComponent(explicitHiddenId)}:fork`, {});
    expect(forkedHidden.client_kind).toBe('desktop');
    expect(forkedHidden.visibility).toEqual([]);
    forkedHiddenId = forkedHidden.id;

    const visibleSession = await desktop.client.createSession({ cwd: workDir, title: 'Normal visible' });
    visibleSessionId = visibleSession.id;

    expect(await listSessionIds(desktop.client)).toEqual([visibleSessionId]);
    expect(await listSessionIds(desktop.client, { visibility: 'visible' })).toEqual([visibleSessionId]);
    expect(await listSessionIds(desktop.client, { visibility: 'hidden' })).toEqual(
      [explicitHiddenId, sugarHiddenId, forkedHiddenId].toSorted(),
    );
    expect(await listSessionIds(desktop.client, { visibility: 'all' })).toEqual(
      [visibleSessionId, explicitHiddenId, sugarHiddenId, forkedHiddenId].toSorted(),
    );
    expect(await listSessionIds(desktop.client, { include_hidden: 'true' })).toEqual(
      [visibleSessionId, explicitHiddenId, sugarHiddenId, forkedHiddenId].toSorted(),
    );

    await socket.waitFor(
      (frame) =>
        frame.type === 'session' &&
        (frame['session'] as { id?: string } | undefined)?.id === visibleSessionId,
    );
    expect(
      socket.frames.some(
        (f) =>
          f.type === 'session' &&
          [explicitHiddenId, sugarHiddenId, forkedHiddenId].includes(
            (f['session'] as { id?: string } | undefined)?.id ?? '',
          ),
      ),
    ).toBe(false);
  } finally {
    await desktop.close();
  }

  const cli = await startClientServer(homeDir, 'cli');
  let cliHiddenId = '';
  try {
    const cliHidden = await cli.client.rest.post<{ id: string; client_kind?: string; visibility?: string[] }>(
      '/api/v1/sessions',
      { workspace_root: workDir, title: 'CLI hidden background', visibility: [] },
    );
    expect(cliHidden.client_kind).toBe('cli/web');
    expect(cliHidden.visibility).toEqual([]);
    cliHiddenId = cliHidden.id;
    await cli.client.prompt(cliHiddenId, 'cli background prompt');
    await cli.client.waitIdle(cliHiddenId);
  } finally {
    await cli.close();
  }

  const restarted = await startClientServer(homeDir, 'desktop');
  try {
    expect(await listSessionIds(restarted.client)).toEqual([visibleSessionId]);
    expect(await listSessionIds(restarted.client, { visibility: 'hidden' })).toEqual(
      [explicitHiddenId, sugarHiddenId, forkedHiddenId, cliHiddenId].toSorted(),
    );
    expect(await listSessionIds(restarted.client, { visibility: 'all' })).toEqual(
      [visibleSessionId, explicitHiddenId, sugarHiddenId, forkedHiddenId, cliHiddenId].toSorted(),
    );

    const importable = await restarted.client.rest.get<{ total: number }>(
      '/api/v1/sessions:importable',
      { target: 'desktop' },
    );
    expect(importable.total).toBe(0);
  } finally {
    await restarted.close();
  }
}, 60_000);
