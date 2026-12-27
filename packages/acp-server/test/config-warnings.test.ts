import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { IConfigService } from '@moonshot-ai/agent-core-v2';
import { kimiConfigToml, writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { fakeModelConfig, held, say } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, useNetworkGuard, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, onTestFinished, test as base, vi } from 'vitest';

import { createTestClient } from './_helpers/acpClient';
import { editorFixtures, type EditorFixtures, type EditorSession } from './_helpers/editor';

useNetworkGuard();

const T = { timeout: 30_000 };
const INVALID_RULES = { extra: { permission: { rules: 'deny everything' } } };
const RULES_IGNORED = /Ignored invalid config section \[permission\]: rules/;
const NOTICES = { session: { notices: {} } };

const test = base.extend<HomeFixtures & ModelFixtures & EditorFixtures>({
  ...homeFixtures(),
  ...modelFixtures(),
  ...editorFixtures(),
});

const notices = (session: EditorSession) =>
  session.updates().flatMap((update) => (update.sessionUpdate === 'notice' ? [`${update.title}: ${update.description}`] : []));

test('tells every session that the permission rules are ignored', T, async ({ openEditor }) => {
  const editor = await openEditor({ config: INVALID_RULES, capabilities: NOTICES });

  for (const session of [await editor.openSession(), await editor.openSession()]) {
    await vi.waitFor(() => { expect(notices(session)).toEqual([expect.stringMatching(RULES_IGNORED)]); });
  }
});

test('tells an editor without notices in a message, once', T, async ({ openEditor, model }) => {
  model.script(say('Hello.'), say('Bye.'));
  const session = await (await openEditor({ config: INVALID_RULES })).openSession();
  await vi.waitFor(() => { expect(session.shownTexts()).toEqual([expect.stringMatching(RULES_IGNORED)]); });

  await session.prompt('Hi.');
  await session.prompt('Go on.');

  expect(session.shownTexts().slice(1)).toEqual(['Hello.', 'Bye.']);
});

test('tells an open session when its configuration breaks, after the answer it interrupts', T, async ({ openEditor, testHome, model }) => {
  model.script(held('answer', say('Hello.')));
  const editor = await openEditor();
  const session = await editor.openSession();
  const answer = session.prompt('Hi.');
  await model.hold('answer').reached();

  await writeKimiConfig(testHome.dataDir, { ...fakeModelConfig(model), ...INVALID_RULES });
  await editor.client.server.core.accessor.get(IConfigService).reload();
  expect(session.shownTexts()).toEqual([]);
  model.hold('answer').release();
  await answer;

  expect(session.shownTexts()).toEqual(['Hello.', expect.stringMatching(RULES_IGNORED)]);
});

test('says why it asks to sign in when the config file cannot be read', T, async ({ testHome, model }) => {
  await model.listen();
  const path = join(testHome.dataDir, 'config.toml');
  await writeFile(path, `${kimiConfigToml(fakeModelConfig(model))}\nbroken = = 1\n`);
  const client = await createTestClient({ homeDir: testHome.dataDir, disableAuth: false });
  onTestFinished(() => client.close());
  await client.send('initialize', { protocolVersion: 1, clientCapabilities: {} });

  await expect(client.send('session/new', { cwd: testHome.workspace, mcpServers: [] })).rejects.toThrow(/-32000.*Authentication required: Failed to parse .*config\.toml/);
});

test.for([
  ['the environment variable for the API key is not set', (toml: string) => toml.replace(/^api_key = .*$/m, 'api_key_env = "KIMI_TEST_UNSET_KEY"'), /-32000.*Authentication required: Provider .+ declares api_key_env = .*KIMI_TEST_UNSET_KEY.* the environment variable is not set/],
  ['the key is missing and no default model is set', (toml: string) => toml.replace(/^api_key = .*$/m, 'api_key_env = "KIMI_TEST_UNSET_KEY"').replace(/^default_model = .*$/m, ''), /-32000.*Authentication required: Provider .+ declares api_key_env = .*KIMI_TEST_UNSET_KEY/],
  ['no model is configured', (toml: string) => toml.replace(/^default_model = .*$/m, '').replace(/^\[models[^]*?(?=^\[(?!models)|(?![^]))/gm, ''), /-32000.*Authentication required: no default model configured/],
] as const)('says why it asks to sign in when %s', T, async ([, edit, reason], { testHome, model }) => {
  await model.listen();
  await writeFile(join(testHome.dataDir, 'config.toml'), edit(kimiConfigToml(fakeModelConfig(model))));
  const client = await createTestClient({ homeDir: testHome.dataDir, disableAuth: false });
  onTestFinished(() => client.close());
  await client.send('initialize', { protocolVersion: 1, clientCapabilities: {} });

  await expect(client.send('session/new', { cwd: testHome.workspace, mcpServers: [] })).rejects.toThrow(reason);
});
