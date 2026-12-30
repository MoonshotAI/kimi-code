import { appendFileSync, existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createTestHome, kimiCliCommand, until, writeKimiConfig, type TestHome, mergeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { KapProcess, type KapTurn } from '@moonshot-ai/testkit/kap';
import { askUserQuestion, fakeModelConfig, held, say, withUsage } from '@moonshot-ai/testkit/model';
import { modelFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import { untilTurnEndedInWire } from './support/released-corpus';

const test = base.extend<ModelFixtures>(modelFixtures());
const cliCommand = kimiCliCommand();

function emitSnapshot(tag: string, data: unknown): void {
  const line = `${tag} ${JSON.stringify(data)}\n`;
  const target = process.env['WIRE_LINEA_SNAPSHOT_FILE'];
  if (target !== undefined && target !== '') appendFileSync(target, line, 'utf8');
  console.log(line.trimEnd());
}

async function mainWire(home: TestHome, id: string): Promise<string> {
  const sessions = join(home.dataDir, 'sessions');
  for (const directory of await readdir(sessions)) {
    const wire = join(sessions, directory, id, 'agents', 'main', 'wire.jsonl');
    if (existsSync(wire)) return wire;
  }
  throw new Error(`Missing main session history for ${id}`);
}

function summarizeModelMessages(messages: readonly { role: string; text?: string; calls?: readonly { name: string; id: string }[]; callId?: string }[]): string[] {
  return messages.map((message) => {
    const text = (message.text ?? '').replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '<reminder>').replace(/\s+/g, ' ').trim();
    const calls = (message.calls ?? []).map((call) => call.name).join(',');
    const tool = message.callId ? `#${message.callId.slice(0, 8)}` : '';
    return `${message.role}${calls ? `[${calls}]` : ''}${tool}:${text.slice(0, 64)}`;
  });
}

function summarizeTurns(turns: readonly KapTurn[]): unknown {
  return turns.map((turn, index) => ({
    id: `turn#${index}`,
    outcome: turn['outcome'],
    items: turn.items.map((item) => ({
      type: item.type,
      text: typeof item['text'] === 'string' ? (item['text'] as string).slice(0, 48) : undefined,
      name: typeof item['name'] === 'string' ? item['name'] : undefined,
    })),
  }));
}

test('W1: crash during AskUserQuestion, auto-compaction on smaller window, and third cold boot preserve message order and cache', { timeout: 90_000 }, async ({ model }) => {
  await model.listen();
  const home = await createTestHome('wire-w1-crash-compact');
  const correction = `WIRE_W1_CORRECTION: keep report local. ${'local detail '.repeat(8_000)}`;
  const summary = 'WIRE_W1_SUMMARY: report drafted.';
  const start = () => KapProcess.start({ home, command: cliCommand });
  let id = '';
  let wire = '';
  try {
    await writeKimiConfig(home.dataDir, mergeKimiConfig(fakeModelConfig(model, { maxContextSize: 262_144 }), { promptPrediction: { enabled: false } }));
    const first = await start();
    try {
      id = (await first.createSession()).id;
      model.script(
        withUsage({ input: 92_000, cacheRead: 0, output: 6 }, say('Draft prepared.')),
        askUserQuestion({ questions: [{ question: 'Where to save?', header: 'Storage', options: [{ label: 'Local' }, { label: 'Cloud' }], multi_select: false }] }),
      );
      await first.prompt(id, 'Prepare a report.');
      await first.waitIdle(id);
      wire = await mainWire(home, id);
      await untilTurnEndedInWire(wire, 'draft', (await first.turns(id)).at(-1)?.['turn_number']);
      await first.prompt(id, 'Ask about storage.');
      await first.waitForInteraction(id);
      await until('question tool.call persisted before SIGKILL', async () => (await readFile(wire, 'utf8')).includes('AskUserQuestion'));
    } finally {
      await first.crash();
    }

    await writeKimiConfig(home.dataDir, mergeKimiConfig(fakeModelConfig(model, { maxContextSize: 32_768 }), { promptPrediction: { enabled: false }, loopControl: { compactionTriggerRatio: 0.75 } }));
    model.lane('compaction').script(say(summary));
    model.script(say('Staying local.'), say('Saved locally.'));
    const second = await start();
    try {
      await second.prompt(id, correction);
      await second.waitIdle(id);
      expect(model.requests('compaction')).toHaveLength(1);
      const questionId = model.callId(1, 0);
      const compactRequest = model.requests('compaction')[0]!;
      expect(compactRequest.view.messages.flatMap((message) => message.calls)).toMatchObject([{ name: 'AskUserQuestion', id: questionId }]);
      expect(compactRequest.view.messages.filter((message) => message.role === 'tool')).toMatchObject([{ callId: questionId }]);
      await untilTurnEndedInWire(wire, 'correction', (await second.turns(id)).at(-1)?.['turn_number']);
    } finally {
      await second.close();
    }

    const third = await start();
    try {
      await third.prompt(id, 'Where was it saved?');
      await third.waitIdle(id);
      const turns = await third.turns(id);
      expect(turns.at(-1)?.['outcome']).toBe('completed');
      const thirdRequest = model.requests('main').at(-1)!;
      expect(thirdRequest.view.messages.some((message) => message.text.includes(summary))).toBe(true);
      expect(thirdRequest.texts('user').filter((text) => text.startsWith('WIRE_W1_CORRECTION: keep report local.')).length).toBeLessThanOrEqual(1);
      emitSnapshot('W1_SNAPSHOT', {
        postRestartRequests: model.requests('main').slice(2).map((request) => summarizeModelMessages(request.view.messages)),
        cacheRoles: model.promptCache().map((entry) => `${entry.role}:${entry.rejected ? 'rejected' : entry.reusedTokens > 0 ? 'hit' : 'miss'}`),
        turns: summarizeTurns(turns),
      });
    } finally {
      await third.close();
    }
  } catch (error) {
    try {
      const { readdir: rd, readFile: rf } = await import('node:fs/promises');
      for (const f of await rd(home.root)) {
        if (f.endsWith('.log')) console.log('KAP_LOG', f, (await rf(join(home.root, f), 'utf8')).slice(-3000));
      }
    } catch {}
    throw error;
  } finally {
    await home.remove();
  }
});

test('W2: mid-file corrupt line cold-resumes consistently in KapProcess', { timeout: 90_000 }, async ({ model }) => {
  await model.listen();
  const home = await createTestHome('wire-w2-corrupt');
  const start = () => KapProcess.start({ home, command: cliCommand });
  let id = '';
  let wire = '';
  try {
    await writeKimiConfig(home.dataDir, mergeKimiConfig(fakeModelConfig(model, { maxContextSize: 262_144 }), { promptPrediction: { enabled: false } }));
    const first = await start();
    try {
      id = (await first.createSession()).id;
      model.script(say('Answer one.'), say('Answer two.'), say('Answer after corrupt.'));
      await first.prompt(id, 'Question one');
      await first.waitIdle(id);
      await first.prompt(id, 'Question two');
      await first.waitIdle(id);
      wire = await mainWire(home, id);
    } finally {
      await first.close();
    }

    const lines = (await readFile(wire, 'utf8')).trimEnd().split('\n');
    const turn2PromptIndex = lines.findIndex((line) => line.includes('Question two') && line.includes('turn.prompt'));
    expect(turn2PromptIndex).toBeGreaterThan(0);
    const corruptLine = '{corrupt json mid-file';
    const withCorrupt = [...lines.slice(0, turn2PromptIndex), corruptLine, ...lines.slice(turn2PromptIndex)].join('\n') + '\n';
    const { writeFile } = await import('node:fs/promises');
    await writeFile(wire, withCorrupt, 'utf8');

    const second = await start();
    try {
      model.expectCacheBreak('wire prefix-truncation repair drops records after mid-file corrupt line');
      await second.prompt(id, 'Question after corrupt');
      await second.waitIdle(id);
      const turns = await second.turns(id);
      const lastRequest = model.requests('main').at(-1)!;
      const kapModelView = summarizeModelMessages(lastRequest.view.messages);
      const kapTurns = summarizeTurns(turns);
      const backupExists = existsSync(`${wire}.bak`);
      emitSnapshot('W2_SNAPSHOT', {
        kapModelView,
        kapTurns,
        backupExists,
      });

      expect(backupExists).toBe(true);
      const backupText = await readFile(`${wire}.bak`, 'utf8');
      expect(backupText).toContain(corruptLine);
      expect(backupText).toContain('Question two');
      const repairedWire = await readFile(wire, 'utf8');
      expect(repairedWire).not.toContain(corruptLine);
      expect(repairedWire).not.toContain('Question two');
      expect(repairedWire).toContain('Question one');
      expect(repairedWire).toContain('Question after corrupt');

      expect(model.requests('main')).toHaveLength(3);
      expect(kapModelView).toContain('user:Question one');
      expect(kapModelView).toContain('assistant:Answer one.');
      expect(kapModelView).toContain('user:Question after corrupt');
      expect(kapModelView.some((line) => line.includes('Question two') || line.includes('Answer two.'))).toBe(false);

      expect(kapTurns).toEqual([
        {
          id: 'turn#0',
          outcome: 'completed',
          items: [
            { type: 'user_message', text: 'Question one' },
            { type: 'assistant_message', text: 'Answer one.' },
          ],
        },
        {
          id: 'turn#1',
          outcome: 'completed',
          items: [
            { type: 'user_message', text: 'Question after corrupt' },
            { type: 'assistant_message', text: 'Answer after corrupt.' },
          ],
        },
      ]);
    } finally {
      await second.close();
    }
  } catch (error) {
    try {
      const { readdir: rd, readFile: rf } = await import('node:fs/promises');
      for (const f of await rd(home.root)) {
        if (f.endsWith('.log')) console.log('KAP_LOG', f, (await rf(join(home.root, f), 'utf8')).slice(-3000));
      }
    } catch {}
    throw error;
  } finally {
    await home.remove();
  }
});

test('W3: SIGKILL mid text draft, manual compaction, and second restart close the open step before context.settled', { timeout: 90_000 }, async ({ model }) => {
  await model.listen();
  const home = await createTestHome('wire-w3-text-crash');
  const summary = 'WIRE_W3_SUMMARY: partial text preserved.';
  const start = () => KapProcess.start({ home, command: cliCommand });
  let id = '';
  let wire = '';
  try {
    await writeKimiConfig(home.dataDir, mergeKimiConfig(fakeModelConfig(model, { maxContextSize: 262_144 }), { promptPrediction: { enabled: false } }));
    const first = await start();
    try {
      id = (await first.createSession()).id;
      model.script(held('draft', say(['Partial draft text', ' should be cut']), 1));
      await first.prompt(id, 'Write a long paragraph.');
      await model.hold('draft').reached();
      wire = await mainWire(home, id);
      await until('step.begin persisted before SIGKILL', async () => (await readFile(wire, 'utf8')).includes('step.begin'));
    } finally {
      await first.crash();
    }

    model.lane('compaction').script(say(summary));
    const second = await start();
    try {
      await second.compact(id, 'Summarize what was drafted.');
      await second.waitIdle(id);
      expect(model.requests('compaction')).toHaveLength(1);
      await until('compaction persisted on disk', async () => (await readFile(wire, 'utf8')).includes('context.apply_compaction'));
    } finally {
      await second.close();
    }

    model.script(say('Follow-up done.'));
    const third = await start();
    try {
      await third.prompt(id, 'Continue from the summary.');
      await third.waitIdle(id);
      const lastRequest = model.requests('main').at(-1)!;
      const userTexts = lastRequest.texts('user');
      expect(userTexts.filter((text) => text === 'Continue from the summary.')).toHaveLength(1);
      expect(lastRequest.rawBody).toContain(summary);
      const turns = await third.turns(id);
      emitSnapshot('W3_SNAPSHOT', {
        compactionInput: summarizeModelMessages(model.requests('compaction')[0]!.view.messages),
        followUpView: summarizeModelMessages(lastRequest.view.messages),
        kapTurns: summarizeTurns(turns),
      });
    } finally {
      await third.close();
    }
  } catch (error) {
    try {
      const { readdir: rd, readFile: rf } = await import('node:fs/promises');
      for (const f of await rd(home.root)) {
        if (f.endsWith('.log')) console.log('KAP_LOG', f, (await rf(join(home.root, f), 'utf8')).slice(-3000));
      }
    } catch {}
    throw error;
  } finally {
    await home.remove();
  }
});

test('W4: Undo earlier turn and Fork at turn_index keep physical line cuts, turn numbering, and model view across cold restarts', { timeout: 90_000 }, async ({ model }) => {
  await model.listen();
  const home = await createTestHome('wire-w4-undo-fork');
  const start = () => KapProcess.start({ home, command: cliCommand });
  let id = '';
  let forkedId = '';
  try {
    await writeKimiConfig(home.dataDir, mergeKimiConfig(fakeModelConfig(model, { maxContextSize: 262_144 }), { promptPrediction: { enabled: false } }));
    const first = await start();
    try {
      id = (await first.createSession()).id;
      model.script(
        say('Reply A1.'), say('Reply B2.'), say('Reply C3.'),
        say('Reply after undo.'),
        say('Reply on fork.'),
      );
      await first.prompt(id, 'Turn A1');
      await first.waitIdle(id);
      await first.prompt(id, 'Turn B2');
      await first.waitIdle(id);
      await first.prompt(id, 'Turn C3');
      await first.waitIdle(id);

      const forked = await first.fork(id, { turn_index: 0 });
      forkedId = forked.id;

      const beforeUndo = await first.turns(id);
      const turnB = beforeUndo.find((turn) => turn.items.some((item) => item['text'] === 'Turn B2'));
      expect(turnB).toBeDefined();
      await first.rest.post(`/api/v1/sessions/${id}:undo`, { turn_id: turnB!.turn_id });
      await first.waitIdle(id);
    } finally {
      await first.close();
    }

    const second = await start();
    try {
      model.expectCacheBreak('undo cuts turn B2/C3 from history');
      await second.prompt(id, 'Turn D4 after undo');
      await second.waitIdle(id);
      const undoRequest = model.requests('main').at(-1)!;
      expect(undoRequest.rawBody).not.toContain('Turn B2');
      expect(undoRequest.rawBody).not.toContain('Turn C3');
      expect(undoRequest.texts('user')).toContain('Turn A1');
      expect(undoRequest.texts('user')).toContain('Turn D4 after undo');
      const undoTurns = await second.turns(id);

      await second.prompt(forkedId, 'Turn F2 on fork');
      await second.waitIdle(forkedId);
      const forkTurns = await second.turns(forkedId);
      emitSnapshot('W4_SNAPSHOT', {
        undoView: summarizeModelMessages(undoRequest.view.messages),
        undoTurns: summarizeTurns(undoTurns),
        forkTurns: summarizeTurns(forkTurns),
      });
    } finally {
      await second.close();
    }
  } catch (error) {
    try {
      const { readdir: rd, readFile: rf } = await import('node:fs/promises');
      for (const f of await rd(home.root)) {
        if (f.endsWith('.log')) console.log('KAP_LOG', f, (await rf(join(home.root, f), 'utf8')).slice(-3000));
      }
    } catch {}
    throw error;
  } finally {
    await home.remove();
  }
});
