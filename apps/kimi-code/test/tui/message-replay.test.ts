import { AsyncLocalStorage } from 'node:async_hooks';

import type {
  AgentReplayRecord,
  BackgroundTaskInfo,
  ContentPart,
  ContextMessage,
  Event,
  GoalSnapshot,
  PromptOrigin,
  ResumedAgentState,
  Role,
  Session,
  ToolCall,
} from '@moonshot-ai/kimi-code-sdk';
import { DOM_ELEMENT, themeColor, type Element } from '@moonshot-ai/pi-tui/dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SESSION_EFFORT, SESSION_MODEL } from '../helpers/kimi-models';
import { baseAgentState } from '../helpers/resume-agent';

import { KimiTUI, type KimiTUIStartupInput, type TUIState } from '#/tui/kimi-tui';
import type { SessionEventHandler } from '#/tui/controllers/session-event-handler';
import type { StreamingUIController } from '#/tui/controllers/streaming-ui';
import { AgentGroupComponent } from '#/tui/components/messages/agent-group';
import { AssistantMessageComponent } from '#/tui/components/messages/assistant-message';
import { GoalCompletionMessageComponent } from '#/tui/components/messages/goal-panel';
import { StepSummaryComponent } from '#/tui/components/messages/step-summary';
import { UserMessageComponent } from '#/tui/components/messages/user-message';
import { setLocale } from '#/tui/i18n';
import {
  TRANSCRIPT_KEEP_RECENT_ASSISTANT_COMPLETED,
  TRANSCRIPT_KEEP_RECENT_STEPS,
} from '#/tui/utils/transcript-window';
import { ToolCallComponent } from '#/tui/components/messages/tool-call';
import { ReadGroupComponent } from '#/tui/components/messages/read-group';
import { replayBackgroundProjection } from '#/tui/utils/message-replay';
import type { TaskNotificationOrigin } from '#/tui/utils/message-replay';
import { isToolCallId, monotonicNow, phaseAt, type ToolCallId } from '#/tui/utils/turn-timeline';

vi.mock('#/utils/open-url', () => ({ openUrl: vi.fn() }));

afterEach(() => {
  setLocale('en');
});

type GoalReplayRecord = Extract<AgentReplayRecord, { type: 'goal_updated' }>;

const REPLAY_TIME = 1_700_000_000_000;

function callId(id: string): ToolCallId {
  if (!isToolCallId(id)) throw new Error('a tool call id is never empty');
  return id;
}

function stripAnsi(text: string): string {
  return text.replaceAll(/\u001B\[[0-9;]*m/g, '');
}

interface ReplayDriver {
  readonly state: TUIState;
  readonly streamingUI: StreamingUIController;
  readonly sessionEventHandler: SessionEventHandler;
  init(): Promise<boolean>;
  switchToSession(session: Session, statusMessage: string): Promise<void>;
}

function makeStartupInput(): KimiTUIStartupInput {
  return {
    cliOptions: {
      session: undefined,
      continue: false,
      yolo: false,
      auto: false,
      plan: false,
      model: undefined,
      outputFormat: undefined,
      prompt: undefined,
      skillsDirs: [],
      agent: undefined,
      agentFiles: [],
      environment: undefined,
    },
    tuiConfig: {
      theme: 'dark',
      disablePasteBurst: false,
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
      upgrade: { autoInstall: true },
      transcript: { toolCallDensity: 'compact', thinking: 'grouped' },
      statusLine: { items: null, command: null },
    },
    version: '0.0.0-test',
    workDir: '/tmp/proj-a',
  };
}

function message(
  role: Role,
  content: readonly ContentPart[],
  extra: {
    readonly toolCalls?: readonly ToolCall[];
    readonly toolCallDisplays?: ContextMessage['toolCallDisplays'];
    readonly toolCallId?: string;
    readonly origin?: PromptOrigin | TaskNotificationOrigin;
    readonly isError?: boolean;
  } = {},
): AgentReplayRecord {
  return {
    time: REPLAY_TIME,
    type: 'message',
    message: {
      role,
      content: [...content],
      toolCalls: [...(extra.toolCalls ?? [])],
      toolCallDisplays: extra.toolCallDisplays,
      toolCallId: extra.toolCallId,
      origin: extra.origin as PromptOrigin | undefined,
      isError: extra.isError,
    },
  };
}

function toolCall(id: string, name: string, args: Record<string, unknown>): ToolCall {
  return {
    type: 'function',
    id,
    name,
    arguments: JSON.stringify(args),
  };
}

function goalSnapshot(overrides: Partial<GoalSnapshot> = {}): GoalSnapshot {
  const status = overrides.status ?? 'active';
  return {
    goalId: 'g1',
    objective: 'Ship feature X',
    completionCriterion: 'tests pass',
    status,
    turnsUsed: 0,
    tokensUsed: 0,
    wallClockMs: 0,
    budget: {
      tokenBudget: null,
      turnBudget: null,
      wallClockBudgetMs: null,
      remainingTokens: null,
      remainingTurns: null,
      remainingWallClockMs: null,
      tokenBudgetReached: false,
      turnBudgetReached: false,
      wallClockBudgetReached: false,
      overBudget: false,
    },
    ...overrides,
  };
}

function goalReplay(
  snapshot: GoalSnapshot,
  change: GoalReplayRecord['change'],
): GoalReplayRecord {
  return {
    time: REPLAY_TIME,
    type: 'goal_updated',
    snapshot,
    change,
  };
}

function makeSession(
  replay: readonly AgentReplayRecord[],
  overrides: Partial<ResumedAgentState> = {},
): Session {
  const agent = baseAgentState(replay, overrides);
  return {
    id: 'ses-replay',
    model: 'k2',
    summary: { title: null },
    getStatus: vi.fn(async () => ({
      model: 'k2',
      thinkingEffort: SESSION_EFFORT,
      permission: 'manual',
      planMode: false,
      contextTokens: 0,
      maxContextTokens: SESSION_MODEL.maxContextSize,
      contextUsage: 0,
    })),
    getGoal: vi.fn(async () => ({ goal: null })),
    setApprovalHandler: vi.fn(),
    setQuestionHandler: vi.fn(),
    setStaleReloadHandler: vi.fn(),
    setModel: vi.fn(async () => {}),
    setThinking: vi.fn(async () => {}),
    setPermission: vi.fn(async () => {}),
    setPlanMode: vi.fn(async () => {}),
    onEvent: vi.fn(() => vi.fn()),
    listMcpServers: vi.fn(async () => []),
    listSkills: vi.fn(async () => []),
    getResumeState: vi.fn(() => ({
      sessionMetadata: {},
      agents: { main: agent },
    })),
    close: vi.fn(async () => {}),
  } as unknown as Session;
}

function makeHarness(initialSession: Session) {
  const interactiveAgentScope = new AsyncLocalStorage<string>();
  return {
    getConfig: vi.fn(async () => ({
      models: {
        k2: SESSION_MODEL,
      },
    })),
    setConfig: vi.fn(async () => ({ providers: {} })),
    resolveSessionEnvironment: vi.fn(async () => ({ environmentId: 'local', cwd: undefined })),
    onConfigSectionChanged: vi.fn(() => vi.fn()),
    onConfigDiagnosticsChanged: vi.fn(() => vi.fn()),
    createSession: vi.fn(async () => initialSession),
    resumeSession: vi.fn(async () => initialSession),
    forkSession: vi.fn(async () => initialSession),
    listSessions: vi.fn(async () => []),
    close: vi.fn(async () => {}),
    track: vi.fn(),
    setTelemetryContext: vi.fn(),
    getExperimentalFeatures: vi.fn(async () => []),
    get interactiveAgentId() {
      return interactiveAgentScope.getStore() ?? 'main';
    },
    withInteractiveAgent: vi.fn((agentId: string, fn: () => unknown) => {
      return interactiveAgentScope.run(agentId, fn);
    }),
    auth: {
      status: vi.fn(),
      login: vi.fn(),
      logout: vi.fn(),
      getManagedUsage: vi.fn(),
    },
  };
}

async function makeDriver(initialSession: Session): Promise<ReplayDriver> {
  const driver = new KimiTUI(
    makeHarness(initialSession) as never,
    makeStartupInput(),
  ) as unknown as ReplayDriver;
  vi.spyOn(driver.state.ui, 'requestRender').mockImplementation(() => {});
  vi.spyOn(driver.state.terminal, 'setProgress').mockImplementation(() => {});
  await driver.init();
  return driver;
}

async function replayIntoDriver(
  replay: readonly AgentReplayRecord[],
  overrides: Partial<ResumedAgentState> = {},
): Promise<ReplayDriver> {
  const initial = makeSession([]);
  const resumed = makeSession(replay, overrides);
  const driver = await makeDriver(initial);
  await driver.switchToSession(resumed, 'Resumed session (ses-replay).');
  return driver;
}

function backgroundTask(
  taskId: string,
  description: string,
  status: BackgroundTaskInfo['status'] = 'running',
): BackgroundTaskInfo {
  if (taskId.startsWith('agent-')) {
    return {
      taskId,
      kind: 'agent',
      agentId: taskId,
      subagentType: 'coder',
      description,
      status,
      startedAt: 1,
      endedAt: status === 'running' ? null : 2,
    };
  }
  return {
    taskId,
    kind: 'process',
    command: `[agent] ${description}`,
    description,
    status,
    pid: 0,
    exitCode: status === 'completed' ? 0 : null,
    startedAt: 1,
    endedAt: status === 'running' ? null : 2,
  };
}

describe('KimiTUI resume message replay', () => {
  it('does not render legacy goal completion context reminders as transcript messages', async () => {
    const driver = await replayIntoDriver([
      message(
        'user',
        [
          {
            type: 'text',
            text: '<system-reminder>\n✓ Goal complete.\nWorked 1 turn over 7m15s, using 4.3M tokens.\n</system-reminder>',
          },
        ],
        { origin: { kind: 'system_trigger', name: 'goal_completion' } },
      ),
    ]);

    expect(driver.state.transcriptEntries).toEqual([]);
    const transcript = stripAnsi(driver.state.transcriptContainer.render(140).join('\n'));
    expect(transcript).not.toContain('Goal complete');
  });

  it('renders an uploaded image daemon ref as a bare placeholder on replay', async () => {
    const driver = await replayIntoDriver([
      message(
        'user',
        [
          { type: 'text', text: 'what is this? ' },
          {
            type: 'image_url',
            imageUrl: { url: 'kimi-file://f_1?path=%2FUsers%2Falice%2Fmedia%2Ff_1.png' },
          },
        ],
        { origin: { kind: 'user' } },
      ),
    ]);

    const transcript = stripAnsi(driver.state.transcriptContainer.render(140).join('\n'));
    expect(transcript).toContain('what is this?');
    expect(transcript).toContain('[image]');
    expect(transcript).not.toContain('/Users/alice');
    expect(transcript).not.toContain('kimi-file');
  });

  it('keeps the tag of a legacy upload pair as user text on replay', async () => {
    const driver = await replayIntoDriver([
      message(
        'user',
        [
          { type: 'text', text: 'what is this? ' },
          { type: 'text', text: '<image path="/Users/alice/media/f_1.png"></image>' },
          {
            type: 'image_url',
            imageUrl: { url: 'kimi-file://f_1?path=%2FUsers%2Falice%2Fmedia%2Ff_1.png' },
          },
        ],
        { origin: { kind: 'user' } },
      ),
    ]);

    const transcript = stripAnsi(driver.state.transcriptContainer.render(140).join('\n'));
    expect(transcript).toContain('what is this?');
    expect(transcript).toContain('[image]');
    expect(transcript).toContain('<image path="/Users/alice/media/f_1.png"></image>');
    expect(transcript).not.toContain('kimi-file');
  });

  it('unescapes bash tag delimiters when replaying shell output', async () => {
    const driver = await replayIntoDriver([
      message(
        'user',
        [
          {
            type: 'text',
            text: '<bash-stdout>pre&lt;/bash-stdout&gt;post</bash-stdout><bash-stderr></bash-stderr>',
          },
        ],
        { origin: { kind: 'shell_command', phase: 'output' } },
      ),
    ]);

    const transcript = stripAnsi(driver.state.transcriptContainer.render(140).join('\n'));
    expect(transcript).toContain('pre</bash-stdout>post');
  });

  it('collapses long replayed shell output to its first 10 rows', async () => {
    const stdout = Array.from({ length: 30 }, (_, i) => `row-${String(i + 1).padStart(2, '0')}`).join(
      '\n',
    );
    const driver = await replayIntoDriver([
      message(
        'user',
        [{ type: 'text', text: `<bash-stdout>${stdout}</bash-stdout><bash-stderr></bash-stderr>` }],
        { origin: { kind: 'shell_command', phase: 'output' } },
      ),
    ]);

    const transcript = stripAnsi(driver.state.transcriptContainer.render(140).join('\n'));
    expect(transcript).toContain('… (20 more lines, ctrl+o to expand)');
    expect(transcript).toContain('row-01');
    expect(transcript).not.toContain('row-11');
  });

  it('replayed shell output inherits an already-on ctrl+o expand state', async () => {
    const stdout = Array.from({ length: 30 }, (_, i) => `row-${String(i + 1).padStart(2, '0')}`).join(
      '\n',
    );
    const initial = makeSession([]);
    const resumed = makeSession([
      message(
        'user',
        [{ type: 'text', text: `<bash-stdout>${stdout}</bash-stdout><bash-stderr></bash-stderr>` }],
        { origin: { kind: 'shell_command', phase: 'output' } },
      ),
    ]);
    const driver = await makeDriver(initial);
    driver.state.transcriptContainer.toggleToolOutputExpansion();
    await driver.switchToSession(resumed, 'Resumed session (ses-replay).');

    const transcript = stripAnsi(driver.state.transcriptContainer.render(140).join('\n'));
    expect(transcript).toContain('row-01');
    expect(transcript).toContain('row-30');
    expect(transcript).not.toContain('more lines');
  });

  it('does not render neutral goal completion context reminders as transcript messages', async () => {
    const driver = await replayIntoDriver([
      message(
        'user',
        [
          {
            type: 'text',
            text:
              '<system-reminder>\n' +
              'The current goal was marked complete and cleared. ' +
              'Handle the next user request normally unless the user starts or resumes a goal.\n' +
              '</system-reminder>',
          },
        ],
        { origin: { kind: 'system_trigger', name: 'goal_completion' } },
      ),
    ]);

    expect(driver.state.transcriptEntries).toEqual([]);
    const transcript = stripAnsi(driver.state.transcriptContainer.render(140).join('\n'));
    expect(transcript).not.toContain('marked complete and cleared');
  });

  it('does not render fork-cleared goal context reminders as transcript messages', async () => {
    const driver = await replayIntoDriver([
      message(
        'user',
        [
          {
            type: 'text',
            text:
              '<system-reminder>\n' +
              'This fork does not have a current goal. ' +
              'Ignore earlier active-goal reminders from the source session. ' +
              'Handle requests normally unless the user starts a new goal.\n' +
              '</system-reminder>',
          },
        ],
        { origin: { kind: 'system_trigger', name: 'goal_fork_cleared' } },
      ),
    ]);

    expect(driver.state.transcriptEntries).toEqual([]);
    const transcript = stripAnsi(driver.state.transcriptContainer.render(140).join('\n'));
    expect(transcript).not.toContain('This fork does not have a current goal');
  });

  it('renders persisted goal replay records as goal transcript UI', async () => {
    const driver = await replayIntoDriver([
      goalReplay(goalSnapshot(), { kind: 'created' }),
      goalReplay(
        goalSnapshot({ status: 'paused', terminalReason: 'taking a break' }),
        { kind: 'lifecycle', status: 'paused', reason: 'taking a break' },
      ),
      goalReplay(goalSnapshot({ status: 'active' }), { kind: 'lifecycle', status: 'active' }),
      goalReplay(
        goalSnapshot({ status: 'blocked', terminalReason: 'needs credentials' }),
        { kind: 'lifecycle', status: 'blocked', reason: 'needs credentials' },
      ),
      goalReplay(
        goalSnapshot({
          status: 'complete',
          terminalReason: 'done',
          turnsUsed: 1,
          tokensUsed: 4300,
          wallClockMs: 435000,
        }),
        {
          kind: 'completion',
          status: 'complete',
          reason: 'done',
          stats: { turnsUsed: 1, tokensUsed: 4300, wallClockMs: 435000 },
        },
      ),
    ]);

    expect(
      driver.state.transcriptEntries
        .filter((entry) => entry.kind === 'goal')
        .map((entry) => entry.content),
    ).toEqual(['Goal set', 'Goal paused', 'Goal resumed', 'Goal blocked']);
    const transcript = stripAnsi(driver.state.transcriptContainer.render(140).join('\n'));
    expect(transcript).toContain('Goal set');
    expect(transcript).toContain('Goal paused');
    expect(transcript).toContain('Goal resumed');
    expect(transcript).toContain('Goal blocked');
    expect(transcript).toContain('Goal complete — done');
    expect(transcript).toContain('Worked 1 turn over 7m15s, using 4.2k tokens.');
  });

  it('filters resume-normalization goal pause markers in TUI replay', async () => {
    const driver = await replayIntoDriver([
      goalReplay(goalSnapshot(), { kind: 'created' }),
      goalReplay(
        goalSnapshot({ status: 'paused', terminalReason: 'Paused after agent resume' }),
        { kind: 'lifecycle', status: 'paused', reason: 'Paused after agent resume' },
      ),
    ]);

    expect(
      driver.state.transcriptEntries
        .filter((entry) => entry.kind === 'goal')
        .map((entry) => entry.content),
    ).toEqual(['Goal set']);
    const transcript = stripAnsi(driver.state.transcriptContainer.render(140).join('\n'));
    expect(transcript).toContain('Goal set');
    expect(transcript).not.toContain('Goal paused');
    expect(transcript).not.toContain('Paused after agent resume');
  });

  it('renders replayed goal completion records as assistant completion messages', async () => {
    const driver = await replayIntoDriver([
      goalReplay(
        goalSnapshot({
          status: 'complete',
          turnsUsed: 1,
          tokensUsed: 4_300_000,
          wallClockMs: 435_000,
        }),
        {
          kind: 'completion',
          status: 'complete',
          stats: { turnsUsed: 1, tokensUsed: 4_300_000, wallClockMs: 435_000 },
        },
      ),
    ]);

    const entry = driver.state.transcriptEntries.find((item) =>
      item.content.includes('Goal complete'),
    );
    expect(entry).toMatchObject({
      kind: 'assistant',
      renderMode: 'markdown',
      content: '✓ Goal complete.\nWorked 1 turn over 7m15s, using 4.1M tokens.',
    });
  });

  it('draws a replayed goal completion as a completion card in Chinese', async () => {
    setLocale('zh');
    const driver = await replayIntoDriver([
      goalReplay(goalSnapshot({ status: 'complete' }), { kind: 'completion', status: 'complete' }),
    ]);

    expect(
      driver.state.transcriptContainer.children.filter(
        (child) => child instanceof GoalCompletionMessageComponent,
      ),
    ).toHaveLength(1);
  });

  it('does not replay model-facing goal completion prompts as transcript messages', async () => {
    const driver = await replayIntoDriver([
      message(
        'user',
        [
          {
            type: 'text',
            text: '<system-reminder>\nGoal completed successfully.\nWorked 1 turn over 7m15s, using 4.3M tokens.\n\nWrite a concise final message for the user.\n</system-reminder>',
          },
        ],
        { origin: { kind: 'system_trigger', name: 'goal_completion' } },
      ),
    ]);

    const content = driver.state.transcriptEntries.map((item) => item.content).join('\n');
    expect(content).not.toContain('Goal completed successfully');
    expect(content).not.toContain('Write a concise final message for the user');
  });

  it('does not replay model-facing goal blocked prompts as transcript messages', async () => {
    const driver = await replayIntoDriver([
      message(
        'user',
        [
          {
            type: 'text',
            text: '<system-reminder>\nGoal blocked.\nWorked 1 turn over 7m15s, using 4.3M tokens.\n\nWrite a concise final message for the user.\n</system-reminder>',
          },
        ],
        { origin: { kind: 'system_trigger', name: 'goal_blocked' } },
      ),
    ]);

    const content = driver.state.transcriptEntries.map((item) => item.content).join('\n');
    expect(content).not.toContain('Goal blocked.');
    expect(content).not.toContain('Write a concise final message for the user');
  });

  it('does not replay system-trigger prompts such as goal continuation as user messages', async () => {
    const driver = await replayIntoDriver([
      message(
        'user',
        [
          {
            type: 'text',
            text: 'Continue working toward the active goal. Keep the self-audit brief.',
          },
        ],
        { origin: { kind: 'system_trigger', name: 'goal_continuation' } },
      ),
      message(
        'user',
        [
          {
            type: 'text',
            text: '<system-reminder>\nThe goal was cancelled.\n</system-reminder>',
          },
        ],
        { origin: { kind: 'system_trigger', name: 'goal_cancelled' } },
      ),
      message('assistant', [{ type: 'text', text: 'Working on it.' }]),
    ]);

    expect(driver.state.transcriptEntries.filter((entry) => entry.kind === 'user')).toEqual([]);
    const transcript = stripAnsi(driver.state.transcriptContainer.render(140).join('\n'));
    expect(transcript).not.toContain('Continue working toward the active goal');
    expect(transcript).not.toContain('The goal was cancelled');
    expect(transcript).toContain('Working on it.');
  });

  it('does not replay an empty engine wake-up as a user message', async () => {
    const driver = await replayIntoDriver([
      message('user', [{ type: 'text', text: 'Write the release notes' }]),
      message('user', [], { origin: { kind: 'user' } }),
      message('assistant', [{ type: 'text', text: 'The notes are done.' }]),
    ]);

    expect(driver.state.transcriptEntries.filter((entry) => entry.kind === 'user')).toHaveLength(1);
    const transcript = stripAnsi(driver.state.transcriptContainer.render(140).join('\n'));
    expect(transcript).toContain('Write the release notes');
    expect(transcript).toContain('The notes are done.');
  });

  it('does not replay the model-blocked lifecycle marker when the follow-up is replayed', async () => {
    const driver = await replayIntoDriver([
      goalReplay(
        goalSnapshot({ status: 'blocked' }),
        { kind: 'lifecycle', status: 'blocked', actor: 'model' },
      ),
      message(
        'user',
        [
          {
            type: 'text',
            text: '<system-reminder>\nGoal blocked.\nWorked 1 turn over 7m15s, using 4.3M tokens.\n\nWrite a concise final message for the user.\n</system-reminder>',
          },
        ],
        { origin: { kind: 'system_trigger', name: 'goal_blocked' } },
      ),
      message(
        'assistant',
        [{ type: 'text', text: 'I am blocked because I need credentials.' }],
      ),
    ]);

    expect(driver.state.transcriptEntries.filter((entry) => entry.kind === 'goal')).toEqual([]);
    const content = driver.state.transcriptEntries.map((item) => item.content).join('\n');
    expect(content).not.toContain('Goal blocked');
    expect(content).toContain('I am blocked because I need credentials.');
  });

  it('does not replay model-blocked lifecycle markers without a follow-up', async () => {
    const driver = await replayIntoDriver([
      goalReplay(
        goalSnapshot({ status: 'blocked' }),
        { kind: 'lifecycle', status: 'blocked', actor: 'model' },
      ),
    ]);

    expect(
      driver.state.transcriptEntries
        .filter((entry) => entry.kind === 'goal')
        .map((entry) => entry.content),
    ).toEqual([]);
  });

  it('keeps replayed blocked lifecycle markers when actor is unavailable', async () => {
    const driver = await replayIntoDriver([
      goalReplay(
        goalSnapshot({ status: 'blocked' }),
        { kind: 'lifecycle', status: 'blocked' },
      ),
    ]);

    expect(
      driver.state.transcriptEntries
        .filter((entry) => entry.kind === 'goal')
        .map((entry) => entry.content),
    ).toEqual(['Goal blocked']);
  });

  it('keeps replayed runtime-blocked lifecycle markers', async () => {
    const driver = await replayIntoDriver([
      goalReplay(
        goalSnapshot({ status: 'blocked' }),
        { kind: 'lifecycle', status: 'blocked', actor: 'runtime' },
      ),
    ]);

    expect(
      driver.state.transcriptEntries
        .filter((entry) => entry.kind === 'goal')
        .map((entry) => entry.content),
    ).toEqual(['Goal blocked']);
  });

  it('groups replayed Agent calls from one assistant message using live grouping', async () => {
    const replay: AgentReplayRecord[] = [
      message('user', [{ type: 'text', text: 'run two agents' }]),
      message('assistant', [], {
        toolCalls: [
          toolCall('call_agent_1', 'Agent', {
            description: 'Review API',
            subagent_type: 'reviewer',
          }),
          toolCall('call_agent_2', 'Agent', {
            description: 'Review tests',
            subagent_type: 'reviewer',
          }),
        ],
      }),
      message('tool', [{ type: 'text', text: 'agent one done' }], {
        toolCallId: 'call_agent_1',
      }),
      message('tool', [{ type: 'text', text: 'agent two done' }], {
        toolCallId: 'call_agent_2',
      }),
    ];

    const driver = await replayIntoDriver(replay);
    const group = driver.state.transcriptContainer.children.find(
      (child) => child instanceof AgentGroupComponent,
    );

    expect(group).toBeInstanceOf(AgentGroupComponent);
    expect((group as AgentGroupComponent).size()).toBe(2);
    const output = stripAnsi((group as AgentGroupComponent).render(120).join('\n'));
    expect(output).toContain('2 agents finished');
    expect(output).not.toContain('Still working…');
    expect(output).not.toContain('Waiting to start…');
    expect(driver.streamingUI.hasPendingAgentGroup()).toBe(false);
    expect(driver.streamingUI.getToolComponent('call_agent_1')).toBeUndefined();
    expect(driver.streamingUI.getToolComponent('call_agent_2')).toBeUndefined();
  });

  it('groups replayed Read calls from one assistant message using live grouping', async () => {
    const replay: AgentReplayRecord[] = [
      message('user', [{ type: 'text', text: 'read files' }]),
      message('assistant', [], {
        toolCalls: [
          toolCall('call_read_1', 'Read', { file_path: '/tmp/proj-a/src/a.ts' }),
          toolCall('call_read_2', 'Read', { file_path: '/tmp/proj-a/src/b.ts' }),
        ],
      }),
      message('tool', [{ type: 'text', text: 'line a\nline b\n' }], {
        toolCallId: 'call_read_1',
      }),
      message('tool', [{ type: 'text', text: 'line c\n' }], {
        toolCallId: 'call_read_2',
      }),
    ];

    const driver = await replayIntoDriver(replay);
    const group = driver.state.transcriptContainer.children.find(
      (child) => child instanceof ReadGroupComponent,
    );

    expect(group).toBeInstanceOf(ReadGroupComponent);
    expect((group as ReadGroupComponent).size()).toBe(2);
    expect(driver.streamingUI.hasPendingReadGroup()).toBe(false);
    expect(driver.streamingUI.getToolComponent('call_read_1')).toBeUndefined();
    expect(driver.streamingUI.getToolComponent('call_read_2')).toBeUndefined();
    expect(phaseAt(driver.streamingUI.timeline.call(callId('call_read_1')), monotonicNow())).toEqual({ kind: 'history' });
    expect(driver.streamingUI.timeline.turn()).toBeUndefined();
  });

  it('renders replayed AgentSwarm calls as compact result summaries', async () => {
    const replay: AgentReplayRecord[] = [
      message('user', [{ type: 'text', text: 'review files with a swarm' }]),
      message('assistant', [], {
        toolCalls: [
          toolCall('call_swarm', 'AgentSwarm', {
            description: 'Review changed files',
            items: ['src/a.ts', 'src/b.ts'],
          }),
        ],
      }),
      message(
        'tool',
        [{
          type: 'text',
          text: [
            '<agent_swarm_result>',
            '<summary>completed: 1, failed: 1</summary>',
            '<subagent index="1" outcome="completed">Reviewed src/a.ts.</subagent>',
            '<subagent index="2" outcome="failed">Agent timed out.</subagent>',
            '</agent_swarm_result>',
          ].join('\n'),
        }],
        { toolCallId: 'call_swarm' },
      ),
    ];

    const driver = await replayIntoDriver(replay);
    const transcript = stripAnsi(driver.state.transcriptContainer.render(140).join('\n'));

    expect(transcript).toContain('Agent swarm: ✓ 1 completed · ✗ 1 failed');
    expect(transcript).not.toContain('<agent_swarm_result>');
    expect(transcript).not.toContain('Reviewed src/a.ts.');
    expect(transcript).not.toContain('Agent timed out.');
  });

  it('does not show no-index replayed AgentSwarm failures as completed', async () => {
    const replay: AgentReplayRecord[] = [
      message('user', [{ type: 'text', text: 'review files with a swarm' }]),
      message('assistant', [], {
        toolCalls: [
          toolCall('call_swarm', 'AgentSwarm', {
            description: 'Review changed files',
            items: ['src/a.ts', 'src/b.ts'],
          }),
        ],
      }),
      message(
        'tool',
        [{
          type: 'text',
          text: [
            '<agent_swarm_result>',
            '<summary>failed: 1, aborted: 1</summary>',
            '<resume_hint>Call AgentSwarm with resume_agent_ids using the agent_id values ' +
              'in this result to continue unfinished work.</resume_hint>',
            '<subagent agent_id="agent-1" item="src/a.ts" outcome="failed">' +
              'Agent timed out.</subagent>',
            '<subagent agent_id="agent-2" item="src/b.ts" outcome="aborted">' +
              'User interrupted.</subagent>',
            '</agent_swarm_result>',
          ].join('\n'),
        }],
        { toolCallId: 'call_swarm' },
      ),
    ];

    const driver = await replayIntoDriver(replay);
    const transcript = stripAnsi(driver.state.transcriptContainer.render(140).join('\n'));

    expect(transcript).toContain('Agent swarm: ✗ 1 failed · ⊘ 1 aborted');
    expect(transcript).not.toContain('Agent swarm: ✓ Completed.');
    expect(transcript).not.toContain('<agent_swarm_result>');
  });

  it('does not render replayed AgentSwarm calls rejected before any subagent started', async () => {
    const replay: AgentReplayRecord[] = [
      message('user', [{ type: 'text', text: 'use agentswarm to review the files' }]),
      message('assistant', [], {
        toolCalls: [
          toolCall('call_swarm', 'AgentSwarm', {
            description: 'Review changed files',
            prompt_template: 'Review {{item}}',
            items: ['src/a.ts', 'src/b.ts'],
          }),
        ],
      }),
      message(
        'tool',
        [{
          type: 'text',
          text: 'Swarm mode is off, so AgentSwarm did not run and no subagents were started.',
        }],
        { toolCallId: 'call_swarm', isError: true },
      ),
      message('assistant', [{ type: 'text', text: 'Swarm mode is off. Run /swarm <task> to start it.' }]),
    ];

    const driver = await replayIntoDriver(replay);
    const transcript = stripAnsi(driver.state.transcriptContainer.render(140).join('\n'));

    expect(transcript).toContain('use agentswarm to review the files');
    expect(transcript).toContain('Run /swarm <task> to start it.');
    expect(transcript).not.toContain('Agent swarm');
    expect(transcript).not.toContain('Review changed files');
    expect(transcript).not.toContain('AgentSwarm did not run');
    expect(driver.streamingUI.getToolComponent('call_swarm')).toBeUndefined();
  });

  it('keeps replayed AgentSwarm calls cancelled before any subagent started', async () => {
    const replay: AgentReplayRecord[] = [
      message('user', [{ type: 'text', text: 'review files with a swarm' }]),
      message('assistant', [], {
        toolCalls: [
          toolCall('call_swarm', 'AgentSwarm', {
            description: 'Review changed files',
            items: ['src/a.ts', 'src/b.ts'],
          }),
        ],
      }),
      message('tool', [{ type: 'text', text: 'Aborted by the user' }], {
        toolCallId: 'call_swarm',
        isError: true,
      }),
    ];

    const driver = await replayIntoDriver(replay);
    const transcript = stripAnsi(driver.state.transcriptContainer.render(140).join('\n'));

    expect(transcript).toContain('Agent swarm: ⊘ Aborted.');
  });

  it('hydrates background snapshot state from resumed main agent', async () => {
    const driver = await replayIntoDriver([], {
      background: [
        backgroundTask('agent-bg1', 'Review long-running work', 'running'),
        backgroundTask('bash-bg1', 'Build package', 'completed'),
      ],
    });

    expect(driver.sessionEventHandler.backgroundTasks.has('agent-bg1')).toBe(true);
    expect(driver.sessionEventHandler.backgroundTasks.has('bash-bg1')).toBe(true);
    expect(driver.sessionEventHandler.backgroundTaskTranscriptedTerminal.has('bash-bg1')).toBe(true);
  });

  it('shows the modes, running tasks and added folders of a resumed conversation', async () => {
    const driver = await makeDriver(makeSession([]));
    const resumed = makeSession([], {
      permission: { mode: 'auto', rules: [] },
      plan: { id: 'plan-1', path: '/plans/plan-1.md', content: '' },
      swarmMode: true,
      background: [
        backgroundTask('agent-bg1', 'Review long-running work'),
        backgroundTask('bash-bg1', 'Build package'),
        backgroundTask('bash-bg2', 'Install packages', 'completed'),
      ],
    });
    Object.assign(resumed, { summary: { title: null, additionalDirs: ['/tmp/shared'] } });

    await driver.switchToSession(resumed, 'Resumed session (ses-replay).');

    const footer = stripAnsi(driver.state.footer.render(120).join('\n'));
    expect(footer).toContain('Never Ask plan swarm');
    expect(footer).toContain('[1 task running]');
    expect(footer).toContain('[1 agent running]');
    expect(driver.state.appState.additionalDirs).toEqual(['/tmp/shared']);
  });

  it('matches completed resumed background agents by agent id when task id differs', async () => {
    const driver = await replayIntoDriver([], {
      background: [
        {
          taskId: 'task-bg1',
          kind: 'agent',
          agentId: 'agent-bg1',
          subagentType: 'coder',
          description: 'Review long-running work',
          status: 'running',
          startedAt: 1,
          endedAt: null,
        },
      ],
    });

    expect(
      driver.sessionEventHandler.subAgentEventHandler.backgroundAgentMetadata.has('agent-bg1'),
    ).toBe(true);
    expect(
      driver.sessionEventHandler.subAgentEventHandler.backgroundAgentMetadata.has('task-bg1'),
    ).toBe(false);

    driver.sessionEventHandler.handleEvent(
      {
        type: 'subagent.completed',
        agentId: 'main',
        sessionId: 'ses-replay',
        subagentId: 'agent-bg1',
        resultSummary: 'Reviewed the long-running work.',
      },
      () => {},
    );

    const status = driver.state.transcriptEntries.find(
      (entry) => entry.backgroundAgentStatus?.phase === 'completed',
    );

    expect(
      driver.sessionEventHandler.subAgentEventHandler.backgroundAgentMetadata.has('agent-bg1'),
    ).toBe(false);
    expect(status?.backgroundAgentStatus?.headline).toBe('agent completed in background');
    expect(status?.backgroundAgentStatus?.detail).toContain('Review long-running work');
  });

  it('keeps timed-out status when an aborted resumed background agent later fails', async () => {
    const info: BackgroundTaskInfo = {
      taskId: 'task-bg-timeout',
      kind: 'agent',
      agentId: 'agent-bg-timeout',
      subagentType: 'coder',
      description: 'Review timeout handling',
      status: 'running',
      startedAt: 1,
      endedAt: null,
      timeoutMs: 1000,
    };
    const driver = await replayIntoDriver([], { background: [info] });
    const applyTerminalStatus = vi
      .spyOn(driver.streamingUI, 'applyBackgroundTaskTerminalStatus')
      .mockReturnValue(true);

    driver.sessionEventHandler.handleEvent(
      {
        type: 'background.task.terminated',
        agentId: 'main',
        sessionId: 'ses-replay',
        info: { ...info, status: 'timed_out', endedAt: 2 },
      },
      () => {},
    );
    driver.sessionEventHandler.handleEvent(
      {
        type: 'subagent.failed',
        agentId: 'main',
        sessionId: 'ses-replay',
        subagentId: 'agent-bg-timeout',
        error: 'The subagent was aborted.',
      },
      () => {},
    );

    expect(applyTerminalStatus.mock.calls.map(([args]) => args.status)).toEqual(['timed_out']);
    expect(
      driver.sessionEventHandler.subAgentEventHandler.backgroundAgentMetadata.has(
        'agent-bg-timeout',
      ),
    ).toBe(false);
    expect(driver.sessionEventHandler.backgroundTaskTranscriptedTerminal.has('task-bg-timeout'))
      .toBe(true);
    expect(
      driver.state.transcriptEntries.some(
        (entry) => entry.backgroundAgentStatus?.phase === 'failed',
      ),
    ).toBe(false);
  });

  it('renders replayed bash background notifications as bash tasks', async () => {
    const driver = await replayIntoDriver(
      [
        message('user', [{ type: 'text', text: 'Background task lost.' }], {
          origin: {
            kind: 'background_task',
            taskId: 'bash-lost0000',
            status: 'lost',
            notificationId: 'task:bash-lost0000:lost',
          },
        }),
      ],
      {
        background: [backgroundTask('bash-lost0000', 'Background timestamp logger', 'lost')],
      },
    );

    const status = driver.state.transcriptEntries.find(
      (entry) => entry.backgroundAgentStatus !== undefined,
    );

    expect(status?.backgroundAgentStatus?.headline).toBe('bash task lost');
    expect(status?.backgroundAgentStatus?.detail).toContain('Background timestamp logger');
    expect(status?.backgroundAgentStatus?.headline).not.toContain('agent');
  });

  it.each([
    ['lost', '后台智能体已丢失'],
    ['killed', '智能体已停止'],
    ['timed_out', '智能体已超时'],
  ] as const)('says in Chinese how a replayed agent ended: %s', async (status, headline) => {
    setLocale('zh');
    const driver = await replayIntoDriver(
      [
        message('user', [{ type: 'text', text: 'Background agent ended.' }], {
          origin: {
            kind: 'background_task',
            taskId: 'agent-bg1',
            status,
            notificationId: `task:agent-bg1:${status}`,
          },
        }),
      ],
      { background: [backgroundTask('agent-bg1', 'Review long-running work', status)] },
    );

    const transcript = stripAnsi(driver.state.transcriptContainer.render(120).join('\n'));
    expect(transcript).toContain(headline);
  });

  it.each([
    ['failed', 'Background agent failed'],
    ['killed', 'Background agent killed'],
    ['timed_out', 'Background agent timed out'],
    ['lost', 'Background agent lost'],
  ] as const)('shows on the card of a background agent that it ended without finishing when the session opens again: %s', async (status, outcome) => {
    const driver = await replayIntoDriver(
      [
        message('assistant', [], {
          toolCalls: [toolCall('call_bg', 'Agent', { description: 'Review long-running work', prompt: 'Review it', run_in_background: true })],
        }),
        message('tool', [{ type: 'text', text: 'task_id: agent-bg1\nagent_id: agent-bg1\nstatus: running' }], { toolCallId: 'call_bg' }),
      ],
      { background: [backgroundTask('agent-bg1', 'Review long-running work', status)] },
    );

    const transcript = stripAnsi(driver.state.transcriptContainer.render(120).join('\n'));
    expect(transcript).toContain('SubAgent Failed (Review long-running work)');
    expect(transcript).toContain(outcome);
    expect(transcript).not.toContain('status: running');
  });

  it('says why a background agent failed when the session opens again', async () => {
    const driver = await replayIntoDriver(
      [
        message('user', [{ type: 'text', text: 'Background agent failed.' }], {
          origin: { kind: 'background_task', taskId: 'agent-bg1', status: 'failed', notificationId: 'task:agent-bg1:failed' },
        }),
      ],
      {
        background: [
          { ...backgroundTask('agent-bg1', 'Review long-running work', 'failed'), stopReason: 'The example service refused this helper.' },
        ],
      },
    );

    const transcript = stripAnsi(driver.state.transcriptContainer.render(120).join('\n'));
    expect(transcript).toContain('agent failed in background');
    expect(transcript).toContain('The example service refused this helper.');
  });

  it('shows the history after a permission record without a mode', async () => {
    const driver = await replayIntoDriver([
      { time: REPLAY_TIME, type: 'permission_updated' } as AgentReplayRecord,
      message('user', [{ type: 'text', text: 'What comes next?' }]),
    ]);

    const transcript = stripAnsi(driver.state.transcriptContainer.render(120).join('\n'));
    expect(transcript).toContain('What comes next?');
    expect(transcript).not.toContain('undefined');
  });

  it.each([undefined, 'paused'])(
    'takes the state of the task when its notification has no known one: %s',
    async (status) => {
      const driver = await replayIntoDriver(
        [
          message('user', [{ type: 'text', text: 'Background process ended.' }], {
            origin: {
              kind: 'task',
              taskId: 'bash-done0000',
              status,
              notificationId: 'task:bash-done0000',
            } as unknown as TaskNotificationOrigin,
          }),
          message('user', [{ type: 'text', text: 'What comes next?' }]),
        ],
        { background: [backgroundTask('bash-done0000', 'Build the app', 'completed')] },
      );

      const transcript = stripAnsi(driver.state.transcriptContainer.render(120).join('\n'));
      expect(transcript).toContain('bash task completed in background');
      expect(transcript).toContain('What comes next?');
    },
  );

  it('renders replayed v2 task notifications (task origin) as bash tasks', async () => {
    const driver = await replayIntoDriver(
      [
        message(
          'user',
          [
            {
              type: 'text',
              text: '<notification id="task:bash-done0000:completed" category="task" type="task.completed" source_kind="background_task" source_id="bash-done0000">\nTitle: Background process completed\n</notification>',
            },
          ],
          {
            origin: {
              kind: 'task',
              taskId: 'bash-done0000',
              status: 'completed',
              notificationId: 'task:bash-done0000:completed',
            },
          },
        ),
      ],
      {
        background: [backgroundTask('bash-done0000', 'Codex comment poller', 'completed')],
      },
    );

    const status = driver.state.transcriptEntries.find(
      (entry) => entry.backgroundAgentStatus !== undefined,
    );

    expect(status?.backgroundAgentStatus?.headline).toBe('bash task completed in background');
    expect(status?.backgroundAgentStatus?.detail).toContain('Codex comment poller');
    expect(
      driver.state.transcriptEntries.some(
        (entry) => entry.kind === 'user' && entry.content.includes('<notification'),
      ),
    ).toBe(false);
  });

  it('renders only the most recent ten visible user turns', async () => {
    const replay = Array.from({ length: 12 }, (_, index) => [
      message('user', [{ type: 'text', text: `prompt ${index}` }]),
      message('assistant', [{ type: 'text', text: `answer ${index}` }]),
    ]).flat();

    const driver = await replayIntoDriver(replay);

    expect(
      driver.state.transcriptEntries
        .filter((entry) => entry.kind === 'user')
        .map((entry) => entry.content),
    ).toEqual([
      'prompt 2',
      'prompt 3',
      'prompt 4',
      'prompt 5',
      'prompt 6',
      'prompt 7',
      'prompt 8',
      'prompt 9',
      'prompt 10',
      'prompt 11',
    ]);
    expect(
      driver.state.transcriptEntries
        .filter((entry) => entry.kind === 'assistant')
        .map((entry) => entry.content),
    ).toEqual([
      'answer 2',
      'answer 3',
      'answer 4',
      'answer 5',
      'answer 6',
      'answer 7',
      'answer 8',
      'answer 9',
      'answer 10',
      'answer 11',
    ]);
  });

  it('renders cron_job origin records during replay without exposing raw XML', async () => {
    const cronFire =
      '<cron-fire jobId="job-1" cron="*/5 * * * *" recurring="true" coalescedCount="1" stale="false">\n<prompt>\nrun nightly\n</prompt>\n</cron-fire>';
    const driver = await replayIntoDriver([
      message('user', [{ type: 'text', text: 'real prompt' }]),
      message('assistant', [{ type: 'text', text: 'real answer' }]),
      message('user', [{ type: 'text', text: cronFire }], {
        origin: {
          kind: 'cron_job',
          jobId: 'job-1',
          cron: '*/5 * * * *',
          recurring: true,
          coalescedCount: 1,
          stale: false,
        },
      }),
    ]);

    const transcript = driver.state.transcriptContainer.render(120).join('\n');
    expect(transcript).not.toContain('<cron-fire');
    expect(transcript).toContain('Scheduled reminder fired');
    expect(transcript).toContain('run nightly');
    expect(
      driver.state.transcriptEntries
        .filter((entry) => entry.kind === 'user')
        .map((entry) => entry.content),
    ).toEqual(['real prompt']);
    expect(
      driver.state.transcriptEntries
        .filter((entry) => entry.kind === 'cron')
        .map((entry) => entry.content),
    ).toEqual(['run nightly']);
  });

  it('keeps the previous turn’s final answer visible when a cron turn follows in replay', async () => {
    const cronFire =
      '<cron-fire jobId="job-1" cron="*/5 * * * *" recurring="true" coalescedCount="1" stale="false">\n<prompt>\nrun nightly\n</prompt>\n</cron-fire>';
    const driver = await replayIntoDriver([
      message('user', [{ type: 'text', text: 'real prompt' }]),
      message('assistant', [{ type: 'text', text: 'real answer' }]),
      message('user', [{ type: 'text', text: cronFire }], {
        origin: {
          kind: 'cron_job',
          jobId: 'job-1',
          cron: '*/5 * * * *',
          recurring: true,
          coalescedCount: 1,
          stale: false,
        },
      }),
      message('assistant', [{ type: 'text', text: 'cron report part one' }]),
      message('assistant', [{ type: 'text', text: 'cron report final' }]),
    ]);

    const transcript = stripAnsi(driver.state.transcriptContainer.render(120).join('\n'));
    expect(transcript).toContain('cron report final');
    expect(transcript).toContain('real answer');
  });

  it('keeps the previous turn’s final answer visible when a task-notification turn follows in replay', async () => {
    const driver = await replayIntoDriver([
      message('user', [{ type: 'text', text: 'real prompt' }]),
      message('assistant', [{ type: 'text', text: 'real answer' }]),
      message('user', [{ type: 'text', text: 'task finished' }], {
        origin: {
          kind: 'task',
          taskId: 'task-1',
          status: 'completed',
          notificationId: 'ntf-1',
        },
      }),
      message('assistant', [{ type: 'text', text: 'task report part one' }]),
      message('assistant', [{ type: 'text', text: 'task report final' }]),
    ]);

    const transcript = stripAnsi(driver.state.transcriptContainer.render(120).join('\n'));
    expect(transcript).toContain('task report final');
    expect(transcript).toContain('real answer');
  });

  it('renders cron_missed origin records during replay without exposing raw XML', async () => {
    const cronMissed =
      '<cron-fire jobId="job-2" missed="true" count="3">\n3 one-shot tasks missed while offline\n</cron-fire>';
    const driver = await replayIntoDriver([
      message('user', [{ type: 'text', text: 'real prompt' }]),
      message('assistant', [{ type: 'text', text: 'real answer' }]),
      message('user', [{ type: 'text', text: cronMissed }], {
        origin: { kind: 'cron_missed', count: 3 },
      }),
    ]);

    const transcript = driver.state.transcriptContainer.render(120).join('\n');
    expect(transcript).not.toContain('<cron-fire');
    expect(transcript).toContain('Missed scheduled reminders');
    expect(transcript).toContain('3 one-shot tasks missed while offline');
    expect(
      driver.state.transcriptEntries
        .filter((entry) => entry.kind === 'user')
        .map((entry) => entry.content),
    ).toEqual(['real prompt']);
    expect(
      driver.state.transcriptEntries
        .filter((entry) => entry.kind === 'cron')
        .map((entry) => entry.content),
    ).toEqual(['3 one-shot tasks missed while offline']);
  });

  it('renders a bundled skill prompt as one user entry without skill cards', async () => {
    const driver = await replayIntoDriver([
      message(
        'user',
        [
          {
            type: 'text',
            text: 'expanded review instructions',
            meta: { source: 'skill activation', activationId: 'act-1' },
          } as ContentPart,
          {
            type: 'text',
            text: 'expanded security instructions',
            meta: { source: 'skill activation', activationId: 'act-2' },
          } as ContentPart,
          { type: 'text', text: 'please /skill:review and /skill:security' },
        ],
        {
          origin: {
            kind: 'user',
            skillActivations: [
              { activationId: 'act-1', skillName: 'review', skillPath: '/work/A/review/SKILL.md' },
              { activationId: 'act-2', skillName: 'security', skillPath: '/work/B/security/SKILL.md' },
            ],
          } as PromptOrigin,
        },
      ),
    ]);

    const entries = driver.state.transcriptEntries;
    expect(entries.map((entry) => entry.kind)).toEqual(['user']);
    expect(entries[0]!.content).toBe('please /skill:review and /skill:security');
    expect(entries[0]!.skillNames).toEqual(['review', 'security']);
    expect(entries[0]!.inlineSkillActivations).toEqual([
      { skillName: 'review', path: '/work/A/review/SKILL.md' },
      { skillName: 'security', path: '/work/B/security/SKILL.md' },
    ]);
    expect(driver.sessionEventHandler.seenSkillActivationIds.has('act-1')).toBe(true);
    expect(driver.sessionEventHandler.seenSkillActivationIds.has('act-2')).toBe(true);
    const transcript = stripAnsi(driver.state.transcriptContainer.render(120).join('\n'));
    expect(transcript).toContain('please /skill:review and /skill:security');
    expect(transcript).not.toContain('expanded review instructions');
    expect(transcript).not.toContain('Activated skill');
  });

  it('strips unmarked leading skill parts of legacy bundled prompts', async () => {
    const driver = await replayIntoDriver([
      message(
        'user',
        [
          { type: 'text', text: 'expanded legacy instructions' },
          { type: 'text', text: 'please /commit' },
        ],
        {
          origin: {
            kind: 'user',
            skillActivations: [{ activationId: 'act-3', skillName: 'commit' }],
          } as PromptOrigin,
        },
      ),
    ]);

    const entries = driver.state.transcriptEntries;
    expect(entries.map((entry) => entry.kind)).toEqual(['user']);
    expect(entries[0]!.content).toBe('please /commit');
    expect(entries[0]!.skillNames).toEqual(['commit']);
    const transcript = stripAnsi(driver.state.transcriptContainer.render(120).join('\n'));
    expect(transcript).not.toContain('expanded legacy instructions');
  });

  it('replays a steered bundled prompt using the existing turn rule', async () => {
    const driver = await replayIntoDriver([
      message('user', [{ type: 'text', text: 'first prompt' }], { origin: { kind: 'user' } }),
      message('assistant', [{ type: 'text', text: 'first answer' }]),
      message(
        'user',
        [
          {
            type: 'text',
            text: 'expanded review instructions',
            meta: { source: 'skill activation', activationId: 'act-steer' },
          } as ContentPart,
          { type: 'text', text: 'steered /skill:review note' },
        ],
        {
          origin: {
            kind: 'user',
            inTurn: true,
            skillActivations: [{ activationId: 'act-steer', skillName: 'review' }],
          } as PromptOrigin,
        },
      ),
    ]);

    const users = driver.state.transcriptEntries.filter((entry) => entry.kind === 'user');
    expect(users.map((entry) => entry.content)).toEqual([
      'first prompt',
      'steered /skill:review note',
    ]);
    expect(users[1]!.turnId).not.toBe(users[0]!.turnId);
    expect(users[1]!.skillNames).toEqual(['review']);
  });

  it('replays /init as its own user turn showing the full generation prompt', async () => {
    const driver = await replayIntoDriver([
      message('user', [{ type: 'text', text: 'first prompt' }], { origin: { kind: 'user' } }),
      message('assistant', [{ type: 'text', text: 'first answer' }]),
      message('user', [{ type: 'text', text: 'raw /init generation prompt' }], {
        origin: { kind: 'user' },
      }),
      message('assistant', [{ type: 'text', text: 'AGENTS.md is written.' }]),
    ]);

    const entries = driver.state.transcriptEntries;
    expect(entries.map((entry) => entry.content)).toEqual([
      'first prompt',
      'first answer',
      'raw /init generation prompt',
      'AGENTS.md is written.',
    ]);
    expect(entries[2]!.kind).toBe('user');
    const assistants = entries.filter((entry) => entry.kind === 'assistant');
    expect(assistants).toHaveLength(2);
    expect(assistants[1]!.turnId).not.toBe(assistants[0]!.turnId);
    expect(assistants[1]!.turnId).toBe(entries[2]!.turnId);
  });

  it('records live user-slash skill activations without rendering a card', async () => {
    const driver = await makeDriver(makeSession([]));

    driver.sessionEventHandler.handleEvent(
      {
        type: 'skill.activated',
        sessionId: 'ses-replay',
        agentId: 'main',
        activationId: 'act-live-user',
        skillName: 'review',
        skillArgs: 'src/app.ts',
        trigger: 'user-slash',
      } as Event,
      () => {},
    );

    expect(driver.state.transcriptEntries).toEqual([]);
    expect(driver.sessionEventHandler.seenSkillActivationIds.has('act-live-user')).toBe(true);
  });

  it('keeps rendering live model-tool skill activation cards', async () => {
    const driver = await makeDriver(makeSession([]));

    driver.sessionEventHandler.handleEvent(
      {
        type: 'skill.activated',
        sessionId: 'ses-replay',
        agentId: 'main',
        activationId: 'act-live-model',
        skillName: 'review',
        trigger: 'model-tool',
      } as Event,
      () => {},
    );

    expect(driver.state.transcriptEntries.map((entry) => entry.kind)).toEqual([
      'skill_activation',
    ]);
    expect(driver.sessionEventHandler.seenSkillActivationIds.has('act-live-model')).toBe(true);
  });

  it('renders user-slash skill activation once without exposing injected prompt text', async () => {
    const activation = message(
      'user',
      [{ type: 'text', text: 'Review the requested file.\n\nUser request:\nsrc/app.ts' }],
      {
        origin: {
          kind: 'skill_activation',
          activationId: 'act-review',
          skillName: 'review',
          skillPath: '/work/B/review/SKILL.md',
          skillArgs: 'src/app.ts',
          trigger: 'user-slash',
        },
      },
    );

    const driver = await replayIntoDriver([activation, activation]);
    const transcript = stripAnsi(driver.state.transcriptContainer.render(120).join('\n'));

    const entries = driver.state.transcriptEntries;
    expect(entries.map((entry) => entry.kind)).toEqual(['user']);
    expect(entries[0]!.content).toBe('/skill:review src/app.ts');
    expect(entries[0]!.skillNames).toEqual(['review']);
    expect(entries[0]!.inlineSkillActivations).toEqual([
      { skillName: 'review', path: '/work/B/review/SKILL.md' },
    ]);
    expect(entries[0]!.skillActivationId).toBe('act-review');
    expect(entries[0]!.skillName).toBe('review');
    expect(entries[0]!.skillArgs).toBe('src/app.ts');
    expect(entries[0]!.skillTrigger).toBe('user-slash');
    expect(transcript).toContain('/skill:review src/app.ts');
    expect(transcript).not.toContain('Review the requested file');
    expect(transcript).not.toContain('Activated skill');
    expect(driver.sessionEventHandler.seenSkillActivationIds.has('act-review')).toBe(true);
  });

  it('keeps full saved args when reconstructing the canonical skill command', async () => {
    const longArgs = 'check ' + 'src/very/long/path/file.ts '.repeat(30).trim();
    const driver = await replayIntoDriver([
      message('user', [{ type: 'text', text: 'expanded skill body' }], {
        origin: {
          kind: 'skill_activation',
          activationId: 'act-long',
          skillName: 'review',
          skillArgs: longArgs,
          trigger: 'user-slash',
        },
      }),
    ]);

    const entries = driver.state.transcriptEntries;
    expect(entries.map((entry) => entry.kind)).toEqual(['user']);
    expect(entries[0]!.content).toBe(`/skill:review ${longArgs}`);
    expect(entries[0]!.content).not.toContain('…');
  });

  it('reconstructs a bare canonical command when no args were saved', async () => {
    const driver = await replayIntoDriver([
      message('user', [{ type: 'text', text: 'expanded skill body' }], {
        origin: {
          kind: 'skill_activation',
          activationId: 'act-bare',
          skillName: 'commit',
          trigger: 'user-slash',
        },
      }),
    ]);

    const entries = driver.state.transcriptEntries;
    expect(entries.map((entry) => entry.kind)).toEqual(['user']);
    expect(entries[0]!.content).toBe('/skill:commit');
    expect(entries[0]!.skillNames).toEqual(['commit']);
  });

  it.each([
    { skillArgs: undefined, expected: '/example' },
    { skillArgs: 'inspect project', expected: '/example inspect project' },
  ])('preserves recorded builtin command syntax in replay ($expected)', async ({ skillArgs, expected }) => {
    const driver = await replayIntoDriver([
      message('user', [{ type: 'text', text: 'expanded builtin skill body' }], {
        origin: {
          kind: 'skill_activation', activationId: 'act-builtin', skillName: 'example',
          skillSource: 'builtin', skillArgs, trigger: 'user-slash',
        },
      }),
    ]);
    expect(driver.state.transcriptEntries.filter((entry) => entry.kind === 'user')).toEqual([
      expect.objectContaining({ content: expected, skillNames: ['example'] }),
    ]);
  });

  it('prefers explicitly saved caller text over the canonical reconstruction', async () => {
    const driver = await replayIntoDriver([
      message(
        'user',
        [
          { type: 'text', text: 'expanded skill body' },
          { type: 'text', text: '/review please check this carefully' },
        ],
        {
          origin: {
            kind: 'skill_activation',
            activationId: 'act-caller',
            skillName: 'review',
            skillArgs: 'please check this carefully',
            trigger: 'user-slash',
          },
        },
      ),
    ]);

    const entries = driver.state.transcriptEntries;
    expect(entries.map((entry) => entry.kind)).toEqual(['user']);
    expect(entries[0]!.content).toBe('/review please check this carefully');
    expect(entries[0]!.skillNames).toEqual(['review']);
  });

  it('keeps the skill command when an external activation carried attachments', async () => {
    const driver = await replayIntoDriver([
      message(
        'user',
        [
          { type: 'text', text: 'expanded skill body' },
          { type: 'text', text: 'Captured page evidence' },
          { type: 'image_url', imageUrl: { url: 'kimi-file://file-evidence' } },
        ] as ContentPart[],
        {
          origin: {
            kind: 'skill_activation',
            activationId: 'act-attachments',
            skillName: 'review',
            skillArgs: 'src/app.ts',
            trigger: 'user-slash',
          },
        },
      ),
    ]);

    const entries = driver.state.transcriptEntries;
    expect(entries.map((entry) => entry.kind)).toEqual(['user']);
    expect(entries[0]!.content).toBe('/skill:review src/app.ts Captured page evidence[image]');
    expect(entries[0]!.skillNames).toEqual(['review']);
  });

  it('prepends the skill command when an external activation carried only text attachments', async () => {
    const driver = await replayIntoDriver([
      message(
        'user',
        [
          { type: 'text', text: 'expanded skill body' },
          { type: 'text', text: 'Captured page evidence' },
        ],
        {
          origin: {
            kind: 'skill_activation',
            activationId: 'act-text-attachments',
            skillName: 'review',
            skillArgs: 'src/app.ts',
            trigger: 'user-slash',
          },
        },
      ),
    ]);

    const entries = driver.state.transcriptEntries;
    expect(entries.map((entry) => entry.kind)).toEqual(['user']);
    expect(entries[0]!.content).toBe('/skill:review src/app.ts Captured page evidence');
    expect(entries[0]!.skillNames).toEqual(['review']);
  });

  it('keeps rendering replayed model-tool skill activation cards', async () => {
    const driver = await replayIntoDriver([
      message('user', [{ type: 'text', text: 'expanded skill body' }], {
        origin: {
          kind: 'skill_activation',
          activationId: 'act-model',
          skillName: 'review',
          trigger: 'model-tool',
        },
      }),
    ]);

    const entries = driver.state.transcriptEntries;
    expect(entries.map((entry) => entry.kind)).toEqual(['skill_activation']);
    expect(entries[0]!.skillName).toBe('review');
    expect(driver.sessionEventHandler.seenSkillActivationIds.has('act-model')).toBe(true);
  });

  it('renders replayed hook results as assistant transcript entries', async () => {
    const hookResult =
      '<hook_result hook_event="UserPromptSubmit">\nhook response 1\n</hook_result>\n' +
      '<hook_result hook_event="UserPromptSubmit">\nhook response 2\n</hook_result>';
    const driver = await replayIntoDriver([
      message('user', [{ type: 'text', text: 'prompt' }]),
      message('user', [{ type: 'text', text: hookResult }], {
        origin: { kind: 'hook_result', event: 'UserPromptSubmit' },
      }),
      message('user', [
        {
          type: 'text',
          text: '<hook_result hook_event="UserPromptSubmit">\nmerged hook note\n</hook_result>',
          meta: { contentType: 'text/xml', source: 'user prompt submit hook' },
        } as ContentPart,
        { type: 'text', text: 'merged prompt' },
      ]),
      message(
        'user',
        [
          {
            type: 'text',
            text: '<hook_result hook_event="UserPromptSubmit">\nskill hook note\n</hook_result>',
            meta: { contentType: 'text/xml', source: 'user prompt submit hook' },
          } as ContentPart,
          { type: 'text', text: 'Review the requested file.' },
        ],
        {
          origin: {
            kind: 'skill_activation',
            activationId: 'act-review',
            skillName: 'review',
            skillArgs: 'src/app.ts',
            trigger: 'user-slash',
          },
        },
      ),
    ]);

    const transcript = driver.state.transcriptContainer.render(120).join('\n');

    expect(transcript).toContain('UserPromptSubmit hook');
    expect(transcript).toContain('hook response 1');
    expect(transcript).toContain('hook response 2');
    expect(transcript).toContain('merged hook note');
    expect(transcript).toContain('skill hook note');
    expect(
      driver.state.transcriptEntries
        .filter((entry) => entry.kind === 'user')
        .map((entry) => entry.content),
    ).toEqual(['prompt', 'merged prompt', '/skill:review src/app.ts']);
  });

  it('renders replayed compaction records as completed compaction blocks', async () => {
    const driver = await replayIntoDriver([
      message('user', [{ type: 'text', text: 'prompt before compaction' }]),
      {
        time: REPLAY_TIME,
        type: 'compaction',
        result: {
          summary: 'Compacted transcript summary.',
          compactedCount: 4,
          tokensBefore: 120,
          tokensAfter: 24,
        },
        instruction: 'preserve implementation notes',
      },
      message('user', [{ type: 'text', text: 'prompt after compaction' }]),
    ]);

    const compactionEntry = driver.state.transcriptEntries.find(
      (entry) => entry.compactionData !== undefined,
    );
    expect(compactionEntry?.compactionData).toEqual({
      summary: 'Compacted transcript summary.',
      tokensBefore: 120,
      tokensAfter: 24,
      instruction: 'preserve implementation notes',
    });
    const collapsed = stripAnsi(driver.state.transcriptContainer.render(120).join('\n'));
    expect(collapsed).toContain('Compaction complete');
    expect(collapsed).toContain('120 → 24 tokens');
    expect(collapsed).toContain('preserve implementation notes');
    expect(collapsed).not.toContain('Compacted transcript summary.');

    driver.state.editor.onToggleToolExpand?.();
    const expanded = stripAnsi(driver.state.transcriptContainer.render(120).join('\n'));
    expect(expanded).toContain('Compacted transcript summary.');
  });

  it('initializes replayed compaction blocks as expanded when tool output is already expanded', async () => {
    const initial = makeSession([]);
    const resumed = makeSession([
      {
        time: REPLAY_TIME,
        type: 'compaction',
        result: {
          summary: 'Compacted transcript summary.',
          compactedCount: 4,
          tokensBefore: 120,
          tokensAfter: 24,
        },
      },
    ]);
    const driver = await makeDriver(initial);
    driver.state.transcriptContainer.toggleToolOutputExpansion();
    await driver.switchToSession(resumed, 'Resumed session (ses-replay).');

    const transcript = stripAnsi(driver.state.transcriptContainer.render(120).join('\n'));
    expect(transcript).toContain('Compaction complete');
    expect(transcript).toContain('Compacted transcript summary.');
  });

  it('renders replayed cancelled compaction records as cancelled compaction blocks', async () => {
    const driver = await replayIntoDriver([
      message('user', [{ type: 'text', text: 'prompt before cancellation' }]),
      {
        time: REPLAY_TIME,
        type: 'compaction',
        result: 'cancelled',
        instruction: 'preserve implementation notes',
      },
      message('user', [{ type: 'text', text: 'prompt after cancellation' }]),
    ]);

    const compactionEntry = driver.state.transcriptEntries.find(
      (entry) => entry.compactionData !== undefined,
    );
    expect(compactionEntry?.compactionData).toEqual({
      result: 'cancelled',
      instruction: 'preserve implementation notes',
    });
    const transcript = stripAnsi(driver.state.transcriptContainer.render(120).join('\n'));
    expect(transcript).toContain('Compaction cancelled');
    expect(transcript).toContain('preserve implementation notes');
    expect(transcript).not.toContain('Compaction complete');
  });

  it('renders plan permission and approval replay notices', async () => {
    const driver = await replayIntoDriver([
      { time: REPLAY_TIME, type: 'plan_updated', enabled: true },
      { time: REPLAY_TIME, type: 'permission_updated', mode: 'auto' },
      { time: REPLAY_TIME, type: 'permission_updated', mode: 'yolo' },
      { time: REPLAY_TIME, type: 'permission_updated', mode: 'manual' },
      {
        time: REPLAY_TIME,
        type: 'approval_result',
        record: {
          turnId: 0,
          toolCallId: 'call_bash',
          action: 'run command',
          toolName: 'Bash',
          result: {
            decision: 'approved',
            scope: 'session',
            selectedLabel: 'Approve for this session',
          },
        },
      },
      { time: REPLAY_TIME, type: 'plan_updated', enabled: false },
    ]);

    const transcript = driver.state.transcriptContainer.render(120).join('\n');

    expect(transcript).toContain('Plan mode: ON');
    expect(transcript).toContain('Permission mode: Never Ask');
    expect(transcript).toContain('Ask When Needed mode: ON');
    expect(transcript).toContain('Ask When Needed mode: OFF');
    expect(transcript).toContain('Approved for session: run command');
    expect(transcript).toContain('Plan mode: OFF');
  });

  it.each([
    [{ decision: 'rejected', feedback: 'keep the old files' }, 'Rejected: delete files — "keep the old files"'],
    [{ decision: 'cancelled' }, 'Cancelled: delete files'],
  ] as const)('shows an operation the user did not allow as %o', async (result, shown) => {
    const driver = await replayIntoDriver([
      {
        time: REPLAY_TIME,
        type: 'approval_result',
        record: { turnId: 0, toolCallId: 'call_bash', action: 'delete files', toolName: 'Bash', result },
      },
    ]);

    const transcript = stripAnsi(driver.state.transcriptContainer.render(120).join('\n'));

    expect(transcript).toContain(shown);
    expect(transcript).not.toContain('Approved');
  });

  it('keeps only the final approved plan card after rejected plan reviews', async () => {
    const driver = await replayIntoDriver([
      message('assistant', [], {
        toolCalls: [toolCall('call_exit_reject', 'ExitPlanMode', {})],
      }),
      {
        time: REPLAY_TIME,
        type: 'approval_result',
        record: {
          turnId: 0,
          toolCallId: 'call_exit_reject',
          action: 'Review plan',
          toolName: 'ExitPlanMode',
          result: { decision: 'rejected', selectedLabel: 'Reject' },
        },
      },
      message('tool', [{ type: 'text', text: 'Plan rejected by user. Plan mode remains active.' }], {
        toolCallId: 'call_exit_reject',
        isError: true,
      }),
      message('assistant', [], {
        toolCalls: [toolCall('call_exit_final', 'ExitPlanMode', {})],
      }),
      {
        time: REPLAY_TIME,
        type: 'approval_result',
        record: {
          turnId: 1,
          toolCallId: 'call_exit_final',
          action: 'Review plan',
          toolName: 'ExitPlanMode',
          result: { decision: 'approved', selectedLabel: 'Approve' },
        },
      },
      message(
        'tool',
        [
          {
            type: 'text',
            text:
              'Exited plan mode. Plan mode deactivated. All tools are now available.\n' +
              'Plan saved to: /tmp/plans/final-plan.md\n\n' +
              '## Approved Plan:\n# Final Plan\n\n- replay final approved plan',
          },
        ],
        { toolCallId: 'call_exit_final' },
      ),
      { time: REPLAY_TIME, type: 'plan_updated', enabled: false },
    ]);

    const transcript = driver.state.transcriptContainer.render(120).join('\n');

    expect(transcript).toContain('Plan review rejected');
    expect(transcript).toContain('Final Plan');
    expect(transcript).toContain('replay final approved plan');
    expect(transcript).not.toContain('Plan rejected by user.');
    expect(transcript).not.toContain('Plan mode: OFF');
  });

  it('trims goal sessions to the most recent goal turns and hides continuation prompts', async () => {
    const replay: AgentReplayRecord[] = [goalReplay(goalSnapshot(), { kind: 'created' })];
    for (let i = 0; i < 25; i++) {
      replay.push(
        message('user', [{ type: 'text', text: 'Continue working toward the active goal.' }], {
          origin: { kind: 'system_trigger', name: 'goal_continuation' },
        }),
        message('assistant', [{ type: 'text', text: `round ${i} summary` }], {
          toolCalls: [toolCall(`call_${i}`, 'Bash', { command: 'ls' })],
        }),
        message('tool', [{ type: 'text', text: 'ok' }], { toolCallId: `call_${i}` }),
      );
    }

    const driver = await replayIntoDriver(replay);
    const transcript = stripAnsi(driver.state.transcriptContainer.render(140).join('\n'));

    expect(transcript).not.toContain('Continue working toward the active goal.');
    expect(transcript).not.toContain('round 0 summary');
    expect(transcript).not.toContain('round 14 summary');
    expect(transcript).toContain('round 15 summary');
    expect(transcript).toContain('round 24 summary');
    expect(
      driver.state.transcriptContainer.children.filter(
        (child) => child instanceof ToolCallComponent,
      ),
    ).toHaveLength(10);
  });

  it('folds oversized goal rounds even though continuation boundaries are hidden', async () => {
    const replay: AgentReplayRecord[] = [goalReplay(goalSnapshot(), { kind: 'created' })];
    for (let i = 0; i < 9; i++) {
      replay.push(
        message('user', [{ type: 'text', text: 'Continue working toward the active goal.' }], {
          origin: { kind: 'system_trigger', name: 'goal_continuation' },
        }),
        message('assistant', [{ type: 'text', text: `round ${i} summary` }], {
          toolCalls: [toolCall(`call_${i}`, 'Bash', { command: 'ls' })],
        }),
        message('tool', [{ type: 'text', text: 'ok' }], { toolCallId: `call_${i}` }),
      );
    }
    replay.push(
      message('user', [{ type: 'text', text: 'Continue working toward the active goal.' }], {
        origin: { kind: 'system_trigger', name: 'goal_continuation' },
      }),
    );
    for (let t = 0; t < 40; t++) {
      replay.push(
        message('assistant', t < 5 ? [{ type: 'text', text: `final text ${t}` }] : [], {
          toolCalls: [toolCall(`final_${t}`, 'Bash', { command: 'ls' })],
        }),
        message('tool', [{ type: 'text', text: 'ok' }], { toolCallId: `final_${t}` }),
      );
    }

    const driver = await replayIntoDriver(replay);
    const children = driver.state.transcriptContainer.children;

    const tools = children.filter((child) => child instanceof ToolCallComponent);
    expect(tools).toHaveLength(9 + TRANSCRIPT_KEEP_RECENT_STEPS);
    const assistants = children.filter((child) => child instanceof AssistantMessageComponent);
    expect(assistants).toHaveLength(9 + TRANSCRIPT_KEEP_RECENT_ASSISTANT_COMPLETED);

    const summaries = children.filter((child) => child instanceof StepSummaryComponent);
    expect(summaries).toHaveLength(1);
    const summaryText = stripAnsi(summaries[0]!.render(120).join('\n'));
    expect(summaryText).toContain(`call ${40 - TRANSCRIPT_KEEP_RECENT_STEPS} tools`);
    expect(summaryText).toContain(`${5 - TRANSCRIPT_KEEP_RECENT_ASSISTANT_COMPLETED} messages`);

    const transcript = stripAnsi(driver.state.transcriptContainer.render(140).join('\n'));
    expect(transcript).not.toContain('final text 0');
    expect(transcript).toContain('final text 4');
  });

  function shown(driver: ReplayDriver): string {
    return stripAnsi(driver.state.transcriptContainer.render(140).join('\n'));
  }

  it('brings back shell commands, plugin commands, thinking and hook notes in the order they happened', async () => {
    const release: PromptOrigin = {
      kind: 'plugin_command',
      activationId: 'act-1',
      pluginId: 'demo',
      commandName: 'release',
      commandArgs: 'v2',
      trigger: 'user-slash',
    };
    const driver = await replayIntoDriver([
      message('user', [{ type: 'text', text: '<bash-input>\ngit status &amp;&amp; ls\n</bash-input>' }], {
        origin: { kind: 'shell_command', phase: 'input' },
      }),
      message('user', [{ type: 'text', text: '<bash-stdout>working tree clean</bash-stdout><bash-stderr></bash-stderr>' }], {
        origin: { kind: 'shell_command', phase: 'output' },
      }),
      message(
        'user',
        [
          {
            type: 'text',
            text: '<hook_result hook_event="UserPromptSubmit">\nTag must be signed.\n</hook_result>',
            meta: { contentType: 'text/xml', source: 'user prompt submit hook' },
          } as ContentPart,
          { type: 'text', text: 'Expanded release instructions' },
        ],
        { origin: release },
      ),
      message('user', [{ type: 'text', text: 'Expanded release instructions' }], { origin: release }),
      message('assistant', [
        { type: 'think', think: 'Look for the last tag.' },
        { type: 'think', think: 'Redacted reasoning', hidden: true } as ContentPart,
        { type: 'text', text: 'Tagged v2.' },
      ]),
    ]);

    expect(shown(driver)).toMatch(
      /\$ git status && ls[^]*working tree clean[^]*\/demo:release\s+v2[^]*UserPromptSubmit hook[^]*Tag must be signed\.[^]*Look for the last tag\.[^]*Tagged v2\./,
    );
    expect(shown(driver).split('/demo:release')).toHaveLength(2);
    expect(shown(driver)).not.toContain('Expanded release instructions');
    expect(shown(driver)).not.toContain('Redacted reasoning');
  });

  it('brings back a shell command in the shell color, held as a theme color', async () => {
    const colors = (element: Element): unknown[] => [element.style.color, ...element.children.flatMap(colors)];
    const driver = await replayIntoDriver([
      message('user', [{ type: 'text', text: '<bash-input>\nls\n</bash-input>' }], {
        origin: { kind: 'shell_command', phase: 'input' },
      }),
    ]);

    expect(shown(driver)).toContain('$ ls');
    const echo = driver.state.transcriptContainer.children.find((child) => child instanceof UserMessageComponent);
    expect(colors(echo![DOM_ELEMENT]())).toContainEqual(themeColor('shellMode'));
  });

  it('keeps reminders and instructions meant only for the model out of the restored conversation', async () => {
    const driver = await replayIntoDriver([
      message('system', [{ type: 'text', text: 'You are a careful engineer.' }]),
      message('user', [{ type: 'text', text: '<system-reminder>\nThe todo list is stale.\n</system-reminder>' }], {
        origin: { kind: 'injection', variant: 'todo_list_reminder' },
      }),
      message('user', [{ type: 'text', text: 'Fix the parser' }], { origin: { kind: 'user' } }),
      { time: REPLAY_TIME, type: 'config_updated', config: { modelAlias: 'k2' } },
      message('assistant', [{ type: 'text', text: 'Fixed.' }]),
    ]);

    expect(shown(driver)).toMatch(/Fix the parser[^]*Fixed\./);
    expect(shown(driver)).not.toContain('careful engineer');
    expect(shown(driver)).not.toContain('todo list is stale');
    expect(driver.state.transcriptEntries.filter((entry) => entry.kind === 'user')).toHaveLength(1);
  });

  it.each([
    ['rejected', 'Use a dry run first', 'Rejected: run command — "Use a dry run first"'],
    ['cancelled', undefined, 'Cancelled: run command'],
  ] as const)('restores that a command was %s', async (decision, feedback, line) => {
    const driver = await replayIntoDriver([
      {
        time: REPLAY_TIME,
        type: 'approval_result',
        record: { turnId: 0, toolCallId: 'call_bash', action: 'run command', toolName: 'Bash', result: { decision, feedback } },
      },
    ]);

    expect(shown(driver)).toContain(line);
  });

  it('replaces a plan the user walked away from with a note and what they said', async () => {
    const driver = await replayIntoDriver([
      message('assistant', [], { toolCalls: [toolCall('call_plan', 'ExitPlanMode', { plan: '# Rewrite everything' })] }),
      {
        time: REPLAY_TIME,
        type: 'approval_result',
        record: {
          turnId: 0,
          toolCallId: 'call_plan',
          action: 'Review plan',
          toolName: 'ExitPlanMode',
          result: { decision: 'cancelled', feedback: 'Later' },
        },
      },
    ]);

    expect(shown(driver)).toMatch(/Plan review cancelled\s+Feedback: Later/);
    expect(shown(driver)).not.toContain('Rewrite everything');
  });

  it('restores tool calls whose arguments were cut off and whose result is an image', async () => {
    const driver = await replayIntoDriver([
      message('user', [{ type: 'text', text: 'Look at the chart' }], { origin: { kind: 'user' } }),
      message('assistant', [], {
        toolCalls: [
          { type: 'function', id: 'call_cut', name: 'Bash', arguments: '{"command":"npm te' },
          { type: 'function', id: 'call_list', name: 'Bash', arguments: '["npm test"]' },
          toolCall('call_image', 'ReadMediaFile', { path: 'chart.png' }),
        ],
      }),
      message('tool', [{ type: 'text', text: 'Invalid arguments' }], { toolCallId: 'call_cut', isError: true }),
      message('tool', [{ type: 'text', text: 'Invalid list' }], { toolCallId: 'call_list', isError: true }),
      message(
        'tool',
        [
          { type: 'text', text: '<image path="chart.png">' },
          { type: 'image_url', imageUrl: { url: 'data:image/png;base64,QUFBQUFBQUE=' } },
          { type: 'text', text: '</image>' },
        ],
        { toolCallId: 'call_image' },
      ),
      message('assistant', [{ type: 'text', text: 'Sales went up.' }]),
    ]);

    expect(shown(driver)).toMatch(/Look at the chart[^]*Invalid arguments[^]*Invalid list[^]*chart\.png[^]*image\/png[^]*Sales went up\./);
    expect(shown(driver)).not.toContain('QUFBQUFBQUE');
    expect(shown(driver)).not.toContain('Failed to replay');
  });

  it.each<[string, ContentPart, string]>([
    ['a video', { type: 'video_url', videoUrl: { url: 'kimi-file://f_1' } }, '[video]'],
    ['a recording', { type: 'audio_url', audioUrl: { url: 'data:audio/wav;base64,QUFB' } }, '[audio audio/wav, 3 B]'],
  ])('shows %s the user sent as a placeholder', async (_what, part, placeholder) => {
    const driver = await replayIntoDriver([
      message('user', [{ type: 'text', text: 'Watch this ' }, part], { origin: { kind: 'user' } }),
    ]);

    expect(shown(driver)).toContain(`Watch this ${placeholder}`);
  });

  it.each<[string, Role, string, RegExp]>([
    ['is not wrapped at all', 'user', 'Lint failed in a.ts', /Stop hook blocked[^]*Lint failed in a\.ts/],
    ['was saved as a reply', 'assistant', 'Lint failed in a.ts', /Stop hook blocked[^]*Lint failed in a\.ts/],
    [
      'has other text before the wrapper',
      'user',
      'Lint failed\n<hook_result hook_event="PostToolUse">\nsee a.ts\n</hook_result>',
      /Stop hook blocked[^]*Lint failed[^]*see a\.ts/,
    ],
    [
      'names its own event',
      'user',
      '<hook_result hook_event="PostToolUse">\nsee a.ts\n</hook_result>',
      /PostToolUse hook blocked[^]*see a\.ts/,
    ],
  ])('keeps the whole text of an old hook note that %s', async (_case, role, text, note) => {
    const driver = await replayIntoDriver([
      message(role, [{ type: 'text', text }], { origin: { kind: 'hook_result', event: 'Stop', blocked: true } }),
    ]);

    expect(shown(driver)).toMatch(note);
  });
});

describe('replayBackgroundProjection', () => {
  function agentTask(overrides: Record<string, unknown> = {}): BackgroundTaskInfo {
    return {
      taskId: 'agent-task1',
      kind: 'agent',
      agentId: 'agent-1',
      description: 'background job',
      status: 'running',
      startedAt: 1,
      endedAt: null,
      ...overrides,
    } as BackgroundTaskInfo;
  }

  it('threads the persisted model (catalog-mapped) and concrete effort into the metadata', () => {
    const projection = replayBackgroundProjection(
      [agentTask({ model: 'k2-cheap', thinkingEffort: 'low' })],
      {
        'k2-cheap': {
          provider: 'managed:kimi-code',
          model: 'kimi-k2-cheap',
          displayName: 'Kimi K2 Cheap',
        },
      } as never,
    );
    expect(projection.backgroundAgentMetadata.get('agent-1')).toMatchObject({
      model: 'Kimi K2 Cheap',
      effort: 'low',
    });
  });

  it('falls back to the raw alias and drops boolean effort states', () => {
    const projection = replayBackgroundProjection([
      agentTask({ model: 'k2-cheap', thinkingEffort: 'on' }),
      agentTask({
        taskId: 'agent-task2',
        agentId: 'agent-2',
        model: 'k2-cheap',
        thinkingEffort: 'off',
      }),
    ]);
    expect(projection.backgroundAgentMetadata.get('agent-1')).toMatchObject({
      model: 'k2-cheap',
      effort: undefined,
    });
    expect(projection.backgroundAgentMetadata.get('agent-2')?.effort).toBeUndefined();
  });

  it('omits model and effort for records that predate the fields', () => {
    const projection = replayBackgroundProjection([agentTask()]);
    const meta = projection.backgroundAgentMetadata.get('agent-1');
    expect(meta?.model).toBeUndefined();
    expect(meta?.effort).toBeUndefined();
  });
});
