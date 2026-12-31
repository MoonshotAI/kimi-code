import type { TestHome } from '@moonshot-ai/testkit/fixtures';
import { homeFixtures, type HomeFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import {
  activateSkill,
  addMcpServer,
  bootstrap,
  deleteMcpEntry,
  deleteSkillEntry,
  getCapability,
  getMcpServer,
  KapError,
  listCapabilities,
  listMcpAuthStatuses,
  listMcpEntries,
  listMcpServers,
  listSessionSkills,
  listSkillEntries,
  listSkillFiles,
  listTools,
  listWorkspaceSkills,
  logSeed,
  parseMcpEntries,
  readMcpEntry,
  readSkillFile,
  removeMcpServer,
  resolveLoggingConfig,
  runCapabilityAction,
  saveMcpEntries,
  setMcpEntryEnabled,
  setSkillEnabled,
  shutdownApp,
  updateMcpServer,
  type Scope,
} from '#/index';
import { ErrorCode } from '#/kap/protocol/error-codes';

import { stubClientIdentity } from '../../app/bootstrap/stubs';

interface OperationFixtures {
  readonly kap: { readonly core: Scope };
}

const test = base.extend<HomeFixtures & OperationFixtures>({
  ...homeFixtures(),
  kap: async ({ testHome }, use) => {
    const { dataDir, home, workspace }: TestHome = testHome;
    const { app } = bootstrap(
      { homeDir: dataDir, osHomeDir: home, cwd: workspace, clientIdentity: stubClientIdentity, env: {} },
      logSeed(resolveLoggingConfig({ homeDir: dataDir, env: {} })),
    );
    await use({ core: app });
    await shutdownApp(app);
  },
});

async function failure(run: Promise<unknown>): Promise<KapError> {
  const error = await run.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(KapError);
  return error as KapError;
}

const GLOBAL = { scope: 'global' } as const;

test('MCP entries are checked, saved, read, switched off and deleted in the user file', async ({ kap: { core } }) => {
  const parsed = await parseMcpEntries(
    { core },
    { text: '{ "mcpServers": { "ok": { "command": "npx" }, "legacy": { "type": "sse", "url": "https://example.com/sse" } } }' },
  );
  expect(parsed.servers).toEqual([{ name: 'ok', transport: 'stdio', entry: { command: 'npx' } }]);
  expect(parsed.errors).toEqual([expect.objectContaining({ server: 'legacy', code: 'unsupported-type', field: 'type' })]);

  const saved = await saveMcpEntries(
    { core },
    { target: GLOBAL, mode: 'create', servers: [{ name: 'pg', entry: { command: 'pg', args: ['--readonly'] } }] },
  );
  expect(saved.servers).toEqual([
    expect.objectContaining({ name: 'pg', source: 'custom', scope: 'global', summary: 'pg --readonly', enabled: true }),
  ]);
  expect((await listMcpEntries({ core }, { source: 'custom' })).servers.map((entry) => entry.name)).toEqual(['pg']);
  expect(await readMcpEntry({ core }, { target: GLOBAL, name: 'pg' })).toMatchObject({
    name: 'pg',
    scope: 'global',
    entry: { command: 'pg', args: ['--readonly'] },
  });

  const twice = await failure(
    saveMcpEntries({ core }, { target: GLOBAL, mode: 'create', servers: [{ name: 'pg', entry: { command: 'other' } }] }),
  );
  expect(twice.code).toBe(ErrorCode.MCP_SERVER_CONFLICT);
  expect(twice.details).toEqual({ conflicts: [expect.objectContaining({ name: 'pg', source: 'custom', scope: 'global' })] });

  expect((await setMcpEntryEnabled({ core }, { target: GLOBAL, name: 'pg', enabled: false })).enabled).toBe(false);
  expect(await deleteMcpEntry({ core }, { target: GLOBAL, name: 'pg' })).toEqual({ ok: true });
  expect((await listMcpEntries({ core }, { source: 'custom' })).servers).toEqual([]);

  const gone = await failure(setMcpEntryEnabled({ core }, { target: GLOBAL, name: 'pg', enabled: true }));
  expect(gone.code).toBe(ErrorCode.MCP_SERVER_NOT_FOUND);
  const noProject = await failure(readMcpEntry({ core }, { target: { scope: 'project', project_id: 'absent' }, name: 'pg' }));
  expect([noProject.code, noProject.message]).toEqual([ErrorCode.WORKSPACE_NOT_FOUND, 'project absent does not exist']);
});

test('an MCP server is added, shown, replaced and removed by name', async ({ kap: { core } }) => {
  const added = await addMcpServer({ core }, { name: 'a', transport: 'stdio', command: 'run-a', args: ['--verbose'] });
  expect(added).toEqual([
    expect.objectContaining({
      name: 'a',
      source: 'global',
      mutable: true,
      config: expect.objectContaining({ transport: 'stdio', command: 'run-a', args: ['--verbose'] }),
    }),
  ]);
  expect(await getMcpServer({ core }, { name: 'a' })).toMatchObject({ name: 'a', config: { command: 'run-a' } });

  const replaced = await updateMcpServer({ core }, { name: 'a' }, { transport: 'stdio', command: 'run-b' });
  expect(replaced.map((server) => [server.name, server.config.transport === 'stdio' && server.config.command])).toEqual([
    ['a', 'run-b'],
  ]);
  expect(await listMcpAuthStatuses({ core }, { verify: 'false' })).toEqual([expect.objectContaining({ name: 'a' })]);

  expect(await removeMcpServer({ core }, { name: 'a' })).toEqual([]);
  expect(await listMcpServers({ core })).toEqual([]);
  const gone = await failure(getMcpServer({ core }, { name: 'a' }));
  expect(gone.code).toBe(ErrorCode.MCP_SERVER_NOT_FOUND);
  expect(gone.message).toContain('a');
});

test('the skills on this machine are listed with their files, and what is not there is refused', async ({ kap: { core } }) => {
  const builtin = (await listSkillEntries({ core }, { source: 'builtin' })).skills;
  expect(builtin.map((skill) => skill.name)).toContain('update-config');
  expect(builtin.every((skill) => skill.source === 'builtin' && !skill.toggleable)).toBe(true);

  expect((await listSkillFiles({ core }, { builtin: 'update-config' })).files.map((file) => file.path)).toEqual(['SKILL.md']);
  const file = await readSkillFile({ core }, { builtin: 'update-config', file: 'SKILL.md' });
  expect(file).toMatchObject({ path: 'SKILL.md', is_binary: false });
  expect(file.content).toContain('update-config');

  for (const call of [() => listSkillFiles({ core }, {}), () => listSkillFiles({ core }, { builtin: 'update-config', path: '/x/SKILL.md' })]) {
    const error = await failure(call());
    expect([error.code, error.message]).toEqual([ErrorCode.VALIDATION_FAILED, 'Provide exactly one of path or builtin']);
  }
  const missing = '/nowhere/skills/absent/SKILL.md';
  expect((await failure(setSkillEnabled({ core }, { path: missing, enabled: false }))).code).toBe(ErrorCode.SKILL_NOT_FOUND);
  expect((await failure(deleteSkillEntry({ core }, { path: missing }))).code).toBe(ErrorCode.SKILL_NOT_FOUND);

  const workspace = await failure(listWorkspaceSkills({ core }, { workspace_id: 'absent' }));
  expect([workspace.code, workspace.message]).toEqual([ErrorCode.WORKSPACE_NOT_FOUND, 'workspace absent does not exist']);
  const session = await failure(listSessionSkills({ core }, { session_id: 'absent' }));
  expect([session.code, session.message]).toEqual([ErrorCode.SESSION_NOT_FOUND, 'session absent does not exist']);
});

test('activating a skill needs its action and a session that exists', async ({ kap: { core } }) => {
  const bare = await failure(activateSkill({ core }, { session_id: 'absent', tail: 'update-config' }, {}));
  expect([bare.code, bare.message]).toEqual([ErrorCode.VALIDATION_FAILED, 'unsupported action: update-config']);
  const other = await failure(activateSkill({ core }, { session_id: 'absent', tail: 'update-config:nope' }, {}));
  expect(other.code).toBe(ErrorCode.VALIDATION_FAILED);

  const noSession = await failure(activateSkill({ core }, { session_id: 'absent', tail: 'update-config:activate' }, {}));
  expect([noSession.code, noSession.message]).toEqual([ErrorCode.SESSION_NOT_FOUND, 'session absent does not exist']);
});

test('capabilities report how ready they are and refuse unknown ids and actions', async ({ kap: { core } }) => {
  const { capabilities } = await listCapabilities({ core });
  expect(capabilities.length).toBeGreaterThan(0);
  const [first] = capabilities;
  expect(await getCapability({ core }, { capability_id: first!.id })).toMatchObject({ id: first!.id, plugin_id: first!.plugin_id });

  expect((await failure(getCapability({ core }, { capability_id: 'absent' }))).code).toBe(ErrorCode.CAPABILITY_NOT_FOUND);
  const bare = await failure(runCapabilityAction({ core }, { tail: first!.id }));
  expect([bare.code, bare.message]).toEqual([ErrorCode.VALIDATION_FAILED, `unsupported action: ${first!.id}`]);
  expect((await failure(runCapabilityAction({ core }, { tail: `${first!.id}:nope` }))).code).toBe(ErrorCode.VALIDATION_FAILED);
  expect((await failure(runCapabilityAction({ core }, { tail: 'absent:request-permissions' }))).code).toBe(
    ErrorCode.CAPABILITY_NOT_FOUND,
  );
});

test('with no session there are no tools to list', async ({ kap: { core } }) => {
  expect(await listTools({ core })).toEqual({ tools: [] });
});
