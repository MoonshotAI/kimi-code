import { describe, expect, it, mock } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { t } from '#/i18n';
import { dispatchInput, type SlashCommandHost } from '#/tui/commands/dispatch';
import { setExperimentalFeatures } from '#/tui/commands/experimental-flags';
import {
  handleSuperagentCommand,
  SuperAgentApiError,
  type SuperAgentClient,
  type SuperAgentEvaluationWire,
  type SuperAgentHealthWire,
  type SuperAgentPolicyPatch,
  type SuperAgentPolicyWire,
  type SuperAgentSourceWire,
  type SuperAgentSpaceWire,
  type SuperAgentStatusWire,
  type SuperAgentTicketWire,
} from '#/tui/commands/index';
import { createSuperAgentClient, openSuperAgentPanel } from '#/tui/commands/superagent';
import { SUPERAGENT_IN_PROCESS_ORIGIN } from '#/tui/constant/superagent';
import {
  SuperAgentPanelComponent,
  type SuperAgentPanelProps,
  type SuperAgentPolicyRow,
  type SuperAgentPolicySourceRow,
  type SuperAgentWouldAcceptRow,
} from '@/tui/components/dialogs/superagent-panel';
import { waitForAssertion } from '#test/helpers/waitFor';

const ANSI_SGR = /\[[0-9;]*m/g;

function strip(text: string): string {
  return text.replaceAll(ANSI_SGR, '');
}

const status: SuperAgentStatusWire = {
  workspace_id: 'ws-1',
  started: true,
  paused: false,
  policy_version: 'v1',
  accept_mode: 'observe',
  setup: { ready: true, problems: [] },
  tickets: { open: 2, ended: 1, attention: 1, review: 1, working: 0, idle: 0 },
  health: { ok: true, errors: 0 },
};

const reviewTicket: SuperAgentTicketWire = {
  id: 't1',
  title: 'Fix the flaky checkout test',
  stage: 'person',
  action: 'review',
  space_id: 'space_1',
  assignment: { worker_session_id: 'superagent-worker-t1' },
};

const blockedTicket: SuperAgentTicketWire = {
  id: 't2',
  title: 'Bump the docs dependency',
  stage: 'person',
  action: 'answer',
  attention: { question: 'Which major version?' },
};

const sources: SuperAgentSourceWire[] = [
  { id: 'inbox', kind: 'local-inbox', enabled: true, failures: 0 },
  { id: 'github', kind: 'github', enabled: false, failures: 2, last_error: 'rate limited' },
];

const spaces: readonly SuperAgentSpaceWire[] = [
  {
    id: 'space_1',
    name: 'Research',
    goal: 'map the parser',
    open: 1,
    ended: 0,
  },
];

const health: SuperAgentHealthWire = { ok: true, entries: [] };

const policy: SuperAgentPolicyWire = {
  version: 'v1',
  accept_mode: 'observe',
  rules: [
    {
      id: 'fix',
      name: 'Fix bugs',
      enabled: true,
      instruction: 'Fix reported bugs',
    },
    {
      id: 'review',
      name: 'Review PRs',
      enabled: false,
      instruction: 'Review pull requests',
    },
  ],
  sources: {
    github: {
      allowed: [{ source: 'github', id: 'alice', name: 'Alice' }],
    },
  },
};

const wouldAccept: readonly SuperAgentEvaluationWire[] = [
  {
    id: 'evaluation-1',
    thread_key: 'gh:owner/repo#1',
    trigger_ids: ['trigger-1'],
    state: 'decided',
    decision: { kind: 'ignore', reason: 'observed', would_accept: true },
  },
  {
    id: 'evaluation-2',
    thread_key: 'gh:owner/repo#2',
    trigger_ids: ['trigger-2'],
    state: 'decided',
    decision: { kind: 'ignore', reason: 'noRuleMatched' },
  },
];

interface ClientCalls {
  status: number;
  tickets: number;
  spaces: number;
  ticket: string[];
  sources: number;
  polls: string[];
  health: number;
  policy: number;
  policyResets: number;
  evaluations: number;
  policyPatches: SuperAgentPolicyPatch[];
  stop: string[];
  retry: string[];
  resumeTicket: string[];
  answer: [string, string][];
  pause: number;
  resume: number;
}

function makeClient(overrides: Partial<SuperAgentClient> = {}): {
  client: SuperAgentClient;
  calls: ClientCalls;
} {
  const calls: ClientCalls = {
    status: 0,
    tickets: 0,
    spaces: 0,
    ticket: [],
    sources: 0,
    polls: [],
    health: 0,
    policy: 0,
    policyResets: 0,
    evaluations: 0,
    policyPatches: [],
    stop: [],
    retry: [],
    resumeTicket: [],
    answer: [],
    pause: 0,
    resume: 0,
  };
  const client: SuperAgentClient = {
    origin: 'http://127.0.0.1:58627',
    status: () => {
      calls.status += 1;
      return Promise.resolve(status);
    },
    listTickets: () => {
      calls.tickets += 1;
      return Promise.resolve([reviewTicket, blockedTicket]);
    },
    listSpaces: () => {
      calls.spaces += 1;
      return Promise.resolve(spaces);
    },
    ticket: (ticketId) => {
      calls.ticket.push(ticketId);
      const found = [reviewTicket, blockedTicket].find((entry) => entry.id === ticketId);
      if (found === undefined) {
        return Promise.reject(new SuperAgentApiError(40424, `superagent ticket ${ticketId} does not exist`));
      }
      return Promise.resolve(found);
    },
    listSources: () => {
      calls.sources += 1;
      return Promise.resolve(sources);
    },
    pollSource: (sourceId) => {
      calls.polls.push(sourceId);
      return Promise.resolve({
        source_id: sourceId,
        outcome: 'polled' as const,
        triggers: 2,
        issues: 0,
        failures: 0,
      });
    },
    health: () => {
      calls.health += 1;
      return Promise.resolve(health);
    },
    policy: () => {
      calls.policy += 1;
      return Promise.resolve(policy);
    },
    updatePolicy: (patch) => {
      calls.policyPatches.push(patch);
      return Promise.resolve({
        ...policy,
        version: 'v2',
        ...(patch.accept_mode === undefined ? {} : { accept_mode: patch.accept_mode }),
        ...(patch.rules === undefined ? {} : { rules: patch.rules }),
      });
    },
    resetPolicy: () => {
      calls.policyResets += 1;
      return Promise.resolve(policy);
    },
    listEvaluations: () => {
      calls.evaluations += 1;
      return Promise.resolve(wouldAccept);
    },
    stopTicket: (ticketId) => {
      calls.stop.push(ticketId);
      return Promise.resolve(true);
    },
    retryTicket: (ticketId) => {
      calls.retry.push(ticketId);
      return Promise.resolve(true);
    },
    resumeTicket: (ticketId) => {
      calls.resumeTicket.push(ticketId);
      return Promise.resolve(true);
    },
    answerTicket: (ticketId, answer) => {
      calls.answer.push([ticketId, answer]);
      return Promise.resolve(true);
    },
    pause: () => {
      calls.pause += 1;
      return Promise.resolve();
    },
    resume: () => {
      calls.resume += 1;
      return Promise.resolve();
    },
    ...overrides,
  };
  return { client, calls };
}

function makeHost() {
  const host = {
    state: {
      appState: {},
      terminal: { rows: 30 },
      ui: {
        requestRender: mock(),
        setFocus: mock(),
        clear: mock(),
        addChild: mock(),
        children: [],
      },
      editor: {},
    },
    showError: mock(),
    showStatus: mock(),
    showNotice: mock(),
  } as unknown as SlashCommandHost;
  return host;
}

async function run(
  args: string,
  overrides: Partial<SuperAgentClient> = {},
): Promise<{ host: SlashCommandHost; calls: ClientCalls; openPanel: ReturnType<typeof mock> }> {
  const host = makeHost();
  const { client, calls } = makeClient(overrides);
  const openPanel = mock(() => Promise.resolve());
  await handleSuperagentCommand(host, args, {
    createClient: () => Promise.resolve(client),
    openPanel: openPanel as never,
  });
  return { host, calls, openPanel };
}

describe('handleSuperagentCommand', () => {
  it('prints counts and health for status', async () => {
    const { host, calls } = await run('status');
    expect(calls.status).toBe(1);
    expect(host.showNotice).toHaveBeenCalledTimes(1);
    const [title, detail] = (host.showNotice as ReturnType<typeof mock>).mock.calls[0] as [
      string,
      string,
    ];
    expect(title).toBe('SuperAgent');
    expect(detail).toContain('Workspace: ws-1');
    expect(detail).toContain('State: running');
    expect(detail).toContain('Accept mode: observe');
    expect(detail).toContain(
      'Tickets: 2 open · 1 to review · 1 need an answer · 0 working · 1 ended',
    );
    expect(detail).toContain('Health: OK');
    expect(host.showError).not.toHaveBeenCalled();
  });

  it('lists what setup is missing', async () => {
    const { host } = await run('status', {
      status: () =>
        Promise.resolve({
          ...status,
          setup: {
            ready: false,
            problems: [
              {
                code: 'empty_allowlist',
                detail: 'no sender is allowed',
                setting: 'superagent.allowed',
              },
            ],
          },
        }),
    });
    const [, detail] = (host.showNotice as ReturnType<typeof mock>).mock.calls[0] as [
      string,
      string,
    ];
    expect(detail).toContain('Setup is waiting on 1 item(s):');
    expect(detail).toContain('empty_allowlist');
    expect(detail).toContain('superagent.allowed');
  });

  it('treats an empty argument list as status', async () => {
    const { host, calls } = await run('');
    expect(calls.status).toBe(1);
    expect(host.showNotice).toHaveBeenCalledTimes(1);
  });

  it('lists open tickets', async () => {
    const { host, calls } = await run('tickets');
    expect(calls.tickets).toBe(1);
    expect(calls.spaces).toBe(1);
    const [title, detail] = (host.showNotice as ReturnType<typeof mock>).mock.calls[0] as [
      string,
      string,
    ];
    expect(title).toBe('SuperAgent tickets');
    expect(detail).toContain('[Research] [person/review] Fix the flaky checkout test  t1');
    expect(detail).toContain('[person/answer] Bump the docs dependency  t2');
  });

  it('lists spaces with open counts and goals', async () => {
    const { host, calls } = await run('spaces');
    expect(calls.spaces).toBe(1);
    const [title, detail] = (host.showNotice as ReturnType<typeof mock>).mock.calls[0] as [
      string,
      string,
    ];
    expect(title).toBe('SuperAgent spaces');
    expect(detail).toContain('Research (space_1) — 1 open · map the parser');
  });

  it('reports an empty space list as status text', async () => {
    const { host } = await run('spaces', { listSpaces: () => Promise.resolve([]) });
    expect(host.showStatus).toHaveBeenCalledWith('No spaces yet.');
    expect(host.showNotice).not.toHaveBeenCalled();
  });

  it('reports an empty ticket list as status text', async () => {
    const { host } = await run('tickets', { listTickets: () => Promise.resolve([]) });
    expect(host.showStatus).toHaveBeenCalledWith('No open tickets.');
    expect(host.showNotice).not.toHaveBeenCalled();
  });

  it('lists sources with state and failures', async () => {
    const { host, calls } = await run('sources');
    expect(calls.sources).toBe(1);
    const detail = (host.showNotice as ReturnType<typeof mock>).mock.calls[0]?.[1] as string;
    expect(detail).toContain('inbox (local-inbox) — enabled · failures 0');
    expect(detail).toContain('github (github) — disabled · failures 2 · rate limited');
  });

  it('summarizes the policy', async () => {
    const { host, calls } = await run('policy');
    expect(calls.policy).toBe(1);
    const detail = (host.showNotice as ReturnType<typeof mock>).mock.calls[0]?.[1] as string;
    expect(detail).toContain('Version: v1');
    expect(detail).toContain('Accept mode: observe');
    expect(detail).toContain('Rules: 1 enabled / 2');
    expect(detail).toContain('Sources: github');
  });

  it('pauses and resumes the runtime', async () => {
    const paused = await run('pause');
    expect(paused.calls.pause).toBe(1);
    expect(paused.host.showStatus).toHaveBeenCalledWith('SuperAgent paused.');
    const resumed = await run('resume');
    expect(resumed.calls.resume).toBe(1);
    expect(resumed.host.showStatus).toHaveBeenCalledWith('SuperAgent resumed.');
  });

  it('stops one ticket by id', async () => {
    const { host, calls } = await run('stop t1');
    expect(calls.stop).toEqual(['t1']);
    expect(host.showStatus).toHaveBeenCalledWith('Ticket t1 stopped.');
  });

  it('requires a ticket id for stop', async () => {
    const host = makeHost();
    const createClient = mock(() => Promise.resolve(makeClient().client));
    await handleSuperagentCommand(host, 'stop', { createClient });
    expect(createClient).not.toHaveBeenCalled();
    expect(host.showError).toHaveBeenCalledWith('Usage: /superagent stop <ticket-id>');
  });

  it('shows one ticket with its mandate, worker session and report', async () => {
    const { host, calls } = await run('ticket t1');
    expect(calls.ticket).toEqual(['t1']);
    const [title, detail] = (host.showNotice as ReturnType<typeof mock>).mock.calls[0] as [
      string,
      string,
    ];
    expect(title).toBe('SuperAgent ticket t1');
    expect(detail).toContain('Stage: person/review');
    expect(detail).toContain('Worker session: superagent-worker-t1');
  });

  it('requires a ticket id for ticket', async () => {
    const host = makeHost();
    const createClient = mock(() => Promise.resolve(makeClient().client));
    await handleSuperagentCommand(host, 'ticket', { createClient });
    expect(createClient).not.toHaveBeenCalled();
    expect(host.showError).toHaveBeenCalledWith('Usage: /superagent ticket <ticket-id>');
  });

  it('polls one source now', async () => {
    const { host, calls } = await run('poll inbox');
    expect(calls.polls).toEqual(['inbox']);
    expect(host.showStatus).toHaveBeenCalledWith(
      'Source inbox: polled · 2 trigger(s) · 0 issue(s)',
    );
  });

  it('requires a source id for poll', async () => {
    const host = makeHost();
    const createClient = mock(() => Promise.resolve(makeClient().client));
    await handleSuperagentCommand(host, 'poll', { createClient });
    expect(createClient).not.toHaveBeenCalled();
    expect(host.showError).toHaveBeenCalledWith('Usage: /superagent poll <source-id>');
  });

  it('resets the policy to the config file', async () => {
    const { host, calls } = await run('policy reset');
    expect(calls.policyResets).toBe(1);
    expect(calls.policy).toBe(0);
    expect(host.showStatus).toHaveBeenCalledWith('Policy reset to the config file.');
  });

  it('reports an action the daemon did not apply', async () => {
    const { host } = await run('stop t1', { stopTicket: () => Promise.resolve(false) });
    expect(host.showStatus).toHaveBeenCalledWith('The daemon did not apply the action.');
  });

  it('rejects an unknown subcommand without contacting the daemon', async () => {
    const host = makeHost();
    const createClient = mock(() => Promise.resolve(makeClient().client));
    await handleSuperagentCommand(host, 'explode', { createClient });
    expect(createClient).not.toHaveBeenCalled();
    expect(host.showError).toHaveBeenCalledWith('Unknown /superagent subcommand: explode');
    expect(host.showStatus).toHaveBeenCalledWith(
      'Usage: /superagent [status|start|stop <ticket-id>|pause|resume|panel|policy [reset]|sources|spaces|tickets|ticket <ticket-id>|poll <source-id>|mode on|off|status]',
    );
  });

  it('reports the running origin for start', async () => {
    const { host } = await run('start');
    expect(host.showNotice).toHaveBeenCalledTimes(1);
    const [title, detail] = (host.showNotice as ReturnType<typeof mock>).mock.calls[0] as [
      string,
      string,
    ];
    expect(title).toBe('SuperAgent is already running at http://127.0.0.1:58627.');
    expect(detail).toContain('State: running');
  });

  it('reports an in-process runtime for start', async () => {
    const { host } = await run('start', { origin: SUPERAGENT_IN_PROCESS_ORIGIN });
    const [title, detail] = (host.showNotice as ReturnType<typeof mock>).mock.calls[0] as [
      string,
      string,
    ];
    expect(title).toBe('SuperAgent is running in this session.');
    expect(detail).toContain('State: running');
  });

  it('prints enablement guidance when start cannot reach a server', async () => {
    const host = makeHost();
    const openPanel = mock(() => Promise.resolve());
    await handleSuperagentCommand(host, 'start', {
      createClient: () => Promise.reject(new Error('No running Kimi Code server was found.')),
      openPanel: openPanel as never,
    });
    const [title, detail] = (host.showNotice as ReturnType<typeof mock>).mock.calls[0] as [
      string,
      string,
    ];
    expect(title).toBe('Start SuperAgent');
    expect(detail).toContain('No running Kimi Code server was found.');
    expect(detail).toContain('[experimental] superagent = true');
  });

  it('surfaces API error codes', async () => {
    const { host } = await run('status', {
      status: () => Promise.reject(new SuperAgentApiError(40423, 'superagent is not enabled')),
    });
    expect(host.showError).toHaveBeenCalledWith(
      'SuperAgent request failed (40423): superagent is not enabled',
    );
  });

  it('opens the panel through the injected opener', async () => {
    const { calls, openPanel } = await run('panel');
    expect(openPanel).toHaveBeenCalledTimes(1);
    expect(calls.status + calls.tickets + calls.sources + calls.health).toBe(0);
  });

  it('adds a policy rule from the panel and PATCHes the policy', async () => {
    const host = makeHost();
    const ui = host.state.ui as unknown as { setFocus: ReturnType<typeof mock> };
    const { client, calls } = makeClient();
    await openSuperAgentPanel(host, client);

    const panel = ui.setFocus.mock.calls[0]?.[0] as SuperAgentPanelComponent;
    expect(panel).toBeInstanceOf(SuperAgentPanelComponent);

    panel.handleInput('\t');
    panel.handleInput('\t');
    panel.handleInput('\t');
    panel.handleInput('\t');
    panel.handleInput('n');
    for (const char of 'triage | Triage issues | Route new issues') panel.handleInput(char);
    panel.handleInput('\r');

    expect(calls.policyPatches).toEqual([
      {
        rules: [
          ...policy.rules,
          {
            id: 'triage',
            name: 'Triage issues',
            enabled: true,
            instruction: 'Route new issues',
          },
        ],
      },
    ]);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  it('PATCHes per-source policy from the panel', async () => {
    const host = makeHost();
    const ui = host.state.ui as unknown as { setFocus: ReturnType<typeof mock> };
    const { client, calls } = makeClient();
    await openSuperAgentPanel(host, client);

    const panel = ui.setFocus.mock.calls[0]?.[0] as SuperAgentPanelComponent;
    panel.handleInput('\t');
    panel.handleInput('\t');
    panel.handleInput('\t');
    panel.handleInput('\t');
    panel.handleInput('n');
    for (const char of 'allow github | carol | Carol') panel.handleInput(char);
    panel.handleInput('\r');

    expect(calls.policyPatches).toEqual([
      {
        sources: {
          github: {
            allowed: [
              { source: 'github', id: 'alice', name: 'Alice' },
              { source: 'github', id: 'carol', name: 'Carol' },
            ],
            bots: [],
            admission: {},
          },
        },
      },
    ]);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
});

describe('dispatchInput /superagent', () => {
  it('calls the host client factory with the host still bound', async () => {
    setExperimentalFeatures([{ id: 'superagent', enabled: true }]);
    try {
      const { client } = makeClient();
      const host = {
        state: {
          appState: { streamingPhase: 'idle', isCompacting: false, model: 'kimi' },
          ui: { mode: 'regular' as const },
        },
        session: undefined,
        skillCommandMap: new Map<string, string>(),
        pluginCommandMap: new Map<string, string>(),
        client,
        showError: mock(),
        showStatus: mock(),
        showNotice: mock(),
        track: mock(),
        createSuperAgentClient(): Promise<SuperAgentClient> {
          return Promise.resolve(this.client);
        },
      };

      dispatchInput(host as unknown as SlashCommandHost, '/superagent status');

      await waitForAssertion(() => {
        expect(host.showNotice.mock.calls.length + host.showError.mock.calls.length).toBeGreaterThan(
          0,
        );
      });
      expect(host.showError).not.toHaveBeenCalled();
      expect(host.showNotice).toHaveBeenCalledTimes(1);
    } finally {
      setExperimentalFeatures([]);
    }
  });
});

const panelTickets = [
  {
    id: 't1',
    title: 'Fix the flaky checkout test',
    stage: 'person',
    action: 'review',
    assignment: { workerSessionId: 'superagent-worker-t1' },
  },
  {
    id: 't2',
    title: 'Bump the docs dependency',
    stage: 'person',
    action: 'answer',
    attention: { question: 'Which major version?', status: 'pending' },
  },
];

const panelPolicy: SuperAgentPolicyRow = {
  version: 'v1',
  acceptMode: 'observe',
  rules: [
    { id: 'fix', name: 'Fix bugs', enabled: true, instruction: 'Fix reported bugs' },
    { id: 'review', name: 'Review PRs', enabled: false, instruction: 'Review pull requests' },
  ],
  sources: [
    {
      id: 'github',
      allowed: [{ source: 'github', id: 'alice', name: 'Alice' }],
      bots: [{ source: 'github', id: 'dependabot' }],
      admission: [{ row: 'issue', unlistedAddressed: 'inferred' }],
    },
  ],
};

const panelWouldAccept: readonly SuperAgentWouldAcceptRow[] = [
  { id: 'evaluation-1', threadKey: 'gh:owner/repo#1', reason: 'observed' },
  { id: 'evaluation-2', threadKey: 'gh:owner/repo#2', reason: 'noRuleMatched' },
];

function makePanelProps(
  overrides: Partial<SuperAgentPanelProps> = {},
): SuperAgentPanelProps {
  return {
    tab: 'overview',
    height: 24,
    status: {
      workspaceId: 'ws-1',
      paused: false,
      acceptMode: 'observe',
      policyVersion: 'v1',
      setupProblems: [],
      counts: { open: 2, ended: 1, attention: 1, review: 1, working: 0, idle: 0 },
      health: { ok: true, errors: 0 },
    },
    tickets: panelTickets,
    sources: [
      { id: 'inbox', kind: 'local-inbox', enabled: true, failures: 0 },
      { id: 'github', kind: 'github', enabled: false, failures: 2, lastError: 'rate limited' },
    ],
    health: [],
    policy: panelPolicy,
    wouldAccept: panelWouldAccept,
    flashMessage: undefined,
    onTabChange: mock(),
    onStop: mock(),
    onRetry: mock(),
    onAnswer: mock(),
    onOpen: mock(),
    onSetAcceptMode: mock(),
    onToggleRule: mock(),
    onEditRule: mock(),
    onAddRule: mock(),
    onUpdateSources: mock(),
    onPollSource: mock(),
    onResetPolicy: mock(),
    onPause: mock(),
    onResume: mock(),
    onRefresh: mock(),
    onCancel: mock(),
    ...overrides,
  };
}

function renderPanel(overrides: Partial<SuperAgentPanelProps> = {}, width = 100): string {
  const panel = new SuperAgentPanelComponent(makePanelProps(overrides));
  return strip(panel.render(width).join('\n'));
}

describe('SuperAgentPanelComponent', () => {
  it('fills exactly the height it was given', () => {
    const panel = new SuperAgentPanelComponent(makePanelProps({ height: 24 }));
    expect(panel.render(100)).toHaveLength(24);
  });

  it('renders the overview counts', () => {
    const out = renderPanel();
    expect(out).toContain('SuperAgent');
    expect(out).toContain('workspace:');
    expect(out).toContain('ws-1');
    expect(out).toContain('2 open · 1 review · 1 attention · 0 working');
    expect(out).toContain('accept mode');
  });

  it('renders what setup is missing in the overview', () => {
    const out = renderPanel({
      status: {
        workspaceId: 'ws-1',
        paused: false,
        acceptMode: 'observe',
        policyVersion: 'v1',
        setupProblems: [
          {
            code: 'empty_allowlist',
            detail: 'no sender is allowed',
            setting: 'superagent.allowed',
          },
        ],
        counts: { open: 2, ended: 1, attention: 1, review: 1, working: 0, idle: 0 },
        health: { ok: true, errors: 0 },
      },
    });
    expect(out).toContain('Setup is waiting on 1 item(s):');
    expect(out).toContain('empty_allowlist');
  });

  it('renders empty ticket and source states', () => {
    expect(renderPanel({ tab: 'tickets', tickets: [] })).toContain('No open tickets.');
    expect(renderPanel({ tab: 'sources', sources: [] })).toContain('No sources configured.');
    expect(renderPanel({ tab: 'health', health: [] })).toContain('OK');
  });

  it('lists spaces with counts and the selected goal and context', () => {
    const out = renderPanel({
      tab: 'spaces',
      spaces: [
        {
          id: 'space_1',
          name: 'Research',
          goal: 'map the parser',
          projects: ['packages/parser'],
          context: 'use the RFCs',
          contextRevision: 'c2',
          open: 1,
          ended: 0,
        },
      ],
    });
    expect(out).toContain('Research');
    expect(out).toContain('space_1');
    expect(out).toContain('1 open · 0 ended');
    expect(out).toContain('goal: map the parser');
    expect(out).toContain('projects: packages/parser');
    expect(out).toContain('context (c2): use the RFCs');
  });

  it('lists tickets with stage, id, and the attention mark', () => {
    const out = renderPanel({ tab: 'tickets' });
    expect(out).toContain('Fix the flaky checkout test');
    expect(out).toContain('[person/review]');
    expect(out).toContain('t1');
    expect(out).toContain('Bump the docs dependency');
    expect(out).toContain('needs an answer');
  });

  it('lists sources with state and errors', () => {
    const out = renderPanel({ tab: 'sources' });
    expect(out).toContain('inbox');
    expect(out).toContain('enabled');
    expect(out).toContain('github');
    expect(out).toContain('disabled');
    expect(out).toContain('rate limited');
  });

  it('stops and retries the selected ticket', () => {
    const onStop = mock();
    const onRetry = mock();
    const panel = new SuperAgentPanelComponent(
      makePanelProps({ tab: 'tickets', onStop, onRetry }),
    );
    panel.handleInput('s');
    expect(onStop).toHaveBeenCalledWith('t1');
    panel.handleInput('r');
    expect(onRetry).toHaveBeenCalledWith('t1');
    panel.handleInput('\u001B[B');
    panel.handleInput('s');
    expect(onStop).toHaveBeenLastCalledWith('t2');
  });

  it('collects an answer in place and submits it', () => {
    const onAnswer = mock();
    const panel = new SuperAgentPanelComponent(makePanelProps({ tab: 'tickets', onAnswer }));
    panel.handleInput('\u001B[B');
    panel.handleInput('a');
    const answering = strip(panel.render(100).join('\n'));
    expect(answering).toContain('Answer:');
    for (const char of 'v2') panel.handleInput(char);
    panel.handleInput('\r');
    expect(onAnswer).toHaveBeenCalledWith('t2', 'v2');
  });

  it('refuses to answer a ticket without a pending question', () => {
    const onAnswer = mock();
    const panel = new SuperAgentPanelComponent(makePanelProps({ tab: 'tickets', onAnswer }));
    panel.handleInput('a');
    const out = strip(panel.render(100).join('\n'));
    expect(out).toContain('This ticket has no pending question.');
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it('shows the worker session on open', () => {
    const onOpen = mock();
    const panel = new SuperAgentPanelComponent(makePanelProps({ tab: 'tickets', onOpen }));
    panel.handleInput('o');
    expect(onOpen).toHaveBeenCalledWith('t1');
  });

  it('renders the policy tab with accept mode, rules, allowed actors and would-accept rows', () => {
    const out = renderPanel({ tab: 'policy', height: 40 });
    expect(out).toContain('accept mode:');
    expect(out).toContain('observe');
    expect(out).toContain('policy version:');
    expect(out).toContain('v1');
    expect(out).toContain('[x] Fix bugs');
    expect(out).toContain('Fix reported bugs');
    expect(out).toContain('[ ] Review PRs');
    expect(out).toContain('Review pull requests');
    expect(out).toContain('github/alice (Alice)');
    expect(out).toContain('would accept:');
    expect(out).toContain('gh:owner/repo#1 · observed');
    expect(out).toContain('gh:owner/repo#2 · noRuleMatched');
  });

  it('cycles the selected admission cell and reports the updated sources', () => {
    const onUpdateSources = mock();
    const panel = new SuperAgentPanelComponent(
      makePanelProps({ tab: 'policy', onUpdateSources }),
    );
    for (let index = 0; index < 5; index += 1) panel.handleInput('\u001B[B');
    panel.handleInput(' ');

    expect(onUpdateSources).toHaveBeenCalledTimes(1);
    const [sources] = (onUpdateSources as ReturnType<typeof mock>).mock.calls[0] as [
      SuperAgentPolicySourceRow[],
    ];
    expect(sources).toEqual([
      {
        id: 'github',
        allowed: [{ source: 'github', id: 'alice', name: 'Alice' }],
        bots: [{ source: 'github', id: 'dependabot' }],
        admission: [{ row: 'issue', unlistedAddressed: 'explicit' }],
      },
    ]);
  });

  it('adds an allowlist actor from the prompt', () => {
    const onUpdateSources = mock();
    const panel = new SuperAgentPanelComponent(
      makePanelProps({ tab: 'policy', onUpdateSources }),
    );
    panel.handleInput('n');
    for (const char of 'allow github | carol | Carol') panel.handleInput(char);
    panel.handleInput('\r');

    expect(onUpdateSources).toHaveBeenCalledTimes(1);
    const [sources] = (onUpdateSources as ReturnType<typeof mock>).mock.calls[0] as [
      SuperAgentPolicySourceRow[],
    ];
    expect(sources[0]?.allowed).toEqual([
      { source: 'github', id: 'alice', name: 'Alice' },
      { source: 'github', id: 'carol', name: 'Carol' },
    ]);
  });

  it('removes the selected actor', () => {
    const onUpdateSources = mock();
    const panel = new SuperAgentPanelComponent(
      makePanelProps({ tab: 'policy', onUpdateSources }),
    );
    panel.handleInput('\u001B[B');
    panel.handleInput('\u001B[B');
    panel.handleInput('x');

    expect(onUpdateSources).toHaveBeenCalledTimes(1);
    const [sources] = (onUpdateSources as ReturnType<typeof mock>).mock.calls[0] as [
      SuperAgentPolicySourceRow[],
    ];
    expect(sources[0]?.allowed).toEqual([]);
  });

  it('renders the empty policy states', () => {
    const out = renderPanel({
      tab: 'policy',
      policy: { ...panelPolicy, rules: [], sources: [] },
      wouldAccept: [],
    });
    expect(out).toContain('No rules configured.');
    expect(out).toContain('No would-accept decisions yet.');
  });

  it('changes the accept mode, toggles a rule and edits its instruction', () => {
    const onSetAcceptMode = mock();
    const onToggleRule = mock();
    const onEditRule = mock();
    const panel = new SuperAgentPanelComponent(
      makePanelProps({ tab: 'policy', onSetAcceptMode, onToggleRule, onEditRule }),
    );

    panel.handleInput('m');
    expect(onSetAcceptMode).toHaveBeenCalledWith('auto');

    panel.handleInput(' ');
    expect(onToggleRule).toHaveBeenCalledWith('fix', false);

    panel.handleInput('e');
    expect(strip(panel.render(100).join('\n'))).toContain(
      'Instruction: Fix reported bugs',
    );
    for (const char of ' now') panel.handleInput(char);
    panel.handleInput('\r');
    expect(onEditRule).toHaveBeenCalledWith('fix', 'Fix reported bugs now');
  });

  it('creates a rule from a single editable line', () => {
    const onAddRule = mock();
    const panel = new SuperAgentPanelComponent(makePanelProps({ tab: 'policy', onAddRule }));

    panel.handleInput('n');
    expect(strip(panel.render(100).join('\n'))).toContain('New entry (');

    for (const char of 'triage | Triage issues | Route new issues') panel.handleInput(char);
    panel.handleInput('\r');

    expect(onAddRule).toHaveBeenCalledWith({
      id: 'triage',
      name: 'Triage issues',
      enabled: true,
      instruction: 'Route new issues',
    });
  });

  it('rejects a duplicate rule id before calling the API', () => {
    const onAddRule = mock();
    const panel = new SuperAgentPanelComponent(makePanelProps({ tab: 'policy', onAddRule }));

    panel.handleInput('n');
    for (const char of 'fix | Duplicate rule | Do it again') panel.handleInput(char);
    panel.handleInput('\r');

    expect(onAddRule).not.toHaveBeenCalled();
    expect(strip(panel.render(100).join('\n'))).toContain('Rule fix already exists.');
  });

  it('rejects a malformed or empty new rule', () => {
    const onAddRule = mock();
    const panel = new SuperAgentPanelComponent(makePanelProps({ tab: 'policy', onAddRule }));

    panel.handleInput('n');
    for (const char of 'only | two') panel.handleInput(char);
    panel.handleInput('\r');
    expect(onAddRule).not.toHaveBeenCalled();
    expect(strip(panel.render(100).join('\n'))).toContain('Use id | name | instruction.');

    for (const char of ' | ') panel.handleInput(char);
    panel.handleInput('\r');
    expect(strip(panel.render(100).join('\n'))).toContain(
      'Rule id, name, and instruction are all required.',
    );
  });

  it('asks for the Policy tab before creating a rule', () => {
    const onAddRule = mock();
    const panel = new SuperAgentPanelComponent(makePanelProps({ onAddRule }));

    panel.handleInput('n');

    expect(onAddRule).not.toHaveBeenCalled();
    expect(strip(panel.render(100).join('\n'))).toContain('Open the Policy tab first.');
  });

  it('pauses and resumes from the panel', () => {
    const onPause = mock();
    const onResume = mock();
    const panel = new SuperAgentPanelComponent(makePanelProps({ onPause, onResume }));

    panel.handleInput('p');
    expect(onPause).toHaveBeenCalledTimes(1);

    const pausedStatus = {
      ...(makePanelProps().status as NonNullable<SuperAgentPanelProps['status']>),
      paused: true,
    };
    const pausedPanel = new SuperAgentPanelComponent(
      makePanelProps({ onPause, onResume, status: pausedStatus }),
    );
    pausedPanel.handleInput('p');
    expect(onResume).toHaveBeenCalledTimes(1);
  });

  it('shows the selected worker session and the open-worker hint', () => {
    const panel = new SuperAgentPanelComponent(makePanelProps({ tab: 'tickets' }));
    const first = strip(panel.render(100).join('\n'));
    expect(first).toContain('worker session:');
    expect(first).toContain('superagent-worker-t1');
    expect(first).toContain('open worker');

    panel.handleInput('\u001B[B');
    const second = strip(panel.render(100).join('\n'));
    expect(second).toContain('not assigned yet');
  });

  it('polls the selected source and resets the policy from their tabs', () => {
    const onPollSource = mock();
    const sources = new SuperAgentPanelComponent(makePanelProps({ tab: 'sources', onPollSource }));
    sources.handleInput('f');
    expect(onPollSource).toHaveBeenCalledWith('inbox');

    const onResetPolicy = mock();
    const policy = new SuperAgentPanelComponent(makePanelProps({ tab: 'policy', onResetPolicy }));
    policy.handleInput('c');
    expect(onResetPolicy).toHaveBeenCalledTimes(1);

    const offTab = mock();
    const overview = new SuperAgentPanelComponent(makePanelProps({ onPollSource: offTab }));
    overview.handleInput('f');
    expect(offTab).not.toHaveBeenCalled();
  });

  it('cycles tabs and cancels', () => {
    const onTabChange = mock();
    const onCancel = mock();
    const panel = new SuperAgentPanelComponent(makePanelProps({ onTabChange, onCancel }));
    panel.handleInput('\t');
    expect(onTabChange).toHaveBeenCalledWith('tickets');
    panel.handleInput('\u001B');
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe('createSuperAgentClient', () => {
  function serve(handler: (path: string) => Response | Promise<Response>): {
    readonly port: number;
    readonly stop: () => Promise<void>;
  } {
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (request) => handler(new URL(request.url).pathname),
    });
    const { port } = server;
    if (port === undefined) throw new Error('the test server did not bind a port');
    return { port, stop: () => server.stop(true) };
  }

  function envelope(data: unknown): Response {
    return Response.json({ code: 0, msg: 'success', data, request_id: 'test' });
  }

  function routeMissing(path: string): Response {
    return new Response(
      JSON.stringify({
        statusCode: 404,
        error: 'Not Found',
        message: `Route GET:${path} not found`,
      }),
      { status: 404, headers: { 'content-type': 'application/json' } },
    );
  }

  function stageHome(
    instances: readonly { readonly name: string; readonly port: number; readonly startedAt: number }[],
  ): { readonly restore: () => void } {
    const home = mkdtempSync(join(tmpdir(), 'kimi-superagent-tui-'));
    writeFileSync(join(home, 'server.token'), 'secret-token\n');
    mkdirSync(join(home, 'server', 'instances'), { recursive: true });
    for (const instance of instances) {
      writeFileSync(
        join(home, 'server', 'instances', `${instance.name}.json`),
        JSON.stringify({
          server_id: instance.name,
          pid: process.pid,
          host: '127.0.0.1',
          port: instance.port,
          started_at: instance.startedAt,
          heartbeat_at: Date.now(),
        }),
      );
    }
    const previous = process.env['KIMI_CODE_HOME'];
    process.env['KIMI_CODE_HOME'] = home;
    return {
      restore: () => {
        if (previous === undefined) delete process.env['KIMI_CODE_HOME'];
        else process.env['KIMI_CODE_HOME'] = previous;
        rmSync(home, { recursive: true, force: true });
      },
    };
  }

  it('turns a non-envelope response into an API error with a real code and message', async () => {
    const server = serve((path) =>
      path === '/api/v1/superagent/status' ? envelope({ workspace_id: 'ws-1' }) : routeMissing(path),
    );
    const staged = stageHome([{ name: 'instance-1', port: server.port, startedAt: 1 }]);
    try {
      const client = await createSuperAgentClient();
      const attempt = client.listSources();
      await expect(attempt).rejects.toBeInstanceOf(SuperAgentApiError);
      await expect(attempt).rejects.toMatchObject({
        code: 404,
        message: 'Route GET:/api/v1/superagent/sources not found',
      });
      const rendered = t('tui.superagent.apiError', {
        code: 404,
        message: 'Route GET:/api/v1/superagent/sources not found',
      });
      expect(rendered).not.toContain('{{');
    } finally {
      staged.restore();
      await server.stop();
    }
  });

  it('skips the newest server when it does not expose the SuperAgent API', async () => {
    const broken = serve(() => routeMissing('/api/v1/superagent/status'));
    const good = serve((path) =>
      path === '/api/v1/superagent/status' ? envelope({ workspace_id: 'ws-1' }) : routeMissing(path),
    );
    const staged = stageHome([
      { name: 'older', port: good.port, startedAt: 1 },
      { name: 'newer', port: broken.port, startedAt: 2 },
    ]);
    try {
      const client = await createSuperAgentClient();
      expect(client.origin).toBe(`http://127.0.0.1:${good.port}`);
    } finally {
      staged.restore();
      await broken.stop();
      await good.stop();
    }
  });

  it('reports that no running server exposes the SuperAgent API', async () => {
    const broken = serve(() => routeMissing('/api/v1/superagent/status'));
    const staged = stageHome([{ name: 'only', port: broken.port, startedAt: 1 }]);
    try {
      await expect(createSuperAgentClient()).rejects.toThrow(
        'does not expose the SuperAgent API',
      );
    } finally {
      staged.restore();
      await broken.stop();
    }
  });

  it('gives up on a hung server instead of hanging forever', async () => {
    const hanging = serve((path) =>
      path === '/api/v1/superagent/status'
        ? envelope({ workspace_id: 'ws-1' })
        : new Promise<Response>(() => {}),
    );
    const staged = stageHome([{ name: 'only', port: hanging.port, startedAt: 1 }]);
    try {
      const client = await createSuperAgentClient({ requestTimeoutMs: 50 });
      const attempt = client.listSources();
      await expect(attempt).rejects.toThrow(
        t('tui.superagent.requestTimeout', { seconds: '0.05' }),
      );
    } finally {
      staged.restore();
      await hanging.stop();
    }
  });
});
