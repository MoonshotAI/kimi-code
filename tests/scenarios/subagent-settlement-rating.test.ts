import { agent, held, say } from '@moonshot-ai/testkit/model';
import { describe, expect, test as base } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const test = base.extend<ScenarioFixtures>(
  scenarioFixtures({
    config: { promptPrediction: { enabled: false } },
    env: { KIMI_CODE_SESSION_RATING_PREVIEW: '1', KIMI_DISABLE_TELEMETRY: '0' },
  }),
);

describe('parent turn.ended x background subagent timing x session rating (/feedback)', () => {
  test('live rating still offers a session survey when the parent turn ends before the subagent first request finishes, and only once', async ({ kap, model }) => {
    const { id } = await kap.createSession();
    const ws = await kap.connect();
    await ws.subscribe(id);

    model.script(agent({ prompt: 'bg-late', description: 'bg', run_in_background: true }), say('parent-ok'));
    model.lane('subagent').script(held('bg-late-first', say('42')));
    await kap.prompt(id, 'spawn background agent');
    await model.hold('bg-late-first').reached();
    await ws.waitFor((f) => f.type === 'turn.ended' && f['session_id'] === id);

    const parentTurn = (await kap.turns(id)).findLast((t) => t['kind'] === 'agent')!;
    expect(parentTurn['continuation']).toBe('background');
    await expect(
      kap.rest.post(`/api/v1/sessions/${id}/rating`, { op: 'evaluate', turn_id: parentTurn.turn_id }),
    ).resolves.toMatchObject({ appearance: { survey: 'session' } });
    await expect(
      kap.rest.post(`/api/v1/sessions/${id}/rating`, { op: 'evaluate', turn_id: parentTurn.turn_id }),
    ).resolves.toEqual({ appearance: null });

    model.script(say('wake-ok'));
    model.hold('bg-late-first').release();
    await kap.waitIdle(id);
  });

  test('live rating after a background subagent completion wake turn matches the parent-ended offer contract', async ({ kap, model }) => {
    const { id } = await kap.createSession();
    const ws = await kap.connect();
    await ws.subscribe(id);

    model.script(agent({ prompt: 'bg-wake', description: 'bg', run_in_background: true }), say('parent-ok'), say('wake-ok'));
    model.lane('subagent').script(held('bg-wake-hold', say('42')));
    await kap.prompt(id, 'spawn background agent');
    await model.hold('bg-wake-hold').reached();
    await ws.waitFor((f) => f.type === 'turn.ended' && f['session_id'] === id);

    model.hold('bg-wake-hold').release();
    await ws.waitFor((f) => f.type === 'task' && f['outcome'] === 'completed');
    await kap.waitIdle(id);
    const agentTurns = (await kap.turns(id)).filter((t) => t['kind'] === 'agent');
    expect(agentTurns.map((t) => t['continuation'])).toEqual(['background', 'none']);
    await expect(
      kap.rest.post(`/api/v1/sessions/${id}/rating`, { op: 'evaluate', turn_id: agentTurns.at(-1)!.turn_id }),
    ).resolves.toMatchObject({ appearance: { survey: 'session' } });
  });

  test('post-restart rating remains suppressed on both plain turns and parent+subagent turns (baseline shared gap)', async ({ kap, model }) => {
    const { id } = await kap.createSession();
    model.script(say('plain-ok'));
    await kap.prompt(id, 'plain user turn');
    await kap.waitIdle(id);
    const [t] = await kap.turns(id);
    expect(t).toBeDefined();
    await expect(
      kap.rest.post(`/api/v1/sessions/${id}/rating`, { op: 'evaluate', turn_id: t!.turn_id }),
    ).resolves.toMatchObject({ appearance: { survey: 'session' } });

    await kap.restart();
    await expect(
      kap.rest.post(`/api/v1/sessions/${id}/rating`, { op: 'evaluate', turn_id: t!.turn_id }),
    ).resolves.toEqual({ appearance: null });
  });
});
