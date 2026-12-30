import * as fc from 'fast-check';
import { expect } from 'vitest';
import { createFakeModel, FakeModelVerificationError, held, say, withUsage, type FakeModel } from '@moonshot-ai/testkit/model';
import { IAgentLoopService } from '#/agent/loop/loop';
import { decode1xRecords } from '#/wire/v1x/index';
import { InMemoryWireRecordPersistence, MOCK_PROVIDER, testAgent, type TestAgentContext } from '../../../harness';
import { sequenceSetup } from './grammar';
import { onlyUndoReminder, receipts, recoveryNotes, recoveryPlanSeed, recoveryProblems, sampleRecoveryPoints, undoReminder, type RecoveryPoint, type RecoveryTrace } from './recovery';
import { checkSeed, compactionRoleOf, sequenceModels } from './runner';

const operations = ['undo', 'fork', 'steer'] as const;
interface Branch {
  agent: TestAgentContext;
  model: FakeModel;
  expected: string[];
}

// Mirror the generated order so every pair of operations is exercised in both directions.
function plans(seed: number) {
  const paths = fc.record({
    order: fc.shuffledSubarray([...operations], { minLength: 3, maxLength: 3 }),
    partial: fc.boolean(),
    reopenFirst: fc.boolean(),
    followFork: fc.boolean(),
  });
  const forward = fc.sample(paths, { seed, numRuns: 1 })[0]!;
  return [
    forward,
    {
      order: forward.order.toReversed(),
      partial: !forward.partial,
      reopenFirst: !forward.reopenFirst,
      followFork: !forward.followFork,
    },
  ];
}

async function exercise(point: RecoveryPoint, pressure: boolean, path: RecoveryTrace['path']) {
  const models: FakeModel[] = [];
  const agents: TestAgentContext[] = [];
  const steps: string[] = [];
  const failures: unknown[] = [];
  const reminders = new Map(point.reminders);
  let knownFailures = 0;
  let mismatch: { expected: string[]; received: string[] } | undefined;
  const branches: Branch[] = [];
  let serial = 0;
  const marker = () => '[recovery-' + String(++serial) + ']';
  const newModel = () => {
    const model = createFakeModel({ roleOf: compactionRoleOf });
    model.lane('compaction').unscripted({ reply: say('Summary of previous work.') });
    models.push(model);
    return model;
  };
  async function track(agent: TestAgentContext, model: FakeModel, before: number) {
    agents.push(agent);
    await agent.get(IAgentLoopService).settled();
    expect(model.requests(), 'restore must wait for a user request').toHaveLength(before);
  }
  async function reopen(branch: Branch) {
    steps.push('restore');
    const before = branch.model.requests().length;
    branch.agent = await branch.agent.resumeFromWire();
    await track(branch.agent, branch.model, before);
  }

  async function fork(parent: Branch) {
    const model = newModel();
    const agent = await parent.agent.forkFromWire({ model });
    await track(agent, model, 0);
    const child = { agent, model, expected: [...parent.expected] };
    branches.push(child);
    return child;
  }

  function checkInputs(texts: readonly string[], expected: string[]) {
    const received = receipts(texts);
    mismatch = { expected: [...expected], received };
    expect(received, 'user inputs after ' + steps.join(', ')).toEqual(expected);
    mismatch = undefined;
  }

  async function send(branch: Branch, steer = false) {
    const { agent, model, expected } = branch;
    const text = marker();
    const start = model.requests('main').length;
    const reply = withUsage({ input: 1000, output: 30 }, say('Noted.'));
    const edits = steer ? (path.partial ? 2 : 1) : 0;
    for (let i = 0; i < edits; i++)
      model.script(held(text + i, say(['First part.', 'Never sent.']), path.partial ? 1 : 0));
    model.script(reply);
    expected.push(text);
    steps.push('prompt ' + text);
    await agent.rpc.prompt({ input: [{ type: 'text', text }] });
    for (let i = 0; i < edits; i++) {
      const paused = await model.hold(text + i).reached();
      checkInputs(paused.texts('user'), expected);
      if (i === 1) {
        // A live fork must inherit the first steer but never see the second.
        steps.push('fork during steer');
        await fork(branch);
      }
      const extra = marker();
      steps.push('steer ' + extra);
      const result = await agent.rpc.steer({ input: [{ type: 'text', text: extra }] });
      expect(result).toMatchObject({ steered: true });
      expected.push(extra);
    }
    await agent.get(IAgentLoopService).settled();
    const sent = model.requests('main').slice(start);
    expect(sent).toHaveLength(edits + 1);
    const last = sent.at(-1)!;
    expect(last.state).toBe('finished');
    checkInputs(last.texts('user'), expected);
  }

  const model = newModel();
  const initial = testAgent({
    model,
    autoConfigure: false,
    persistence: new InMemoryWireRecordPersistence(point.records),
  });
  const capabilities = { maxContextSize: pressure ? 12000 : 1000000 };
  const names = sequenceModels({ provider: 'kimi', images: false });
  initial.configureRuntimeModel({ ...MOCK_PROVIDER, model: names.other }, capabilities, true);
  initial.configure({ provider: { ...MOCK_PROVIDER, model: names.main }, modelCapabilities: capabilities, preserveProfile: true });
  const source: Branch = { agent: initial, model, expected: [] };
  branches.push(source);
  let current = source;
  try {
    agents.push(initial);
    await initial.restorePersisted();
    await initial.get(IAgentLoopService).settled();
    expect(model.requests()).toHaveLength(0);
    const before = (await initial.persistedWireRecords()).length;
    await send(source);
    const summaries = model.requests('compaction');
    expect(summaries.length).toBeLessThanOrEqual(pressure ? 1 : 0);
    const persisted = await initial.persistedWireRecords();
    const appended = persisted.slice(before);
    expect(appended.some((row) => row.type === 'prompt.completed')).toBe(false);
    expect(decode1xRecords(persisted).frames.some((frame) => frame.event.type === 'prompt.completed')).toBe(true);
    expect(appended.filter((row) => row.type === 'context.apply_compaction')).toHaveLength(summaries.length);
    if (summaries.length) {
      expect(summaries[0]!.state).toBe('finished');
      expect(summaries[0]!.index).toBeLessThan(model.requests('main')[0]!.index);
      expect(receipts(summaries[0]!.texts('user'))).toEqual([]);
      steps.push('compacted');
    }
    for (const op of path.order) {
      steps.push(op);
      if (op === 'undo') {
        if (current.expected.length === 1) await send(current);
        if (path.reopenFirst) await reopen(current);
        const removed = current.expected.pop()!;
        const reminder = undoReminder(current.model.requests('main').at(-1)!.view.messages, removed);
        if (reminder) reminders.set(reminder.index, reminder.text);
        expect(await current.agent.rpc.undoHistory({ count: 1 })).toBe(1);
        current.model.expectCacheBreak('undo removes only the latest user input', {
          at: 'history',
          keepsBefore: removed,
        });
        await reopen(current);
        await send(current);
      } else if (op === 'fork') {
        const child = await fork(current);
        await send(child);
        await send(current);
        if (path.followFork) current = child;
      } else {
        await send(current, true);
      }
    }
    // A child can look right on creation and still lose its history when reopened.
    for (const branch of branches) {
      await reopen(branch);
      await send(branch);
      expect(branch.model.requests('compaction')).toHaveLength(branch === source ? summaries.length : 0);
    }
  } catch (error) {
    failures.push(error);
  } finally {
    for (const agent of agents.toReversed()) {
      try {
        await agent.close();
      } catch (error) {
        failures.push(error);
      }
    }
    for (const m of models) {
      try {
        m.verify();
      } catch (error) {
        failures.push(error);
        if (error instanceof FakeModelVerificationError && onlyUndoReminder(reminders, error.problems, m.requests())) {
          knownFailures++;
        }
      }
      try {
        await m.close();
      } catch (error) {
        failures.push(error);
      }
    }
  }
  const { seed, index, kind, pending } = point;
  const run: RecoveryTrace = {
    seed, index, kind, pending, pressure, path, steps, mismatch, failures: failures.length,
    ...(knownFailures > 0 && knownFailures === failures.length ? { knownReminderOnly: true } : {}),
  };
  return { run, failures };
}

// The default runs a small, reproducible Kimi sample. Explicit exploration can
// pair it with a small window; report where pressure actually triggered a summary.
export async function checkRecoverySequences(maxCommands: number): Promise<number> {
  const first = Number(process.env['RANDOM_SEQUENCES_RECOVERY_START'] ?? '1');
  const count = Number(process.env['RANDOM_SEQUENCES_RECOVERY_COUNT'] ?? '3');
  const pressure = process.env['RANDOM_SEQUENCES_RECOVERY_PRESSURE'] === '1';
  if (
    !Number.isSafeInteger(first) ||
    !Number.isSafeInteger(count) ||
    count < 1 ||
    !Number.isSafeInteger(first + count)
  ) {
    throw new Error('Recovery exploration requires an integer seed and a positive count');
  }
  const points: RecoveryPoint[] = [];
  const nightly = process.env['RANDOM_SEQUENCES_RECOVERY_NIGHTLY'] === '1';
  const setup = sequenceSetup(maxCommands, ['kimi'], nightly ? 'nightly' : 'pr');
  for (let seed = first; seed < first + count; seed++) {
    const base = await checkSeed(seed, setup, { endOnFailure: true }, (history, reminders) =>
      sampleRecoveryPoints(points, seed, history, reminders),
    );
    if (base.details.failed)
      throw new Error('Source sequence failed at seed ' + seed, { cause: base.details.errorInstance });
  }
  const result = await replayPoints(
    points,
    pressure,
    pressure || process.env['RANDOM_SEQUENCES_RECOVERY_START'] !== undefined,
    nightly,
  );
  if (result.errors.length)
    throw new AggregateError(result.errors, result.errors.map((error) => error.message).join('\n'));
  if (pressure) expect(result.traces.some(row => row.steps.includes('compacted')), 'no compaction reached').toBe(true);
  return points.length;
}

async function replayPoints(points: readonly RecoveryPoint[], pressure: boolean, trace: boolean, nightly: boolean) {
  const errors: Error[] = [];
  const traces: RecoveryTrace[] = [];
  for (const point of points) {
    for (const path of plans(nightly ? recoveryPlanSeed(point) : point.seed * 1000 + point.index)) {
      for (const compact of pressure ? [false, true] : [false]) {
        const { run, failures } = await exercise(point, compact, path);
        traces.push(run);
        if (trace) console.log('RECOVERY', JSON.stringify(run));
        if (failures.length)
          errors.push(new AggregateError(failures, JSON.stringify(run) + '\n' + failures.map(String).join('\n')));
      }
    }
  }
  return { errors, traces };
}

export async function reportRecoveryPoints(points: readonly RecoveryPoint[], testFile: string, resultsDir?: string) {
  const { errors, traces } = await replayPoints(points, true, true, true);
  for (const error of errors) console.error(error.message);
  return { notes: recoveryNotes(traces, testFile, resultsDir), errors: recoveryProblems(traces) };
}
