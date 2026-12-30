import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createTestHome, kimiCliCommand, until, writeKimiConfig, mergeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { KapClient, KapProcess } from '@moonshot-ai/testkit/kap';
import { fakeModelConfig, held, say } from '@moonshot-ai/testkit/model';
import { modelFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { describe, expect, test as base } from 'vitest';

const test = base.extend<ModelFixtures>(modelFixtures());
const cliCommand = process.env['C12_CLI_MODE'] === 'dist' ? kimiCliCommand('dist') : kimiCliCommand();

function gateHookSource(marker: string, markerPath: string, releasePath: string): string {
  return [
    "const fs=require('fs');",
    "const input=JSON.parse(fs.readFileSync(0,'utf8'));",
    "const raw=JSON.stringify(input);",
    `if(!raw.includes('${marker}'))process.exit(0);`,
    `fs.writeFileSync(${JSON.stringify(markerPath)},'1');`,
    `const done=()=>{if(fs.existsSync(${JSON.stringify(releasePath)})){fs.unwatchFile(${JSON.stringify(releasePath)},done);process.exit(0);}};`,
    `fs.watchFile(${JSON.stringify(releasePath)},{interval:20},done);`,
    'done();',
  ].join('');
}

describe('Cluster 1/2 — real KapProcess phase × action matrix', () => {
  for (const action of ['esc', 'steer'] as const) {
    test(`[P1 UserPromptSubmit held × ${action}] gated prompt never double-consumes and follow-up completes`, { timeout: 90_000 }, async ({ model }) => {
      await model.listen();
      const home = await createTestHome(`c12-kap-p1-${action}`);
      const entered = join(home.workspace, 'HOLD_P1-entered');
      const release = join(home.workspace, 'release-p1');
      await writeKimiConfig(home.dataDir, {
        ...fakeModelConfig(model),
        promptPrediction: { enabled: false },
        hooks: [{ event: 'UserPromptSubmit', command: `"${process.execPath}" -e ${JSON.stringify(gateHookSource('HOLD_P1', entered, release))}`, timeout: 30 }],
      });
      const proc = await KapProcess.start({ home, command: cliCommand });
      try {
        const id = (await proc.createSession()).id;
        if (action === 'steer') model.lane('main').unscripted({ reply: (_req, ctx) => say(`Steer flow reply ${ctx.call}.`) });
        else model.script(say('Follow-up reply.'));
        const p0 = proc.prompt(id, 'HOLD_P1 first draft', { promptId: 'p0' });
        await until('UserPromptSubmit entered', () => existsSync(entered));
        await p0;
        if (action === 'esc') {
          await proc.rest.post(`/api/v1/sessions/${id}:cancel`, {});
        } else {
          await proc.rest.post(`/api/v1/sessions/${id}/steer`, { content: [{ type: 'text', text: 'steered while P1 held' }] });
        }
        await proc.prompt(id, 'clean follow-up', { promptId: 'p1' });
        await writeFile(release, '1');
        await proc.waitIdle(id, { timeoutMs: 30_000 });
        const expectedRequestCount = action === 'esc' ? 1 : 2;
        const expectedUserTexts =
          action === 'esc'
            ? ['clean follow-up']
            : ['HOLD_P1 first draft', 'steered while P1 held', 'clean follow-up'];
        const requests = model.requests('main');
        const turns = await proc.turns(id);
        const userTexts = turns
          .flatMap((turn) => turn.items)
          .filter((item) => item.type === 'user_message')
          .map((item) => String(item['text']));
        expect(turns.every((turn) => turn['status'] === 'ended')).toBe(true);
        expect(requests).toHaveLength(expectedRequestCount);
        expect(requests[0]!.rawBody.includes('HOLD_P1 first draft')).toBe(action === 'steer');
        expect(requests[0]!.rawBody.includes('steered while P1 held')).toBe(action === 'steer');
        expect(requests.at(-1)!.rawBody).toContain('clean follow-up');
        expect(userTexts).toEqual(expectedUserTexts);
      } finally {
        await writeFile(release, '1').catch(() => undefined);
        await proc.close();
        await home.remove();
      }
    });
  }

  test('[P1/P3 gate held × mid-flight client attach (:wait + list + WS) + cancel] second client observes consistent state and clean recovery', { timeout: 90_000 }, async ({ model }) => {
    await model.listen();
    const home = await createTestHome('c12-kap-mid-attach');
    const entered = join(home.workspace, 'HOLD_ATTACH-entered');
    const release = join(home.workspace, 'release-attach');
    await writeKimiConfig(home.dataDir, {
      ...fakeModelConfig(model),
        promptPrediction: { enabled: false },
      hooks: [{ event: 'UserPromptSubmit', command: `"${process.execPath}" -e ${JSON.stringify(gateHookSource('HOLD_ATTACH', entered, release))}`, timeout: 30 }],
    });
    const proc = await KapProcess.start({ home, command: cliCommand });
    let attached: KapClient | undefined;
    try {
      const id = (await proc.createSession()).id;
      model.script(say('Warmup done.'), say('Recovered reply.'));
      await proc.prompt(id, 'warmup');
      await proc.waitIdle(id);

      const p1 = proc.prompt(id, 'HOLD_ATTACH second prompt', { promptId: 'p1' });
      await until('gate hook entered', () => existsSync(entered));
      await p1;
      attached = new KapClient({ origin: () => proc.origin, token: () => proc.token });
      const socket = await attached.connect();
      await socket.subscribe(id);
      const listed = await attached.rest.get<{ readonly items: ReadonlyArray<{ readonly id: string; readonly activity: string }> }>('/api/v1/sessions');
      expect(listed.items.some((item) => item.id === id)).toBe(true);
      const waited = await attached.wait(id, 200);
      expect(waited.session.id).toBe(id);
      await attached.rest.post(`/api/v1/sessions/${id}:cancel`, {});
      await writeFile(release, '1');
      await proc.waitIdle(id, { timeoutMs: 30_000 });
      await proc.prompt(id, 'post-attach prompt', { promptId: 'p2' });
      await proc.waitIdle(id, { timeoutMs: 30_000 });
      const turns = await proc.turns(id);
      expect(turns.at(-1)?.['status']).toBe('ended');
      expect(turns.at(-1)?.['outcome']).toBe('completed');
    } finally {
      await writeFile(release, '1').catch(() => undefined);
      await attached?.closeSockets();
      await proc.close();
      await home.remove();
    }
  });

  test('[P3 auto-compaction held × steer] compaction summary is preserved and steer is consumed at most once', { timeout: 90_000 }, async ({ model }) => {
    await model.listen();
    const home = await createTestHome('c12-kap-p3-compact-steer');
    await writeKimiConfig(home.dataDir, {
      ...fakeModelConfig(model, { maxContextSize: 32_768 }),
      promptPrediction: { enabled: false },
      loopControl: { compaction_trigger_ratio: 0.75 },
    });
    const proc = await KapProcess.start({ home, command: cliCommand });
    try {
      const id = (await proc.createSession()).id;
      model.lane('main').unscripted({ reply: (_req, ctx) => say(`Compaction flow reply ${ctx.call}.`) });
      await proc.prompt(id, 'warmup context');
      await proc.waitIdle(id);

      const compactHold = model.hold('kap-auto-compact');
      model.lane('compaction').script(held('kap-auto-compact', say('KAP compacted summary.')));
      const p1 = proc.prompt(id, `trigger compaction ${'data '.repeat(26_000)}`);
      await compactHold.reached();
      await proc.rest.post(`/api/v1/sessions/${id}/steer`, { content: [{ type: 'text', text: 'steer during kap compaction' }] }).catch(() => undefined);
      compactHold.release();
      await p1;
      await proc.waitIdle(id, { timeoutMs: 30_000 });
      expect(model.requests('compaction').length).toBeGreaterThanOrEqual(1);
      const hits = model.requests('main').filter((req) => req.rawBody.includes('steer during kap compaction'));
      expect(hits.length).toBeLessThanOrEqual(1);
    } finally {
      model.hold('kap-auto-compact').release();
      await proc.close();
      await home.remove();
    }
  });

  test('[P6 stream held × SIGKILL + cold reopen] dangling prompt ledger is clean after crash and next turn completes', { timeout: 90_000 }, async ({ model }) => {
    await model.listen();
    const home = await createTestHome('c12-kap-p6-crash-ledger');
    await writeKimiConfig(home.dataDir, mergeKimiConfig(fakeModelConfig(model), { promptPrediction: { enabled: false } }));
    const start = () => KapProcess.start({ home, command: cliCommand });
    const first = await start();
    try {
      const id = (await first.createSession()).id;
      const streamHold = model.hold('p6-stream');
      model.script(held('p6-stream', say(['partial one ', 'partial two']), 1));
      const socket = await first.connect();
      await socket.subscribe(id);
      await first.prompt(id, 'stream before crash', { promptId: 'p_crash' });
      await streamHold.reached();
      await expect.poll(() => socket.turns(id)[0]?.items.some((item) => item.type === 'assistant_message' && String(item['text']).includes('partial one'))).toBe(true);
      const sessionsDir = join(home.dataDir, 'sessions');
      let wireFile = '';
      await until('step.begin flushed to wire.jsonl before SIGKILL', async () => {
        for (const dir of await readdir(sessionsDir)) {
          const candidate = join(sessionsDir, dir, id, 'agents', 'main', 'wire.jsonl');
          if (!existsSync(candidate)) continue;
          wireFile = candidate;
          return (await readFile(candidate, 'utf8')).includes('step.begin');
        }
        return false;
      });
      expect(wireFile).not.toBe('');
      await first.crash();
      streamHold.release();

      model.script(say('After crash reply.'));
      const second = await start();
      try {
        await second.prompt(id, 'question after crash', { promptId: 'p_after' });
        await second.waitIdle(id, { timeoutMs: 30_000 });
        const queue = await second.prompts(id);
        expect(queue.active).toBeNull();
        expect(queue.queued).toEqual([]);
        const turns = await second.turns(id);
        expect(turns.at(-1)?.['outcome']).toBe('completed');
      } finally {
        await second.close();
      }
    } finally {
      model.hold('p6-stream').release();
      await first.close();
      await home.remove();
    }
  });
});
