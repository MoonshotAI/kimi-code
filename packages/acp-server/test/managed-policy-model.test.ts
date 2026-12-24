import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createPosixTrustChecker,
  createWindowsTrustChecker,
  IManagedPolicyOptions,
  IManagedPolicyTrustChecker,
} from '@moonshot-ai/agent-core-v2';
import { removeDirectory, writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { createFakeModel, say as answer, type FakeModel } from '@moonshot-ai/testkit/model';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestClient, type TestClient } from './_helpers/acpClient';

interface SessionAnswer {
  readonly sessionId: string;
  readonly configOptions: ReadonlyArray<{ readonly id: string; readonly currentValue: string }>;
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
    await writeKimiConfig(homeDir, {
      defaultModel: DENIED,
      providers: { acme: { type: 'openai', baseUrl: llm.baseUrl, apiKey: 'sk-test' } },
      models: {
        [ALLOWED]: { provider: 'acme', model: 'allowed', maxContextSize: 131_072 },
        [DENIED]: { provider: 'acme', model: 'denied', maxContextSize: 131_072 },
      },
    });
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

  it('says which model a new session uses instead of a denied default', async () => {
    const acp = await connect(DENY);

    const { configOptions } = (await acp.send('session/new', { cwd: homeDir, mcpServers: [] })) as SessionAnswer;

    expect(configOptions.find((option) => option.id === 'model')?.currentValue).toBe(ALLOWED);
    await shown(acp, `Default model "${DENIED}" is blocked by managed policy (model "${DENIED}" is in denied_models); using "${ALLOWED}".`);
  });
});
