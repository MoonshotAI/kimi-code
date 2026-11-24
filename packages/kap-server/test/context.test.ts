import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  agentContextOf,
  closeSessionById,
  DYNAMIC_TOOL_SCHEMA_VARIANT,
  getLiveSessionById,
  IAgentLifecycleService,
  IAgentLlmExchangeLogService,
  IAgentLoopService,
  IAppendLogStore,
  IEventDispatcher,
  IModelCatalog,
  ISessionTokenCountingService,
  IWireService,
  type ContextMessage,
  type IAgentScopeHandle,
  type ScopeSeed,
} from '@moonshot-ai/agent-core-v2';
import { historyEntryFromContext } from '@moonshot-ai/agent-core-v2/agent/loop/history';
import { estimateTokens } from '@moonshot-ai/agent-core-v2/llm-adapter/contract/tokens';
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
    const modelCatalog: IModelCatalog = {
      _serviceBrand: undefined,
      get: (id: string) => ({
        id,
        providerName: 'kimi',
        providerType: 'kimi',
        protocol: 'openai',
        maxOutputSize: 8192,
        spec: {
          name: id,
          maxContextSize: 262144,
          capability: {
            tool_use: true,
            thinking: true,
            dynamically_loaded_tools: true,
          },
        },
      } as never),
      findByName: () => [],
      listModels: async () => [],
      listProviders: async () => [],
      getProvider: async () => {
        throw new Error('not implemented');
      },
      setDefaultModel: async () => {
        throw new Error('not implemented');
      },
    };
    const seeds: ScopeSeed = [[IModelCatalog, modelCatalog]];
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
    loop.replaceHistory(
      [
        { role: 'user', content: [{ type: 'text', text: 'summarize the repository layout' }] },
        {
          role: 'assistant',
          content: [{ type: 'text', text: 'It is a TypeScript monorepo with apps and packages.' }],
          toolCalls: [],
        },
      ],
      'fork',
    );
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
    loop.replaceHistory(
      [
        { role: 'user', content: [{ type: 'text', text: 'hello' }] },
        historyEntryFromContext(dynamicSchema),
      ],
      'fork',
    );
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
    main.accessor.get(IAgentLoopService).replaceHistory(
      [
        {
          role: 'user',
          content: [
            { type: 'text', text: minified },
            { type: 'image_url', imageUrl: { url: imageData } },
          ],
        },
      ],
      'fork',
    );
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
    loop.replaceHistory([{ role: 'user', content: [{ type: 'text', text: 'inspect me' }] }], 'fork');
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
    loop.replaceHistory(
      [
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
      ],
      'fork',
    );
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

  it('flags pre-existing unrecorded sessions as legacy_history while serving the next request preview', async () => {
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
    const catalogModel = server!.core.accessor.get(IModelCatalog).get('kimi-code/k3');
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
    });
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
    });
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
    });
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
        model: { spec: catalogModel.spec, thinking: { effort: 'high' } },
        protocol: fakeProtocol,
        profile: { systemPrompt: '# Identity\nYou are Kimi Code.', tools },
        content: { messages: [msgCompacted, msgUser2] as never },
      } as never,
    });
    exchangeLog.completeAttempt(req3Id, {
      type: 'done',
      message: { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'Done!' }], toolCalls: [] } as never,
      usage: { inputCacheRead: 900, inputCacheCreation: 0, inputOther: 200, output: 40 },
      finish: { finishReason: 'completed', rawFinishReason: 'stop' },
      requestId: 'req_trace_3',
    });

    await server!.core.accessor.get(IAppendLogStore).flush();
    await closeSessionById(server!.core.accessor, sid);

    const timeline = await getJson<ContextExchangesResponse>(`/api/v1/sessions/${sid}/context/exchanges`);
    expect(timeline.legacy_history).toBe(false);
    expect(timeline.auxiliary_count).toBe(1);
    expect(timeline.exchanges.map((entry) => [entry.id, entry.tokens.input, entry.tokens.delta_input])).toEqual([
      ['req-1', 1500, undefined],
      ['req-3', 2420, 920],
      ['req-4', 1100, -1320],
      ['next', timeline.exchanges[3]!.tokens.input, timeline.exchanges[3]!.tokens.delta_input],
    ]);

    const allExchanges = await getJson<ContextExchangesResponse>(
      `/api/v1/sessions/${sid}/context/exchanges?include_auxiliary=true`,
    );
    expect(allExchanges.exchanges.some((entry) => entry.id === 'req-2' && entry.status === 'failed')).toBe(true);
    expect(timeline.events.some((ev) => ev.kind === 'injection')).toBe(true);
    expect(timeline.events.some((ev) => ev.kind === 'compaction')).toBe(true);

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

    const missing = await getEnvelope<null>(`/api/v1/sessions/${sid}/context/exchanges/req-999`);
    expect(missing.code).toBe(ErrorCode.MESSAGE_NOT_FOUND);
  });
});
