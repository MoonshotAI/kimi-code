import { expect, it } from 'vitest';

import { TestInstantiationService } from '#/_base/di/test';
import { ContextUndo } from '#/agent/contextMemory/contextEvents';
import { TurnCancel, TurnEnded, TurnPrompt, turnKey } from '#/agent/loop/turnOps';
import { IAgentStateService } from '#/agent/state/agentState';
import { IWireService } from '#/wire/wire';
import { registerTestAgentWire, registerTestEventDispatcher, stubWireJournal } from '../../wire/stubs';

it('retains undo targets and skips cancelled turns after replaying a long conversation', async () => {
  const agentId = 'main';
  const prompt = () => new TurnPrompt({ agentId, input: [{ type: 'text', text: 'Continue the review.' }], origin: { kind: 'user' } });
  const ids = Array.from({ length: 400 }, (_, i) => i === 0 ? 0 : i + 1);
  const journal = [
    new TurnCancel({ agentId, turnId: 1, target: 'queued' }).serialize(),
    ...ids.flatMap(turnId => [
      prompt().serialize(),
      new TurnEnded({ agentId, turnId, reason: 'completed' }).serialize(),
    ]),
  ];
  const services = new TestInstantiationService();
  try {
    registerTestAgentWire(services, 'agents/main', { agentId });
    services.set(IWireService, stubWireJournal(journal));
    const dispatcher = registerTestEventDispatcher(services);
    const state = services.get(IAgentStateService);
    state.contributeState(turnKey);
    await dispatcher.restore();

    const restored = state.get(turnKey);
    expect(restored.anchorTurnIds).toEqual(ids);
    expect(restored.lastEnded?.turnId).toBe(400);
    await dispatcher.dispatch(new ContextUndo({ agentId, count: 2 }));
    expect(state.get(turnKey).lastEnded).toBeUndefined();
    await dispatcher.dispatch(prompt());
    expect(state.get(turnKey).anchorTurnIds).toEqual([...ids.slice(0, -2), 401]);
    expect(state.get(turnKey).nextTurnId).toBe(402);
    expect(restored.anchorTurnIds).toEqual(ids);
  } finally {
    services.dispose();
  }
});
