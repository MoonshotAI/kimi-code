import { describe, expect, it, mock } from 'bun:test';

import type {
  SuperAgentClient,
  SuperAgentPolicyPatch,
  SuperAgentTicketFilter,
  SuperAgentTicketWire,
} from '#/tui/commands/index';
import {
  SuperAgentRegion as Region,
  type SuperAgentRegion,
} from '#/tui/components/chrome/status-surface/regions/superagent-region';
import {
  SuperAgentWatchController,
  type SuperAgentAttentionOutcome,
} from '#/tui/controllers/superagent-watch';
import type { TUIState } from '#/tui/kimi-tui';

interface WatchState extends TUIState {
  runtime: {
    attention: number;
    working: number;
    tickets: SuperAgentTicketWire[];
    listFilters: (SuperAgentTicketFilter | undefined)[];
    statusCalls: number;
    failStatus: boolean;
    failList: boolean;
  };
}

function makeState(args: { focused?: boolean } = {}): WatchState {
  const runtime = {
    attention: 0,
    working: 0,
    tickets: [] as SuperAgentTicketWire[],
    listFilters: [] as (SuperAgentTicketFilter | undefined)[],
    statusCalls: 0,
    failStatus: false,
    failList: false,
  };
  const state = {
    appState: {
      notifications: { enabled: true, condition: 'unfocused' as const },
    },
    terminalState: {
      notificationKeys: new Set<string>(),
      focused: args.focused ?? false,
      supportsOsc9: true,
      insideTmux: false,
    },
    terminal: { write: mock() },
    runtime,
  };
  return state as unknown as WatchState;
}

function makeClient(state: WatchState): SuperAgentClient {
  const runtime = state.runtime;
  const client = {
    origin: 'http://127.0.0.1:1',
    status: () => {
      runtime.statusCalls += 1;
      if (runtime.failStatus) return Promise.reject(new Error('server down'));
      return Promise.resolve({
        workspace_id: 'ws-1',
        started: true,
        paused: false,
        policy_version: 'v1',
        accept_mode: 'observe',
        setup: { ready: true, problems: [] },
        tickets: {
          open: runtime.attention + runtime.working,
          ended: 0,
          attention: runtime.attention,
          review: 0,
          working: runtime.working,
          idle: 0,
        },
        health: { ok: true, errors: 0 },
      });
    },
    listTickets: (filter?: SuperAgentTicketFilter) => {
      runtime.listFilters.push(filter);
      if (runtime.failList) return Promise.reject(new Error('list failed'));
      return Promise.resolve(runtime.tickets);
    },
    listSources: () => Promise.resolve([]),
    pollSource: (sourceId: string) =>
      Promise.resolve({
        source_id: sourceId,
        outcome: 'polled' as const,
        triggers: 0,
        issues: 0,
        failures: 0,
      }),
    health: () => Promise.resolve({ ok: true, entries: [] }),
    policy: () =>
      Promise.resolve({ version: 'v1', accept_mode: 'observe', rules: [], sources: {} }),
    updatePolicy: (patch: SuperAgentPolicyPatch) =>
      Promise.resolve({
        version: 'v2',
        accept_mode: patch.accept_mode ?? 'observe',
        rules: patch.rules ?? [],
        sources: {},
      }),
    resetPolicy: () =>
      Promise.resolve({ version: 'v1', accept_mode: 'observe', rules: [], sources: {} }),
    listEvaluations: () => Promise.resolve([]),
    ticket: (ticketId: string) =>
      Promise.resolve({
        id: ticketId,
        title: 'ticket',
        stage: 'working',
      }),
    listSpaces: () => Promise.resolve([]),
    stopTicket: () => Promise.resolve(true),
    retryTicket: () => Promise.resolve(true),
    resumeTicket: () => Promise.resolve(true),
    answerTicket: () => Promise.resolve(true),
    pause: () => Promise.resolve(),
    resume: () => Promise.resolve(),
  };
  return client as SuperAgentClient;
}

function makeWatcher(
  state: WatchState,
  region: SuperAgentRegion = new Region(),
): SuperAgentWatchController {
  return new SuperAgentWatchController({
    state,
    region,
    createClient: () => Promise.resolve(makeClient(state)),
  });
}

function attentionTicket(id: string, attentionId: string): SuperAgentTicketWire {
  return {
    id,
    title: `Ticket ${id}`,
    stage: 'person',
    action: 'answer',
    attention: { id: attentionId, question: 'Which version?' },
  };
}

function makePrompter(): {
  prompted: string[];
  reports: ((outcome: SuperAgentAttentionOutcome) => void)[];
  prompt: (ticket: SuperAgentTicketWire, report: (outcome: SuperAgentAttentionOutcome) => void) => boolean;
  ready: { value: boolean };
} {
  const prompted: string[] = [];
  const reports: ((outcome: SuperAgentAttentionOutcome) => void)[] = [];
  const ready = { value: true };
  return {
    prompted,
    reports,
    ready,
    prompt: (ticket, report) => {
      prompted.push(ticket.id);
      reports.push(report);
      return ready.value;
    },
  };
}

function makePromptingWatcher(
  state: WatchState,
  prompter: ReturnType<typeof makePrompter>,
): SuperAgentWatchController {
  return new SuperAgentWatchController({
    state,
    region: new Region(),
    createClient: () => Promise.resolve(makeClient(state)),
    promptAttention: prompter.prompt,
  });
}

describe('SuperAgentWatchController', () => {
  it('records the first poll as a baseline without notifying', async () => {
    const state = makeState();
    state.runtime.attention = 2;
    state.runtime.tickets = [attentionTicket('t1', 'att-1'), attentionTicket('t2', 'att-2')];
    const region = new Region();
    const watcher = makeWatcher(state, region);

    await watcher.poll();

    expect(state.runtime.statusCalls).toBe(1);
    expect(state.terminal.write).not.toHaveBeenCalled();
    expect(region.currentStatus()).toEqual({ attention: 2, working: 0 });
  });

  it('notifies once per attention when the count rises from zero', async () => {
    const state = makeState();
    const region = new Region();
    const watcher = makeWatcher(state, region);

    await watcher.poll();
    state.runtime.attention = 2;
    state.runtime.tickets = [attentionTicket('t1', 'att-1'), attentionTicket('t2', 'att-2')];
    await watcher.poll();

    expect(state.runtime.listFilters).toEqual([{ attentionOnly: true }]);
    expect(state.terminal.write).toHaveBeenCalledTimes(2);
    expect(state.terminalState.notificationKeys.has('superagent:attention:att-1')).toBe(true);
    expect(state.terminalState.notificationKeys.has('superagent:attention:att-2')).toBe(true);

    await watcher.poll();
    expect(state.terminal.write).toHaveBeenCalledTimes(2);
  });

  it('does not notify for ordinary working progress', async () => {
    const state = makeState();
    const region = new Region();
    const watcher = makeWatcher(state, region);

    await watcher.poll();
    state.runtime.working = 3;
    await watcher.poll();

    expect(state.terminal.write).not.toHaveBeenCalled();
    expect(region.currentStatus()).toEqual({ attention: 0, working: 3 });
  });

  it('notifies again for a new attention after the queue settles', async () => {
    const state = makeState();
    const watcher = makeWatcher(state);

    await watcher.poll();
    state.runtime.attention = 1;
    state.runtime.tickets = [attentionTicket('t1', 'att-1')];
    await watcher.poll();
    expect(state.terminal.write).toHaveBeenCalledTimes(1);

    state.runtime.attention = 0;
    state.runtime.tickets = [];
    await watcher.poll();
    state.runtime.attention = 1;
    state.runtime.tickets = [attentionTicket('t3', 'att-3')];
    await watcher.poll();

    expect(state.terminal.write).toHaveBeenCalledTimes(2);
    expect(state.terminalState.notificationKeys.has('superagent:attention:att-3')).toBe(true);
  });

  it('stays quiet when the list shows nothing pending', async () => {
    const state = makeState();
    const watcher = makeWatcher(state);

    await watcher.poll();
    state.runtime.attention = 1;
    state.runtime.tickets = [];
    await watcher.poll();

    expect(state.terminal.write).not.toHaveBeenCalled();
    expect(state.terminalState.notificationKeys.size).toBe(0);
  });

  it('notifies with a unique key each time the list request fails', async () => {
    const state = makeState();
    const watcher = makeWatcher(state);

    await watcher.poll();
    state.runtime.failList = true;
    state.runtime.attention = 1;
    await watcher.poll();
    expect(state.terminal.write).toHaveBeenCalledTimes(1);

    state.runtime.attention = 0;
    await watcher.poll();
    state.runtime.attention = 1;
    await watcher.poll();

    expect(state.terminal.write).toHaveBeenCalledTimes(2);
  });

  it('keeps the notification key unburned while the terminal is focused', async () => {
    const state = makeState({ focused: true });
    const watcher = makeWatcher(state);

    await watcher.poll();
    state.runtime.attention = 1;
    state.runtime.tickets = [attentionTicket('t1', 'att-1')];
    await watcher.poll();

    expect(state.terminal.write).not.toHaveBeenCalled();
    expect(state.terminalState.notificationKeys.has('superagent:attention:att-1')).toBe(false);
  });

  it('keeps the last status when a poll fails and retries the client next time', async () => {
    const state = makeState();
    const region = new Region();
    const watcher = makeWatcher(state, region);

    await watcher.poll();
    state.runtime.working = 1;
    await watcher.poll();
    expect(region.currentStatus()).toEqual({ attention: 0, working: 1 });

    state.runtime.failStatus = true;
    await watcher.poll();
    expect(region.currentStatus()).toEqual({ attention: 0, working: 1 });

    state.runtime.failStatus = false;
    await watcher.poll();
    expect(region.currentStatus()).toEqual({ attention: 0, working: 1 });
  });

  it('prompts for an attention that is already pending at the first poll', async () => {
    const state = makeState();
    state.runtime.attention = 1;
    state.runtime.tickets = [attentionTicket('t1', 'att-1')];
    const prompter = makePrompter();
    const watcher = makePromptingWatcher(state, prompter);

    await watcher.poll();
    await watcher.poll();

    expect(prompter.prompted).toEqual(['t1']);
  });

  it('offers the question again while the prompt could not be shown', async () => {
    const state = makeState();
    const prompter = makePrompter();
    prompter.ready.value = false;
    const watcher = makePromptingWatcher(state, prompter);

    await watcher.poll();
    state.runtime.attention = 1;
    state.runtime.tickets = [attentionTicket('t1', 'att-1')];
    await watcher.poll();
    expect(prompter.prompted).toEqual(['t1']);

    prompter.ready.value = true;
    await watcher.poll();
    await watcher.poll();

    expect(prompter.prompted).toEqual(['t1', 't1']);
  });

  it('offers the question again after a failed or displaced prompt', async () => {
    const state = makeState();
    state.runtime.attention = 1;
    state.runtime.tickets = [attentionTicket('t1', 'att-1')];
    const prompter = makePrompter();
    const watcher = makePromptingWatcher(state, prompter);

    await watcher.poll();
    prompter.reports[0]?.('failed');
    await watcher.poll();
    prompter.reports[1]?.('displaced');
    await watcher.poll();

    expect(prompter.prompted).toEqual(['t1', 't1', 't1']);
  });

  it('stops offering a dismissed question until it leaves the pending list', async () => {
    const state = makeState();
    state.runtime.attention = 1;
    state.runtime.tickets = [attentionTicket('t1', 'att-1')];
    const prompter = makePrompter();
    const watcher = makePromptingWatcher(state, prompter);

    await watcher.poll();
    prompter.reports[0]?.('dismissed');
    await watcher.poll();
    expect(prompter.prompted).toEqual(['t1']);

    state.runtime.attention = 0;
    state.runtime.tickets = [];
    await watcher.poll();
    state.runtime.attention = 1;
    state.runtime.tickets = [attentionTicket('t1', 'att-2')];
    await watcher.poll();

    expect(prompter.prompted).toEqual(['t1', 't1']);
  });

  it('never prompts for a pending attention without a question', async () => {
    const state = makeState();
    state.runtime.attention = 1;
    state.runtime.tickets = [
      {
        id: 't1',
        title: 'Ticket t1',
        stage: 'person',
        action: 'answer',
        attention: { id: 'att-1', question: '' },
      },
    ];
    const prompter = makePrompter();
    const watcher = makePromptingWatcher(state, prompter);

    await watcher.poll();
    await watcher.poll();

    expect(prompter.prompted).toEqual([]);
  });

  it('offers only one question at a time', async () => {
    const state = makeState();
    state.runtime.attention = 2;
    state.runtime.tickets = [attentionTicket('t1', 'att-1'), attentionTicket('t2', 'att-2')];
    const prompter = makePrompter();
    const watcher = makePromptingWatcher(state, prompter);

    await watcher.poll();
    await watcher.poll();

    expect(prompter.prompted).toEqual(['t1']);
  });
});
