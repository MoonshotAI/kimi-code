import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  agentContextOf,
  closeSessionById,
  COMPACTION_CONTINUATION_VARIANT,
  DYNAMIC_TOOL_SCHEMA_VARIANT,
  getLiveSessionById,
  IAgentLifecycleService,
  IAgentLlmExchangeLogService,
  IAgentLoopService,
  IAppendLogStore,
  IEventDispatcher,
  ISessionTokenCountingService,
  IWireService,
  type ContextMessage,
  type IAgentScopeHandle,
  type ScopeSeed,
} from '@moonshot-ai/agent-core-v2';
import { historyEntryFromContext } from '@moonshot-ai/agent-core-v2/agent/loop/history';
import { IProviderCatalogService } from '@moonshot-ai/agent-core-v2/provider-catalog/providerCatalogService';
import { fakeModelCatalog } from './helpers/fakeModelCatalog';
import { estimateTokens } from '@moonshot-ai/agent-core-v2/session/tokenCounting/tokens';
import type { ToolCall } from '@moonshot-ai/core/llm/message';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ErrorCode } from '../src/protocol/error-codes';
import type {
  ContextExchangeDetail,
  ContextExchangesResponse,
  ContextItemDetail,
  ContextItemsResponse,
  ContextSummary,
} from '../src/protocol/rest-context';
import { splitSystemPromptParts } from '../src/routes/context';
import { selectContextItems } from '../src/routes/contextItems';
import { type RunningServer, startServer } from '../src/start';
import { authHeaders } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';

function item(id: string, role: string) {
  return {
    id,
    role,
    preview: id,
    tokens: id.length,
    has_media: false,
  };
}

const system = item('system', 'system');
const user = item('message-0', 'user');
const assistant = item('message-1', 'assistant');
const tool = item('tool-0', 'definition');
const nonTools = [system, user, assistant];
const tools = [tool];

describe('selectContextItems', () => {
  it('keeps tools separate from the unfiltered message page', () => {
    expect(selectContextItems(nonTools, tools, [])).toEqual({ items: nonTools, tools });
  });

  it('retains the existing single-role behavior', () => {
    expect(selectContextItems(nonTools, tools, ['user'])).toEqual({ items: [user], tools: [] });
    expect(selectContextItems(nonTools, tools, ['definition'])).toEqual({ items: tools, tools });
  });

  it('combines selected roles in context order', () => {
    expect(selectContextItems(nonTools, tools, ['user', 'definition', 'system'])).toEqual({
      items: [system, tool, user],
      tools,
    });
  });
});

describe('splitSystemPromptParts', () => {
  it('splits top-level markdown sections while ignoring headings inside code fences', () => {
    const prompt = [
      'You are Kimi Code.',
      '',
      '# Project information',
      '',
      '```````',
      '# Repository-level Agent Guide',
      '## Working Principles',
      '```````',
      '',
      '# Skills',
      '',
      '## Available skills',
      '- demo-skill',
    ].join('\n');

    expect(splitSystemPromptParts(prompt)).toEqual([
      { kind: 'text', name: undefined, text: 'You are Kimi Code.' },
      {
        kind: 'text',
        name: 'Project information',
        text: ['```````', '# Repository-level Agent Guide', '## Working Principles', '```````'].join('\n'),
      },
      {
        kind: 'text',
        name: 'Skills',
        text: '## Available skills\n- demo-skill',
      },
    ]);
  });
});

describe('context routes on restored sessions and dynamic tools', () => {
  let server: RunningServer | undefined;
  let home: string | undefined;
  let base: string;

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-context-'));
    await writeFile(
      join(home, 'config.toml'),
      [
        'default_model = "kimi-code/k3"',
        '',
        '[providers.kimi-code]',
        'type = "kimi"',
        'api_key = "test-key"',
        '',
        '[models."kimi-code/k3"]',
        'provider = "kimi-code"',
        'model = "k3"',
        'protocol = "openai"',
        'max_context_size = 262144',
        'max_output_size = 8192',
        'capabilities = ["tool_use", "thinking", "dynamically_loaded_tools"]',
        '',
        '[experimental.cli]',
        'context_inspector = true',
        '',
      ].join('\n'),
      'utf-8',
    );
    const seeds: ScopeSeed = [[IProviderCatalogService, fakeModelCatalog()]];
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
      seeds,
    });
    base = `http://127.0.0.1:${server.port}`;
  });

  afterAll(async () => {
    if (server !== undefined) {
      await server.close();
      server = undefined;
    }
    if (home !== undefined) {
      await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      home = undefined;
    }
  });

  async function getEnvelope<T>(path: string): Promise<{ code: number; data: T; msg: string }> {
    const res = await fetch(`${base}${path}`, {
      headers: authHeaders(server!),
    } as never);
    return (await res.json()) as { code: number; data: T; msg: string };
  }

  async function getJson<T>(path: string): Promise<T> {
    const body = await getEnvelope<T>(path);
    expect(body.code, body.msg).toBe(0);
    return body.data;
  }

  async function createSession(): Promise<string> {
    const res = await fetch(`${base}/api/v1/sessions`, {
      method: 'POST',
      headers: authHeaders(server!, { 'content-type': 'application/json' }),
      body: JSON.stringify({ metadata: { cwd: home! } }),
    } as never);
    const created = (await res.json()) as { code: number; data: { id: string } };
    expect(created.code).toBe(0);
    return created.data.id;
  }

  async function seedMainAgent(sid: string): Promise<IAgentScopeHandle> {
    const lifecycle = getLiveSessionById(server!.core.accessor, sid)!.accessor.get(IAgentLifecycleService);
    await lifecycle.create({ agentId: 'main' });
    const main = lifecycle.handleOf('main')!;
    const loop = main.accessor.get(IAgentLoopService);
    await loop.setProfile({
      modelAlias: 'kimi-code/k3',
      profileName: 'agent',
      thinkingLevel: 'high',
      systemPrompt: 'You are Kimi Code.',
    });
    await loop.initializeHistory([
      { role: 'user', content: [{ type: 'text', text: 'summarize the repository layout' }] },
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'It is a TypeScript monorepo with apps and packages.' }],
        toolCalls: [],
      },
    ]);
    await main.accessor.get(IEventDispatcher).flush();
    return main;
  }

  function sumTokens(entries: readonly { tokens: number }[]): number {
    return entries.reduce((sum, entry) => sum + entry.tokens, 0);
  }

  it('rejects item ids that the listing never produces', async () => {
    const sid = await createSession();
    const toolDetail = await getJson<ContextItemDetail>(`/api/v1/sessions/${sid}/context/items/tool-0`);
    expect(toolDetail.id).toBe('tool-0');

    for (const id of ['tool-0junk', 'tool-01', 'tool--1', 'message-0-extra']) {
      const body = await getEnvelope<null>(`/api/v1/sessions/${sid}/context/items/${id}`);
      expect(body.code, id).toBe(ErrorCode.MESSAGE_NOT_FOUND);
    }
  });

  it('preserves system prompt sections after session close/resume and surfaces dynamic tool schemas', async () => {
    const sid = await createSession();

    const live = getLiveSessionById(server!.core.accessor, sid)!;
    await live.accessor.get(IAgentLifecycleService).create({ agentId: 'main' });
    const main = live.accessor.get(IAgentLifecycleService).handleOf('main')!;
    const loop = main.accessor.get(IAgentLoopService);

    await loop.setProfile({
      modelAlias: 'kimi-code/k3',
      profileName: 'agent',
      thinkingLevel: 'high',
      systemPrompt: 'You are Kimi Code.\n\n# Skills\n\nAvailable skill: demo-skill',
    });
    const dynamicSchema: ContextMessage = {
      role: 'system',
      content: [],
      tools: [
        {
          name: 'mcp__demo__search',
          description: 'Search demo records',
          parameters: {
            type: 'object',
            properties: { query: { type: 'string', description: 'Search query' } },
            required: ['query'],
          },
        },
      ],
      origin: { kind: 'injection', variant: DYNAMIC_TOOL_SCHEMA_VARIANT },
    };
    await loop.initializeHistory([
      { role: 'user', content: [{ type: 'text', text: 'hello' }] },
      historyEntryFromContext(dynamicSchema),
    ]);
    await main.accessor.get(IEventDispatcher).flush();
    await main.accessor.get(IWireService).flush();

    await closeSessionById(server!.core.accessor, sid);

    const summary = await getJson<ContextSummary>(`/api/v1/sessions/${sid}/context/summary`);
    expect(summary.model).toBe('kimi-code/k3');
    const systemGroup = summary.groups.find((g) => g.role === 'system');
    expect(systemGroup).toBeDefined();
    expect(systemGroup!.count).toBeGreaterThanOrEqual(1);
    expect(systemGroup!.tokens).toBe(
      estimateTokens('You are Kimi Code.\n\n# Skills\n\nAvailable skill: demo-skill'),
    );

    const page = await getJson<ContextItemsResponse>(`/api/v1/sessions/${sid}/context/items`);
    expect(page.items[0]).toMatchObject({
      id: 'system',
      role: 'system',
    });
    expect(page.tools.length).toBeGreaterThan(0);

    const systemDetail = await getJson<ContextItemDetail>(
      `/api/v1/sessions/${sid}/context/items/system`,
    );
    expect(systemDetail.parts).toEqual([
      { kind: 'text', text: 'You are Kimi Code.', tokens: estimateTokens('You are Kimi Code.') },
      {
        kind: 'text',
        name: 'Skills',
        text: 'Available skill: demo-skill',
        tokens: estimateTokens('Available skill: demo-skill'),
      },
    ]);

    const dynamicMsgItem = page.items.find((entry) => entry.name === 'mcp__demo__search');
    expect(dynamicMsgItem).toBeDefined();
    expect(dynamicMsgItem!.role).toBe('definition');
    expect(dynamicMsgItem!.tokens).toBeGreaterThan(0);
    expect(dynamicMsgItem!.preview).toContain('Search demo records');
    expect(summary.groups.find((g) => g.role === 'definition')?.count).toBe(page.tools.length + 1);

    const definitions = await getJson<ContextItemsResponse>(
      `/api/v1/sessions/${sid}/context/items?role=definition`,
    );
    expect(definitions.items.map((entry) => entry.id)).toContain(dynamicMsgItem!.id);

    const dynamicDetail = await getJson<ContextItemDetail>(
      `/api/v1/sessions/${sid}/context/items/${dynamicMsgItem!.id}`,
    );
    expect(dynamicDetail.role).toBe('definition');
    expect(dynamicDetail.parts).toEqual([
      {
        kind: 'definition',
        name: 'mcp__demo__search',
        data: {
          name: 'mcp__demo__search',
          description: 'Search demo records',
          parameters: {
            type: 'object',
            properties: { query: { type: 'string', description: 'Search query' } },
            required: ['query'],
          },
        },
      },
    ]);
  });

  it('redacts media payloads without touching long plain text', async () => {
    const sid = await createSession();
    const live = getLiveSessionById(server!.core.accessor, sid)!;
    const lifecycle = live.accessor.get(IAgentLifecycleService);
    await lifecycle.create({ agentId: 'main' });
    const main = lifecycle.handleOf('main')!;
    const minified = JSON.stringify(
      Object.fromEntries(Array.from({ length: 80 }, (_, index) => [`key${index}`, index])),
    );
    const imageData = `data:image/png;base64,${'A'.repeat(800)}`;
    await main.accessor.get(IAgentLoopService).initializeHistory([
      {
        role: 'user',
        content: [
          { type: 'text', text: minified },
          { type: 'image_url', imageUrl: { url: imageData } },
        ],
      },
    ]);
    await main.accessor.get(IEventDispatcher).flush();
    await main.accessor.get(IWireService).flush();

    const detail = await getJson<ContextItemDetail>(`/api/v1/sessions/${sid}/context/items/message-0`);
    const raw = detail.raw as { content: [{ text: string }, { imageUrl: { url: string } }] };
    expect(minified.length).toBeGreaterThan(512);
    expect(raw.content[0].text).toBe(minified);
    expect(raw.content[1].imageUrl.url).toBe(`[encoded media · ${imageData.length} chars]`);
  });

  it('restores a persisted subagent before reading its context', async () => {
    const sid = await createSession();

    const live = getLiveSessionById(server!.core.accessor, sid)!;
    const lifecycle = live.accessor.get(IAgentLifecycleService);
    await lifecycle.create({ agentId: 'main' });
    await lifecycle.create({ agentId: 'agent-7' });
    const sub = lifecycle.handleOf('agent-7')!;
    const loop = sub.accessor.get(IAgentLoopService);
    await loop.setProfile({
      modelAlias: 'kimi-code/k3',
      profileName: 'agent',
      thinkingLevel: 'high',
      systemPrompt: 'You are a subagent.',
    });
    await loop.initializeHistory([{ role: 'user', content: [{ type: 'text', text: 'inspect me' }] }]);
    await sub.accessor.get(IEventDispatcher).flush();
    await sub.accessor.get(IWireService).flush();

    await closeSessionById(server!.core.accessor, sid);

    const summary = await getJson<ContextSummary>(
      `/api/v1/sessions/${sid}/context/summary?agent_id=agent-7`,
    );
    expect(summary.agent_id).toBe('agent-7');
    const page = await getJson<ContextItemsResponse>(
      `/api/v1/sessions/${sid}/context/items?agent_id=agent-7`,
    );
    expect(page.items.some((entry) => entry.preview.includes('inspect me'))).toBe(true);
  });

  it('shows messages as stored in the session context', async () => {
    const sid = await createSession();

    const live = getLiveSessionById(server!.core.accessor, sid)!;
    await live.accessor.get(IAgentLifecycleService).create({ agentId: 'main' });
    const main = live.accessor.get(IAgentLifecycleService).handleOf('main')!;
    const loop = main.accessor.get(IAgentLoopService);
    await loop.setProfile({
      modelAlias: 'kimi-code/k3',
      profileName: 'agent',
      thinkingLevel: 'high',
      systemPrompt: 'You are Kimi Code.',
    });
    const call = (id: string, name: string): ToolCall => ({ type: 'function', id, name, arguments: '{}' });
    await loop.initializeHistory([
      { role: 'user', content: [{ type: 'text', text: 'run it' }] },
      { role: 'assistant', content: [], toolCalls: [call('call_1', 'Bash')] },
      { role: 'user', content: [{ type: 'text', text: 'reminder sent while the tool ran' }] },
      {
        role: 'tool',
        toolCallId: 'call_1',
        content: [{ type: 'text', text: 'ok' }],
        attributes: { durationMs: 1500, note: 'Output truncated.' },
      },
      { role: 'assistant', content: [], toolCalls: [call('call_2', 'Read')] },
      {
        role: 'tool',
        toolCallId: 'call_2',
        content: [{ type: 'text', text: 'missing file' }],
        attributes: { isError: true },
      },
      { role: 'assistant', content: [], toolCalls: [call('call_3', 'Bash')] },
      { role: 'user', content: [{ type: 'text', text: 'continue' }] },
    ]);
    await main.accessor.get(IEventDispatcher).flush();

    const page = await getJson<ContextItemsResponse>(`/api/v1/sessions/${sid}/context/items`);
    expect(page.items.map((entry) => entry.role)).toEqual([
      'system', 'user', 'assistant', 'user', 'tool', 'assistant', 'tool', 'assistant', 'user',
    ]);
    const toolTexts = await Promise.all(
      page.items
        .filter((entry) => entry.role === 'tool')
        .map(async (entry) => {
          const detail = await getJson<ContextItemDetail>(`/api/v1/sessions/${sid}/context/items/${entry.id}`);
          return detail.parts.map((part) => part.text).join('\n');
        }),
    );
    expect(toolTexts).toEqual(['ok', 'missing file']);
  });

  it('groups user-role messages by where they came from, in context order', async () => {
    const sid = await createSession();
    const main = await seedMainAgent(sid);
    const userMessage = (text: string, origin?: ContextMessage['origin']): ContextMessage => ({
      role: 'user',
      content: [{ type: 'text', text }],
      origin,
    });
    main.accessor.get(IAgentLoopService).replaceHistory(
      [
        userMessage('hello', { kind: 'user' }),
        userMessage('<system-reminder>todo</system-reminder>', { kind: 'injection', variant: 'todo_list_reminder' }),
        userMessage('Skill tool loaded instructions', {
          kind: 'skill_activation',
          activationId: 'activation-1',
          skillName: 'demo-skill',
          trigger: 'model-tool',
        }),
        userMessage('deploy staging', {
          kind: 'plugin_command',
          activationId: 'activation-2',
          pluginId: 'demo-plugin',
          commandName: 'deploy',
          trigger: 'user-slash',
        }),
        userMessage('<notification>done</notification>', {
          kind: 'task',
          taskId: 'task-1',
          status: 'completed',
          notificationId: 'notification-1',
        }),
        userMessage('Summary of earlier work', { kind: 'compaction_summary' }),
        userMessage('imported transcript'),
      ].map(historyEntryFromContext),
      'fork',
    );
    await main.accessor.get(IEventDispatcher).flush();

    const page = await getJson<ContextItemsResponse>(`/api/v1/sessions/${sid}/context/items`);
    expect(page.items.map((entry) => [entry.role, entry.name])).toEqual([
      ['system', undefined],
      ['user', undefined],
      ['reminder', 'todo_list_reminder'],
      ['skill', 'demo-skill'],
      ['user', '/deploy'],
      ['reminder', 'task'],
      ['compaction', undefined],
      ['user', undefined],
    ]);
    expect(page.summary.groups.map((group) => [group.role, group.count])).toEqual([
      ['system', 1],
      ['definition', page.tools.length],
      ['user', 3],
      ['reminder', 2],
      ['skill', 1],
      ['compaction', 1],
    ]);
  });

  it('lists a model reply as one row per thinking, reply, and tool call part', async () => {
    const sid = await createSession();
    const main = await seedMainAgent(sid);
    main.accessor.get(IAgentLoopService).replaceHistory(
      [
        { role: 'user', content: [{ type: 'text', text: 'read the readme' }] },
        {
          role: 'assistant',
          content: [
            { type: 'think', think: 'I should open the readme first.' },
            { type: 'text', text: 'Reading it now.' },
          ],
          toolCalls: [{ type: 'function', id: 'call_1', name: 'Read', arguments: '{"path":"README.md"}' }],
        },
        { role: 'tool', toolCallId: 'call_1', content: [{ type: 'text', text: '# Demo' }] },
      ],
      'fork',
    );
    await main.accessor.get(IEventDispatcher).flush();

    const page = await getJson<ContextItemsResponse>(`/api/v1/sessions/${sid}/context/items`);
    expect(page.items.map((entry) => [entry.id, entry.role, entry.segment, entry.name, entry.sequence])).toEqual([
      ['system', 'system', undefined, undefined, undefined],
      ['message-0', 'user', undefined, undefined, 1],
      ['message-1-part-0', 'assistant', 'thinking', undefined, 2],
      ['message-1-part-1', 'assistant', 'reply', undefined, 2],
      ['message-1-call-0', 'assistant', 'tool_call', 'Read', 2],
      ['message-2', 'tool', undefined, 'Read', 3],
    ]);
    const assistantGroup = page.summary.groups.find((group) => group.role === 'assistant');
    expect(assistantGroup?.count).toBe(1);
    expect(sumTokens(page.items.filter((entry) => entry.role === 'assistant'))).toBe(assistantGroup?.tokens);

    const call = await getJson<ContextItemDetail>(`/api/v1/sessions/${sid}/context/items/message-1-call-0`);
    expect(call).toMatchObject({ role: 'assistant', segment: 'tool_call', name: 'Read', sequence: 2 });
    expect(call.parts).toEqual([{ kind: 'function', name: 'Read', data: { path: 'README.md' } }]);
    const thinking = await getJson<ContextItemDetail>(`/api/v1/sessions/${sid}/context/items/message-1-part-0`);
    expect(thinking.parts).toEqual([{ kind: 'think', text: 'I should open the readme first.' }]);

    for (const id of ['message-1', 'message-0-part-0', 'message-1-part-2', 'message-1-call-1', 'message-1-call-0x']) {
      const body = await getEnvelope<null>(`/api/v1/sessions/${sid}/context/items/${id}`);
      expect(body.code, id).toBe(ErrorCode.MESSAGE_NOT_FOUND);
    }
  });

  it('reports the estimated total before any model call is measured', async () => {
    const sid = await createSession();
    await seedMainAgent(sid);

    const page = await getJson<ContextItemsResponse>(`/api/v1/sessions/${sid}/context/items`);
    expect(page.summary.tokens.used).toBeGreaterThan(0);
    expect(sumTokens(page.summary.groups)).toBe(page.summary.tokens.used);
    expect(sumTokens(page.tools) + sumTokens(page.items)).toBe(page.summary.tokens.used);
  });

  it('splits the measured context size across items in proportion to their estimates', async () => {
    const sid = await createSession();
    const main = await seedMainAgent(sid);
    const before = await getJson<ContextItemsResponse>(`/api/v1/sessions/${sid}/context/items`);
    const measured = before.summary.tokens.used * 3;
    main.accessor.get(ISessionTokenCountingService).rebase(agentContextOf(main), {
      length: main.accessor.get(IAgentLoopService).history().length,
      tokens: measured,
      measured: true,
    });
    await main.accessor.get(IEventDispatcher).flush();

    const after = await getJson<ContextItemsResponse>(`/api/v1/sessions/${sid}/context/items`);
    const itemCount = after.tools.length + after.items.length;
    expect(after.summary.tokens.used).toBe(measured);
    expect(Math.abs(sumTokens(after.summary.groups) - measured)).toBeLessThanOrEqual(itemCount);
    expect(Math.abs(sumTokens(after.tools) + sumTokens(after.items) - measured)).toBeLessThanOrEqual(itemCount);
    expect(after.items.find((entry) => entry.id === 'system')?.tokens).toBe(
      3 * before.items.find((entry) => entry.id === 'system')!.tokens,
    );
  });

  it('flags pre-existing unrecorded sessions as legacy_history while keeping untouched new sessions non-legacy', async () => {
    const freshSid = await createSession();
    const freshLifecycle = getLiveSessionById(server!.core.accessor, freshSid)!.accessor.get(IAgentLifecycleService);
    await freshLifecycle.create({ agentId: 'main' });
    const freshMain = freshLifecycle.handleOf('main')!;
    const freshLoop = freshMain.accessor.get(IAgentLoopService);
    await freshLoop.setProfile({
      modelAlias: 'kimi-code/k3',
      profileName: 'agent',
      thinkingLevel: 'high',
      systemPrompt: 'You are Kimi Code.',
    });
    await freshLoop.initializeHistory([
      {
        role: 'user',
        content: [{ type: 'text', text: '<system-reminder>Workspace ready</system-reminder>' }],
        attributes: { origin: { kind: 'injection', variant: 'workspace' } },
      } as never,
    ]);
    await freshMain.accessor.get(IEventDispatcher).flush();

    const freshTimeline = await getJson<ContextExchangesResponse>(`/api/v1/sessions/${freshSid}/context/exchanges`);
    expect(freshTimeline.legacy_history).toBe(false);
    expect(freshTimeline.exchanges.map((entry) => [entry.id, entry.kind, entry.status])).toEqual([
      ['next', 'next', 'preview'],
    ]);

    const sid = await createSession();
    await seedMainAgent(sid);

    const timeline = await getJson<ContextExchangesResponse>(`/api/v1/sessions/${sid}/context/exchanges`);
    expect(timeline.legacy_history).toBe(true);
    expect(timeline.exchanges.map((entry) => [entry.id, entry.kind, entry.status])).toEqual([
      ['next', 'next', 'preview'],
    ]);

    const detail = await getJson<ContextExchangeDetail>(`/api/v1/sessions/${sid}/context/exchanges/next`);
    expect(detail.exchange.id).toBe('next');
    expect(detail.delta).toBeNull();
    expect(detail.items.some((entry) => entry.role === 'system')).toBe(true);
    expect(detail.items.some((entry) => entry.role === 'user')).toBe(true);
  });

  it('persists content-addressed HTTP exchanges, computes exact request deltas, and rehydrates wire payloads across session restarts', async () => {
    const sid = await createSession();
    const lifecycle = getLiveSessionById(server!.core.accessor, sid)!.accessor.get(IAgentLifecycleService);
    await lifecycle.create({ agentId: 'main' });
    const main = lifecycle.handleOf('main')!;
    const loop = main.accessor.get(IAgentLoopService);
    await loop.setProfile({
      modelAlias: 'kimi-code/k3',
      profileName: 'agent',
      thinkingLevel: 'high',
      systemPrompt: '# Identity\nYou are Kimi Code.',
    });

    const exchangeLog = main.accessor.get(IAgentLlmExchangeLogService);
    const catalogModel = server!.core.accessor.get(IProviderCatalogService).get('kimi-code/k3');
    const tools = [
      {
        name: 'Read',
        description: 'Read a file from disk',
        parameters: { type: 'object', properties: { file_path: { type: 'string', description: 'Target file' } }, required: ['file_path'] },
      },
      {
        name: 'mcp__linear__list_issues',
        description: 'List issues from Linear workspace',
        parameters: { type: 'object', properties: { team: { type: 'string' } } },
      },
    ];
    const fakeProtocol = {
      base: {
        media: { kinds: {} },
        encode: (mod: { model: { spec: { name: string } }; profile: { systemPrompt?: string; tools?: unknown[] }; content: { messages: unknown[] } }) => ({
          params: {
            model: mod.model.spec.name,
            system: mod.profile.systemPrompt,
            tools: mod.profile.tools,
            messages: mod.content.messages,
          },
        }),
      },
      options: undefined,
    } as never;

    const msgUser1 = { role: 'user' as const, content: [{ type: 'text' as const, text: 'Inspect src/App.vue' }] };
    const req1Id = exchangeLog.beginAttempt({
      source: { type: 'turn', turnId: 1, step: 1 },
      modelAlias: 'kimi-code/k3',
      protocol: 'openai',
      maxContextTokens: 256000,
      attempt: 1,
      startedAt: 1000,
      request: {
        model: { spec: catalogModel.spec, thinking: { effort: 'high' } },
        protocol: fakeProtocol,
        profile: { systemPrompt: '# Identity\nYou are Kimi Code.', tools },
        content: { messages: [msgUser1] },
      } as never,
    })!;
    const assistantStep1 = {
      role: 'assistant' as const,
      content: [{ type: 'think' as const, think: 'Let me read src/App.vue.' }],
      toolCalls: [{ type: 'function' as const, id: 'call_read_1', name: 'Read', arguments: '{"file_path":"src/App.vue"}' }],
    };
    exchangeLog.completeAttempt(req1Id, {
      type: 'done',
      message: assistantStep1 as never,
      usage: { inputCacheRead: 1200, inputCacheCreation: 0, inputOther: 300, output: 120 },
      timing: { firstTokenLatencyMs: 420, streamDurationMs: 680, serverDecodeMs: 260, clientConsumeMs: 260 },
      finish: { finishReason: 'tool_calls', rawFinishReason: 'tool_calls' },
      requestId: 'req_trace_1',
    });

    const retryFailId = exchangeLog.beginAttempt({
      source: { type: 'turn', turnId: 1, step: 2 },
      modelAlias: 'kimi-code/k3',
      protocol: 'openai',
      maxContextTokens: 256000,
      attempt: 1,
      startedAt: 2000,
      request: {
        model: { spec: catalogModel.spec, thinking: { effort: 'high' } },
        protocol: fakeProtocol,
        profile: { systemPrompt: '# Identity\nYou are Kimi Code.', tools },
        content: { messages: [msgUser1, assistantStep1] },
      } as never,
    })!;
    exchangeLog.failAttempt(retryFailId, 'failed', { kind: 'rate_limit', message: '429 Too Many Requests', statusCode: 429 }, 'req_fail_429');

    const msgToolResult1 = {
      role: 'tool' as const,
      toolCallId: 'call_read_1',
      content: [{ type: 'text' as const, text: '<template>\n  <main>Hello</main>\n</template>' }],
    };
    const msgReminder = {
      role: 'user' as const,
      content: [{ type: 'text' as const, text: '<system-reminder>Check lint rules</system-reminder>' }],
      attributes: { origin: { kind: 'injection', variant: 'todo' } },
    };
    const req2Id = exchangeLog.beginAttempt({
      source: { type: 'turn', turnId: 1, step: 2 },
      modelAlias: 'kimi-code/k3',
      protocol: 'openai',
      maxContextTokens: 256000,
      attempt: 2,
      startedAt: 2400,
      request: {
        model: { spec: catalogModel.spec, thinking: { effort: 'high' } },
        protocol: fakeProtocol,
        profile: { systemPrompt: '# Identity\nYou are Kimi Code.', tools },
        content: { messages: [msgUser1, assistantStep1, msgToolResult1, msgReminder] as never },
      } as never,
    })!;
    const assistantStep2 = {
      role: 'assistant' as const,
      content: [{ type: 'text' as const, text: 'src/App.vue renders Hello.' }],
      toolCalls: [],
    };
    exchangeLog.completeAttempt(req2Id, {
      type: 'done',
      message: assistantStep2 as never,
      usage: { inputCacheRead: 1500, inputCacheCreation: 0, inputOther: 920, output: 85 },
      timing: { firstTokenLatencyMs: 310, streamDurationMs: 400, serverDecodeMs: 90, clientConsumeMs: 90 },
      finish: { finishReason: 'completed', rawFinishReason: 'stop' },
      requestId: 'req_trace_2',
    });

    const msgCompacted = {
      role: 'user' as const,
      content: [{ type: 'text' as const, text: 'Summary: inspected src/App.vue and verified layout.' }],
      attributes: { origin: { kind: 'compaction_summary' } },
    };
    const msgUser2 = { role: 'user' as const, content: [{ type: 'text' as const, text: 'Now ship it' }] };
    const req3Id = exchangeLog.beginAttempt({
      source: { type: 'turn', turnId: 2, step: 1 },
      modelAlias: 'kimi-code/k3',
      protocol: 'openai',
      maxContextTokens: 256000,
      attempt: 1,
      startedAt: 4000,
      request: {
        endpoint: {
          baseUrl: 'https://api.example.test/v1',
          headers: {
            Authorization: 'Bearer YOUR_API_KEY',
            'X-Client-App': 'kimi-inspector-test',
          },
        },
        model: { spec: catalogModel.spec, thinking: { effort: 'high' } },
        protocol: fakeProtocol,
        profile: { systemPrompt: '# Identity\nYou are Kimi Code.', tools },
        content: { messages: [msgCompacted, msgUser2] as never },
      } as never,
    })!;
    exchangeLog.completeAttempt(req3Id, {
      type: 'done',
      message: { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'Done!' }], toolCalls: [] } as never,
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'x-request-id': 'req_trace_3',
        'x-ratelimit-remaining-tokens': '98000',
        'set-cookie': 'sid=YOUR_API_KEY',
      },
      usage: { inputCacheRead: 900, inputCacheCreation: 0, inputOther: 200, output: 40 },
      finish: { finishReason: 'completed', rawFinishReason: 'stop' },
      requestId: 'req_trace_3',
    });

    await server!.core.accessor.get(IAppendLogStore).flush();
    await closeSessionById(server!.core.accessor, sid);

    const timeline = await getJson<ContextExchangesResponse>(`/api/v1/sessions/${sid}/context/exchanges`);
    expect(timeline.legacy_history).toBe(false);
    expect(timeline.exchanges.map((entry) => [entry.id, entry.seq, entry.tokens.input, entry.tokens.delta_input])).toEqual([
      ['req-1', 1, 1500, undefined],
      ['req-3', 2, 2420, 920],
      ['req-4', 3, 1100, -1320],
      ['next', undefined, timeline.exchanges[3]!.tokens.input, timeline.exchanges[3]!.tokens.delta_input],
    ]);
    expect(timeline.exchanges.map((entry) => entry.epoch)).toEqual([1, 1, 2, 2]);
    expect(timeline.exchanges.some((entry) => entry.id === 'req-2')).toBe(false);
    expect(timeline.events.some((ev) => ev.kind === 'injection')).toBe(true);
    expect(timeline.events.some((ev) => ev.kind === 'compaction')).toBe(true);

    const skippedRetry = await getEnvelope<null>(`/api/v1/sessions/${sid}/context/exchanges/req-2`);
    expect(skippedRetry.code).toBe(ErrorCode.MESSAGE_NOT_FOUND);

    const step2Detail = await getJson<ContextExchangeDetail>(`/api/v1/sessions/${sid}/context/exchanges/req-3`);
    expect(step2Detail.tools_audit).toMatchObject({
      total_count: 2,
      unused_count: 1,
      mcp_count: 1,
    });
    expect(step2Detail.tools.find((t) => t.name === 'Read')?.call_count).toBe(1);
    expect(step2Detail.tools.find((t) => t.name === 'mcp__linear__list_issues')?.call_count).toBe(0);
    expect(step2Detail.delta?.prefix_intact).toBe(true);
    expect(step2Detail.delta?.net_delta_tokens).toBe(920);
    expect(step2Detail.delta?.added_items.reduce((acc, entry) => acc + entry.tokens, 0)).toBe(920);
    expect(step2Detail.files.map((f) => [f.path, f.read_count])).toEqual([['src/App.vue', 1]]);
    expect(step2Detail.wire_body).toMatchObject({
      model: catalogModel.spec.name,
      system: '# Identity\nYou are Kimi Code.',
    });

    const postCompactDetail = await getJson<ContextExchangeDetail>(`/api/v1/sessions/${sid}/context/exchanges/req-4`);
    expect(postCompactDetail.delta?.prefix_intact).toBe(false);
    expect(postCompactDetail.delta?.net_delta_tokens).toBe(-1320);
    expect(postCompactDetail.delta?.removed_items.length).toBeGreaterThanOrEqual(3);
    expect(postCompactDetail.http).toEqual({
      method: 'POST',
      url: 'https://api.example.test/v1/chat/completions',
      status_code: 200,
      status_text: 'OK',
      headers_captured: true,
      request_headers: {
        'content-type': 'application/json',
        accept: 'text/event-stream',
        authorization: 'Bearer ••••••••',
        'x-client-app': 'kimi-inspector-test',
      },
      response_headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'x-request-id': 'req_trace_3',
        'x-ratelimit-remaining-tokens': '98000',
        'set-cookie': '••••••••',
      },
    });

    const missing = await getEnvelope<null>(`/api/v1/sessions/${sid}/context/exchanges/req-999`);
    expect(missing.code).toBe(ErrorCode.MESSAGE_NOT_FOUND);
  });

  it('preserves measured message calibration on next preview when systemPrompt or tools change', async () => {
    const sid = await createSession();
    const lifecycle = getLiveSessionById(server!.core.accessor, sid)!.accessor.get(IAgentLifecycleService);
    await lifecycle.create({ agentId: 'main' });
    const main = lifecycle.handleOf('main')!;
    const loop = main.accessor.get(IAgentLoopService);
    await loop.setProfile({
      modelAlias: 'kimi-code/k3',
      profileName: 'agent',
      thinkingLevel: 'high',
      systemPrompt: '# Day 1\nYou are Kimi Code.',
    });
    const exchangeLog = main.accessor.get(IAgentLlmExchangeLogService);
    const catalogModel = server!.core.accessor.get(IProviderCatalogService).get('kimi-code/k3');

    const baseTools = [
      {
        name: 'Read',
        description: 'Read a file from disk',
        parameters: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] },
      },
    ];
    const fakeProtocol = {
      base: {
        media: { kinds: {} },
        encode: (mod: { model: { spec: { name: string } }; profile: { systemPrompt?: string; tools?: unknown[] }; content: { messages: unknown[] } }) => ({
          params: {
            model: mod.model.spec.name,
            system: mod.profile.systemPrompt,
            tools: mod.profile.tools,
            messages: mod.content.messages,
          },
        }),
      },
      options: undefined,
    } as never;

    const msgUser1 = { role: 'user' as const, content: [{ type: 'text' as const, text: 'Analyze architecture' }] };
    const assistant1Recorded = {
      role: 'assistant' as const,
      content: [{ type: 'text' as const, text: 'Here is the summary.' }],
      toolCalls: [{ type: 'function' as const, id: 'call_1', name: 'Read', arguments: '{"file_path":"README.md"}' }],
      attributes: { model: { model: 'k3-256k' } },
    };
    const toolResult1 = {
      role: 'tool' as const,
      toolCallId: 'call_1',
      content: [{ type: 'text' as const, text: '# Project' }],
    };
    const assistant2Recorded = {
      role: 'assistant' as const,
      content: [{ type: 'text' as const, text: 'Done.' }],
      toolCalls: [],
      attributes: { model: { model: 'k3-256k' } },
    };
    const req1Id = exchangeLog.beginAttempt({
      source: { type: 'turn', turnId: 1, step: 2 },
      modelAlias: 'kimi-code/k3',
      protocol: 'openai',
      maxContextTokens: 256000,
      attempt: 1,
      startedAt: 1000,
      request: {
        model: { spec: catalogModel.spec, thinking: { effort: 'high' } },
        protocol: fakeProtocol,
        profile: { systemPrompt: '# Day 1\nYou are Kimi Code.', tools: baseTools },
        content: { messages: [msgUser1, assistant1Recorded, toolResult1] as never },
      } as never,
    })!;
    exchangeLog.completeAttempt(req1Id, {
      type: 'done',
      message: assistant2Recorded as never,
      usage: { inputCacheRead: 40_000, inputCacheCreation: 0, inputOther: 5_000, output: 300 },
      finish: { finishReason: 'completed', rawFinishReason: 'stop' },
      requestId: 'req_cal_1',
    });

    const assistant1Replayed = {
      role: 'assistant' as const,
      content: [{ type: 'text' as const, text: 'Here is the summary.' }],
      toolCalls: [{ type: 'function' as const, id: 'call_1', name: 'Read', arguments: '{"file_path":"README.md"}' }],
    };
    const assistant2Replayed = {
      role: 'assistant' as const,
      content: [{ type: 'text' as const, text: 'Done.' }],
      toolCalls: [],
    };
    const msgUser2 = { role: 'user' as const, content: [{ type: 'text' as const, text: 'Follow up question' }] };
    await loop.initializeHistory([msgUser1, assistant1Replayed, toolResult1, assistant2Replayed, msgUser2] as never);
    await loop.setProfile({
      modelAlias: 'kimi-code/k3',
      profileName: 'agent',
      thinkingLevel: 'high',
      systemPrompt: '# Day 2\nYou are Kimi Code with updated timestamp.',
    });
    await main.accessor.get(IEventDispatcher).flush();
    await server!.core.accessor.get(IAppendLogStore).flush();

    const timeline = await getJson<ContextExchangesResponse>(`/api/v1/sessions/${sid}/context/exchanges`);
    const req1Summary = timeline.exchanges.find((e) => e.id === 'req-1')!;
    const nextSummary = timeline.exchanges.find((e) => e.id === 'next')!;
    expect(req1Summary.tokens.input).toBe(45_000);
    expect(nextSummary.tokens.measured).toBe(false);
    expect(nextSummary.tokens.input).toBeGreaterThan(40_000);

    const nextDetail = await getJson<ContextExchangeDetail>(`/api/v1/sessions/${sid}/context/exchanges/next`);
    expect(nextDetail.delta?.prefix_intact).toBe(true);
    expect(nextDetail.delta?.removed_items).toEqual([]);
  });

  it('serves context summary, items, and exchanges when a historical session model was removed from config.toml', async () => {
    const sid = await createSession();
    const lifecycle = getLiveSessionById(server!.core.accessor, sid)!.accessor.get(IAgentLifecycleService);
    await lifecycle.create({ agentId: 'main' });
    const main = lifecycle.handleOf('main')!;
    const loop = main.accessor.get(IAgentLoopService);
    await loop.setProfile({
      modelAlias: 'deleted-provider/kimi-k2.6-300',
      profileName: 'agent',
      thinkingLevel: 'high',
      systemPrompt: 'You are Kimi Code.',
    });
    const exchangeLog = main.accessor.get(IAgentLlmExchangeLogService);
    const catalogModel = server!.core.accessor.get(IProviderCatalogService).get('kimi-code/k3');
    const fakeProtocol = {
      base: {
        media: { kinds: {} },
        encode: (mod: { model: { spec: { name: string } }; profile: { systemPrompt?: string }; content: { messages: unknown[] } }) => ({
          params: {
            model: mod.model.spec.name,
            system: mod.profile.systemPrompt,
            messages: mod.content.messages,
          },
        }),
      },
      options: undefined,
    } as never;

    const msgUser = { role: 'user' as const, content: [{ type: 'text' as const, text: 'Hello before provider removal' }] };
    const msgReply = { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'Hi there!' }], toolCalls: [] };
    const reqId = exchangeLog.beginAttempt({
      source: { type: 'turn', turnId: 1, step: 1 },
      modelAlias: 'deleted-provider/kimi-k2.6-300',
      protocol: 'openai',
      maxContextTokens: 262_144,
      attempt: 1,
      startedAt: 1000,
      request: {
        model: { spec: catalogModel.spec, thinking: { effort: 'high' } },
        protocol: fakeProtocol,
        profile: { systemPrompt: 'You are Kimi Code.', tools: [] },
        content: { messages: [msgUser] },
      } as never,
    })!;
    exchangeLog.completeAttempt(reqId, {
      type: 'done',
      message: msgReply as never,
      usage: { inputCacheRead: 10_000, inputCacheCreation: 0, inputOther: 2_000, output: 120 },
      finish: { finishReason: 'completed', rawFinishReason: 'stop' },
      requestId: 'req_deleted_model_1',
    });
    await loop.initializeHistory([msgUser, msgReply] as never);
    await main.accessor.get(IEventDispatcher).flush();
    await server!.core.accessor.get(IAppendLogStore).flush();
    await closeSessionById(server!.core.accessor, sid);

    const summary = await getJson<{ model?: string; tokens: { used: number; max?: number } }>(
      `/api/v1/sessions/${sid}/context/summary`,
    );
    expect(summary.model).toBe('deleted-provider/kimi-k2.6-300');
    expect(summary.tokens.max).toBe(262_144);

    const items = await getJson<{ total: number }>(`/api/v1/sessions/${sid}/context/items`);
    expect(items.total).toBeGreaterThan(0);

    const exchanges = await getJson<ContextExchangesResponse>(`/api/v1/sessions/${sid}/context/exchanges`);
    expect(exchanges.exchanges.map((e) => e.id)).toEqual(['req-1', 'next']);
    expect(exchanges.exchanges[1]?.tokens.max).toBe(262_144);

    const nextDetail = await getJson<ContextExchangeDetail>(`/api/v1/sessions/${sid}/context/exchanges/next`);
    expect(nextDetail.exchange.id).toBe('next');
  });

  it('calibrates cache breaks by cacheable prefix retention and preserves prefix hashes across coalesced tool text parts and prior compaction summaries', async () => {
    const sid = await createSession();
    const lifecycle = getLiveSessionById(server!.core.accessor, sid)!.accessor.get(IAgentLifecycleService);
    await lifecycle.create({ agentId: 'main' });
    const main = lifecycle.handleOf('main')!;
    const loop = main.accessor.get(IAgentLoopService);
    const exchangeLog = main.accessor.get(IAgentLlmExchangeLogService);
    const catalogModel = server!.core.accessor.get(IProviderCatalogService).get('kimi-code/k3');
    const switchedSpec = { ...catalogModel.spec, name: 'kimi-for-coding' };
    const fakeProtocol = {
      base: {
        media: { kinds: {} },
        encode: (mod: { model: { spec: { name: string } }; profile: { systemPrompt?: string }; content: { messages: unknown[] } }) => ({
          params: {
            model: mod.model.spec.name,
            system: mod.profile.systemPrompt,
            messages: mod.content.messages,
          },
        }),
      },
      options: undefined,
    } as never;

    const msgUser1 = { role: 'user' as const, content: [{ type: 'text' as const, text: 'Initial long session' }] };
    const msgOldReply = { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'Detailed analysis' }], toolCalls: [] };
    const req1 = exchangeLog.beginAttempt({
      source: { type: 'turn', turnId: 1, step: 1 },
      modelAlias: 'kimi-code/k3',
      protocol: 'openai',
      maxContextTokens: 262_144,
      attempt: 1,
      startedAt: 1000,
      request: {
        model: { spec: catalogModel.spec, thinking: { effort: 'high' } },
        protocol: fakeProtocol,
        profile: { systemPrompt: 'You are Kimi Code.', tools: [] },
        content: { messages: [msgUser1] },
      } as never,
    })!;
    exchangeLog.completeAttempt(req1, {
      type: 'done',
      message: msgOldReply as never,
      usage: { inputCacheRead: 162_500, inputCacheCreation: 0, inputOther: 6_000, output: 300 },
      finish: { finishReason: 'completed', rawFinishReason: 'stop' },
      requestId: 'req_cb_1',
    });

    const msgSummary = {
      role: 'user' as const,
      attributes: { origin: { kind: 'compaction_summary' as const } },
      content: [{ type: 'text' as const, text: 'Compacted summary checkpoint' }],
    };
    const msgCall = {
      role: 'assistant' as const,
      content: [],
      toolCalls: [
        { id: 'call_2', name: 'Read', arguments: '{"path":"b.ts"}' },
        { id: 'call_1', name: 'Read', arguments: '{"path":"a.ts"}' },
      ],
    };
    const msgToolSplit = {
      role: 'tool' as const,
      toolCallId: 'call_1',
      content: [
        { type: 'text' as const, text: 'export const a = 1;' },
        { type: 'text' as const, text: '<system>1 line read</system>' },
      ],
    };
    const msgTool2 = {
      role: 'tool' as const,
      toolCallId: 'call_2',
      content: [{ type: 'text' as const, text: 'export const b = 2;' }],
    };
    const msgReply2 = { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'Read both files' }], toolCalls: [] };
    const req2 = exchangeLog.beginAttempt({
      source: { type: 'turn', turnId: 2, step: 1 },
      modelAlias: 'kimi-code/k3',
      protocol: 'openai',
      maxContextTokens: 262_144,
      attempt: 1,
      startedAt: 2000,
      request: {
        model: { spec: catalogModel.spec, thinking: { effort: 'high' } },
        protocol: fakeProtocol,
        profile: { systemPrompt: 'You are Kimi Code.', tools: [] },
        content: { messages: [msgSummary, msgCall, msgToolSplit, msgTool2] },
      } as never,
    })!;
    exchangeLog.completeAttempt(req2, {
      type: 'done',
      message: msgReply2 as never,
      usage: { inputCacheRead: 73_000, inputCacheCreation: 0, inputOther: 12_400, output: 180 },
      finish: { finishReason: 'completed', rawFinishReason: 'stop' },
      requestId: 'req_cb_2',
    });

    const msgUser3 = { role: 'user' as const, content: [{ type: 'text' as const, text: 'hi after switching model' }] };
    const msgReply3 = { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'hello!' }], toolCalls: [] };
    const req3 = exchangeLog.beginAttempt({
      source: { type: 'turn', turnId: 3, step: 1 },
      modelAlias: 'kimi-for-coding',
      protocol: 'openai',
      maxContextTokens: 1_048_576,
      attempt: 1,
      startedAt: 3000,
      request: {
        model: { spec: switchedSpec, thinking: { effort: 'high' } },
        protocol: fakeProtocol,
        profile: { systemPrompt: 'You are Kimi Code.', tools: [] },
        content: { messages: [msgSummary, msgCall, msgToolSplit, msgTool2, msgReply2, msgUser3] },
      } as never,
    })!;
    exchangeLog.completeAttempt(req3, {
      type: 'done',
      message: msgReply3 as never,
      usage: { inputCacheRead: 768, inputCacheCreation: 0, inputOther: 79_560, output: 90 },
      finish: { finishReason: 'completed', rawFinishReason: 'stop' },
      requestId: 'req_cb_3',
    });

    const replayedCallReordered = {
      role: 'assistant' as const,
      content: [],
      toolCalls: [
        { id: 'call_1', name: 'Read', arguments: '{"path":"a.ts"}' },
        { id: 'call_2', name: 'Read', arguments: '{"path":"b.ts"}' },
      ],
    };
    const replayedToolMerged = {
      role: 'tool' as const,
      toolCallId: 'call_1',
      content: [{ type: 'text' as const, text: 'export const a = 1;\n<system>1 line read</system>' }],
    };
    await loop.initializeHistory(
      [msgSummary, replayedCallReordered, replayedToolMerged, msgTool2, msgReply2, msgUser3, msgReply3] as never,
    );
    await main.accessor.get(IEventDispatcher).flush();
    await server!.core.accessor.get(IAppendLogStore).flush();

    const exchanges = await getJson<ContextExchangesResponse>(`/api/v1/sessions/${sid}/context/exchanges`);
    const byId = new Map(exchanges.exchanges.map((e) => [e.id, e]));
    expect(byId.get('req-2')?.cache_break).toBeUndefined();
    expect(byId.get('req-3')?.cache_break).toEqual({
      reason: 'model_changed',
      prev_cache_read: 73_000,
      curr_cache_read: 768,
    });

    const compactionEvents = exchanges.events.filter((ev) => ev.kind === 'compaction');
    expect(compactionEvents.map((ev) => ev.exchange_id)).toEqual(['req-2']);

    const nextDetail = await getJson<ContextExchangeDetail>(`/api/v1/sessions/${sid}/context/exchanges/next`);
    expect(nextDetail.delta?.prefix_intact).toBe(true);
    expect(nextDetail.delta?.removed_items).toEqual([]);
  });

  it('closes each context page with its compaction request and attributes post-compaction messages to the page they entered', async () => {
    const sid = await createSession();
    const lifecycle = getLiveSessionById(server!.core.accessor, sid)!.accessor.get(IAgentLifecycleService);
    await lifecycle.create({ agentId: 'main' });
    const main = lifecycle.handleOf('main')!;
    const loop = main.accessor.get(IAgentLoopService);
    await loop.setProfile({
      modelAlias: 'kimi-code/k3',
      profileName: 'agent',
      thinkingLevel: 'high',
      systemPrompt: 'You are Kimi Code.',
    });
    const exchangeLog = main.accessor.get(IAgentLlmExchangeLogService);
    const catalogModel = server!.core.accessor.get(IProviderCatalogService).get('kimi-code/k3');
    const fakeProtocol = {
      base: {
        media: { kinds: {} },
        encode: (mod: { model: { spec: { name: string } }; content: { messages: unknown[] } }) => ({
          params: { model: mod.model.spec.name, messages: mod.content.messages },
        }),
      },
      options: undefined,
    } as never;
    const recordExchange = (
      source: { type: 'turn'; turnId: number; step: number } | { type: 'operation'; turnId: number; requestKind: string },
      startedAt: number,
      messages: readonly unknown[],
      response: unknown,
    ): void => {
      const id = exchangeLog.beginAttempt({
        source,
        modelAlias: 'kimi-code/k3',
        protocol: 'openai',
        maxContextTokens: 262_144,
        attempt: 1,
        startedAt,
        request: {
          model: { spec: catalogModel.spec, thinking: { effort: 'high' } },
          protocol: fakeProtocol,
          profile: { systemPrompt: 'You are Kimi Code.', tools: [] },
          content: { messages },
        } as never,
      })!;
      exchangeLog.completeAttempt(id, {
        type: 'done',
        message: response as never,
        usage: { inputCacheRead: 0, inputCacheCreation: 0, inputOther: 1_000 + startedAt, output: 50 },
        finish: { finishReason: 'completed', rawFinishReason: 'stop' },
      });
    };

    const hello = { role: 'user' as const, content: [{ type: 'text' as const, text: 'hello there' }] };
    const helloReply = { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'Hi! How can I help?' }], toolCalls: [] };
    const ask = { role: 'user' as const, content: [{ type: 'text' as const, text: 'benchmark the K31 model' }] };
    const readCall = {
      role: 'assistant' as const,
      content: [],
      toolCalls: [{ type: 'function' as const, id: 'call_bench', name: 'Read', arguments: '{"path":"bench.md"}' }],
    };
    const readResult = {
      role: 'tool' as const,
      toolCallId: 'call_bench',
      content: [{ type: 'text' as const, text: 'K31 decodes 83 tok/s' }],
    };
    const instruction = { role: 'user' as const, content: [{ type: 'text' as const, text: 'Summarize the conversation so far.' }] };
    const summaryReply = { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'Greeted the user and benchmarked K31.' }], toolCalls: [] };
    const summary = {
      role: 'user' as const,
      attributes: { origin: { kind: 'compaction_summary' as const } },
      content: [{ type: 'text' as const, text: 'Summary: greeted the user and benchmarked K31.' }],
    };
    const continuation = {
      role: 'user' as const,
      attributes: { origin: { kind: 'injection' as const, variant: COMPACTION_CONTINUATION_VARIANT } },
      content: [{ type: 'text' as const, text: '<system-reminder>Context compaction is complete.</system-reminder>' }],
    };
    const toolUpdate = {
      role: 'user' as const,
      attributes: { origin: { kind: 'injection' as const, variant: 'tool_update_pending' } },
      content: [{ type: 'text' as const, text: '<system-reminder>Tool "Read" has an update.</system-reminder>' }],
    };
    const answer = { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'K31 runs at 83 tok/s.' }], toolCalls: [] };

    recordExchange({ type: 'turn', turnId: 0, step: 1 }, 1_000, [hello], helloReply);
    recordExchange({ type: 'turn', turnId: 1, step: 1 }, 2_000, [hello, helloReply, ask], readCall);
    recordExchange(
      { type: 'operation', turnId: 1, requestKind: 'full_compaction' },
      3_000,
      [hello, helloReply, ask, readCall, readResult, instruction],
      summaryReply,
    );
    recordExchange({ type: 'turn', turnId: 1, step: 2 }, 4_000, [hello, ask, summary, continuation, toolUpdate], answer);
    await loop.initializeHistory([hello, ask, summary, continuation, toolUpdate, answer] as never);
    await main.accessor.get(IEventDispatcher).flush();

    const timeline = await getJson<ContextExchangesResponse>(`/api/v1/sessions/${sid}/context/exchanges`);
    expect(timeline.exchanges.map((ex) => [ex.id, ex.kind, ex.epoch, ex.turn_id, ex.step])).toEqual([
      ['req-1', 'turn', 1, 0, 1],
      ['req-2', 'turn', 1, 1, 1],
      ['req-3', 'compaction', 1, 1, undefined],
      ['req-4', 'turn', 2, 1, 2],
      ['next', 'next', 2, undefined, undefined],
    ]);

    const itemWith = (detail: ContextExchangeDetail, text: string) =>
      detail.items.find((it) => it.preview.includes(text));

    const closing = await getJson<ContextExchangeDetail>(`/api/v1/sessions/${sid}/context/exchanges/req-3`);
    expect(itemWith(closing, 'How can I help')).toMatchObject({ entered_exchange_id: 'req-2', origin_exchange_id: 'req-1' });
    expect(closing.items.find((it) => it.segment === 'tool_call')).toMatchObject({
      entered_exchange_id: 'req-3',
      origin_exchange_id: 'req-2',
    });
    expect(itemWith(closing, '83 tok/s')).toMatchObject({ role: 'tool', origin_exchange_id: 'req-2' });
    expect(itemWith(closing, 'Summarize the conversation')).toMatchObject({
      role: 'user',
      entered_exchange_id: 'req-3',
      origin_exchange_id: 'req-3',
    });
    expect(closing.items.some((it) => it.carried === true)).toBe(false);

    const opening = await getJson<ContextExchangeDetail>(`/api/v1/sessions/${sid}/context/exchanges/req-4`);
    expect(
      opening.items.filter((it) => it.role === 'user').map((it) => [it.preview, it.carried, it.origin_exchange_id]),
    ).toEqual([
      ['hello there', true, undefined],
      ['benchmark the K31 model', true, undefined],
    ]);
    expect(opening.items.find((it) => it.role === 'compaction')).toMatchObject({
      entered_exchange_id: 'req-4',
      origin_exchange_id: 'req-3',
    });
    expect(itemWith(opening, 'compaction is complete')).toMatchObject({ origin_exchange_id: 'req-3' });
    expect(itemWith(opening, 'has an update')).toMatchObject({
      entered_exchange_id: 'req-4',
      origin_exchange_id: 'req-4',
    });
    expect(opening.items.filter((it) => it.role !== 'system').every((it) => it.entered_exchange_id === 'req-4')).toBe(true);

    const live = await getJson<ContextExchangeDetail>(`/api/v1/sessions/${sid}/context/exchanges/next`);
    expect(itemWith(live, 'K31 runs at 83 tok/s')).toMatchObject({
      entered_exchange_id: 'next',
      origin_exchange_id: 'req-4',
    });
    expect(itemWith(live, 'hello there')?.carried).toBe(true);
  });
});
