import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createPosixTrustChecker,
  createWindowsTrustChecker,
  IManagedPolicyOptions,
  IManagedPolicyTrustChecker,
} from '@moonshot-ai/agent-core-v2';
import { removeDirectory, writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { bash, createFakeModel, say as answer, type FakeModel } from '@moonshot-ai/testkit/model';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestClient, type TestClient } from './_helpers/acpClient';

interface SessionAnswer {
  readonly sessionId: string;
  readonly configOptions: ReadonlyArray<{ readonly id: string; readonly currentValue: string; readonly options: ReadonlyArray<{ readonly value: string }> }>;
  readonly modes: { readonly currentModeId: string; readonly availableModes: ReadonlyArray<{ readonly id: string }> };
}

const DENIED = 'acme/denied';
const ALLOWED = 'acme/allowed';
const DENY = { 'policy.toml': `[models]\ndenied_models = ["${DENIED}"]\n` };

describe('when managed policy blocks the model of a session', () => {
  let homeDir: string;
  let managedDir: string;
  let llm: FakeModel;
  let client: TestClient | undefined;

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'acp-policy-home-'));
    managedDir = await mkdtemp(join(tmpdir(), 'acp-policy-managed-'));
    llm = createFakeModel({ models: ['denied', 'allowed'] });
    await llm.listen();
    await writeKimiConfig(homeDir,{ ...{
      defaultModel: DENIED,
      providers: { acme: { type: 'openai', baseUrl: llm.baseUrl, apiKey: 'sk-test' } },
      models: {
        [ALLOWED]: { provider: 'acme', model: 'allowed', maxContextSize: 131_072 },
        [DENIED]: { provider: 'acme', model: 'denied', maxContextSize: 131_072 },
      },
    }, promptPrediction: { enabled: false } });
  });

  afterEach(async () => {
    await client?.close();
    client = undefined;
    await llm.close();
    await removeDirectory(homeDir);
    await removeDirectory(managedDir);
  });

  async function connect(policy: Readonly<Record<string, string>> = {}): Promise<TestClient> {
    for (const [name, content] of Object.entries(policy)) await writeFile(join(managedDir, name), content, { mode: 0o644 });
    client = await createTestClient({
      homeDir,
      disableAuth: false,
      extraSeeds: [
        [IManagedPolicyOptions, { _serviceBrand: undefined, rootDir: managedDir }],
        [IManagedPolicyTrustChecker, process.platform === 'win32' ? createWindowsTrustChecker() : createPosixTrustChecker(process.getuid!())],
      ],
    });
    await client.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
    return client;
  }

  function say(acp: TestClient, sessionId: string): Promise<unknown> {
    return acp.send('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'hi' }] });
  }

  async function savedSession(): Promise<string> {
    const acp = await connect();
    const { sessionId } = (await acp.send('session/new', { cwd: homeDir, mcpServers: [] })) as SessionAnswer;
    llm.script(answer('hello'));
    await say(acp, sessionId);
    await acp.close();
    return sessionId;
  }

  async function load(acp: TestClient, sessionId: string): Promise<string | undefined> {
    const loaded = (await acp.send('session/load', { sessionId, cwd: homeDir, mcpServers: [] })) as SessionAnswer;
    return loaded.configOptions.find((option) => option.id === 'model')?.currentValue;
  }

  async function shown(acp: TestClient, text: string): Promise<void> {
    await vi.waitFor(() => {
      expect(JSON.stringify(acp.sessionUpdates())).toContain(JSON.stringify(text).slice(1, -1));
    }, { timeout: 4_000 });
  }

  function askedModels(): string[] {
    return llm.requests().map((request) => (JSON.parse(request.rawBody) as { model: string }).model);
  }

  it('says which model a loaded session moved to, once', async () => {
    const sessionId = await savedSession();
    const acp = await connect(DENY);

    expect(await load(acp, sessionId)).toBe(ALLOWED);
    await shown(acp, `Restored model "${DENIED}" is blocked by managed policy (model "${DENIED}" is in denied_models); using "${ALLOWED}".`);
    llm.script(answer('hello'));
    await expect(say(acp, sessionId)).resolves.toMatchObject({ stopReason: 'end_turn' });
    expect(askedModels()).toEqual(['denied', 'allowed']);

    const before = acp.sessionUpdates().length;
    await load(acp, sessionId);
    await vi.waitFor(() => {
      expect(JSON.stringify(acp.sessionUpdates().slice(before))).toContain('available_commands_update');
    }, { timeout: 4_000 });
    await acp.send('session/list');
    expect(JSON.stringify(acp.sessionUpdates()).split('blocked by managed policy').length - 1).toBe(1);
  });

  it.each<{ name: string; policy: Readonly<Record<string, string>>; models: string[]; modes: string[] }>([
    { name: 'denied model', policy: DENY, models: [ALLOWED], modes: ['default', 'plan', 'auto', 'yolo'] },
    { name: 'pinned model', policy: { 'config.toml': `default_model = "${ALLOWED}"\n` }, models: [ALLOWED], modes: ['default', 'plan', 'auto', 'yolo'] },
    { name: 'allowed permission modes', policy: { 'policy.toml': '[permission]\nallowed_modes = ["manual", "yolo"]\n' }, models: [ALLOWED, DENIED], modes: ['default', 'plan', 'yolo'] },
    { name: 'pinned permission mode it does not allow', policy: { 'config.toml': 'default_permission_mode = "auto"\n', 'policy.toml': '[permission]\nallowed_modes = ["manual", "yolo"]\n' }, models: [ALLOWED, DENIED], modes: ['default', 'plan', 'yolo'] },
    { name: 'pinned permission mode', policy: { 'config.toml': 'default_permission_mode = "auto"\n' }, models: [ALLOWED, DENIED], modes: ['plan', 'auto'] },
    { name: 'list of permission modes without manual', policy: { 'policy.toml': '[permission]\nallowed_modes = ["yolo"]\n' }, models: [ALLOWED, DENIED], modes: ['plan', 'yolo'] },
  ])('offers only the choices a policy with a $name accepts', async ({ policy, models, modes }) => {
    const acp = await connect(policy);
    const opened = (await acp.send('session/new', { cwd: homeDir, mcpServers: [] })) as SessionAnswer;
    const offered = (id: string): Set<string> => new Set(opened.configOptions.find((option) => option.id === id)!.options.map(({ value }) => value));

    expect(offered('model')).toEqual(new Set(models));
    expect(offered('mode')).toEqual(new Set(modes));
    expect(opened.modes.availableModes.map(({ id }) => id)).toEqual(modes);
    for (const modeId of modes) await expect(acp.send('session/set_mode', { sessionId: opened.sessionId, modeId })).resolves.toEqual({});
    for (const value of models) {
      await expect(acp.send('session/set_config_option', { sessionId: opened.sessionId, configId: 'model', value })).resolves.toBeDefined();
    }
  });

  it('offers only the models of the providers a policy allows', async () => {
    const model = { model: 'allowed', maxContextSize: 131_072 };
    const provider = { type: 'openai', baseUrl: llm.baseUrl, apiKey: 'sk-test' } as const;
    await writeKimiConfig(homeDir,{ ...{
      defaultModel: ALLOWED,
      providers: { acme: provider, other: provider },
      models: { [ALLOWED]: { provider: 'acme', ...model }, plain: { provider: 'other', ...model } },
    }, promptPrediction: { enabled: false } });
    const acp = await connect({ 'policy.toml': '[models]\nallowed_providers = ["acme"]\n' });

    const { configOptions } = (await acp.send('session/new', { cwd: homeDir, mcpServers: [] })) as SessionAnswer;

    expect(configOptions.find((option) => option.id === 'model')?.options.map(({ value }) => value)).toEqual([ALLOWED]);
  });

  it('says which model a new session uses instead of a denied default', async () => {
    const acp = await connect(DENY);

    const { configOptions } = (await acp.send('session/new', { cwd: homeDir, mcpServers: [] })) as SessionAnswer;

    expect(configOptions.find((option) => option.id === 'model')?.currentValue).toBe(ALLOWED);
    await shown(acp, `Default model "${DENIED}" is blocked by managed policy (model "${DENIED}" is in denied_models); using "${ALLOWED}".`);
  });

  it.each(['auto', 'yolo'] as const)('plans under a policy that pins %s, then goes back to it', async (pinned) => {
    const acp = await connect({ 'config.toml': `default_permission_mode = "${pinned}"\n` });
    const { sessionId } = (await acp.send('session/new', { cwd: homeDir, mcpServers: [] })) as SessionAnswer;

    await expect(acp.send('session/set_mode', { sessionId, modeId: 'plan' })).resolves.toEqual({});
    llm.script(bash('echo planned > made.txt'), answer('hello'));
    await expect(say(acp, sessionId)).resolves.toMatchObject({ stopReason: 'end_turn' });
    expect(llm.requests().at(-1)!.rawBody).toContain('Plan mode is active');
    await expect(readFile(join(homeDir, 'made.txt'), 'utf8')).resolves.toBe('planned\n');

    await expect(acp.send('session/set_mode', { sessionId, modeId: pinned })).resolves.toEqual({});
    const shown = acp
      .sessionUpdates()
      .map(({ params }) => (params as { update: { sessionUpdate: string; currentModeId?: string } }).update)
      .filter(({ sessionUpdate }) => sessionUpdate === 'current_mode_update')
      .map(({ currentModeId }) => currentModeId);
    expect(shown).toEqual(['plan', pinned]);
  });

  it('refuses to plan in a session that another client has used, under a policy without manual approvals', async () => {
    const first = await connect({ 'policy.toml': '[permission]\nallowed_modes = ["yolo", "auto"]\n' });
    const { sessionId } = (await first.send('session/new', { cwd: homeDir, mcpServers: [] })) as SessionAnswer;
    llm.script(answer('One.'), answer('Two.'));
    await say(first, sessionId);
    const second = await connect();
    onTestFinished(() => first.close());
    await vi.waitFor(() => load(second, sessionId), { timeout: 10_000, interval: 200 });
    await say(second, sessionId);
    await second.send('session/close', { sessionId });

    await expect(first.send('session/set_mode', { sessionId, modeId: 'plan' })).rejects.toThrow(/session\.stale/);
  }, 20_000);
});
