import { FakeModelVerificationError, KapInvariantError, KapRestartCheckError, TestkitError } from '#/errors';
import type { KapHarness } from '#/kap/harness';
import { ReplayObservation } from '#/kap/replayObservation';
import { isNotFound, sessionIdsOf, verifyKapInvariants } from '#/kap/invariants';
import type { KapSession } from '#/kap/types';
import { FakeModelImpl, type FakeModel } from '#/model/fake-model';
import type { PromptCacheEntry } from '#/model/prompt-cache';
import { say } from '#/model/steps';

const BEFORE_RESTART = 'Restart check: one more message before the server restarts.';
const AFTER_RESTART = 'Restart check: one more message after the server restarted.';
const REPLY = 'Restart check reply.';
const BASELINE_ONLY = 'the restart check sends this request to the live server only as the baseline for the request after the restart';

interface Sent {
  readonly sessionId: string;
  readonly requests: readonly number[];
  readonly main?: PromptCacheEntry;
}

interface Round {
  readonly sent: readonly Sent[];
  readonly problems: readonly string[];
}

export async function verifyKapRestart(kap: KapHarness, model: FakeModel): Promise<void> {
  if (!(model instanceof FakeModelImpl)) throw new TestkitError('verifyKapRestart() needs a fake model made by createFakeModel() or startFakeModel()');
  const { skipped, breaks } = kap.restartCheck;
  const start = performance.now();
  const count = model.requests().length;
  const replay = process.env['REPLAY_CONTROL'] === 'baseline' ? undefined : new ReplayObservation();
  const sessionIds = skipped === undefined ? await resumableSessions(kap, replay) : [];
  if (sessionIds.length === 0) {
    if (breaks.length === 0) return;
    const why = skipped === undefined ? 'no session has a turn to resume' : `kap.skipRestartCheck() skips the check (${skipped})`;
    throw new KapRestartCheckError([`kap.expectRestartBreak() declares ${breaks.length} break(s), but ${why}`]);
  }
  const restore = model.replyToUnscripted(say(REPLY));
  const problems: string[] = [];
  try {
    const before = await sendToEach(kap, model, sessionIds, BEFORE_RESTART);
    for (const request of before.sent.flatMap((sent) => sent.requests)) model.allowCacheBreak(request, BASELINE_ONLY);
    problems.push(...before.problems, ...sharedThreadProblems(before.sent));
    if (problems.length > 0) throw new KapRestartCheckError(problems);
    await kap.restart();
    for (const { reason, ...options } of breaks) model.expectCacheBreak(reason, options);
    const after = await sendToEach(kap, model, sessionIds, AFTER_RESTART);
    problems.push(...after.problems, ...movedThreadProblems(before.sent, after.sent), ...(await invariantProblems(kap, replay)));
  } finally {
    restore();
  }
  problems.push(...modelProblems(model));
  if (problems.length > 0) throw new KapRestartCheckError(problems);
  const ms = Math.round(performance.now() - start);
  console.log('REPLAY_OBSERVATION', JSON.stringify({
    ms, follow: model.requests().length - count, mode: replay ? 'observed' : 'baseline', ...replay?.finish(),
  }));
}

async function resumableSessions(kap: KapHarness, replay: ReplayObservation | undefined): Promise<string[]> {
  const resumable: string[] = [];
  for (const sessionId of sessionIdsOf(kap)) {
    const session = await existingSession(kap, sessionId);
    if (session === undefined || session.archived) continue;
    const turns = await kap.turns(sessionId);
    if (turns.length > 0) {
      replay?.capture(sessionId, turns);
      resumable.push(sessionId);
    }
  }
  return resumable;
}

async function existingSession(kap: KapHarness, sessionId: string): Promise<KapSession | undefined> {
  try {
    return await kap.session(sessionId);
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

async function sendToEach(kap: KapHarness, model: FakeModel, sessionIds: readonly string[], text: string): Promise<Round> {
  const sent: Sent[] = [];
  const problems: string[] = [];
  for (const sessionId of sessionIds) {
    const first = model.requests().length;
    let session: KapSession;
    try {
      await kap.prompt(sessionId, text);
      session = await kap.waitIdle(sessionId);
    } catch (error) {
      problems.push(`session ${sessionId} did not take the message ${JSON.stringify(text)}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    const requests = model.requests().slice(first).map((request) => request.index);
    const main = model.promptCache().findLast((entry) => entry.request >= first && entry.role === 'main' && !entry.rejected);
    if (session.last_turn_outcome !== 'completed' || main === undefined) {
      const answered = main === undefined ? 'no main request the fake model answered' : `main request #${main.request}`;
      const listed = requests.map((request) => `#${request}`).join(', ') || 'none';
      problems.push(`the message ${JSON.stringify(text)} to session ${sessionId} ended ${session.last_turn_outcome ?? 'without an outcome'} with ${answered} (requests: ${listed})`);
    }
    sent.push(main === undefined ? { sessionId, requests } : { sessionId, requests, main });
  }
  return { sent, problems };
}

function sharedThreadProblems(sent: readonly Sent[]): string[] {
  const threads = new Map<string, { readonly main: PromptCacheEntry; readonly sessionIds: string[] }>();
  for (const { sessionId, main } of sent) {
    if (main === undefined) continue;
    const thread = JSON.stringify([main.protocol, main.cacheKey ?? null, main.model ?? null]);
    const existing = threads.get(thread);
    if (existing === undefined) threads.set(thread, { main, sessionIds: [sessionId] });
    else existing.sessionIds.push(sessionId);
  }
  return [...threads.values()]
    .filter(({ sessionIds }) => sessionIds.length > 1)
    .map(
      ({ main, sessionIds }) =>
        `sessions ${sessionIds.join(', ')} send their main requests to model ${main.model ?? '(none)'} over ${main.protocol} ` +
        `${main.cacheKey === undefined ? 'without a prompt cache key' : `under the same prompt cache key ${JSON.stringify(main.cacheKey)}`}, ` +
        'so the ledger cannot tell their conversations apart and would compare the request after the restart with another session; give each session its own model',
    );
}

function movedThreadProblems(before: readonly Sent[], after: readonly Sent[]): string[] {
  return after.flatMap(({ sessionId, main }) => {
    const baseline = before.find((sent) => sent.sessionId === sessionId)?.main;
    if (main === undefined || baseline === undefined) return [];
    const changes = [
      ...(main.protocol === baseline.protocol ? [] : [`its protocol from ${baseline.protocol} to ${main.protocol}`]),
      ...(main.model === baseline.model ? [] : [`its model from ${baseline.model ?? '(none)'} to ${main.model ?? '(none)'}`]),
      ...(main.cacheKey === baseline.cacheKey ? [] : [`its prompt cache key from ${describeCacheKey(baseline.cacheKey)} to ${describeCacheKey(main.cacheKey)}`]),
    ];
    if (changes.length === 0) return [];
    return [
      `session ${sessionId} changed ${changes.join(' and ')} across the restart (request #${baseline.request} before, #${main.request} after), ` +
        'so the provider cannot reuse the cached prefix and the ledger cannot compare the restored conversation with the live one',
    ];
  });
}

function describeCacheKey(cacheKey: string | undefined): string {
  return cacheKey === undefined ? 'none' : JSON.stringify(cacheKey);
}

async function invariantProblems(kap: KapHarness, replay: ReplayObservation | undefined): Promise<string[]> {
  try {
    await verifyKapInvariants(kap, { inspectMain: (id, turns) => replay?.compare(id, turns) });
    return [];
  } catch (error) {
    if (error instanceof KapInvariantError) return error.problems.map((problem) => `after the restart: ${problem}`);
    throw error;
  }
}

function modelProblems(model: FakeModel): string[] {
  try {
    model.verify();
    return [];
  } catch (error) {
    if (error instanceof FakeModelVerificationError) return [...error.problems];
    throw error;
  }
}
