import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { startServer, type RunningServer } from '@moonshot-ai/kap-server';
import { until, writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { KapClient } from '@moonshot-ai/testkit/kap';
import { fakeModelConfig, say } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

const test = base.extend({ ...modelFixtures(), ...homeFixtures() });

interface StartedClient {
  readonly server: RunningServer;
  readonly client: KapClient;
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
  return {
    server,
    client,
    close: async () => {
      await client.closeSockets();
      await server.close();
    },
  };
}

async function listSessionIds(client: KapClient, query: Record<string, string> = {}): Promise<string[]> {
  const page = await client.rest.get<{ items: { id: string }[] }>('/api/v1/sessions', query);
  return page.items.map((item) => item.id).toSorted();
}

async function searchAllSessionIds(
  client: KapClient,
  query: string,
  expectedIndexedSessions: number,
): Promise<string[]> {
  await until('search index settled', async () => {
    const probe = await client.rest.post<{
      index_state: { state: string; stale?: boolean; indexed_sessions: number };
    }>('/api/v1/search', { query });
    const settled =
      probe.index_state.state === 'ready' &&
      probe.index_state.indexed_sessions >= expectedIndexedSessions;
    if (!settled) throw new Error(`index_state: ${JSON.stringify(probe.index_state)}`);
    return true;
  });
  const ids = new Set<string>();
  let pageToken: string | undefined;
  for (;;) {
    const page = await client.rest.post<{
      items: { session_id: string }[];
      has_more: boolean;
      page_token?: string;
    }>('/api/v1/search', { query, page_size: 1, page_token: pageToken });
    for (const hit of page.items) ids.add(hit.session_id);
    if (!page.has_more || page.page_token === undefined) break;
    pageToken = page.page_token;
  }
  return [...ids].toSorted();
}

test('desktop filters CLI projects and sessions until prompted, while CLI web sees everything', async ({ testHome, model }) => {
  const homeDir = testHome.dataDir;
  await model.listen();
  await writeKimiConfig(homeDir, fakeModelConfig(model));
  const wsA = join(testHome.root, 'ws-a');
  const wsC = join(testHome.root, 'ws-c');
  const wsD = join(testHome.root, 'ws-d');
  for (const dir of [wsA, wsC, wsD]) await mkdir(dir, { recursive: true });
  model.script(say('ack cli a1'), say('ack cli b'), say('ack cli c'), say('ack desktop'), say('ack follow up'));

  let cliA: string;
  let cliB: string;
  let cliC: string;
  const cliWriter = await startClientServer(homeDir, 'cli');
  try {
    cliA = (await cliWriter.client.createSession({ cwd: wsA, title: 'cli a1' })).id;
    await cliWriter.client.prompt(cliA, 'visibility_marker from cli a1');
    await cliWriter.client.waitIdle(cliA);
    cliB = (await cliWriter.client.createSession({ cwd: wsA, title: 'cli b' })).id;
    await cliWriter.client.prompt(cliB, 'visibility_marker from cli b');
    await cliWriter.client.waitIdle(cliB);
    cliC = (await cliWriter.client.createSession({ cwd: wsC, title: 'cli c' })).id;
    await cliWriter.client.prompt(cliC, 'visibility_marker from cli c');
    await cliWriter.client.waitIdle(cliC);
  } finally {
    await cliWriter.close();
  }

  const desktop = await startClientServer(homeDir, 'desktop');
  let deskSessionId: string;
  try {
    expect(await listSessionIds(desktop.client)).toEqual([]);
    const groupedEmpty = await desktop.client.rest.get<{ groups: unknown[]; total: number }>(
      '/api/v1/sessions',
      { view: 'by_workspace' },
    );
    expect(groupedEmpty.groups).toEqual([]);
    expect(groupedEmpty.total).toBe(0);
    const emptyWorkspaces = await desktop.client.rest.get<{ items: unknown[] }>('/api/v1/workspaces');
    expect(emptyWorkspaces.items).toEqual([]);

    const direct = await desktop.client.session(cliA);
    expect(direct.id).toBe(cliA);
    expect(direct).toMatchObject({ client_kind: 'cli', visibility: ['cli', 'vscode', 'acp'] });

    expect(await searchAllSessionIds(desktop.client, 'visibility_marker', 3)).toEqual([]);

    const socket = await desktop.client.connect();
    await socket.subscribe(cliA);
    expect(socket.turns(cliA)).toHaveLength(1);

    const created = await desktop.client.createSession({ cwd: wsD, title: 'desktop own' });
    deskSessionId = created.id;
    await desktop.client.prompt(deskSessionId, 'visibility_marker from desktop');
    await desktop.client.waitIdle(deskSessionId);

    expect(await listSessionIds(desktop.client)).toEqual([deskSessionId]);

    await desktop.client.prompt(cliA, 'desktop follow up');
    await desktop.client.waitIdle(cliA);

    await socket.waitFor(
      (frame) =>
        frame.type === 'session' &&
        frame['change'] === 'updated' &&
        (frame['session'] as { id?: string } | undefined)?.id === cliA,
    );

    expect(await listSessionIds(desktop.client)).toEqual([cliA, deskSessionId].toSorted());
    const flat = await desktop.client.rest.get<{ total: number }>('/api/v1/sessions');
    expect(flat.total).toBe(2);

    const workspaces = await desktop.client.rest.get<{
      items: { id: string; root: string; session_count: number; visibility?: string[] }[];
    }>('/api/v1/workspaces');
    const wsAWire = workspaces.items.find((w) => w.root === wsA);
    const wsDWire = workspaces.items.find((w) => w.root === wsD);
    expect(workspaces.items).toHaveLength(2);
    expect(wsAWire?.session_count).toBe(1);
    expect(wsAWire?.visibility).toContain('desktop');
    expect(wsDWire?.session_count).toBe(1);
    expect(wsDWire?.visibility).toBeUndefined();

    const grouped = await desktop.client.rest.get<{
      groups: { workspace_id: string; total: number; sessions: { id: string }[] }[];
    }>('/api/v1/sessions', { view: 'by_workspace' });
    const wsAGroup = grouped.groups.find((g) => g.workspace_id === wsAWire?.id);
    expect(wsAGroup?.total).toBe(1);
    expect(wsAGroup?.sessions.map((s) => s.id)).toEqual([cliA]);

    expect(await searchAllSessionIds(desktop.client, 'visibility_marker', 3)).toEqual([cliA]);

    const insideHidden = await desktop.client.rest.post<{ items: { session_id: string }[] }>(
      '/api/v1/search',
      { query: 'visibility_marker', container: { session_id: cliB } },
    );
    expect(insideHidden.items.length).toBeGreaterThan(0);
    expect(insideHidden.items.every((hit) => hit.session_id === cliB)).toBe(true);
  } finally {
    await desktop.close();
  }

  const restartedDesktop = await startClientServer(homeDir, 'desktop');
  try {
    expect(await listSessionIds(restartedDesktop.client)).toEqual([cliA, deskSessionId].toSorted());
    expect(await searchAllSessionIds(restartedDesktop.client, 'visibility_marker', 4)).toEqual(
      [cliA, deskSessionId].toSorted(),
    );
  } finally {
    await restartedDesktop.close();
  }

  const cliWeb = await startClientServer(homeDir, 'cli');
  try {
    expect(await listSessionIds(cliWeb.client)).toEqual([cliA, cliB, cliC, deskSessionId].toSorted());
    const allWorkspaces = await cliWeb.client.rest.get<{
      items: { root: string; session_count: number }[];
    }>('/api/v1/workspaces');
    expect(allWorkspaces.items).toHaveLength(3);
    expect(allWorkspaces.items.find((w) => w.root === wsA)?.session_count).toBe(2);
  } finally {
    await cliWeb.close();
  }
}, 60_000);
