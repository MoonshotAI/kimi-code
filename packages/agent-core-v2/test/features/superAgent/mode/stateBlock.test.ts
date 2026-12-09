import { describe, expect, it } from 'bun:test';

import type { IAgentContextMemoryService } from '#/agent/contextMemory/contextMemory';
import type { IAgentReminderService } from '#/features/reminder/reminderService';
import type { ContextInjectionProvider } from '#/features/reminder/types';
import type { IAgentSuperAgentModeService } from '#/features/superAgent/mode/superAgentMode';
import {
  SuperAgentModeInjection,
  type SuperAgentModeState,
} from '#/features/superAgent/mode/superAgentModeInjection';
import {
  renderSuperAgentStateDelta,
  renderSuperAgentStateFull,
  superAgentStateSnapshot,
  type SuperAgentStateCounts,
  type SuperAgentStateTicketView,
} from '#/features/superAgent/mode/superAgentStateBlock';

function registerStateProvider(
  providers: Map<string, ContextInjectionProvider>,
): ContextInjectionProvider {
  const provider = providers.get('superagent_state');
  if (provider === undefined) throw new Error('state provider was not registered');
  return provider;
}

const COUNTS: SuperAgentStateCounts = {
  open: 1,
  ended: 0,
  attention: 0,
  review: 0,
  working: 1,
  idle: 0,
};

function view(
  id: string,
  title: string,
  stage: SuperAgentStateTicketView['stage'],
  ended?: unknown,
): SuperAgentStateTicketView {
  return { ticket: { id, title, ended }, stage };
}

describe('superagent state block', () => {
  it('renders nothing when no ticket is open', () => {
    const snapshot = superAgentStateSnapshot(
      { open: 0, ended: 2, attention: 0, review: 0, working: 0, idle: 0 },
      [],
    );
    expect(renderSuperAgentStateFull(snapshot)).toBeUndefined();
  });

  it('renders open tickets and the count line', () => {
    const snapshot = superAgentStateSnapshot(COUNTS, [
      view('t2', 'second', { stage: 'person', action: 'review' }),
      view('t1', 'first', { stage: 'working' }),
      view('t3', 'ended', { stage: 'ended' }, { at: 1, outcome: 'completed', reason: 'done' }),
    ]);
    const text = renderSuperAgentStateFull(snapshot);
    expect(text).toContain('<superagent-state>');
    expect(text).toContain('1 open');
    expect(text).toContain('- t1 [working]: first');
    expect(text).toContain('- t2 [person/review]: second');
    expect(text).not.toContain('t3');
  });

  it('renders spaces and prefixes tickets with their workline', () => {
    const snapshot = superAgentStateSnapshot(
      COUNTS,
      [{ ticket: { id: 't1', title: 'first', spaceId: 'space_1' }, stage: { stage: 'working' } }],
      [{ id: 'space_1', name: 'Research', open: 1 }],
    );

    const text = renderSuperAgentStateFull(snapshot);

    expect(text).toContain('spaces: Research (1 open)');
    expect(text).toContain('- t1 [space Research] [working]: first');
  });

  it('renders additions, stage changes and removals against the previous snapshot', () => {
    const previous = superAgentStateSnapshot(COUNTS, [
      view('t1', 'first', { stage: 'working' }),
      view('t2', 'second', { stage: 'working' }),
    ]);
    const current = superAgentStateSnapshot({ ...COUNTS, open: 2, working: 1, review: 1 }, [
      view('t1', 'first', { stage: 'person', action: 'review' }),
      view('t3', 'third', { stage: 'working' }),
    ]);
    const text = renderSuperAgentStateDelta(previous, current);
    expect(text).toContain('<superagent-state-update>');
    expect(text).toContain('~ t1 [working -> person/review]: first');
    expect(text).toContain('- t2');
    expect(text).toContain('+ t3 [working]: third');
  });

  it('stays silent when nothing changed', () => {
    const snapshot = superAgentStateSnapshot(COUNTS, [view('t1', 'first', { stage: 'working' })]);
    expect(renderSuperAgentStateDelta(snapshot, snapshot)).toBeUndefined();
  });

  it('injects the full block first and a delta afterwards', async () => {
    let state: SuperAgentModeState = {
      counts: COUNTS,
      views: [view('t1', 'first', { stage: 'working' })],
      spaces: [],
    };
    const providers = new Map<string, ContextInjectionProvider>();
    const reminder = {
      register: (variant: string, provider: ContextInjectionProvider) => {
        providers.set(variant, provider);
        return { dispose: () => {} };
      },
      notify: () => {},
    } as unknown as IAgentReminderService;
    const injection = new SuperAgentModeInjection(
      reminder,
      { isActive: true } as unknown as IAgentSuperAgentModeService,
      { get: () => [] } as unknown as IAgentContextMemoryService,
      () => state,
    );
    void injection;
    const provider = registerStateProvider(providers);

    const first = await provider({
      injectedPositions: [],
      lastInjectedAt: null,
      isNewTurn: true,
    });
    expect(first as string).toContain('- t1 [working]: first');

    state = {
      counts: { ...COUNTS, open: 2, working: 2 },
      views: [
        view('t1', 'first', { stage: 'working' }),
        view('t2', 'second', { stage: 'working' }),
      ],
      spaces: [],
    };
    const second = await provider({
      injectedPositions: [3],
      lastInjectedAt: 1,
      isNewTurn: true,
    });
    expect(second as string).toContain('+ t2 [working]: second');
  });
});
