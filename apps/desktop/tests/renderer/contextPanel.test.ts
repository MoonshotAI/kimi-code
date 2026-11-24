// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, ref, type App } from 'vue';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import { getIcon, type IconName } from '@moonshot-ai/app-client/icons';
import { sessionInfoStore } from '@moonshot-ai/app-client/stores';
import type {
  SessionContextExchangeDetail,
  SessionContextExchangesResponse,
  SessionContextItemsResponse,
} from '@moonshot-ai/app-core/api';

const mocks = vi.hoisted(() => ({
  getSessionContextExchanges: vi.fn(),
  getSessionContextExchangeDetail: vi.fn(),
  getSessionContextItems: vi.fn(),
  getSessionContextItem: vi.fn(),
  client: null as unknown,
  observation: { background: true, signal: new AbortController().signal },
}));

vi.mock('@moonshot-ai/app-client/client', () => ({
  getKimiWebApi: () => ({
    getSessionContextExchanges: mocks.getSessionContextExchanges,
    getSessionContextExchangeDetail: mocks.getSessionContextExchangeDetail,
    getSessionContextItems: mocks.getSessionContextItems,
    getSessionContextItem: mocks.getSessionContextItem,
  }),
  useKimiWebClient: () => mocks.client,
  sessionObservationOptions: (sessionId: string | undefined) => (sessionId ? mocks.observation : undefined),
}));

import ContextPanel from '../../src/renderer/inspector/ContextPanel.vue';

function buildFixtureExchanges(): {
  list: SessionContextExchangesResponse;
  details: Record<string, SessionContextExchangeDetail>;
} {
  const req1 = {
    id: 'req-1',
    seq: 1,
    kind: 'turn' as const,
    status: 'completed' as const,
    attempt: 1,
    main_line: true,
    turn_id: 1,
    step: 1,
    started_at: 1_700_000_000_000,
    finished_at: 1_700_000_001_000,
    model: 'kimi-k2.5',
    thinking_effort: 'high',
    tokens: {
      input: 86_300,
      measured: true,
      max: 256_000,
      output: 420,
      cache_read: 80_000,
      cache_creation: 6_300,
      input_other: 0,
    },
    timing: { ttft_ms: 280, duration_ms: 950 },
    groups: [
      { role: 'system', count: 1, tokens: 6_300 },
      { role: 'definition', count: 3, tokens: 12_000 },
      { role: 'user', count: 1, tokens: 68_000 },
    ],
    brief: {
      prompt: '排查上下文统计不准的问题',
      reply: 'Read(src/Composer.vue)',
    },
  };

  const req2 = {
    id: 'req-2',
    seq: 2,
    kind: 'compaction' as const,
    status: 'completed' as const,
    attempt: 1,
    main_line: true,
    turn_id: 2,
    step: 1,
    started_at: 1_700_000_010_000,
    finished_at: 1_700_000_012_000,
    model: 'kimi-k2.5',
    thinking_effort: 'high',
    tokens: {
      input: 42_300,
      measured: true,
      max: 256_000,
      output: 380,
      cache_read: 18_000,
      cache_creation: 24_300,
      input_other: 0,
      delta_input: -44_000,
    },
    timing: { ttft_ms: 310, duration_ms: 1_120 },
    cache_break: {
      reason: 'history_rewritten' as const,
      prev_cache_read: 80_000,
      curr_cache_read: 18_000,
    },
    groups: [
      { role: 'system', count: 1, tokens: 6_300 },
      { role: 'definition', count: 3, tokens: 12_000 },
      { role: 'compaction', count: 1, tokens: 4_000 },
      { role: 'user', count: 1, tokens: 2_000 },
      { role: 'assistant', count: 1, tokens: 400 },
      { role: 'tool', count: 1, tokens: 17_600 },
    ],
    brief: {
      prompt: '继续重构 ContextPanel',
      entered: 'Read · src/Composer.vue',
      reply: 'Bash(pnpm test)',
    },
  };

  const nextPreview = {
    id: 'next',
    kind: 'next' as const,
    status: 'preview' as const,
    attempt: 1,
    main_line: true,
    model: 'kimi-k2.5',
    tokens: {
      input: 44_500,
      measured: false,
      max: 256_000,
      delta_input: 2_200,
    },
    groups: [
      { role: 'system', count: 1, tokens: 6_300 },
      { role: 'definition', count: 3, tokens: 12_000 },
      { role: 'compaction', count: 1, tokens: 4_000 },
      { role: 'user', count: 1, tokens: 2_000 },
      { role: 'assistant', count: 1, tokens: 400 },
      { role: 'tool', count: 2, tokens: 19_800 },
    ],
    brief: {
      entered: 'Bash · pnpm test',
    },
  };

  const tools = [
    {
      id: 'tool-bash',
      name: 'Bash',
      source: 'builtin' as const,
      tokens: 3_200,
      call_count: 5,
      description: 'Execute shell command',
      params: [{ name: 'command', type: 'string', required: true, description: 'Command string' }],
      raw_schema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
    },
    {
      id: 'tool-mcp-linear',
      name: 'mcp__linear__list_issues',
      source: 'mcp' as const,
      tokens: 5_800,
      call_count: 0,
      description: 'List Linear issues',
      params: [{ name: 'team', type: 'string', required: false, description: 'Team key' }],
      raw_schema: { type: 'object', properties: { team: { type: 'string' } } },
    },
    {
      id: 'tool-read',
      name: 'Read',
      source: 'builtin' as const,
      tokens: 3_000,
      call_count: 0,
      description: 'Read local file',
      params: [{ name: 'path', type: 'string', required: true, description: 'Absolute file path' }],
      raw_schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    },
  ];

  const baseDetail: SessionContextExchangeDetail = {
    exchange: req2,
    tools_audit: {
      total_count: 3,
      total_tokens: 12_000,
      unused_count: 2,
      unused_tokens: 8_800,
      mcp_count: 1,
      mcp_tokens: 5_800,
    },
    tools,
    items: [
      {
        id: 'sys-0',
        hash: 'h-sys',
        role: 'system',
        title: '系统提示词',
        preview: 'You are Kimi Code.',
        tokens: 6_300,
        has_media: false,
        parts: [
          { kind: 'text', name: '系统提示', text: 'You are Kimi Code.', tokens: 1_300 },
          { kind: 'text', name: 'Communicating with the user', text: 'Match the user language.', tokens: 5_000 },
        ],
      },
      {
        id: 'cmp-1',
        hash: 'h-cmp',
        role: 'compaction',
        title: '压缩摘要检查点',
        preview: 'Summary of earlier debugging turns',
        tokens: 4_000,
        has_media: false,
        entered_exchange_id: 'req-2',
        entered_seq: 2,
        parts: [{ kind: 'text', text: 'Summary of earlier debugging turns', tokens: 4_000 }],
      },
      {
        id: 'usr-2',
        hash: 'h-usr',
        role: 'user',
        title: '继续重构 ContextPanel',
        preview: '继续重构 ContextPanel',
        tokens: 2_000,
        has_media: false,
        entered_exchange_id: 'req-2',
        entered_seq: 2,
        parts: [{ kind: 'text', text: '继续重构 ContextPanel', tokens: 2_000 }],
      },
      {
        id: 'asst-reply-1',
        hash: 'h-ar',
        role: 'assistant',
        segment: 'reply',
        model: 'kimi-k2.5',
        title: 'Assistant Reply',
        preview: '已定位 Composer.vue 的环形统计实现。',
        tokens: 400,
        has_media: false,
        entered_exchange_id: 'req-2',
        entered_seq: 2,
        parts: [{ kind: 'text', text: '已定位 Composer.vue 的环形统计实现。', tokens: 400 }],
      },
      {
        id: 'tool-res-1',
        hash: 'h-tr',
        role: 'tool',
        title: 'Read · src/Composer.vue',
        preview: 'const ring = computeUsage()',
        tokens: 17_600,
        has_media: false,
        line_count: 84,
        entered_exchange_id: 'req-2',
        entered_seq: 2,
        tool_meta: {
          tool_name: 'Read',
          args: { file_path: 'packages/app-components/src/composer/Composer.vue' },
          file_path: 'packages/app-components/src/composer/Composer.vue',
          duration_ms: 42,
        },
        parts: [{ kind: 'text', text: 'const ring = computeUsage()', tokens: 17_600 }],
      },
    ],
    delta: {
      previous_exchange_id: 'req-1',
      previous_seq: 1,
      previous_input_tokens: 86_300,
      previous_output_tokens: 420,
      current_input_tokens: 42_300,
      net_delta_tokens: -44_000,
      prefix_intact: false,
      system_changed: null,
      tools_added: [],
      tools_removed: [],
      added_items: [
        {
          id: 'cmp-1',
          hash: 'h-cmp',
          role: 'compaction',
          title: '压缩摘要检查点',
          preview: 'Summary of earlier debugging turns',
          tokens: 4_000,
          has_media: false,
          parts: [{ kind: 'text', text: 'Summary of earlier debugging turns', tokens: 4_000 }],
        },
      ],
      removed_items: [
        {
          id: 'old-usr-1',
          hash: 'h-old',
          role: 'user',
          title: '旧长日志消息（已被压缩）',
          preview: 'Full stacktrace from earlier run',
          tokens: 68_000,
          has_media: false,
          parts: [{ kind: 'text', text: 'Full stacktrace from earlier run', tokens: 68_000 }],
        },
      ],
    },
    files: [
      {
        path: 'packages/app-components/src/composer/Composer.vue',
        operations: ['read'],
        read_count: 2,
        write_count: 1,
        search_count: 0,
        tokens: 17_600,
      },
    ],
    commands: [
      {
        command: 'pnpm test',
        exchange_id: 'req-2',
        seq: 2,
        tokens: 1_200,
        is_error: false,
        duration_ms: 640,
      },
    ],
    suggestions: [],
    wire_body: {
      model: 'kimi-k2.5',
      max_tokens: 16_000,
      system: 'You are Kimi Code.',
      tools: [{ name: 'Bash' }, { name: 'mcp__linear__list_issues' }],
      messages: [{ role: 'user', content: '继续重构 ContextPanel' }],
    },
    response_meta: {
      usage: { input_tokens: 42_300, output_tokens: 380 },
      finish_reason: 'stop',
      request_id: 'req_xyz_002',
    },
  };

  const req1Detail: SessionContextExchangeDetail = {
    ...baseDetail,
    exchange: req1,
    delta: null,
  };

  const nextDetail: SessionContextExchangeDetail = {
    ...baseDetail,
    exchange: nextPreview,
    response_meta: undefined,
  };

  return {
    list: {
      session_id: 's1',
      agent_id: 'main',
      captured_at: 1_700_000_015_000,
      legacy_history: false,
      auxiliary_count: 2,
      exchanges: [req1, req2, nextPreview],
      events: [
        {
          id: 'ev-compact-2',
          exchange_id: 'req-2',
          seq: 2,
          kind: 'compaction',
          title: '上下文压缩释放 44k',
          detail: '移除 1 条历史长日志并生成压缩摘要',
          tokens_delta: -44_000,
        },
        {
          id: 'ev-inj-1',
          exchange_id: 'req-1',
          seq: 1,
          kind: 'injection',
          title: '注入 <system-reminder>',
          detail: 'todo 状态同步提醒',
          tokens_delta: 320,
        },
      ],
    },
    details: {
      'req-1': req1Detail,
      'req-2': baseDetail,
      next: nextDetail,
    },
  };
}

let app: App | undefined;
let host: HTMLDivElement | undefined;
const status = ref({ ctxUsed: 42_300, ctxMax: 256_000, modelId: 'kimi-k2.5' });
const activity = ref('idle');

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  status.value = { ctxUsed: 42_300, ctxMax: 256_000, modelId: 'kimi-k2.5' };
  activity.value = 'idle';
  mocks.client = {
    status,
    activity,
    models: ref([
      { id: 'free-tokens_kimi/coder', model: 'coder', displayName: 'Kimi Coder', provider: 'free-tokens_kimi' },
      { id: 'kimi-k2.5', model: 'kimi-k2.5', displayName: 'Kimi K2.5', provider: 'kimi-code' },
    ]),
  };

  const fixture = buildFixtureExchanges();
  mocks.getSessionContextExchanges.mockReset();
  mocks.getSessionContextExchanges.mockResolvedValue(fixture.list);
  mocks.getSessionContextExchangeDetail.mockReset();
  mocks.getSessionContextExchangeDetail.mockImplementation(
    async (_sid: string, exchangeId: string) => fixture.details[exchangeId] ?? fixture.details['req-2'],
  );
  mocks.getSessionContextItems.mockReset();
  mocks.getSessionContextItem.mockReset();
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  vi.unstubAllGlobals();
});

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
  }
}

async function mountPanel(initialWidth?: number): Promise<HTMLDivElement> {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp(ContextPanel, {
    sessionId: 's1',
    ...(initialWidth !== undefined ? { initialWidth } : {}),
  });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
  app.mount(host);
  await settle();
  return host;
}

function clickMainTab(root: HTMLElement, labelIncludes: string): void {
  const buttons = [...root.querySelectorAll<HTMLButtonElement>('.profiler-tabs [role="tab"]')];
  const match = buttons.find((b) => b.textContent?.includes(labelIncludes));
  if (!match) throw new Error(`Main tab containing "${labelIncludes}" not found`);
  match.click();
}

function clickSegment(scope: ParentNode, labelIncludes: string): void {
  const buttons = [...scope.querySelectorAll<HTMLButtonElement>('.ui-seg [role="tab"]')];
  const match = buttons.find((b) => b.textContent?.includes(labelIncludes));
  if (!match) throw new Error(`Segment containing "${labelIncludes}" not found`);
  match.click();
}

describe('ContextPanel HTTP Exchange Profiler', () => {
  it('renders clean window capacity bar without global model pill and shows lightweight model on assistant items', async () => {
    const root = await mountPanel(400);

    expect(mocks.getSessionContextExchanges).toHaveBeenCalledWith('s1', { includeAuxiliary: false }, undefined);
    expect(mocks.getSessionContextExchangeDetail).toHaveBeenCalledWith('s1', 'req-2', undefined, undefined);

    const headline = root.querySelector('.headline-numbers')!;
    expect(headline.textContent).toContain('41.3k');
    expect(headline.textContent).toContain('16.5%');
    expect(headline.textContent).not.toContain('Kimi K2.5');
    expect(headline.textContent).not.toContain('剩 ');

    const seqModel = root.querySelector('.row-model');
    expect(seqModel?.textContent).toBe('Kimi K2.5');

    const tabLabels = [...root.querySelectorAll('.profiler-tabs [role="tab"]')].map((el) => el.textContent?.trim());
    expect(tabLabels).toEqual(['顺序', '分类', '差值', '事件 2', '文件与命令', '原始报文']);

    const bars = root.querySelectorAll<HTMLButtonElement>('.bar-slot');
    expect(bars.length).toBe(3);

    bars[0]!.click();
    await settle();
    expect(mocks.getSessionContextExchangeDetail).toHaveBeenCalledWith('s1', 'req-1', undefined, undefined);
    expect(root.textContent).toContain('84.3k');
    expect(root.querySelector('.live-pill-btn')).toBeTruthy();

    root.querySelector<HTMLButtonElement>('.live-pill-btn')!.click();
    await settle();
    expect(root.textContent).toContain('41.3k');

    const auxBtn = root.querySelector<HTMLButtonElement>('.aux-pill');
    expect(auxBtn?.textContent).toContain('2');
    auxBtn!.click();
    await settle();
    expect(mocks.getSessionContextExchanges).toHaveBeenLastCalledWith('s1', { includeAuxiliary: true }, undefined);
  });

  it('switches between sequence and category views and opens clean modal Dialog for items and tools', async () => {
    const root = await mountPanel(400);

    const seqReadRow = [...root.querySelectorAll<HTMLButtonElement>('.seq-row')].find(
      (b) => b.textContent?.includes('Read') && b.textContent?.includes('Composer.vue'),
    );
    expect(seqReadRow).toBeTruthy();
    seqReadRow!.click();
    await settle();

    const dialog = document.body.querySelector('.ui-dialog');
    expect(dialog).toBeTruthy();
    expect(dialog!.textContent).toContain('file_path');
    expect(dialog!.textContent).toContain('packages/app-components/src/composer/Composer.vue');
    expect(dialog!.textContent).toContain('const ring = computeUsage()');

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
    await settle();
    expect(dialog!.textContent).toContain('Kimi K2.5');
    expect(dialog!.textContent).toContain('已定位 Composer.vue 的环形统计实现。');

    dialog!.querySelector<HTMLButtonElement>('[aria-label="关闭详情"]')!.click();
    await settle();
    expect(document.body.querySelector('.ui-dialog')).toBeNull();

    clickMainTab(root, '分类');
    await settle();

    const sysHeader = [...root.querySelectorAll<HTMLButtonElement>('.category-head')].find((b) =>
      b.textContent?.includes('系统提示词'),
    );
    expect(sysHeader?.textContent).toContain('2 段');
    sysHeader!.click();
    await settle();
    expect(root.textContent).toContain('Communicating with the user');

    const toolRowHeader = [...root.querySelectorAll<HTMLButtonElement>('.category-head')].find((b) =>
      b.textContent?.includes('工具定义'),
    );
    toolRowHeader!.click();
    await settle();
    const mcpToolRow = [...root.querySelectorAll<HTMLButtonElement>('.tool-row')].find((b) =>
      b.textContent?.includes('mcp__linear__list_issues'),
    );
    mcpToolRow!.click();
    await settle();

    const toolDialog = document.body.querySelector('.ui-dialog');
    expect(toolDialog).toBeTruthy();
    expect(toolDialog!.textContent).toContain('List Linear issues');
    expect(toolDialog!.textContent).toContain('Team key');
  });

  it('inspects HTTP request delta via modal Dialog, events, files, and wire JSON', async () => {
    const root = await mountPanel(400);

    clickMainTab(root, '差值');
    await settle();
    expect(root.textContent).toContain('压缩/改写');
    expect(root.textContent).toContain('旧长日志消息（已被压缩）');

    const removedBtn = [...root.querySelectorAll<HTMLButtonElement>('.delta-item-row')].find((b) =>
      b.textContent?.includes('旧长日志消息（已被压缩）'),
    );
    removedBtn!.click();
    await settle();
    const deltaDialog = document.body.querySelector('.ui-dialog');
    expect(deltaDialog?.textContent).toContain('Full stacktrace from earlier run');
    deltaDialog!.querySelector<HTMLButtonElement>('[aria-label="关闭详情"]')!.click();
    await settle();

    clickMainTab(root, '事件');
    await settle();
    expect(root.textContent).toContain('注入 <system-reminder>');
    const injCard = [...root.querySelectorAll<HTMLButtonElement>('.event-card')].find((b) =>
      b.textContent?.includes('注入 <system-reminder>'),
    );
    injCard!.click();
    await settle();
    expect(root.textContent).toContain('84.3k');

    root.querySelector<HTMLButtonElement>('.live-pill-btn')!.click();
    await settle();

    clickMainTab(root, '文件与命令');
    await settle();
    expect(root.textContent).toContain('Composer.vue');
    expect(root.textContent).toContain('pnpm test');

    clickMainTab(root, '原始报文');
    await settle();
    expect(root.textContent).toContain('max_tokens');
    clickSegment(root, '响应');
    await settle();
    expect(root.textContent).toContain('req_xyz_002');
  });

  it('keeps navigation tabs visible on single-preview legacy sessions and attributes model to assistant items', async () => {
    const fixture = buildFixtureExchanges();
    const previewEx = {
      ...fixture.list.exchanges[2]!,
      model_alias: 'free-tokens_kimi/coder',
    };
    mocks.getSessionContextExchanges.mockResolvedValueOnce({
      session_id: 's1',
      agent_id: 'main',
      captured_at: 1_700_000_020_000,
      legacy_history: true,
      auxiliary_count: 0,
      exchanges: [previewEx],
      events: [],
    });
    mocks.getSessionContextExchangeDetail.mockResolvedValueOnce({
      ...fixture.details['next']!,
      exchange: previewEx,
      items: fixture.details['next']!.items.map((it) =>
        it.role === 'assistant' ? { ...it, model: 'free-tokens_kimi/coder' } : it,
      ),
      delta: null,
      files: [],
      commands: [],
      wire_body: undefined,
      response_meta: undefined,
    });

    const root = await mountPanel(400);
    expect(root.querySelector('.stepper-row')).toBeNull();
    expect(root.querySelector('.profiler-tabs')).toBeTruthy();
    expect(root.querySelector('.headline-numbers')?.textContent).not.toContain('Kimi Coder');
    expect(root.querySelector('.row-model')?.textContent).toBe('Kimi Coder');
    expect(root.textContent).toContain('43.5k');
  });

  it('falls back cleanly to /context/items, pairs tool results with calls, populates files tab, and lazy-hydrates modal details', async () => {
    mocks.getSessionContextExchanges.mockRejectedValueOnce(Object.assign(new Error('404 Not Found'), { status: 404 }));
    const longThinking =
      'We need respond to hi likely simple greeting. Even simple greeting check if user messages include system reminder.';
    const fallbackRes: SessionContextItemsResponse = {
      summary: {
        session_id: 's1',
        agent_id: 'main',
        captured_at: 1_700_000_000_000,
        model: 'free-tokens_kimi/coder',
        tokens: { used: 72_300, max: 1_048_576 },
        groups: [
          { role: 'system', count: 1, tokens: 72_210 },
          { role: 'user', count: 1, tokens: 2 },
          { role: 'assistant', count: 2, tokens: 88 },
          { role: 'tool', count: 1, tokens: 320 },
        ],
      },
      tools: [],
      items: [
        {
          id: 'msg-1',
          role: 'user',
          preview: 'hi',
          tokens: 2,
          has_media: false,
        },
        {
          id: 'msg-2',
          role: 'assistant',
          segment: 'thinking',
          preview: longThinking,
          tokens: 78,
          has_media: false,
        },
        {
          id: 'msg-3',
          role: 'assistant',
          segment: 'tool_call',
          name: 'Read',
          preview: '{"path":"packages/agent-core-v2/package.json"}',
          tokens: 10,
          has_media: false,
        },
        {
          id: 'msg-4',
          role: 'tool',
          name: 'Read',
          preview: '1 { 2 "name": "@moonshot-ai/agent-core-v2" }',
          tokens: 320,
          has_media: false,
        },
      ],
      total: 4,
      has_more: false,
    };
    mocks.getSessionContextItems.mockResolvedValueOnce(fallbackRes);
    mocks.getSessionContextItem.mockResolvedValueOnce({
      id: 'msg-2',
      role: 'assistant',
      segment: 'thinking',
      tokens: 78,
      has_media: false,
      parts: [{ kind: 'think', text: `${longThinking}\nFull hydrated thinking trace.` }],
      raw: {},
    });

    const root = await mountPanel(400);
    expect(mocks.getSessionContextItems).toHaveBeenCalled();
    expect(root.querySelector('.profiler-tabs')).toBeTruthy();

    clickMainTab(root, '分类');
    await settle();

    expect(root.textContent).toContain('<0.1%');
    expect(root.textContent).not.toContain('{"path"');
    expect(root.textContent).not.toContain('1 { 2 "name"');

    const readRows = [...root.querySelectorAll<HTMLButtonElement>('.item-row')].filter((b) =>
      b.textContent?.includes('Read'),
    );
    expect(readRows.length).toBe(2);
    expect(readRows[1]!.textContent).toContain('packages/agent-core-v2/package.json');

    const thinkingRow = [...root.querySelectorAll<HTMLButtonElement>('.item-row')].find((b) =>
      b.textContent?.includes('思考'),
    );
    expect(thinkingRow).toBeTruthy();
    thinkingRow!.click();
    await settle();
    expect(mocks.getSessionContextItem).toHaveBeenCalledWith('s1', 'msg-2');
    expect(document.body.querySelector('.ui-dialog')?.textContent).toContain('Full hydrated thinking trace.');

    document.body.querySelector<HTMLButtonElement>('.ui-dialog [aria-label="关闭详情"]')!.click();
    await settle();

    clickMainTab(root, '文件与命令');
    await settle();
    expect(root.textContent).toContain('package.json');
  });

  it('renders side-by-side dual-column workbench when expanded full screen and refreshes on status updates', async () => {
    const root = await mountPanel(1120);

    expect(root.querySelector('.dual-workbench')).toBeTruthy();
    expect(root.textContent).toContain('工具定义');
    expect(root.textContent).toContain('旧长日志消息（已被压缩）');

    const callsBefore = mocks.getSessionContextExchanges.mock.calls.length;
    await sessionInfoStore().refresh('s1');
    await settle();
    expect(mocks.getSessionContextExchanges.mock.calls.length).toBeGreaterThan(callsBefore);
    expect(mocks.getSessionContextExchanges.mock.calls.at(-1)?.[2]).toBe(mocks.observation);
  });

  it('freezes background refreshes and preserves scroll stability while system prompt dialog is open during active turns', async () => {
    const root = await mountPanel(400);
    const sysRow = root.querySelector<HTMLButtonElement>('.prefix-row[data-context-role="system"]');
    expect(sysRow).toBeTruthy();
    sysRow!.click();
    await settle();

    expect(document.body.querySelector('.ui-dialog')?.textContent).toContain('Communicating with the user');
    const callsWhileOpenStart = mocks.getSessionContextExchanges.mock.calls.length;
    vi.mocked(Element.prototype.scrollIntoView).mockClear();

    activity.value = 'running';
    status.value = { ctxUsed: 48_000, ctxMax: 256_000, modelId: 'kimi-k2.5' };
    await nextTick();
    activity.value = 'awaiting-approval';
    status.value = { ctxUsed: 52_000, ctxMax: 256_000, modelId: 'kimi-k2.5' };
    await nextTick();
    activity.value = 'idle';
    await settle();

    expect(mocks.getSessionContextExchanges.mock.calls.length).toBe(callsWhileOpenStart);
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
    expect(document.body.querySelector('.ui-dialog')?.textContent).toContain('Communicating with the user');

    document.body.querySelector<HTMLButtonElement>('.ui-dialog [aria-label="关闭详情"]')!.click();
    await settle();

    expect(mocks.getSessionContextExchanges.mock.calls.length).toBe(callsWhileOpenStart + 1);
  });

  it('reconstructs step timeline, delta, lifecycle events, wire payload, and hydrated system cache in /context/items fallback', async () => {
    mocks.getSessionContextExchanges.mockRejectedValueOnce(
      Object.assign(new Error('404 Not Found'), { status: 404 }),
    );
    const buildMultiStepFallback = (extraTokens = 0): SessionContextItemsResponse => ({
      summary: {
        session_id: 's1',
        agent_id: 'main',
        captured_at: 1_700_000_020_000,
        model: 'kimi-k2.5',
        tokens: { used: 10_650 + extraTokens, max: 256_000 },
        groups: [
          { role: 'system', count: 1, tokens: 8_000 },
          { role: 'definition', count: 1, tokens: 1_000 },
          { role: 'reminder', count: 1, tokens: 120 },
          { role: 'user', count: 1, tokens: 30 },
          { role: 'assistant', count: 3, tokens: 300 + extraTokens },
          { role: 'tool', count: 1, tokens: 1_200 },
        ],
      },
      tools: [
        {
          id: 'tool-0',
          role: 'definition',
          name: 'Read',
          preview: 'Read file contents',
          tokens: 1_000,
          has_media: false,
        },
      ],
      items: [
        {
          id: 'system',
          role: 'system',
          preview: 'You are Kimi Code preview.',
          tokens: 8_000,
          has_media: false,
        },
        {
          id: 'message-0',
          role: 'user',
          sequence: 1,
          preview: '检查 package.json 版本',
          tokens: 30,
          has_media: false,
        },
        {
          id: 'message-1',
          role: 'reminder',
          name: 'todo',
          sequence: 2,
          preview: '<system-reminder>Todo list synced</system-reminder>',
          tokens: 120,
          has_media: false,
        },
        {
          id: 'message-2-part-0',
          role: 'assistant',
          segment: 'thinking',
          sequence: 3,
          preview: 'Let me read package.json first.',
          tokens: 160,
          has_media: false,
        },
        {
          id: 'message-2-call-0',
          role: 'assistant',
          segment: 'tool_call',
          name: 'Read',
          sequence: 3,
          preview: '{"path":"package.json"}',
          tokens: 40,
          has_media: false,
        },
        {
          id: 'message-3',
          role: 'tool',
          name: 'Read',
          sequence: 4,
          preview: '{"name":"kimi-code","version":"2.0.0"}',
          tokens: 1_200,
          has_media: false,
        },
        {
          id: 'message-4-part-0',
          role: 'assistant',
          segment: 'reply',
          sequence: 5,
          preview: '当前版本是 2.0.0。',
          tokens: 100 + extraTokens,
          has_media: false,
        },
      ],
      total: 7,
      has_more: false,
    });

    mocks.getSessionContextItems
      .mockResolvedValueOnce(buildMultiStepFallback(0))
      .mockResolvedValueOnce(buildMultiStepFallback(50));
    mocks.getSessionContextItem.mockImplementation(async (_sid: string, itemId: string) => {
      if (itemId === 'system') {
        return {
          id: 'system',
          role: 'system',
          tokens: 8_000,
          has_media: false,
          parts: [
            { kind: 'text', name: '系统提示', text: 'You are Kimi Code full section 1.', tokens: 4_000 },
            { kind: 'text', name: 'Core Constraints', text: 'Never guess contracts.', tokens: 4_000 },
          ],
          raw: 'You are Kimi Code full section 1.\n\n## Core Constraints\nNever guess contracts.',
        };
      }
      return {
        id: itemId,
        role: 'assistant',
        tokens: 100,
        has_media: false,
        parts: [{ kind: 'text', text: 'Hydrated item' }],
        raw: {},
      };
    });

    const root = await mountPanel(400);
    expect(mocks.getSessionContextExchanges).toHaveBeenCalledTimes(1);
    expect(root.querySelector('.stepper-row')).toBeTruthy();
    expect(root.querySelectorAll('.bar-slot').length).toBe(3);

    clickMainTab(root, '差值');
    await settle();
    expect(root.textContent).not.toContain('暂无前序请求可对比');
    expect(root.textContent).toContain('当前版本是 2.0.0。');

    clickMainTab(root, '事件');
    await settle();
    expect(root.textContent).not.toContain('暂无生命周期事件');
    expect(root.textContent).toContain('注入 · todo');

    const eventJumpBtn = root.querySelector<HTMLButtonElement>('.event-card');
    expect(eventJumpBtn).toBeTruthy();
    eventJumpBtn!.click();
    await settle();

    clickMainTab(root, '差值');
    await settle();
    expect(root.textContent).toContain('首轮基准');
    expect(root.textContent).toContain('系统与工具');
    expect(root.textContent).not.toContain('暂无前序请求可对比');

    const bars = root.querySelectorAll<HTMLButtonElement>('.bar-slot');
    bars[1]!.click();
    await settle();
    expect(root.textContent).toContain('前缀追加');
    expect(root.textContent).toContain('+1.4k');
    expect(root.textContent).toContain('package.json');

    clickMainTab(root, '原始报文');
    await settle();
    expect(root.textContent).not.toContain('该请求未记录原始报文');
    expect(root.textContent).toContain('You are Kimi Code full section 1.');
    clickSegment(root, '响应');
    await settle();
    expect(root.textContent).toContain('当前版本是 2.0.0。');

    const systemCallsBeforeRefresh = mocks.getSessionContextItem.mock.calls.filter(
      (c) => c[1] === 'system',
    ).length;
    expect(systemCallsBeforeRefresh).toBe(1);

    await sessionInfoStore().refresh('s1');
    await settle();
    expect(mocks.getSessionContextExchanges).toHaveBeenCalledTimes(1);

    clickMainTab(root, '顺序');
    await settle();
    const sysRow = root.querySelector<HTMLButtonElement>('.prefix-row[data-context-role="system"]');
    expect(sysRow).toBeTruthy();
    sysRow!.click();
    await settle();
    expect(document.body.querySelector('.ui-dialog')?.textContent).toContain('Core Constraints');
    const systemCallsAfterRefresh = mocks.getSessionContextItem.mock.calls.filter(
      (c) => c[1] === 'system',
    ).length;
    expect(systemCallsAfterRefresh).toBe(1);
  });

  it('places request evolution at the top without duplicate labels, renders cache legends, and supports arbitrary two-request diff with click-resets-to-previous', async () => {
    mocks.getSessionContextExchanges.mockRejectedValueOnce(
      Object.assign(new Error('404 Not Found'), { status: 404 }),
    );
    mocks.getSessionContextItems.mockResolvedValueOnce({
      summary: {
        session_id: 's1',
        agent_id: 'main',
        captured_at: 1_700_000_030_000,
        model: 'kimi-k2.5',
        tokens: { used: 12_250, max: 256_000 },
        groups: [
          { role: 'system', count: 1, tokens: 8_000 },
          { role: 'definition', count: 1, tokens: 1_000 },
          { role: 'user', count: 2, tokens: 150 },
          { role: 'assistant', count: 3, tokens: 1_900 },
          { role: 'tool', count: 1, tokens: 1_200 },
        ],
      },
      tools: [
        {
          id: 'tool-0',
          role: 'definition',
          name: 'Read',
          preview: 'Read file',
          tokens: 1_000,
          has_media: false,
        },
      ],
      items: [
        { id: 'system', role: 'system', preview: 'System prompt', tokens: 8_000, has_media: false },
        { id: 'message-0', role: 'user', sequence: 1, preview: 'Step 1 prompt', tokens: 50, has_media: false },
        { id: 'message-1-call-0', role: 'assistant', segment: 'tool_call', name: 'Read', sequence: 2, preview: '{"path":"a.ts"}', tokens: 200, has_media: false },
        { id: 'message-2', role: 'tool', name: 'Read', sequence: 3, preview: 'export const a = 1;', tokens: 1_200, has_media: false },
        { id: 'message-3-part-0', role: 'assistant', segment: 'reply', sequence: 4, preview: 'Read a.ts done.', tokens: 500, has_media: false },
        { id: 'message-4', role: 'user', sequence: 5, preview: 'Step 2 follow-up', tokens: 100, has_media: false },
        { id: 'message-5-part-0', role: 'assistant', segment: 'reply', sequence: 6, preview: 'Final summary.', tokens: 1_200, has_media: false },
      ],
      total: 7,
      has_more: false,
    });

    const root = await mountPanel(440);
    const overview = root.querySelector('.pinned-overview')!;
    expect(overview.firstElementChild?.classList.contains('trend-box')).toBe(true);
    expect(overview.lastElementChild?.classList.contains('headline-block')).toBe(true);

    const pickerText = root.querySelector('.exchange-picker')?.textContent ?? '';
    expect(pickerText).not.toContain('12.3k');

    const bars = root.querySelectorAll<HTMLButtonElement>('.bar-slot');
    expect(bars.length).toBe(4);
    bars[1]!.dispatchEvent(new FocusEvent('focus'));
    await nextTick();
    expect(root.querySelector('.trend-title')?.textContent).toBe('请求演进');

    clickSegment(overview, '缓存');
    await settle();
    expect(root.querySelector('.cache-legend-row')?.textContent).toContain('可复用前缀');
    expect(root.querySelector('.cache-legend-row')?.textContent).toContain('前缀估算');
    expect(root.querySelector('[data-cache-kind="init"]')).toBeTruthy();
    expect(root.querySelector('[data-cache-kind="appended"]')).toBeTruthy();

    clickSegment(overview, '差值 Δ');
    await settle();
    expect(root.querySelector('.delta-compare-bar')).toBeTruthy();
    expect(root.textContent).toContain('Final summary.');

    bars[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
    await settle();
    expect(bars[0]!.classList.contains('is-compare-base')).toBe(true);
    expect(root.textContent).toContain('基准输入');
    expect(root.textContent).toContain('跨越请求');
    expect(root.textContent).toContain('恢复对比上一次');
    expect(root.textContent).toContain('a.ts');
    expect(root.textContent).toContain('Step 2 follow-up');
    expect(root.textContent).toContain('Final summary.');

    bars[2]!.click();
    await settle();
    expect(bars[0]!.classList.contains('is-compare-base')).toBe(false);
    expect(root.textContent).not.toContain('恢复对比上一次');
    expect(root.textContent).toContain('上次输入');
    expect(root.textContent).toContain('Step 2 follow-up');
    expect(root.textContent).not.toContain('Final summary.');
  });
});
