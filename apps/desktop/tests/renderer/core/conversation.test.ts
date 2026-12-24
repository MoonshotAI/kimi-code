import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  conversationTurnError,
  conversationTurnRetry,
  createConversationProjector,
  conversationToTurns,
  normalizeToolMedia,
  pendingPromptTurn,
  sessionPlansOf,
  type ChatTurn,
} from '../../../src/renderer/core/client';
import type { AppMessage, AppMessageContent } from '../../../src/renderer/core/api/types';
import {
  applyConversationFrame,
  EMPTY_CONVERSATION,
  mergeLatestPage,
  prependOlderPage,
  type AssistantMessageItem,
  type ConversationItem,
  type ConversationTurn,
  type ConversationTurnHeader,
  type ConversationView,
  type ModelContextItem,
  type NotificationItem,
  type PlanReviewDisplay,
  type ReasoningItem,
  type ToolCallItem,
  type UserMessageItem,
} from '../../../src/renderer/core/conversation';

const AT = '2026-01-01T00:00:00.000Z';

const header = (ordinal: number, extra: Partial<ConversationTurnHeader> = {}): ConversationTurnHeader => ({
  turn_id: `t${ordinal}`,
  ordinal,
  turn_number: ordinal + 1,
  kind: 'agent',
  status: 'ended',
  outcome: 'completed',
  started_at: AT,
  steps: [],
  ...extra,
});

const running = { status: 'running', outcome: undefined } as const;

const turn = (ordinal: number, items: ConversationItem[], extra: Partial<ConversationTurnHeader> = {}): ConversationTurn => ({
  ...header(ordinal, extra),
  items,
});

const opener = (id: string, text: string, extra: Partial<UserMessageItem> = {}): UserMessageItem => ({
  type: 'user_message',
  item_id: id,
  status: 'ended',
  outcome: 'completed',
  created_at: AT,
  prompt_ids: [id],
  placement: 'opener',
  origin: { kind: 'user' },
  text,
  attachments: [],
  skills: [],
  ...extra,
});

const answer = (id: string, text: string, status: 'running' | 'ended' = 'ended'): AssistantMessageItem => ({
  type: 'assistant_message',
  item_id: id,
  status,
  outcome: status === 'ended' ? 'completed' : undefined,
  step_index: 1,
  created_at: AT,
  text,
});

const reasoning = (
  id: string,
  text: string,
  status: 'running' | 'ended' = 'ended',
  extra: Partial<ReasoningItem> = {},
): ReasoningItem => ({
  type: 'reasoning',
  item_id: id,
  status,
  outcome: status === 'ended' ? 'completed' : undefined,
  step_index: 1,
  created_at: AT,
  started_at: AT,
  text,
  ...extra,
});

const tool = (id: string, extra: Partial<ToolCallItem> = {}): ToolCallItem => ({
  type: 'tool_call',
  item_id: id,
  status: 'ended',
  outcome: 'completed',
  step_index: 1,
  created_at: AT,
  started_at: AT,
  name: 'Bash',
  input: { command: 'pnpm build' },
  output: 'ok',
  ...extra,
});

const project = (turns: ConversationTurn[]): ChatTurn[] =>
  conversationToTurns(turns, {
    sessionId: 'session-1',
    getFileUrl: (id) => `/files/${id}`,
    getSessionMediaUrl: (sid, id) => `/sessions/${sid}/media/${id}`,
  });

const toolsOf = (turns: ChatTurn[]) => turns.flatMap((chatTurn) => chatTurn.tools ?? []);

describe('chat MCP authorization', () => {
  const request = { serverName: 'example', waitId: 'wait-1', authorizationUrl: 'https://example.test/authorize?state=test', expiresAt: 2_000_000_000_000 };
  const display = { kind: 'generic', summary: 'Authenticate example', detail: { kind: 'mcp_oauth', serverName: 'example' } };
  const call = tool('auth-1', { ...running, name: 'mcp__example__authenticate', input: {}, output: undefined, stage: 'executing', display });
  const start: ConversationView = { turns: [turn(0, [opener('p0', 'use example'), call], running)], hasMore: false };
  const fields = { 'mcp.oauth.authorization_url': request };

  it('exposes the action before output arrives and drops it when the tool ends', () => {
    const waiting = applyConversationFrame(start, { type: 'item.updated', turn_id: 't0', item_id: 'auth-1', set: { fields } });
    expect(toolsOf(project(waiting.turns.slice()))[0]?.mcpAuth).toMatchObject({ phase: 'waiting', request });
    const ended = applyConversationFrame(waiting, { type: 'item.ended', turn_id: 't0', item: { ...call, status: 'ended', outcome: 'completed' } });
    expect(toolsOf(project(ended.turns.slice()))[0]?.mcpAuth).toEqual({ phase: 'connected', serverName: 'example' });
  });

  it.each(['file:///tmp/auth', 'http://example.test/authorize', 'https://user:pass@example.test', 'javascript:void(0)'])('rejects an unsafe authorization URL: %s', (authorizationUrl) => {
    const item = { ...call, fields: { 'mcp.oauth.authorization_url': { ...request, authorizationUrl } } };
    expect(toolsOf(project([turn(0, [item], running)]))[0]?.mcpAuth).toEqual({ serverName: 'example', phase: 'unavailable' });
  });

  it('does not turn tool names, output or model arguments into an authorization action', () => {
    const untrusted = { ...call, fields, display: undefined, input: display, output: request.authorizationUrl };
    expect(toolsOf(project([turn(0, [untrusted], running)]))[0]?.mcpAuth).toBeUndefined();
  });
});

describe('conversation reducer', () => {
  it('applies turn and item frames while keeping untouched turns by identity', () => {
    const first = turn(0, [opener('p0', 'hello'), answer('s0:0', 'hi')]);
    let view: ConversationView = { turns: [first], hasMore: false };
    view = applyConversationFrame(view, { type: 'turn.started', turn: header(1, running) });
    view = applyConversationFrame(view, { type: 'item.ended', turn_id: 't1', item: opener('p1', 'next') });
    view = applyConversationFrame(view, { type: 'item.started', turn_id: 't1', item: answer('a1', 'Hel', 'running') });
    view = applyConversationFrame(view, { type: 'item.delta', turn_id: 't1', item_id: 'a1', field: 'text', delta: 'lo' });

    expect(view.turns[0]).toBe(first);
    expect(view.turns[1]?.items.at(-1)).toMatchObject({ text: 'Hello', status: 'running' });

    view = applyConversationFrame(view, { type: 'item.ended', turn_id: 't1', item: answer('a1', 'Hello!') });
    view = applyConversationFrame(view, { type: 'turn.ended', turn: header(1) });
    expect(view.turns[1]).toMatchObject({ status: 'ended', outcome: 'completed' });
    expect(view.turns[1]?.items.map((item) => item.item_id)).toEqual(['p1', 'a1']);
    expect(view.turns[1]?.items[1]).toMatchObject({ text: 'Hello!', status: 'ended' });

    view = applyConversationFrame({ ...view, hasMore: true }, { type: 'turns.removed', turn_ids: ['t1'] });
    expect(view).toEqual({ turns: [first], hasMore: true });
  });

  it('shallow-merges item.updated and appends item.delta to the field it names', () => {
    let view: ConversationView = { turns: [turn(0, [opener('p0', 'build it')], running)], hasMore: false };
    view = applyConversationFrame(view, {
      type: 'item.started',
      turn_id: 't0',
      item: tool('call-1', { status: 'running', outcome: undefined, stage: 'input', input: undefined, output: undefined }),
    });
    view = applyConversationFrame(view, { type: 'item.delta', turn_id: 't0', item_id: 'call-1', field: 'input_text', delta: '{"command":' });
    view = applyConversationFrame(view, { type: 'item.delta', turn_id: 't0', item_id: 'call-1', field: 'input_text', delta: '"pnpm build"}' });
    view = applyConversationFrame(view, {
      type: 'item.updated',
      turn_id: 't0',
      item_id: 'call-1',
      set: { stage: 'executing', input: { command: 'pnpm build' } },
    });
    view = applyConversationFrame(view, { type: 'item.delta', turn_id: 't0', item_id: 'call-1', field: 'output', delta: 'compiling\n' });
    view = applyConversationFrame(view, { type: 'item.delta', turn_id: 't0', item_id: 'call-1', field: 'output', delta: 'linking\n' });
    view = applyConversationFrame(view, {
      type: 'item.updated',
      turn_id: 't0',
      item_id: 'call-1',
      set: { progress: { percent: 50, status: 'halfway' } },
    });

    expect(view.turns[0]?.items[1]).toMatchObject({
      status: 'running',
      stage: 'executing',
      name: 'Bash',
      input_text: '{"command":"pnpm build"}',
      input: { command: 'pnpm build' },
      output: 'compiling\nlinking\n',
      progress: { percent: 50, status: 'halfway' },
    });

    view = applyConversationFrame(view, { type: 'item.ended', turn_id: 't0', item: tool('call-1', { output: 'built' }) });
    expect(view.turns[0]?.items[1]).toEqual(tool('call-1', { output: 'built' }));
  });

  it('keeps the local turns older than a latest page whose first turn it already has', () => {
    const local: ConversationView = { turns: [turn(0, []), turn(1, []), turn(2, []), turn(3, [])], hasMore: true };
    const page = { turns: [turn(2, [answer('x', 'fresh')]), turn(4, [])], has_more: true };

    const merged = mergeLatestPage(local, page);

    expect(merged.turns.map((value) => value.turn_id)).toEqual(['t0', 't1', 't2', 't4']);
    expect(merged.turns[0]).toBe(local.turns[0]);
    expect(merged.turns[2]).toBe(page.turns[0]);
    expect(merged.hasMore).toBe(true);
    expect(mergeLatestPage({ ...local, hasMore: false }, page).hasMore).toBe(false);
  });

  it('puts an older page in front of the loaded turns', () => {
    const view = prependOlderPage(
      { turns: [turn(2, []), turn(3, [])], hasMore: true },
      { turns: [turn(0, []), turn(1, [])], has_more: false },
    );
    expect(view.turns.map((value) => value.turn_id)).toEqual(['t0', 't1', 't2', 't3']);
    expect(view.hasMore).toBe(false);
    expect(prependOlderPage(EMPTY_CONVERSATION, { turns: [turn(0, [])], has_more: true }).hasMore).toBe(true);
  });

  it('keeps the model context snapshot of the view across latest and older pages', () => {
    const view = applyConversationFrame(EMPTY_CONVERSATION, { type: 'model_context.snapshot', system_prompt: 'You are helpful.' });
    const merged = prependOlderPage(
      mergeLatestPage(view, { turns: [turn(1, [])], has_more: true }),
      { turns: [turn(0, [])], has_more: false },
    );

    expect(merged.modelContext).toEqual({ system_prompt: 'You are helpful.' });
    expect(merged.turns.map((value) => value.turn_id)).toEqual(['t0', 't1']);
    expect(merged.hasMore).toBe(false);
  });
});

describe('conversation turn state', () => {
  it('reports the failure of an ended turn with its end reason', () => {
    const failed = turn(0, [], {
      outcome: 'failed',
      end_reason: 'max_steps',
      error: { code: 'loop.max_steps_exceeded', message: 'step limit', status_code: 400, request_id: 'req-1' },
    });
    expect(conversationTurnError(failed)).toEqual({
      code: 'loop.max_steps_exceeded',
      message: 'step limit',
      name: undefined,
      retryable: undefined,
      statusCode: 400,
      requestId: 'req-1',
      endReason: 'max_steps',
    });
    expect(conversationTurnError(turn(0, [], { outcome: 'interrupted', end_reason: 'user_cancelled' }))).toBeUndefined();
  });

  it('maps retry error details only while the turn is running', () => {
    const retry = {
      attempt: 1,
      next_attempt: 2,
      max_attempts: 10,
      delay_ms: 4200,
      error: { name: 'rate_limit', message: 'request reached user+model max RPM: 50', status_code: 429 },
    };
    expect(conversationTurnRetry(turn(0, [], { ...running, retry }))).toEqual({
      failedAttempt: 1,
      nextAttempt: 2,
      maxAttempts: 10,
      delayMs: 4200,
      errorName: 'rate_limit',
      errorMessage: 'request reached user+model max RPM: 50',
      statusCode: 429,
    });
    expect(conversationTurnRetry(turn(0, [], { retry }))).toBeUndefined();
    expect(conversationTurnRetry(turn(0, [], running))).toBeUndefined();
    expect(conversationTurnRetry(undefined)).toBeUndefined();
  });
});

describe('conversationToTurns', () => {
  it.each(['ReadMediaFile', 'Read'])('describes a %s image with its path, size and dimensions', (toolName) => {
    const media = { kind: 'image' as const, file_id: 'f_1', media_type: 'image/png' };
    const [read, other] = toolsOf(project([
      turn(0, [
        opener('p0', 'Look at the screenshot'),
        tool('read-1', {
          name: toolName,
          input: { path: '/tmp/shot.png' },
          output: '<image path="/tmp/shot.png"></image>',
          note: 'Read image file. Mime type: image/png. Size: 123456 bytes. Original dimensions: 1920x1080 pixels.',
          media: [media],
        }),
        tool('mcp-1', { name: 'mcp__screenshots__take', output: 'Size: 99 bytes', media: [media] }),
      ]),
    ]));

    expect(read?.media).toEqual(expect.objectContaining({
      kind: 'image',
      url: '/sessions/session-1/media/f_1',
      path: '/tmp/shot.png',
      mimeType: 'image/png',
      bytes: 123456,
      dimensions: '1920x1080',
    }));
    expect(other?.media).toEqual({
      kind: 'image',
      url: '/sessions/session-1/media/f_1',
      mimeType: 'image/png',
      fileId: 'f_1',
      sessionId: 'session-1',
    });
  });

  it('leaves no result text when a ReadMediaFile result only wraps its image', () => {
    const media = { kind: 'image' as const, file_id: 'f_1', media_type: 'image/png' };
    const [read, other] = toolsOf(project([
      turn(0, [
        opener('p0', 'Look at the screenshot'),
        tool('read-1', {
          name: 'ReadMediaFile',
          input: { path: '/tmp/shot.png' },
          output: '<image path="/tmp/shot.png"></image>',
          media: [media],
        }),
        tool('mcp-1', { name: 'mcp__screenshots__take', output: 'Size: 99 bytes', media: [media] }),
      ]),
    ]));

    expect(read?.resultText).toBe('');
    expect(other?.resultText).toBe('Size: 99 bytes');
  });

  it.each([
    {
      label: 'native-resolution region crop',
      note: '<system>Read image file. Mime type: image/jpeg. Size: 477502 bytes. Original dimensions: 2872x1736 pixels. Showing region (x=0, y=0, width=2872, height=180) of the original image at native resolution.</system>',
      dimensions: '2872x180',
    },
    {
      label: 'downsampled region crop',
      note: '<system>Read image file. Mime type: image/jpeg. Size: 477502 bytes. Original dimensions: 2872x1736 pixels. Showing region (x=0, y=0, width=2872, height=180) of the original image, downsampled to 1436x90 pixels.</system>',
      dimensions: '1436x90',
    },
    {
      label: 'downsampled full image',
      note: '<system>Read image file. Mime type: image/png. Size: 900000 bytes. Original dimensions: 4000x240 pixels. The attached image was downsampled to 2000x120 pixels (image/png, 240.0 KB) to fit model limits; fine detail may be lost.</system>',
      dimensions: '2000x120',
    },
  ])('describes a ReadMediaFile image with the delivered dimensions for a $label', ({ note, dimensions }) => {
    const [read] = toolsOf(project([
      turn(0, [
        opener('p0', 'Inspect the image'),
        tool('read-1', {
          name: 'ReadMediaFile',
          input: { path: '/tmp/shot.png' },
          output: '<image path="/tmp/shot.png"></image>',
          note,
          media: [{ kind: 'image', file_id: 'f_1', media_type: 'image/png' }],
        }),
      ]),
    ]));
    expect(read?.media?.dimensions).toBe(dimensions);
  });

  it('uses delivered dimensions from inline ReadMediaFile content parts', () => {
    const media = normalizeToolMedia('ReadMediaFile', [
      { type: 'text', text: '<image path="/tmp/strip.png">' },
      { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAAA' } },
      {
        type: 'text',
        text: '</image><system>Original dimensions: 2872x1736 pixels. Showing region (x=0, y=120, width=200, height=1800) of the original image at native resolution.</system>',
      },
    ]);
    expect(media?.dimensions).toBe('200x1800');
  });

  it('projects openers, reasoning, tools and answers with the engine turn number', () => {
    const turns = project([
      turn(0, [
        opener('p0', 'Check the build'),
        { type: 'reasoning', item_id: 'r0', status: 'ended', outcome: 'completed', step_index: 1, created_at: AT, started_at: AT, text: 'thinking' },
        tool('call-1', { agent_refs: [{ agent_id: 'sub-1', role: 'member', swarm_index: 0 }] }),
        answer('a0', 'Build passed'),
      ], { turn_number: 7 }),
    ]);

    expect(turns.map((value) => value.role)).toEqual(['user', 'assistant']);
    expect(turns[0]).toMatchObject({ id: 'p0', text: 'Check the build', promptIds: ['p0'] });
    expect(turns[1]).toMatchObject({ daemonTurnId: 7, forkTurnIndex: 7, daemonTurnState: 'completed', thinking: 'thinking', sourceTurnId: 't0' });
    expect(turns[1]?.tools).toEqual([expect.objectContaining({ id: 'call-1', name: 'Bash', status: 'ok', output: ['ok'] })]);
  });

  it('shows a failed tool as an error with its error text and an interrupted one as cancelled', () => {
    const tools = toolsOf(project([
      turn(0, [
        opener('p0', 'run them'),
        tool('ok-1'),
        tool('failed-1', { outcome: 'failed', output: undefined, error: 'exit code 2' }),
        tool('stopped-1', { outcome: 'interrupted', output: undefined, error: 'partial line\nInterrupted by user' }),
        tool('stopped-2', { outcome: 'interrupted', output: 'streamed line' }),
      ], { outcome: 'interrupted', end_reason: 'user_cancelled' }),
    ]));

    expect(tools.map((value) => [value.id, value.status, value.output, value.resultText])).toEqual([
      ['ok-1', 'ok', ['ok'], 'ok'],
      ['failed-1', 'error', ['exit code 2'], 'exit code 2'],
      ['stopped-1', 'cancelled', ['partial line', 'Interrupted by user'], 'partial line\nInterrupted by user'],
      ['stopped-2', 'cancelled', ['streamed line'], 'streamed line'],
    ]);
  });

  it('hides an AgentSwarm call rejected before any subagent starts', () => {
    const rejected = tool('swarm-rejected', {
      name: 'AgentSwarm',
      outcome: 'failed',
      output: undefined,
      error: 'Swarm mode is off, so AgentSwarm did not run and no subagents were started.',
    });
    const turns = project([
      turn(0, [opener('p0', 'delegate'), answer('a0', 'Trying swarm'), rejected, answer('a1', 'Swarm mode is off.')]),
    ]);

    const assistant = turns.find((value) => value.role === 'assistant');
    expect(assistant?.tools).toBeUndefined();
    expect(assistant?.blocks?.some((block) => block.kind === 'tool')).toBe(false);
    expect(assistant?.text).toBe('Trying swarm\nSwarm mode is off.');
  });

  it('hides a running AgentSwarm call only while swarm mode is off', () => {
    const swarm = tool('swarm-running', { ...running, name: 'AgentSwarm', output: undefined });
    const input = [turn(0, [opener('p0', 'delegate'), swarm], running)];
    const off = conversationToTurns(input, { sessionId: 'session-1', swarmMode: false });
    const on = conversationToTurns(input, { sessionId: 'session-1', swarmMode: true });

    expect(toolsOf(off)).toEqual([]);
    expect(toolsOf(on)).toEqual([expect.objectContaining({ id: 'swarm-running', name: 'AgentSwarm', status: 'running' })]);
  });

  it('keeps AgentSwarm calls with subagents and cancellations', () => {
    const started = tool('swarm-started', {
      name: 'AgentSwarm',
      outcome: 'failed',
      output: undefined,
      error: 'Unexpected failure',
      agent_refs: [{ agent_id: 'agent-1', role: 'member', swarm_index: 0 }],
    });
    const cancelled = tool('swarm-cancelled', {
      name: 'AgentSwarm',
      outcome: 'interrupted',
      output: undefined,
      error: 'Interrupted by user',
    });

    expect(toolsOf(project([turn(0, [opener('p0', 'delegate'), started, cancelled])]))).toEqual([
      expect.objectContaining({ id: 'swarm-started', status: 'error' }),
      expect.objectContaining({ id: 'swarm-cancelled', status: 'cancelled' }),
    ]);
  });

  it('reads an ExitPlanMode plan and its review from display.plan_review', () => {
    const planReview = (review: PlanReviewDisplay['review']): PlanReviewDisplay => ({
      kind: 'plan_review',
      plan: '# Plan',
      path: '/tmp/plan.md',
      options: [{ label: 'A', description: 'Small change' }],
      review,
    });
    const turns = [
      turn(0, [
        opener('p0', 'plan it'),
        tool('plan-1', { name: 'ExitPlanMode', display: planReview({ state: 'rejected', feedback: 'Too broad' }) }),
        tool('plan-2', { name: 'ExitPlanMode', display: planReview({ state: 'cancelled' }) }),
        tool('plan-3', { name: 'ExitPlanMode', display: planReview({ state: 'approved', selected_option: 'A', feedback: 'Go' }) }),
        tool('plan-4', { ...running, name: 'ExitPlanMode', stage: 'awaiting_approval', interaction_id: 'i-4', display: planReview({ state: 'pending' }) }),
        tool('plan-5', { name: 'ExitPlanMode', output: 'Plan saved to: /tmp/fallback.md' }),
      ], running),
    ];

    expect(toolsOf(project(turns)).map((value) => [value.planPath, value.plan?.review])).toEqual([
      ['/tmp/plan.md', { state: 'rejected', selectedOption: undefined, feedback: 'Too broad' }],
      ['/tmp/plan.md', { state: 'cancelled', selectedOption: undefined, feedback: undefined }],
      ['/tmp/plan.md', { state: 'approved', selectedOption: 'A', feedback: 'Go' }],
      ['/tmp/plan.md', { state: 'pending', selectedOption: undefined, feedback: undefined }],
      ['/tmp/fallback.md', undefined],
    ]);
    expect(Object.keys(sessionPlansOf(turns))).toEqual(['plan-1', 'plan-2', 'plan-3', 'plan-4']);
    expect(sessionPlansOf(turns)['plan-1']).toEqual({
      toolCallId: 'plan-1',
      plan: '# Plan',
      path: '/tmp/plan.md',
      review: { state: 'rejected', selectedOption: undefined, feedback: 'Too broad' },
    });
  });

  it('projects user message text, attachments, skills and client metadata', () => {
    const composer = { kimi_code_composer: { version: 1 } };
    const [user] = project([
      turn(0, [
        opener('p0', 'compare [notes](kimi-code-composer://attachments/1) with this', {
          attachments: [
            { kind: 'file', file_id: 'f_doc', name: 'notes.md', media_type: 'text/markdown', ordinal: 1 },
            { kind: 'image', file_id: 'f_img', name: 'shot.png', media_type: 'image/png', ordinal: 2 },
            { kind: 'image', url: 'data:image/png;base64,AAAA', ordinal: 3 },
            { kind: 'video', file_id: 'f_vid', name: 'clip.mp4', ordinal: 4 },
          ],
          skills: [{ name: 'review', path: '/work/B/review/SKILL.md', args: 'src' }],
          metadata: composer,
        }),
      ]),
    ]);

    expect(user).toMatchObject({
      role: 'user',
      text: 'compare [notes](kimi-code-composer://attachments/1) with this',
      skillActivations: [{ name: 'review', path: '/work/B/review/SKILL.md', args: 'src' }],
      clientMetadata: [composer],
    });
    expect(user?.attachments?.map((value) => [value.kind, value.url])).toEqual([
      ['image', '/sessions/session-1/media/f_img'],
      ['image', 'data:image/png;base64,AAAA'],
      ['video', '/sessions/session-1/media/f_vid'],
    ]);
    expect(user?.inlineAttachments?.find((value) => value.kind === 'file')).toMatchObject({
      fileId: 'f_doc',
      name: 'notes.md',
      url: '/files/f_doc',
    });
  });

  it.each([
    { variant: 'a link in the text', text: 'see [notes](kimi-code-composer://attachments/1)', inText: true },
    { variant: 'a link after a picture', text: '![a \\] b](a(1).png) and [notes](kimi-code-composer://attachments/1)', inText: true },
    { variant: 'a link after an unfinished picture', text: '![a]( then [notes](kimi-code-composer://attachments/1)', inText: true },
    { variant: 'a link after a picture without an address', text: '![a] then [notes](kimi-code-composer://attachments/1)', inText: true },
    { variant: 'a picture that points to it', text: 'see ![notes](kimi-code-composer://attachments/1)', inText: false },
    { variant: 'a link inside the caption of the second picture', text: 'first \\![one](1.png) ![two](2.png), then ![see [notes](kimi-code-composer://attachments/1)](a.png)', inText: false },
    { variant: 'a link the user escaped', text: 'see \\[notes](kimi-code-composer://attachments/1)', inText: false },
    { variant: 'a link broken over two lines', text: 'see [my\nnotes](kimi-code-composer://attachments/1)', inText: false },
    { variant: 'a link without a name', text: 'see [](kimi-code-composer://attachments/1)', inText: false },
    { variant: 'a link to a file that was not attached', text: 'see [notes](kimi-code-composer://attachments/2)', inText: false },
  ])('shows an attached file once: $variant', ({ text, inText }) => {
    const [user] = project([turn(0, [opener('p0', text, { attachments: [{ kind: 'file', file_id: 'f_doc', name: 'notes.md', ordinal: 1 }] })])]);
    const file = [expect.objectContaining({ kind: 'file', fileId: 'f_doc', name: 'notes.md' })];
    expect(user?.text).toBe(text);
    expect(user?.attachments).toEqual(inText ? undefined : file);
    expect(user?.inlineAttachments).toEqual(inText ? file : undefined);
  });

  it('projects each input origin to the user bubble, chip, card or row it uses', () => {
    const turns = project([
      turn(0, [opener('p0', '', { origin: { kind: 'skill', name: 'review', path: '/work/B/review/SKILL.md', args: 'src/api' } })]),
      turn(1, [opener('p1', 'expanded command', { origin: { kind: 'plugin_command', plugin_id: 'gh', command: 'pr', args: '42' } })]),
      turn(2, [opener('p2', 'run the nightly report', {
        prompt_ids: [],
        origin: { kind: 'cron', job_id: 'job-1', schedule: '0 9 * * *', recurring: true, coalesced_count: 2, stale: false },
      })]),
      turn(3, [opener('p3', '', { prompt_ids: [], origin: { kind: 'goal' } }), answer('a3', 'continuing the goal')]),
    ]);

    expect(turns.map((value) => value.role)).toEqual(['user', 'user', 'cron', 'goal', 'assistant']);
    expect(turns[0]).toMatchObject({ skillActivation: { name: 'review', path: '/work/B/review/SKILL.md', args: 'src/api' }, text: 'src/api' });
    expect(turns[1]).toMatchObject({ pluginCommand: { pluginId: 'gh', commandName: 'pr', args: '42' } });
    expect(turns[2]).toMatchObject({
      text: 'run the nightly report',
      cron: { jobId: 'job-1', cron: '0 9 * * *', recurring: true, coalescedCount: 2, stale: false },
    });
    expect(turns[4]).toMatchObject({ text: 'continuing the goal', goalContinuation: true });
  });

  it('shows a cron prompt verbatim, including prompt tags of its own', () => {
    const text = 'Summarize this block:\n<prompt>\ndraft\n</prompt>';
    const turns = project([
      turn(0, [opener('p0', text, {
        prompt_ids: [],
        origin: { kind: 'cron', job_id: 'job-1', schedule: '0 9 * * *', recurring: true, coalesced_count: 1, stale: false },
      })]),
    ]);

    expect(turns[0]).toMatchObject({ role: 'cron', text });
  });

  it('hides hook, retry and empty system inputs and shows a system input with text that cannot be undone', () => {
    const turns = project([
      turn(0, [opener('p0', 'mine'), answer('a0', 'first')]),
      turn(1, [opener('h1', '', { prompt_ids: [], origin: { kind: 'hook', hook_event: 'SessionStart' } }), answer('a1', 'after hook')]),
      turn(2, [opener('r2', '', { prompt_ids: [], origin: { kind: 'retry' } }), answer('a2', 'after retry')]),
      turn(3, [opener('s3', '', { prompt_ids: [], origin: { kind: 'system' } }), answer('a3', 'after system')]),
      turn(4, [opener('s4', 'Investigate the bug', { prompt_ids: [], origin: { kind: 'system' } })]),
    ]);

    const users = turns.filter((value) => value.role === 'user');
    expect(users.map((value) => [value.text, value.undoTurnId])).toEqual([
      ['mine', 't0'],
      ['Investigate the bug', undefined],
    ]);
    expect(turns.filter((value) => value.role === 'assistant').map((value) => value.text)).toEqual([
      'first',
      'after hook',
      'after retry',
      'after system',
    ]);
  });

  it('renders notification items from their structured fields', () => {
    const notification = (extra: Partial<NotificationItem>): NotificationItem => ({
      type: 'notification',
      item_id: 'n1',
      status: 'ended',
      outcome: 'completed',
      created_at: AT,
      notification_id: 'task:bash-1:failed',
      title: 'pnpm build',
      body: 'Background process failed with exit code 1.',
      severity: 'error',
      notification_type: 'task.failed',
      source: { kind: 'background_task', id: 'bash-1' },
      task_id: 'bash-1',
      ...extra,
    });
    const blocks = project([
      turn(0, [
        notification({ output: { preview: 'error TS2304', bytes: 4096, truncated: true } }),
        notification({ item_id: 'n2', notification_id: 'task:agent-1:completed', notification_type: 'task.completed', source: { kind: 'subagent', id: 'agent-task-1' }, agent_id: 'agent-1', output: { file: '/tmp/out.log', bytes: 12 } }),
        notification({
          item_id: 'n3',
          notification_id: 'task:question-1:completed',
          notification_type: 'task.completed',
          title: 'Background question answered',
          body: 'The user answered "Proceed?".',
          source: { kind: 'background_task', id: 'question-1' },
          answer: { answers: { 'Proceed?': 'Yes' }, note: 'ship it' },
        }),
      ], { kind: 'agent' }),
    ]).flatMap((value) => value.blocks ?? []);

    const notifications = blocks.flatMap((block) => (block.kind === 'notification' ? [block.notification] : []));
    expect(notifications[0]).toMatchObject({
      id: 'task:bash-1:failed',
      type: 'task.failed',
      sourceKind: 'background_task',
      sourceId: 'bash-1',
      title: 'pnpm build',
      severity: 'error',
      body: 'Background process failed with exit code 1.',
      outputPreview: { text: 'error TS2304', bytes: 4096, truncated: true },
      createdAt: AT,
    });
    expect(notifications[0]?.questionAnswer).toBeUndefined();
    expect(notifications[1]).toMatchObject({ agentId: 'agent-1', sourceKind: 'subagent', outputFile: { path: '/tmp/out.log', bytes: 12 } });
    expect(notifications[2]?.questionAnswer).toEqual({ answers: { 'Proceed?': 'Yes' }, note: 'ship it' });
  });

  it('renders a compaction as a divider', () => {
    const turns = project([
      turn(0, [opener('p0', 'hi'), answer('a0', 'hello')]),
      turn(1, [{
        type: 'system',
        kind: 'compaction',
        item_id: 'c1',
        status: 'ended',
        outcome: 'completed',
        created_at: AT,
        trigger: 'manual',
        summary: 'Summary',
        tokens_before: 100,
        tokens_after: 10,
      }], { kind: 'system', turn_number: undefined }),
    ]);

    expect(turns.at(-1)).toEqual(expect.objectContaining({
      role: 'compaction',
      text: 'Summary',
      compaction: { trigger: 'manual', tokensBefore: 100, tokensAfter: 10 },
    }));
  });

  it('starts a forked conversation at its own first turn without a boundary row', () => {
    const own = [
      turn(1, [opener('p1', 'side question'), answer('a1', 'side answer')]),
      turn(2, [opener('p2', 'follow-up'), answer('a2', 'more')]),
    ];
    const boundary = turn(0, [{
      type: 'system',
      kind: 'fork_boundary',
      item_id: 'fork-0',
      status: 'ended',
      outcome: 'completed',
      created_at: AT,
      source: 'btw',
      forked_from: { agent_id: 'main' },
    }], { kind: 'system', turn_number: undefined });

    const forked = project([boundary, ...own]);

    expect(forked.map((value) => [value.role, value.text])).toEqual([
      ['user', 'side question'],
      ['assistant', 'side answer'],
      ['user', 'follow-up'],
      ['assistant', 'more'],
    ]);
    expect(forked).toEqual(project(own));
  });

  it('keeps every assistant message of a turn, including one that repeats an earlier text', () => {
    const turns = project([
      turn(0, [
        opener('p0', 'Check it twice'),
        { ...answer('a1', 'Checking.'), step_index: 1 },
        tool('call-1', { input: { command: 'git status' }, output: 'clean' }),
        { ...answer('a2', 'Checking.'), step_index: 2 },
        tool('call-2', { step_index: 2, input: { command: 'git status' }, output: 'clean' }),
      ]),
    ]);

    const assistant = turns.find((value) => value.role === 'assistant');
    expect(assistant?.blocks?.map((block) => block.kind)).toEqual(['text', 'tool', 'text', 'tool']);
    expect(assistant?.text).toBe('Checking.\nChecking.');
  });

  it('splits a turn at a steer, marks the answer before it final and appends a later notification', () => {
    const notification: NotificationItem = {
      type: 'notification', item_id: 'n0', status: 'ended', outcome: 'completed', created_at: AT,
      notification_id: 'task:b1:completed', notification_type: 'task.completed', source: { kind: 'background_task', id: 'b1' },
      title: 'Background process completed', body: 'done', severity: 'info',
    };
    const turns = project([
      turn(0, [
        opener('p0', 'build it'),
        answer('a0', 'Building.'),
        tool('call-0'),
        answer('a1', 'Built.'),
        opener('p1', 'also test', { placement: 'steer' }),
        { ...answer('a2', 'Testing.'), step_index: 2 },
      ]),
      turn(1, [notification, { ...answer('a3', 'The background build finished.'), step_index: 1 }]),
    ]);

    expect(turns.map((value) => value.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(turns[1]?.blocks?.map((block) => [block.kind, block.kind === 'text' ? block.final === true : undefined])).toEqual([
      ['text', false], ['tool', undefined], ['text', true],
    ]);
    expect(turns[1]).toMatchObject({ sourceTurnId: 't0', sourceReplyId: 'a1' });
    expect(turns[2]).toMatchObject({ steered: true, steerPhase: 'injected', promptIds: ['p1'], undoTurnId: undefined });
    expect(turns[0]).toMatchObject({ undoTurnId: 't0' });
    expect(turns[3]?.blocks?.map((block) => block.kind)).toEqual(['text', 'notification', 'text']);
    expect(turns[3]).toMatchObject({ daemonTurnId: 1, forkTurnIndex: 2, sourceTurnId: 't1', sourceReplyId: 'a3' });
  });

  it('reads the subagent id of an agent call from its refs or its persisted result', () => {
    const tools = toolsOf(project([turn(0, [
      opener('p0', 'delegate'),
      tool('call-1', { name: 'Agent', agent_refs: [{ agent_id: 'agent-1', role: 'child' }] }),
      tool('call-2', { name: 'SubAgent', output: 'agent_id: agent-2\n\nDone.' }),
    ])]));

    expect(tools.map((value) => value.agentId)).toEqual(['agent-1', 'agent-2']);
  });

  it('merges adjacent text and reasoning items and spans the reasoning time of both', () => {
    const reasoning = (id: string, startedAt: string, durationMs: number): ConversationItem => ({
      type: 'reasoning', item_id: id, status: 'ended', outcome: 'completed', step_index: 1, created_at: startedAt, started_at: startedAt, duration_ms: durationMs, text: id,
    });
    const [, assistant] = project([turn(0, [
      opener('p0', 'think'),
      reasoning('r0', '2026-01-01T00:00:00.000Z', 1000),
      reasoning('r1', '2026-01-01T00:00:02.000Z', 1000),
      answer('a0', 'one'),
      answer('a1', 'two', 'running'),
    ], { duration_ms: 4000, ended_at: '2026-01-01T00:00:04.000Z' })]);

    expect(assistant?.blocks).toEqual([
      { kind: 'thinking', thinking: 'r0\nr1', startedAt: '2026-01-01T00:00:00.000Z', durationMs: 3000 },
      { kind: 'text', text: 'one' },
      { kind: 'text', text: 'two', streaming: true },
    ]);
    expect(assistant).toMatchObject({ durationMs: 4000, endedAt: '2026-01-01T00:00:04.000Z' });
  });

  it('reads the state of a reply that spans turns from its last turn', () => {
    const [, reply] = project([
      turn(0, [opener('p0', 'go'), answer('a0', 'first')]),
      turn(1, [answer('a1', 'more', 'running')], running),
    ]);

    expect(reply).toMatchObject({ daemonTurnId: 1, forkTurnIndex: 2, daemonTurnState: 'running', sourceTurnId: 't1' });
  });

  it('reads turn continuation from the last turn of each assistant reply', () => {
    const turns = project([
      turn(0, [opener('p0', 'first'), answer('a0', 'partial')], { continuation: 'turn' }),
      turn(1, [opener('p1', 'redirect'), answer('a1', 'done')], { continuation: 'none' }),
      turn(2, [opener('p2', 'wait for task'), answer('a2', 'waiting')], { continuation: 'background' }),
      turn(3, [opener('p3', 'legacy'), answer('a3', 'legacy reply')]),
      turn(4, [opener('p4', 'spanning'), tool('c0')], { continuation: 'turn' }),
      turn(5, [answer('a5', 'after notification')], { continuation: 'none' }),
    ]);

    expect(turns[1]).toMatchObject({ daemonTurnId: 1, daemonTurnContinuation: 'turn' });
    expect(turns[3]).toMatchObject({ daemonTurnId: 2, daemonTurnContinuation: 'none' });
    expect(turns[5]).toMatchObject({ daemonTurnId: 3, daemonTurnContinuation: 'background' });
    expect(turns[7]?.daemonTurnContinuation).toBeUndefined();
    expect(turns[9]).toMatchObject({ daemonTurnId: 5, forkTurnIndex: 6, daemonTurnContinuation: 'none' });
  });

  it('associates feedback with the body-producing turn when a later turn has only activity', () => {
    const [, reply] = project([
      turn(0, [opener('p0', 'go'), answer('a0', 'the answer')]),
      turn(1, [tool('follow-up-tool')]),
    ]);

    expect(reply).toMatchObject({ sourceTurnId: 't0', forkTurnIndex: 2 });
  });

  it('carries the request debug of an item onto its block and keeps both when blocks merge', () => {
    const [, assistant] = project([turn(0, [
      opener('p0', 'go'),
      { ...answer('a0', 'one'), debug: { finish_reason: 'length' } },
      { ...answer('a1', 'two'), step_index: 2, debug: { finish_reason: 'end_turn', timing: { first_token_ms: 300 } } },
      tool('c0'),
    ])]);

    expect(assistant?.blocks?.map((block) => [block.kind, block.debug])).toEqual([
      ['text', [{ finish_reason: 'length' }, { finish_reason: 'end_turn', timing: { first_token_ms: 300 } }]],
      ['tool', undefined],
    ]);
  });

  it('moves the request debug of a hidden empty reply part onto the visible block of the same step', () => {
    const [, assistant] = project([turn(0, [
      opener('p0', 'go'),
      tool('c0', { debug: { finish_reason: 'tool_use' } }),
      { ...reasoning('r1', 'plan'), step_index: 2 },
      { ...answer('a1', 'the answer'), step_index: 2 },
      { ...answer('a2', ''), step_index: 2, debug: { finish_reason: 'end_turn', timing: { first_token_ms: 300 } } },
      { ...answer('a3', ''), step_index: 3, debug: { finish_reason: 'error' } },
    ])]);

    expect(assistant?.blocks?.map((block) => [block.kind, block.debug])).toEqual([
      ['tool', [{ finish_reason: 'tool_use' }]],
      ['thinking', undefined],
      ['text', [{ finish_reason: 'end_turn', timing: { first_token_ms: 300 } }]],
    ]);
  });

  it('carries the note the model received after a tool result onto the projected tool', () => {
    const [noted, plain] = toolsOf(project([turn(0, [
      opener('p0', 'list'),
      tool('c0', { note: '<system-reminder>Output truncated to 100 lines.</system-reminder>' }),
      tool('c1'),
    ])]));

    expect(noted?.note).toBe('<system-reminder>Output truncated to 100 lines.</system-reminder>');
    expect(plain?.note).toBeUndefined();
  });

  it('renders a pending prompt bubble from the submitted parts', () => {
    const bubble = pendingPromptTurn({
      id: 'msg_opt_1',
      sessionId: 'session-1',
      role: 'user',
      createdAt: AT,
      content: [
        { type: 'text', text: 'see [notes](kimi-code-composer://attachments/1)' },
        { type: 'file', fileId: 'f_doc', name: 'notes.md', mediaType: 'text/markdown', size: 4 },
        { type: 'image', source: { kind: 'sessionMedia', fileId: 'f_img' } },
      ],
      metadata: { 'kimiWeb.promptId': 'p_new', 'kimiWeb.steered': true, 'kimiWeb.steerPhase': 'accepted' },
    }, 3, { sessionId: 'session-1', getFileUrl: (id) => `/files/${id}`, getSessionMediaUrl: (sid, id) => `/sessions/${sid}/media/${id}` });

    expect(bubble).toMatchObject({ no: 3, steered: true, steerPhase: 'accepted', promptIds: ['p_new'] });
    expect(bubble.undoTurnId).toBeUndefined();
    expect(bubble.attachments).toEqual([
      { kind: 'image', url: '/sessions/session-1/media/f_img', fileId: 'f_img', sessionId: 'session-1', mediaOrdinal: 1 },
    ]);
    expect(bubble.inlineAttachments?.[0]).toMatchObject({ kind: 'file', url: '/files/f_doc', size: 4 });
  });

  it('keeps selected skill paths on pending prompt bubbles', () => {
    const base = { sessionId: 's', role: 'user' as const, createdAt: AT, content: [] };
    const single = pendingPromptTurn({
      ...base,
      id: 'single',
      metadata: {
        origin: {
          kind: 'skill_activation',
          skillName: 'review',
          skillPath: '/work/B/review/SKILL.md',
          skillArgs: 'src',
        },
      },
    }, 1, { sessionId: 's' });
    const bundled = pendingPromptTurn({
      ...base,
      id: 'bundled',
      metadata: {
        origin: {
          kind: 'user',
          skillActivations: [
            { skillName: 'review', skillPath: '/work/A/review/SKILL.md' },
            { skillName: 'review', skillPath: '/work/B/review/SKILL.md' },
          ],
        },
      },
    }, 2, { sessionId: 's' });

    expect(single.skillActivation).toEqual({ name: 'review', path: '/work/B/review/SKILL.md', args: 'src' });
    expect(bundled.skillActivations).toEqual([
      { name: 'review', path: '/work/A/review/SKILL.md', args: undefined },
      { name: 'review', path: '/work/B/review/SKILL.md', args: undefined },
    ]);
  });

  it('reuses the projection of untouched segments', () => {
    const projector = createConversationProjector();
    const options = { sessionId: 's' };
    const earlier = turn(0, [opener('p0', 'one'), answer('a0', 'first')]);
    const before = projector([earlier, turn(1, [opener('p1', 'two'), answer('a1', 'x', 'running')], running)], options);
    const after = projector([earlier, turn(1, [opener('p1', 'two'), answer('a1', 'xy', 'running')], running)], options);
    expect(after[0]).toBe(before[0]);
    expect(after[1]).toBe(before[1]);
    expect(after[3]).not.toBe(before[3]);
  });

  it('projects a continuation turn without an opener user_message cleanly without an empty user bubble', () => {
    const turns = project([
      turn(0, [opener('p0', 'start work'), answer('a0', 'partial output')], {
        outcome: 'interrupted',
        end_reason: 'user_cancelled',
      }),
      turn(1, [answer('a1', 'resumed output')]),
    ]);
    expect(turns.map((entry) => entry.role)).toEqual(['user', 'assistant']);
    expect(turns[1]?.text).toBe('partial output\nresumed output');
  });

  describe('streaming thinking clock', () => {
    const DAEMON_AT = '2026-01-01T00:00:00.000Z';
    const LOCAL_AT = '2026-01-01T00:00:30.000Z';

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(LOCAL_AT);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('starts running reasoning from the local first-seen time instead of a skewed daemon clock', () => {
      const projector = createConversationProjector();
      const options = { sessionId: 's' };
      const behind = projector([
        turn(0, [opener('p0', 'hi'), reasoning('r0', 'thinking', 'running', { started_at: DAEMON_AT })], running),
      ], options);
      expect(behind[1]?.blocks).toEqual([
        { kind: 'thinking', thinking: 'thinking', streaming: true, startedAt: LOCAL_AT, durationMs: undefined },
      ]);

      vi.setSystemTime('2026-01-01T00:00:31.000Z');
      const ahead = projector([
        turn(0, [opener('p1', 'hi again'), reasoning('r1', 'thinking ahead', 'running', { started_at: '2026-01-01T00:02:00.000Z' })], running),
      ], options);
      expect(ahead[1]?.blocks).toEqual([
        { kind: 'thinking', thinking: 'thinking ahead', streaming: true, startedAt: '2026-01-01T00:00:31.000Z', durationMs: undefined },
      ]);
    });

    it('keeps the first local start across deltas, adjacent streaming merges, and session switches', () => {
      const projector = createConversationProjector();
      const options = { sessionId: 's' };
      const first = projector([
        turn(0, [opener('p0', 'hi'), reasoning('r0', 'one', 'running', { started_at: DAEMON_AT })], running),
      ], options);
      expect(first[1]?.blocks?.[0]).toMatchObject({ startedAt: LOCAL_AT, thinking: 'one', streaming: true });

      vi.setSystemTime('2026-01-01T00:00:32.000Z');
      const merged = projector([
        turn(0, [
          opener('p0', 'hi'),
          reasoning('r0', 'one and a half', 'running', { started_at: DAEMON_AT }),
          reasoning('r1', 'two', 'running', { started_at: '2026-01-01T00:00:02.000Z' }),
        ], running),
      ], options);
      expect(merged[1]?.blocks).toEqual([
        { kind: 'thinking', thinking: 'one and a half\ntwo', streaming: true, startedAt: LOCAL_AT, durationMs: undefined },
      ]);

      vi.setSystemTime('2026-01-01T00:00:35.000Z');
      projector([
        turn(0, [opener('other', 'other'), reasoning('r9', 'elsewhere', 'running', { started_at: DAEMON_AT })], running),
      ], { sessionId: 'other' });
      const back = projector([
        turn(0, [
          opener('p0', 'hi'),
          reasoning('r0', 'one and a half plus', 'running', { started_at: DAEMON_AT }),
          reasoning('r1', 'two', 'running', { started_at: '2026-01-01T00:00:02.000Z' }),
        ], running),
      ], options);
      expect(back[1]?.blocks).toEqual([
        { kind: 'thinking', thinking: 'one and a half plus\ntwo', streaming: true, startedAt: LOCAL_AT, durationMs: undefined },
      ]);
    });

    it('switches ended reasoning back to daemon durationMs and forgets ended or removed items', () => {
      const projector = createConversationProjector();
      const options = { sessionId: 's' };
      projector([
        turn(0, [opener('p0', 'hi'), reasoning('r0', 'one', 'running', { started_at: DAEMON_AT })], running),
      ], options);

      vi.setSystemTime('2026-01-01T00:00:40.000Z');
      const ended = projector([
        turn(0, [
          opener('p0', 'hi'),
          reasoning('r0', 'one', 'ended', { started_at: DAEMON_AT, duration_ms: 2500 }),
          reasoning('r1', 'two', 'ended', { started_at: '2026-01-01T00:00:03.000Z', duration_ms: 4000 }),
        ]),
      ], options);
      expect(ended[1]?.blocks).toEqual([
        { kind: 'thinking', thinking: 'one\ntwo', startedAt: DAEMON_AT, durationMs: 7000 },
      ]);

      vi.setSystemTime('2026-01-01T00:00:45.000Z');
      const replayed = projector([
        turn(0, [
          opener('p0', 'hi'),
          reasoning('r0', 'one', 'ended', { started_at: DAEMON_AT, duration_ms: 2500 }),
          reasoning('r2', 'fresh', 'running', { started_at: '2026-01-01T00:00:10.000Z' }),
        ], running),
      ], options);
      expect(replayed[1]?.blocks).toEqual([
        { kind: 'thinking', thinking: 'one', startedAt: DAEMON_AT, durationMs: 2500 },
        { kind: 'thinking', thinking: 'fresh', streaming: true, startedAt: '2026-01-01T00:00:45.000Z', durationMs: undefined },
      ]);

      projector([], options);
      vi.setSystemTime('2026-01-01T00:01:00.000Z');
      const restarted = projector([
        turn(0, [opener('p0', 'hi'), reasoning('r2', 'restarted', 'running', { started_at: '2026-01-01T00:00:10.000Z' })], running),
      ], options);
      expect(restarted[1]?.blocks).toEqual([
        { kind: 'thinking', thinking: 'restarted', streaming: true, startedAt: '2026-01-01T00:01:00.000Z', durationMs: undefined },
      ]);
    });

    it('resets the local anchor when a retry replaces a running reasoning item with the same id', () => {
      const projector = createConversationProjector();
      const options = { sessionId: 's' };
      const first = projector([
        turn(0, [opener('p0', 'hi'), reasoning('s1:0', 'first attempt', 'running', { started_at: DAEMON_AT })], running),
      ], options);
      expect(first[1]?.blocks).toEqual([
        { kind: 'thinking', thinking: 'first attempt', streaming: true, startedAt: LOCAL_AT, durationMs: undefined },
      ]);

      vi.setSystemTime('2026-01-01T00:00:50.000Z');
      const retried = projector([
        turn(0, [opener('p0', 'hi'), reasoning('s1:0', 'second attempt', 'running', { started_at: '2026-01-01T00:00:15.000Z' })], running),
      ], options);
      expect(retried[1]?.blocks).toEqual([
        { kind: 'thinking', thinking: 'second attempt', streaming: true, startedAt: '2026-01-01T00:00:50.000Z', durationMs: undefined },
      ]);

      vi.setSystemTime('2026-01-01T00:00:52.000Z');
      const continued = projector([
        turn(0, [opener('p0', 'hi'), reasoning('s1:0', 'second attempt continues', 'running', { started_at: '2026-01-01T00:00:15.000Z' })], running),
      ], options);
      expect(continued[1]?.blocks).toEqual([
        { kind: 'thinking', thinking: 'second attempt continues', streaming: true, startedAt: '2026-01-01T00:00:50.000Z', durationMs: undefined },
      ]);
    });

    it('releases live thinking anchors when a session is forgotten', () => {
      const projector = createConversationProjector();
      const options = { sessionId: 's' };
      projector([
        turn(0, [opener('p0', 'hi'), reasoning('s1:0', 'thinking', 'running', { started_at: DAEMON_AT })], running),
      ], options);

      projector.forget('s');
      vi.setSystemTime('2026-01-01T00:00:45.000Z');
      const reopened = projector([
        turn(0, [opener('p0', 'hi'), reasoning('s1:0', 'thinking again', 'running', { started_at: DAEMON_AT })], running),
      ], options);
      expect(reopened[1]?.blocks).toEqual([
        { kind: 'thinking', thinking: 'thinking again', streaming: true, startedAt: '2026-01-01T00:00:45.000Z', durationMs: undefined },
      ]);
    });
  });
});

describe('model context in the debug projection', () => {
  const context = (
    id: string,
    source: ModelContextItem['source'],
    text: string,
    extra: Partial<ModelContextItem> = {},
  ): ModelContextItem => ({ type: 'model_context', item_id: id, status: 'ended', created_at: AT, source, text, ...extra });
  const debugProject = (turns: ConversationTurn[], debugContext = true): ChatTurn[] =>
    conversationToTurns(turns, { sessionId: 'session-1', debugContext });
  const cueIds = (cues: readonly { readonly id: string }[] | undefined): string[] => (cues ?? []).map((cue) => cue.id);
  const contextBlocks = (chat: ChatTurn | undefined): string[] =>
    (chat?.blocks ?? []).flatMap((block) => (block.kind === 'context' ? [block.cue.id] : []));

  it('places model context before and after the user message it surrounds and inside the reply', () => {
    const tools = [{ name: 'Lookup', description: 'Look up a value.', parameters: {} }];
    const turns = debugProject([
      turn(0, [
        context('ctx_0', 'reminder', 'session start', { name: 'session_start' }),
        opener('p0', 'hello'),
        context('ctx_1', 'skill', 'skill body', { name: 'review', path: '/home/example/skills/review' }),
        answer('a0', 'loading'),
        context('ctx_2', 'tool_schema', '<tools_added>Lookup</tools_added>', { tools }),
        answer('a1', 'done'),
      ]),
      turn(1, [context('ctx_3', 'reminder', 'next turn'), opener('p1', 'again'), answer('a2', 'ok')]),
    ]);

    expect(turns.map((chat) => chat.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    const [user0, reply0, user1, reply1] = turns;
    expect(cueIds(user0?.contextBefore)).toEqual(['ctx_0']);
    expect(user0?.contextAfter).toEqual([
      { id: 'ctx_1', kind: 'skill', name: 'review', path: '/home/example/skills/review', text: 'skill body' },
    ]);
    expect(reply0?.blocks?.map((block) => block.kind)).toEqual(['text', 'context', 'text']);
    expect(reply0?.blocks?.[1]).toMatchObject({ kind: 'context', cue: { id: 'ctx_2', kind: 'tool_schema', tools } });
    expect(cueIds(user1?.contextBefore)).toEqual(['ctx_3']);
    expect(user1?.contextAfter).toBeUndefined();
    expect(contextBlocks(reply1)).toEqual([]);
  });

  it('shows the text behind slash skills, hooks and hidden openers as cues only in debug mode', () => {
    const turns = [
      turn(0, [
        opener('k0', 'User activated the skill review', { origin: { kind: 'skill', name: 'review', path: '/home/example/skills/review', args: '--deep' } }),
        answer('a0', 'reviewed'),
      ]),
      turn(1, [opener('h1', 'hook output', { prompt_ids: [], origin: { kind: 'hook', hook_event: 'SessionStart' } }), answer('a1', 'after hook')]),
      turn(2, [
        opener('r2', '', { prompt_ids: [], origin: { kind: 'retry' } }),
        context('ctx_0', 'trigger', 'retry the previous request', { name: 'retry' }),
        answer('a2', 'after retry'),
      ]),
    ];

    const debug = debugProject(turns);
    expect(debug.map((chat) => chat.role)).toEqual(['user', 'assistant', 'assistant', 'assistant']);
    expect(debug[0]).toMatchObject({
      text: '--deep',
      contextAfter: [{ id: 'k0:context', kind: 'skill', name: 'review', text: 'User activated the skill review' }],
    });
    expect(contextBlocks(debug[2])).toEqual(['h1:context']);
    expect(debug[2]?.blocks?.[0]).toMatchObject({ cue: { kind: 'hook', name: 'SessionStart', text: 'hook output' } });
    expect(contextBlocks(debug[3])).toEqual(['ctx_0']);

    const plain = debugProject(turns, false);
    expect(plain.map((chat) => [chat.role, chat.text])).toEqual([
      ['user', '--deep'],
      ['assistant', 'reviewed'],
      ['assistant', 'after hook'],
      ['assistant', 'after retry'],
    ]);
    expect(plain.flatMap((chat) => [...cueIds(chat.contextBefore), ...cueIds(chat.contextAfter), ...contextBlocks(chat)])).toEqual([]);
  });

  it('keeps reusing the projection of untouched segments whose turns open with model context', () => {
    const projector = createConversationProjector();
    const options = { sessionId: 's', debugContext: true };
    const earlier = turn(0, [context('ctx_0', 'reminder', 'first'), opener('p0', 'one'), answer('a0', 'first')]);
    const later = (text: string): ConversationTurn =>
      turn(1, [context('ctx_1', 'reminder', 'second'), opener('p1', 'two'), answer('a1', text, 'running')], running);

    const before = projector([earlier, later('x')], options);
    const after = projector([earlier, later('xy')], options);

    expect(after[0]).toBe(before[0]);
    expect(after[1]).toBe(before[1]);
    expect(after[3]).not.toBe(before[3]);
    expect(projector([earlier, later('xy')], { ...options, debugContext: false })[0]).not.toBe(after[0]);
  });
});

const at = (seconds: number): string => new Date(Date.parse(AT) + seconds * 1000).toISOString();

const steer = (id: string, text: string, extra: Partial<UserMessageItem> = {}): UserMessageItem =>
  opener(id, text, { placement: 'steer', ...extra });

const notice = (id: string, extra: Partial<NotificationItem> = {}): NotificationItem => ({
  type: 'notification',
  item_id: id,
  status: 'ended',
  outcome: 'completed',
  created_at: AT,
  notification_id: id,
  notification_type: 'task.completed',
  source: { kind: 'background_task', id: 'b1' },
  title: 'Done',
  body: 'done',
  severity: 'info',
  ...extra,
});

const compaction = (id: string, extra: Record<string, unknown> = {}): ConversationItem => ({
  type: 'system',
  kind: 'compaction',
  item_id: id,
  status: 'ended',
  outcome: 'completed',
  created_at: AT,
  trigger: 'auto',
  ...extra,
});

const finalTexts = (chat: ChatTurn | undefined): string[] =>
  (chat?.blocks ?? []).flatMap((block) => (block.kind === 'text' && block.final === true ? [block.text] : []));

describe('reply boundaries', () => {
  it('reports no failure for a turn that is running, succeeded, or failed without details', () => {
    const error = { code: 'provider.api_error', message: 'boom' };
    expect(conversationTurnError(undefined)).toBeUndefined();
    expect(conversationTurnError(turn(0, [], { status: 'running', outcome: 'failed', error }))).toBeUndefined();
    expect(conversationTurnError(turn(0, [], { outcome: 'interrupted', error }))).toBeUndefined();
    expect(conversationTurnError(turn(0, [], { outcome: 'failed' }))).toBeUndefined();
    expect(conversationTurnError(turn(0, [], { outcome: 'failed', error }))).toMatchObject(error);
  });

  it('keeps a reply row for a goal that has not answered yet and drops it once something else follows in the turn', () => {
    const start = opener('g0', 'Continue', { prompt_ids: [], origin: { kind: 'goal' } });

    const waiting = project([turn(0, [start], running)]);
    expect(waiting.map((chat) => chat.role)).toEqual(['goal', 'assistant']);
    expect(waiting[1]).toMatchObject({ text: '', daemonTurnState: 'running' });
    expect(waiting[1]?.blocks).toBeUndefined();
    expect(waiting[1]?.thinking).toBeUndefined();
    expect(waiting[1]?.tools).toBeUndefined();

    expect(project([turn(0, [start, steer('p1', 'stop')], running)]).map((chat) => chat.role)).toEqual(['goal', 'user']);
    expect(project([turn(0, [start, compaction('c1')], running)]).map((chat) => chat.role)).toEqual(['goal', 'compaction']);
    const cron = { kind: 'cron', job_id: 'j', schedule: '* * * * *', recurring: true, coalesced_count: 1, stale: false } as const;
    expect(project([turn(0, [start, steer('r1', 'run', { prompt_ids: [], origin: cron })], running)]).map((chat) => chat.role)).toEqual(['goal', 'cron']);
    expect(project([turn(0, [start, steer('g1', 'Again', { prompt_ids: [], origin: { kind: 'goal' } })], running)]).map((chat) => chat.role))
      .toEqual(['goal', 'goal', 'assistant']);
  });

  it('numbers replies and feedback by the engine turns, skipping turns that have no number', () => {
    const [, reply] = project([
      turn(0, [opener('p0', 'go'), answer('a0', 'first')]),
      turn(1, [answer('a1', 'more')], { turn_number: undefined, continuation: 'background' }),
    ]);

    expect(reply).toMatchObject({ daemonTurnId: 1, forkTurnIndex: 1, daemonTurnState: 'completed' });
    expect(reply?.daemonTurnContinuation).toBeUndefined();
  });

  it('counts every row once and leaves a compaction divider out of the numbering', () => {
    const turns = project([
      turn(0, [opener('p0', 'one'), answer('a0', 'first')]),
      turn(1, [compaction('c0')], { kind: 'system', turn_number: undefined }),
      turn(2, [opener('p2', 'run', { prompt_ids: [], origin: { kind: 'cron', job_id: 'j', schedule: '* * * * *', recurring: true, coalesced_count: 1, stale: false } }), answer('a2', 'second')]),
      turn(3, [opener('p3', 'three'), answer('a3', 'third')]),
    ]);

    expect(turns.filter((chat) => chat.role !== 'compaction').map((chat) => [chat.role, chat.no])).toEqual([
      ['user', 1], ['assistant', 2], ['cron', 3], ['assistant', 4], ['user', 5], ['assistant', 6],
    ]);
  });

  it('shows a user message that carries only attachments or only skills and nothing for an empty one', () => {
    const turns = project([
      turn(0, [opener('p0', '', { attachments: [{ kind: 'image', url: 'data:image/png;base64,AAAA', ordinal: 1 }] }), answer('a0', 'a picture')]),
      turn(1, [opener('p1', '', { skills: [{ name: 'review' }] }), answer('a1', 'reviewed')]),
      turn(2, [opener('p2', ''), answer('a2', 'nothing asked')]),
    ]);

    expect(turns.filter((chat) => chat.role === 'user').map((chat) => chat.id)).toEqual(['p0', 'p1']);
    expect(turns.at(-1)?.text).toBe('nothing asked');
  });

  it.each([
    { name: 'hook', origin: { kind: 'hook', hook_event: 'Stop' } as const },
    { name: 'system', origin: { kind: 'system' } as const },
  ])('ends the reply at a hidden $name opener but not at one injected into the running turn', ({ origin }) => {
    const hidden = { prompt_ids: [], origin };
    const split = project([
      turn(0, [opener('p0', 'go'), answer('a0', 'first')]),
      turn(1, [opener('h1', '', hidden), answer('a1', 'second')]),
    ]);
    expect(split.map((chat) => [chat.role, chat.text])).toEqual([['user', 'go'], ['assistant', 'first'], ['assistant', 'second']]);

    const joined = project([turn(0, [opener('p0', 'go'), answer('a0', 'first'), steer('h1', '', hidden), answer('a1', 'second')])]);
    expect(joined.map((chat) => [chat.role, chat.text])).toEqual([['user', 'go'], ['assistant', 'first\nsecond']]);
    expect(finalTexts(joined[1])).toEqual([]);
  });

  it('shows a system message that carries only an attachment', () => {
    const [user] = project([turn(0, [opener('s0', '', {
      prompt_ids: [], origin: { kind: 'system' }, attachments: [{ kind: 'image', url: 'data:image/png;base64,AAAA', ordinal: 1 }],
    })])]);

    expect(user).toMatchObject({ role: 'user', attachments: [{ kind: 'image', url: 'data:image/png;base64,AAAA' }] });
  });

  it('settles the answer given before a notification that starts a new round', () => {
    const between = project([turn(0, [
      opener('p0', 'go'),
      answer('a0', 'Waiting for the build.'),
      notice('n0'),
      { ...answer('a1', 'The build passed.'), step_index: 2 },
    ])]);
    expect(finalTexts(between[1])).toEqual(['Waiting for the build.']);

    const atTheEnd = project([turn(0, [opener('p0', 'go'), answer('a0', 'Waiting for the build.'), notice('n0')])]);
    expect(finalTexts(atTheEnd[1])).toEqual(['Waiting for the build.']);

    const twoAtOnce = project([turn(0, [
      opener('p0', 'go'), answer('a0', 'Waiting for the build.'), notice('n0'), notice('n1'), { ...answer('a1', 'Both passed.'), step_index: 2 },
    ])]);
    expect(finalTexts(twoAtOnce[1])).toEqual(['Waiting for the build.']);

    for (const followUp of [[notice('n0'), answer('a1', 'Passed.')], [notice('n0')]]) {
      const nextTurn = project([turn(0, [opener('p0', 'go'), answer('a0', 'Waiting for the build.')]), turn(1, followUp)]);
      expect(finalTexts(nextTurn[1])).toEqual(['Waiting for the build.']);
    }
  });

  it('keeps a text open when a notification lands inside the step that goes on to call a tool', () => {
    const [, reply] = project([turn(0, [
      opener('p0', 'go'),
      answer('a0', 'Let me look.'),
      notice('n0'),
      notice('n1'),
      tool('c0'),
    ])]);

    expect(reply?.blocks?.map((block) => block.kind)).toEqual(['text', 'notification', 'notification', 'tool']);
    expect(finalTexts(reply)).toEqual([]);
  });

  it('starts a reply of its own for a notification nobody was answering', () => {
    const turns = project([turn(0, [notice('n0', { created_at: at(5) }), answer('a0', 'The build passed.')])]);

    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ id: 'n0', role: 'assistant', createdAt: at(5), text: 'The build passed.' });
    expect(finalTexts(turns[0])).toEqual([]);
  });

  it('does not take blank text for the answer', () => {
    const [, reply] = project([
      turn(0, [opener('p0', 'go'), answer('a0', 'The answer.')]),
      turn(1, [tool('c1'), { ...answer('a1', ' \n'), step_index: 2 }]),
    ]);

    expect(reply).toMatchObject({ sourceTurnId: 't0', sourceReplyId: 'a0' });
  });
});

describe('reply timing', () => {
  const live = (items: ConversationItem[], extra: Partial<ConversationTurnHeader> = {}): ChatTurn | undefined =>
    project([turn(0, [opener('p0', 'go'), ...items], { ...running, ...extra })])[1];

  it('ends a reply at its latest text or reasoning while the turn is still running', () => {
    expect(live([answer('a0', 'first')])?.endedAt).toBeUndefined();
    expect(live([reasoning('r0', 'thinking')])?.endedAt).toBeUndefined();
    expect(live([answer('a0', 'first'), { ...answer('a1', 'second'), created_at: at(4) }])?.endedAt).toBe(at(4));
    expect(live([answer('a0', 'first'), reasoning('r1', 'thinking', 'ended', { created_at: at(3) })])?.endedAt).toBe(at(3));
  });

  it('ends a reply at the end of its latest tool call, or at its start while the tool runs', () => {
    const started = { started_at: at(2) };
    expect(live([tool('c0', { ...started, ended_at: at(5) })])?.endedAt).toBe(at(5));
    expect(live([tool('c0', started)], { steps: [{ index: 1, outcome: 'completed', started_at: AT, ended_at: at(7) }] })?.endedAt).toBe(at(7));
    expect(live([tool('c0', started)], { steps: [{ index: 2, outcome: 'completed', started_at: AT, ended_at: at(7) }] })?.endedAt).toBe(at(2));
    expect(live([tool('c0', { ...running, ...started, output: undefined })])?.endedAt).toBe(at(2));
  });

  it('keeps the time of the parts when the turn reports no duration or end of its own', () => {
    const [, reply] = project([
      turn(0, [opener('p0', 'go'), answer('a0', 'first'), { ...answer('a1', 'second'), created_at: at(4) }], { duration_ms: 9000 }),
      turn(1, [notice('n0')], { duration_ms: 1, ended_at: at(20) }),
    ]);

    expect(reply).toMatchObject({ durationMs: 9000, endedAt: at(4) });
  });

  it.each([
    { name: 'the second part starts later', a: { started_at: at(0), duration_ms: 1000 }, b: { started_at: at(2), duration_ms: 1000 }, startedAt: at(0), durationMs: 3000 },
    { name: 'the second part starts and ends inside the first', a: { started_at: at(0), duration_ms: 9000 }, b: { started_at: at(2), duration_ms: 1000 }, startedAt: at(0), durationMs: 9000 },
    { name: 'the parts arrive out of order', a: { started_at: at(5), duration_ms: 1000 }, b: { started_at: at(2), duration_ms: 1000 }, startedAt: at(2), durationMs: 4000 },
    { name: 'the first part has no start', a: { started_at: undefined, duration_ms: 500 }, b: { started_at: at(2), duration_ms: 1000 }, startedAt: at(2), durationMs: 1000 },
    { name: 'the second part has no start', a: { started_at: at(0), duration_ms: 1000 }, b: { started_at: undefined, duration_ms: undefined }, startedAt: at(0), durationMs: 1000 },
    { name: 'one part has no duration yet', a: { started_at: at(0), duration_ms: 1000 }, b: { started_at: at(2), duration_ms: undefined }, startedAt: at(0), durationMs: undefined },
    { name: 'neither part has a start', a: { started_at: undefined, duration_ms: 1000 }, b: { started_at: undefined, duration_ms: 1000 }, startedAt: undefined, durationMs: undefined },
  ])('spans merged reasoning when $name', ({ a, b, startedAt, durationMs }) => {
    const [, reply] = project([turn(0, [
      opener('p0', 'think'),
      reasoning('r0', 'one', 'ended', a as Partial<ReasoningItem>),
      reasoning('r1', 'two', 'ended', b as Partial<ReasoningItem>),
    ])]);

    expect(reply?.blocks).toEqual([{ kind: 'thinking', thinking: 'one\ntwo', startedAt, durationMs }]);
  });

  it('shows no block for reasoning or text that is still empty', () => {
    const reply = live([reasoning('r0', '', 'running'), answer('a0', 'hi'), answer('a1', '', 'running')]);

    expect(reply?.blocks).toEqual([{ kind: 'text', text: 'hi' }]);
    expect(reply?.thinking).toBeUndefined();
  });
});

describe('incremental projection', () => {
  const options = { sessionId: 's' };
  const first = turn(0, [opener('p0', 'one'), answer('a0', 'first')]);
  const second = turn(1, [opener('p1', 'two'), answer('a1', 'second')]);

  it('drops the rows of turns that were undone and returns the same rows when nothing changed', () => {
    const projector = createConversationProjector();
    const all = projector([first, second], options);

    expect(projector([first, second], options)).toBe(all);
    expect(projector([first], options).map((chat) => chat.id)).toEqual(['p0', 'a0']);
    expect(projector([], options)).toEqual([]);
  });

  it('follows a turn that continues the last reply while it starts, grows, ends and is undone', () => {
    const projector = createConversationProjector();
    projector([first, second], options);

    expect(projector([first, second, turn(2, [], running)], options).at(-1)).toMatchObject({ id: 'a1', text: 'second' });
    expect(projector([first, second, turn(2, [answer('a2', 'thi')], running)], options).at(-1)).toMatchObject({ id: 'a1', text: 'second\nthi' });
    expect(projector([first, second, turn(2, [answer('a2', 'third')])], options).at(-1)).toMatchObject({ id: 'a1', text: 'second\nthird' });
    expect(projector([first, second], options).at(-1)).toMatchObject({ id: 'a1', text: 'second' });
  });

  it('renumbers the rows already shown when an older page is put in front', () => {
    const projector = createConversationProjector();
    expect(projector([second], options).map((chat) => chat.no)).toEqual([1, 2]);

    expect(projector([first, second], options).map((chat) => chat.no)).toEqual([1, 2, 3, 4]);
  });

  it.each([
    { name: 'the session', next: { sessionId: 'other' }, seen: (chat: ChatTurn | undefined) => chat?.sessionId, expected: 'other' },
    { name: 'the file address', next: { getFileUrl: (id: string) => `/new/${id}` }, seen: (chat: ChatTurn | undefined) => chat?.attachments?.[0]?.url, expected: '/new/f_doc' },
    { name: 'the media address', next: { getSessionMediaUrl: (sid: string, id: string) => `/new/${sid}/${id}` }, seen: (chat: ChatTurn | undefined) => chat?.attachments?.[1]?.url, expected: '/new/s/f_img' },
    { name: 'swarm mode', next: { swarmMode: false }, seen: (chat: ChatTurn | undefined) => chat?.tools, expected: undefined },
  ])('projects unchanged turns again when $name changes', ({ next, seen, expected }) => {
    const projector = createConversationProjector();
    const base = { ...options, getFileUrl: (id: string) => `/old/${id}`, getSessionMediaUrl: (sid: string, id: string) => `/old/${sid}/${id}`, swarmMode: true };
    const turns = [turn(0, [
      opener('p0', 'look', { attachments: [
        { kind: 'file', file_id: 'f_doc', name: 'notes.md', ordinal: 1 },
        { kind: 'image', file_id: 'f_img', ordinal: 2 },
      ] }),
      tool('swarm', { ...running, name: 'AgentSwarm', output: undefined }),
    ], running)];
    const row = next.sessionId !== undefined || next.swarmMode !== undefined ? 1 : 0;
    expect(seen(projector(turns, base)[row])).not.toEqual(expected);

    expect(seen(projector(turns, { ...base, ...next })[row])).toEqual(expected);
  });
});

describe('user bubbles', () => {
  it('tells a steer that reached the model from one still on its way', () => {
    const turns = project([turn(0, [
      opener('p0', 'go'),
      answer('a0', 'working'),
      steer('i1', 'also this', { prompt_ids: ['q1', 'q2'] }),
      steer('i2', 'and that', { prompt_ids: [] }),
    ])]);
    const users = turns.filter((chat) => chat.role === 'user');

    expect(users.map((chat) => [chat.text, chat.steered, chat.steerPhase, chat.promptIds])).toEqual([
      ['go', undefined, undefined, ['p0']],
      ['also this', true, 'injected', ['q1', 'q2']],
      ['and that', true, 'sending', ['p0']],
    ]);
  });

  it('leaves out what a plain message does not have', () => {
    const [user] = project([turn(0, [opener('p0', 'hello')])]);

    for (const field of ['clientMetadata', 'skillActivation', 'skillActivations', 'pluginCommand', 'attachments', 'inlineAttachments', 'steered'] as const) {
      expect(user?.[field], field).toBeUndefined();
    }
  });

  it('shows what the user typed after a plugin command, not the text the command expands to', () => {
    const origin = { kind: 'plugin_command', plugin_id: 'gh', command: 'pr' } as const;
    const [withArgs, withoutArgs] = project([
      turn(0, [opener('p0', 'expanded command text', { origin: { ...origin, args: '42' } })]),
      turn(1, [opener('p1', 'expanded command text', { origin })]),
    ]);

    expect(withArgs?.text).toBe('42');
    expect(withoutArgs?.text).toBe('');
  });

  it('keeps only the files the text does not link to and numbers media on its own', () => {
    const file = (name: string, ordinal: number) => ({ kind: 'file', file_id: name, name, ordinal }) as const;
    const image = (name: string, ordinal: number) => ({ kind: 'image', file_id: name, ordinal }) as const;
    const link = (target: string) => `[x](kimi-code-composer://attachments/${target})`;
    const attachments = [image('i1', 1), file('f1', 2), file('f2', 3), image('i2', 4)];
    const bubble = (text: string) => project([turn(0, [opener('p0', text, { attachments })])])[0];

    const linkedFile = bubble(`see ${link('2')}`);
    expect(linkedFile?.attachments?.map((value) => value.fileId)).toEqual(['i1', 'f1', 'i2']);
    expect(linkedFile?.inlineAttachments?.map((value) => [value.fileId, value.mediaOrdinal])).toEqual([
      ['i1', 1], ['f1', undefined], ['f2', undefined], ['i2', 2],
    ]);
    const linkedMedia = bubble(`see ${link('m2')}`);
    expect(linkedMedia?.attachments?.map((value) => value.fileId)).toEqual(['i1', 'f1', 'f2', 'i2']);
    expect(linkedMedia?.inlineAttachments).toHaveLength(4);
    const oneOfTwo = bubble(`see ${link('1')} and ${link('9')}`);
    expect(oneOfTwo?.attachments?.map((value) => value.fileId)).toEqual(['i1', 'f2', 'i2']);

    for (const missing of [link('3'), link('m3')]) {
      expect(bubble(`see ${missing}`)?.attachments).toHaveLength(4);
      expect(bubble(`see ${missing}`)?.inlineAttachments).toBeUndefined();
    }
  });

  it.each([
    { name: 'a link before a picture', text: (link: string) => `${link} ![a](b.png)`, linked: true },
    { name: 'a link after a picture', text: (link: string) => `![a](b.png) ${link}`, linked: true },
    { name: 'a link inside a picture', text: (link: string) => `![${link}](b.png)`, linked: false },
    { name: 'a link behind a picture inside a picture', text: (link: string) => `![a ![b](c.png) ${link}](d.png)`, linked: false },
    { name: 'a link inside a picture whose text has an escaped bracket', text: (link: string) => `![a \\] ${link}](b.png)`, linked: false },
    { name: 'a link inside what is no picture because its mark is escaped', text: (link: string) => `\\![a ${link}](b.png)`, linked: true },
    { name: 'a link behind a picture without an address', text: (link: string) => `![a]${link}`, linked: true },
    { name: 'a link behind a picture whose address never ends', text: (link: string) => `![a](b ${link}`, linked: true },
    { name: 'a link whose closing bracket is escaped', text: (link: string) => link.replace(']', '\\]'), linked: false },
  ])('takes $name for a mention of the file: $linked', ({ text, linked }) => {
    const attachments = [{ kind: 'file', file_id: 'f1', name: 'f1', ordinal: 1 } as const];
    const [bubble] = project([turn(0, [opener('p0', text('[x](kimi-code-composer://attachments/1)'), { attachments })])]);
    expect(bubble?.attachments === undefined).toBe(linked);
  });

  it('shows the attachments it can open and leaves out the rest', () => {
    const [user] = project([turn(0, [opener('p0', 'look', { attachments: [
      { kind: 'audio', file_id: 'f_voice', ordinal: 1 },
      { kind: 'image', ordinal: 2 },
      { kind: 'image', url: 'https://example.test/a.png', ordinal: 3 },
      { kind: 'image', file_id: 'f_img', ordinal: 4 },
      { kind: 'file', name: 'gone.txt', ordinal: 5 },
    ] })])]);

    expect(user?.attachments?.map(({ kind, url, fileId, sessionId }) => ({ kind, url, fileId, sessionId }))).toEqual([
      { kind: 'image', url: 'https://example.test/a.png', fileId: undefined, sessionId: undefined },
      { kind: 'image', url: '/sessions/session-1/media/f_img', fileId: 'f_img', sessionId: 'session-1' },
      { kind: 'file', url: '', fileId: undefined, sessionId: undefined },
    ]);
  });
});

describe('pending prompt bubbles', () => {
  const pending = (content: AppMessageContent[], metadata?: Record<string, unknown>, extra: Partial<AppMessage> = {}): ChatTurn =>
    pendingPromptTurn({ id: 'm1', sessionId: 'session-1', role: 'user', createdAt: AT, content, metadata, ...extra }, 1, {
      sessionId: 'session-1',
      getFileUrl: (id) => `/files/${id}`,
      getSessionMediaUrl: (sid, id) => `/sessions/${sid}/media/${id}`,
    });

  it('shows an ordinary message as typed, without a steer mark, skill or prompt id', () => {
    const bubble = pending([{ type: 'text', text: 'one' }, { type: 'thinking', thinking: 'hidden' }, { type: 'text', text: 'two' }]);

    expect(bubble.text).toBe('one\ntwo');
    for (const field of ['clientMetadata', 'steered', 'steerPhase', 'promptIds', 'skillActivation', 'skillActivations', 'attachments'] as const) {
      expect(bubble[field], field).toBeUndefined();
    }
  });

  it('keeps the composer content so that the message can be edited before the server echoes it', () => {
    const snapshot = { version: 1 };
    expect(pending([], { 'kimiWeb.composerSnapshot': snapshot }).clientMetadata).toEqual([{ kimi_code_composer: snapshot }]);
  });

  it('shows the arguments of a slash skill and falls back to sending for a steer without a phase', () => {
    const origin = { kind: 'skill_activation', skillName: 'review' };
    expect(pending([{ type: 'text', text: '/review src' }], { origin: { ...origin, skillArgs: 'src' } }).text).toBe('src');
    expect(pending([{ type: 'text', text: '/review' }], { origin }).text).toBe('');
    expect(pending([{ type: 'text', text: '/review' }], { origin: { kind: 'skill_activation' } }).skillActivation).toBeUndefined();
    expect(pending([], { 'kimiWeb.steered': true })).toMatchObject({ steered: true, steerPhase: 'sending' });
  });

  it('opens images and videos from wherever the composer kept them', () => {
    const bubble = pending([
      { type: 'image', source: { kind: 'url', url: 'https://example.test/a.png' }, name: 'a.png' },
      { type: 'image', source: { kind: 'base64', mediaType: 'image/png', data: 'AAAA' }, name: 'b.png' },
      { type: 'video', source: { kind: 'file', fileId: 'f_clip' }, name: 'c.mp4' },
      { type: 'file', fileId: 'f_img', name: 'd.png', mediaType: 'image/png', size: 1 },
      { type: 'file', fileId: 'f_vid', name: 'e.mp4', mediaType: 'video/mp4', size: 2 },
      { type: 'file', fileId: 'f_doc', name: 'f.txt', mediaType: 'text/plain', size: 3 },
      { type: 'file', fileId: 'f_raw', name: 'g', mediaType: '', size: 4 },
    ]);

    expect(bubble.attachments).toEqual([
      { kind: 'image', url: 'https://example.test/a.png', name: 'a.png', mediaOrdinal: 1 },
      { kind: 'image', url: 'data:image/png;base64,AAAA', name: 'b.png', mediaOrdinal: 2 },
      { kind: 'video', url: '/files/f_clip', fileId: 'f_clip', name: 'c.mp4', mediaOrdinal: 3 },
      { kind: 'image', url: '/files/f_img', fileId: 'f_img', name: 'd.png', mediaOrdinal: 4 },
      { kind: 'video', url: '/files/f_vid', fileId: 'f_vid', name: 'e.mp4', mediaOrdinal: 5 },
      { kind: 'file', url: '/files/f_doc', fileId: 'f_doc', name: 'f.txt', mediaType: 'text/plain', size: 3 },
      { kind: 'file', url: '/files/f_raw', fileId: 'f_raw', name: 'g', mediaType: undefined, size: 4 },
    ]);
  });
});

describe('tool and compaction cards', () => {
  const only = (item: ToolCallItem) => toolsOf(project([turn(0, [opener('p0', 'go'), item])]))[0];

  it('shows the input while it streams, then the parsed input, then what the tool displays', () => {
    const typing = { ...running, output: undefined, input: undefined };
    expect(only(tool('c0', { ...typing, stage: 'input', input_text: '{"command":"pn' }))?.arg).toBe('{"command":"pn');
    expect(only(tool('c1', { ...typing, stage: 'executing', input_text: '{"command":"pn', display: { kind: 'command' } }))?.arg).toBe('{"kind":"command"}');
    expect(only(tool('c2', { input: { command: 'ls' }, input_text: 'raw', display: { kind: 'command' } }))?.arg).toBe('{"command":"ls"}');
    expect(only(tool('c3', { input: 'plain text' }))?.arg).toBe('plain text');
    expect(only(tool('c4', { input: undefined }))?.arg).toBe('{}');
  });

  it('opens the subagent an Agent call started, not a member of its swarm', () => {
    const member = { agent_id: 'member-1', role: 'member' } as const;
    const child = { agent_id: 'child-1', role: 'child' } as const;
    expect(only(tool('c0', { name: 'Agent', agent_refs: [member, child] }))?.agentId).toBe('child-1');
    expect(only(tool('c1', { name: 'Agent', agent_refs: [member] }))?.agentId).toBe('member-1');
    expect(only(tool('c2', { name: 'Bash', agent_refs: [child] }))?.agentId).toBeUndefined();
  });

  it('links the plan file only from a finished ExitPlanMode call', () => {
    const output = 'Plan saved to: /work/plan.md';
    expect(only(tool('c0', { name: 'ExitPlanMode', output }))?.planPath).toBe('/work/plan.md');
    expect(only(tool('c1', { name: 'ExitPlanMode', ...running, output }))?.planPath).toBeUndefined();
    expect(only(tool('c2', { name: 'Bash', output }))?.planPath).toBeUndefined();
    const plan = { kind: 'plan_review', plan: '# Plan', options: [], review: { state: 'approved' } } satisfies PlanReviewDisplay;
    expect(only(tool('c3', { name: 'Bash', display: plan }))?.plan).toBeUndefined();
  });

  it('keeps an AgentSwarm call that completed or whose error says it was interrupted', () => {
    const swarm = { name: 'AgentSwarm', output: 'Swarm mode is off.' };
    expect(only(tool('c0', swarm))).toMatchObject({ id: 'c0', status: 'ok' });
    expect(only(tool('c1', { ...swarm, outcome: 'failed', error: 'Interrupted by user' }))).toMatchObject({ id: 'c1', status: 'error' });
    expect(only(tool('c2', { ...swarm, outcome: 'failed' }))).toBeUndefined();
  });

  it('shows tool media only when it can be opened', () => {
    const shot = (media: Record<string, unknown>) => only(tool('c0', { name: 'mcp__shots__take', output: 'done', media: [{ kind: 'image', ...media }] }))?.media;
    expect(shot({})).toBeUndefined();
    expect(shot({ url: 'https://example.test/a.png' })).toEqual({ kind: 'image', url: 'https://example.test/a.png' });
    expect(shot({ file_id: 'f_1' })).toMatchObject({ url: '/sessions/session-1/media/f_1', fileId: 'f_1', sessionId: 'session-1' });
  });

  it('carries the reason a compaction failed onto its divider', () => {
    const divider = (error?: Record<string, unknown>) => project([turn(0, [compaction('c0', { error })])])[0]?.compaction;

    expect(divider()).not.toHaveProperty('error');
    expect(divider({ code: 'provider.api_error', message: 'boom' })?.error).toStrictEqual({ code: 'provider.api_error', message: 'boom' });
    expect(divider({ code: 'provider.api_error', message: 'boom', status_code: 500, request_id: 'req-1' })?.error)
      .toStrictEqual({ code: 'provider.api_error', message: 'boom', statusCode: 500, requestId: 'req-1' });
  });

  it('attaches request details to a block only when the request reported them', () => {
    const [, reply] = project([turn(0, [
      opener('p0', 'go'),
      { ...answer('a0', 'one'), debug: { finish_reason: 'length' } },
      { ...answer('a1', 'two'), step_index: 2 },
      tool('c0', { step_index: 3 }),
      { ...answer('a3', ''), step_index: undefined, debug: { finish_reason: 'error' } },
    ])]);

    expect(reply?.blocks?.map((block) => block.debug)).toEqual([[{ finish_reason: 'length' }], undefined]);
    const [, plain] = project([turn(0, [opener('p0', 'go'), answer('a0', 'one'), answer('a1', 'two')])]);
    expect(plain?.blocks?.[0]).not.toHaveProperty('debug');
  });

  it('shows the text behind a plugin command in the debug projection', () => {
    const origin = { kind: 'plugin_command', plugin_id: 'gh', command: 'pr' } as const;
    const [user, plain] = conversationToTurns([
      turn(0, [opener('p0', 'expanded command text', { origin })]),
      turn(1, [opener('p1', 'typed by the user')]),
    ], { sessionId: 'session-1', debugContext: true });

    expect(user?.contextAfter).toEqual([{ id: 'p0:context', kind: 'command', name: 'gh:pr', text: 'expanded command text' }]);
    expect(user?.contextBefore).toBeUndefined();
    expect(plain?.contextAfter).toBeUndefined();
  });
});
