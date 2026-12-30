import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { createTestHome, kimiCliCommand, kimiCliEnv, repoPath, TestProcess, until, writeKimiConfig, mergeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { KapProcess } from '@moonshot-ai/testkit/kap';
import { agent as subagent, bash, fakeModelConfig, held, say } from '@moonshot-ai/testkit/model';
import { modelFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import type { SdkProbeResult } from './support/kap-client-probe';

const test = base.extend<ModelFixtures>(modelFixtures());
const cliCommand = kimiCliCommand();

test('a separate Node SDK process cold-resumes a KAP session and preserves v1 steer, targeted cancel, ESC, and fork contracts', { timeout: 120_000 }, async ({ model }) => {
  await model.listen();
  const home = await createTestHome('sdk-cross-process');
  await writeKimiConfig(home.dataDir, mergeKimiConfig(fakeModelConfig(model), { defaultPermissionMode: 'yolo', promptPrediction: { enabled: false } }));
  const bgGate = join(home.workspace, 'bg-done.flag');
  model.script(
    subagent({ description: 'inline subagent', prompt: 'sub compute' }, { id: 'call_xp_sub' }),
    bash({ command: `${JSON.stringify(process.execPath)} -e ${JSON.stringify(`const fs=require('fs');const done=()=>{if(fs.existsSync(${JSON.stringify(bgGate)})){console.log('bg-done');process.exit(0);}};fs.watch('.',done);done();`)}`, run_in_background: true, description: 'gated bg task' }, { id: 'call_xp_bg' }),
    say('spawned sub and bg'),
    say('observed bg completion'),
  );
  model.lane('subagent').script(say('sub-answer-42'));

  let client: TestProcess | undefined;
  try {
    const server = await KapProcess.start({ home, command: cliCommand });
    let sessionId = '';
    try {
      const session = await server.createSession({ title: 'xproc-sdk', cwd: home.workspace });
      sessionId = session.id;
      await server.prompt(sessionId, 'spawn a subagent and a background task', { promptId: 'kap_seed_p0' });
      await until('seed background task dispatched', () => model.requests('main').length >= 3);
      await writeFile(bgGate, '1', 'utf8');
      await until('background completion turn dispatched', () => model.requests('main').length >= 4);
      await server.waitIdle(sessionId, { timeoutMs: 30_000 });
      expect((await server.turns(sessionId)).every((turn) => turn['status'] === 'ended')).toBe(true);
    } finally {
      await server.close();
    }

    model.script(
      held('sdk-p1-hold', say('sdk first answer')),
      say('sdk steered answer'),
      held('sdk-p2-hold', say('aborted by esc')),
      say('sdk post-esc answer'),
    );
    const outPath = join(home.root, 'sdk-probe-result.json');
    client = TestProcess.start({
      label: 'Node SDK client process',
      command: {
        entry: repoPath('packages', 'node-sdk', 'test', 'support', 'kap-client-probe.ts'),
        imports: [import.meta.resolve('tsx'), pathToFileURL(repoPath('build', 'register-raw-text-loader.mjs')).href],
        env: { TSX_TSCONFIG_PATH: repoPath('apps', 'kimi-code', 'tsconfig.dev.json') },
      },
      cwd: home.workspace,
      logDir: home.root,
      env: {
        ...kimiCliEnv(home),
        PROBE_INPUT: JSON.stringify({ homeDir: home.dataDir, sessionId, outPath }),
      },
    });

    await model.hold('sdk-p1-hold').reached({ timeoutMs: 30_000 });
    await writeFile(join(home.dataDir, 'p1-held.gate'), '1', 'utf8');
    await until('SDK steer acknowledged', () => existsSync(join(home.dataDir, 'p1-steered.gate')), { timeoutMs: 30_000 });
    model.hold('sdk-p1-hold').release();

    void model.hold('sdk-p2-hold').reached({ timeoutMs: 30_000 }).then(() =>
      writeFile(join(home.dataDir, 'p2-held.gate'), '1', 'utf8'));

    const exit = await client.closed;
    expect(client.describe()).toContain('exit=0');
    expect(exit.code).toBe(0);
    expect(await client.networkViolations()).toEqual([]);

    const result = JSON.parse(await readFile(outPath, 'utf8')) as SdkProbeResult;
    expect(result.resumedAgentKeys.length).toBeGreaterThanOrEqual(2);
    expect(result.resumedAgentKeys).toContain('main');
    expect(result.steerAck).toMatchObject({ steered: true });
    expect(result.postEscOutcome).toBe('completed');
    expect(result.eventSummary).toContain('prompt.submitted:sdk_s1');
    expect(result.eventSummary).toContain('turn.started:sdk_s1');
    expect(result.eventSummary).toContain('prompt.queued:sdk_p3');
    expect(result.eventSummary).toContain('prompt.aborted:sdk_p3');
    expect(result.eventSummary).toContain('turn.ended:cancelled');
    expect(result.eventSummary).toContain('turn.ended:completed');
    expect(result.eventSummary.some((line) => line.includes('sdk_p3') && line.startsWith('turn.'))).toBe(false);
    expect(result.contextRoles).toContain('user');
    expect(result.contextRoles).toContain('assistant');
    expect(result.forkReplayCount).toBeGreaterThan(0);
  } finally {
    model.hold('sdk-p1-hold').release();
    model.hold('sdk-p2-hold').release();
    if (client !== undefined && !client.exited) await client.forceKill();
    await writeFile(bgGate, '1', 'utf8').catch(() => undefined);
    await home.remove();
  }
});
