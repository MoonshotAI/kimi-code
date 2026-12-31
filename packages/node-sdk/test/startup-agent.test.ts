import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { fakeModelConfig, say } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { test as base, describe, expect, vi } from 'vitest';

import { createKimiHarness, type KimiConfigPatch, type KimiHarness, type KimiHarnessOptions } from '#/index';

import { TEST_IDENTITY } from './test-identity';

interface AgentFixtures extends HomeFixtures, ModelFixtures {
  openHarness: (options?: Partial<KimiHarnessOptions>) => Promise<KimiHarness>;
}

const test = base.extend<AgentFixtures>({
  ...homeFixtures(),
  ...modelFixtures(),
  openHarness: async ({ testHome, model }, use) => {
    const opened: KimiHarness[] = [];
    const fetchStub = vi.spyOn(globalThis, 'fetch').mockImplementation(model.fetch);
    const config = fakeModelConfig({
      origin: 'https://model.example.test',
      baseUrl: 'https://model.example.test/v1',
    }) as KimiConfigPatch;
    await use(async (options = {}) => {
      const harness = createKimiHarness({ homeDir: testHome.dataDir, identity: TEST_IDENTITY, ...options });
      opened.push(harness);
      await harness.setConfig({ ...config, promptPrediction: { enabled: false } });
      return harness;
    });
    await Promise.all(opened.map((harness) => harness.close()));
    fetchStub.mockRestore();
  },
});

async function writeAgent(dir: string, name: string, prompt: string): Promise<string> {
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${name}.md`);
  await writeFile(file, `---\nname: ${name}\ndescription: ${name} agent.\n---\n\n${prompt}\n`);
  return file;
}

describe('starting a session with a chosen agent', () => {
  test('answers the first question as the agent picked by name', async ({ openHarness, model, testHome }) => {
    await writeAgent(join(testHome.dataDir, 'agents'), 'reviewer', 'You only review code.');
    model.script(say('Looks fine.'));
    const harness = await openHarness();

    const session = await harness.createSession({ workDir: testHome.workspace, agentProfile: 'reviewer' });
    await session.prompt('Check this change');

    await vi.waitFor(() => { expect(model.requests('main')[0]?.state).toBe('finished'); });
    expect(JSON.stringify(model.requests('main')[0]?.body)).toContain('You only review code.');
    model.verify();
  });

  test('answers as the agent of a file given at launch', async ({ openHarness, model, testHome }) => {
    const file = await writeAgent(testHome.workspace, 'translator', 'You only translate text.');
    model.script(say('Bonjour.'));
    const harness = await openHarness({ agentFiles: [file] });

    const session = await harness.createSession({ workDir: testHome.workspace, agentProfile: 'translator' });
    await session.prompt('Hello');

    await vi.waitFor(() => { expect(model.requests('main')[0]?.state).toBe('finished'); });
    expect(JSON.stringify(model.requests('main')[0]?.body)).toContain('You only translate text.');
    model.verify();
  });

  test('refuses an unknown agent and names the available ones', async ({ openHarness, model, testHome }) => {
    await writeAgent(join(testHome.dataDir, 'agents'), 'reviewer', 'You only review code.');
    const harness = await openHarness();

    await expect(harness.createSession({ workDir: testHome.workspace, agentProfile: 'reviwer' })).rejects.toThrow(
      /Unknown agent profile: "reviwer"\. Available profiles: .*reviewer/,
    );
    expect(model.requests()).toEqual([]);
  });
});
