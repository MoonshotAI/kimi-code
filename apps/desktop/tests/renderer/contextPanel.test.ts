// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, ref, type App } from 'vue';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import { getIcon, type IconName } from '@moonshot-ai/app-ui/icons';
import { sessionInfoStore } from '@moonshot-ai/app-client/stores';
import type {
  SessionContextExchangeDetail,
  SessionContextExchangeSummary,
  SessionContextExchangesResponse,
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

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ContextPanel from '../../src/renderer/inspector/ContextPanel.vue';
import {
  buildMetricSparkline,
  computeSessionTelemetrySummary,
  exchangeTps,
  formatDurationMs,
  formatTps,
} from '../../src/renderer/inspector/contextProfilerHelpers';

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
    timing: { ttft_ms: 280, stream_ms: 700, duration_ms: 950 },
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
    timing: { ttft_ms: 310, stream_ms: 760, duration_ms: 1_120 },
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

function cleanupMount(): void {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
}

afterEach(() => {
  cleanupMount();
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

    expect(mocks.getSessionContextExchanges).toHaveBeenCalledWith('s1', undefined, undefined);
    expect(mocks.getSessionContextExchangeDetail).toHaveBeenCalledWith('s1', 'req-2', undefined, undefined);

    const headline = root.querySelector('.headline-numbers')!;
    expect(headline.textContent).toContain('41.3k');
    expect(headline.textContent).toContain('16.5%');
    expect(headline.textContent).not.toContain('Kimi K2.5');
    expect(headline.textContent).toContain('上下文用量');
    expect(headline.textContent).not.toContain('剩 ');

    const seqModel = root.querySelector('.row-model');
    expect(seqModel?.textContent).toBe('Kimi K2.5');

    const allToolbarTabs = [...root.querySelectorAll('.detail-switch-bar [role="tab"]')].map((el) =>
      el.textContent?.trim(),
    );
    expect(allToolbarTabs).toEqual(['上下文构成', '变更对比', '原始报文']);
    expect(root.querySelector('.delta-filter-btn')).toBeNull();

    const bars = root.querySelectorAll<HTMLButtonElement>('.bar-slot');
    expect(bars.length).toBe(3);

    bars[0]!.click();
    await settle();
    expect(mocks.getSessionContextExchangeDetail).toHaveBeenCalledWith('s1', 'req-1', undefined, undefined);
    expect(root.textContent).toContain('84.3k');
    expect(root.querySelector('.live-pill-btn')).toBeNull();
    expect(root.querySelector('.zoom-req-title')).toBeNull();
    expect(root.querySelector('.primary-usage .ui-tip')).toBeNull();

    bars[0]!.click();
    await settle();
    expect(root.textContent).toContain('41.3k');
    expect(root.querySelector('.aux-pill')).toBeNull();
  });

  it('filters unified context items via 100%-proportional composition bar and role chips and opens modal Dialog for items and tools', async () => {
    const root = await mountPanel(400);

    const compSegs = [...root.querySelectorAll<HTMLButtonElement>('.composition-bar .comp-seg')];
    expect(compSegs.length).toBeGreaterThan(2);
    const totalPctWidth = compSegs.reduce((sum, seg) => sum + Number.parseFloat(seg.style.width || '0'), 0);
    expect(totalPctWidth).toBeGreaterThan(99);
    expect(totalPctWidth).toBeLessThan(101);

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

    const sysChip = root.querySelector<HTMLButtonElement>('.role-chip[data-role-chip="system"]')!;
    sysChip.click();
    await settle();
    expect(sysChip.getAttribute('aria-pressed')).toBe('true');
    expect(root.textContent).toContain('Communicating with the user');

    const defSeg = root.querySelector<HTMLButtonElement>('.comp-seg[data-context-role="definition"]')!;
    defSeg.click();
    await settle();
    expect(sysChip.getAttribute('aria-pressed')).toBe('true');
    expect(defSeg.getAttribute('aria-pressed')).toBe('true');
    expect(root.querySelector('.seq-row[data-context-role="system"]')).toBeTruthy();
    expect(root.querySelector('.seq-row[data-context-role="definition"]')).toBeTruthy();

    sysChip.click();
    await settle();
    expect(sysChip.getAttribute('aria-pressed')).toBe('false');
    expect(defSeg.getAttribute('aria-pressed')).toBe('true');
    const mcpToolRow = [...root.querySelectorAll<HTMLButtonElement>('.tool-row')].find((b) =>
      b.textContent?.includes('mcp__linear__list_issues'),
    );
    expect(mcpToolRow).toBeTruthy();
    mcpToolRow!.click();
    await settle();

    const toolDialog = document.body.querySelector('.ui-dialog');
    expect(toolDialog).toBeTruthy();
    expect(toolDialog!.textContent).toContain('List Linear issues');
    expect(toolDialog!.textContent).toContain('Team key');
    toolDialog!.querySelector<HTMLButtonElement>('[aria-label="关闭详情"]')!.click();
    await settle();

    defSeg.click();
    await settle();
    expect(root.querySelector('.role-chip[data-role-chip="all"]')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('supports inline compaction inspection, file/command search, and inline switch to raw wire JSON view', async () => {
    const root = await mountPanel(400);

    expect(root.textContent).toContain('上下文已压缩');
    const showRemovedBtn = root.querySelector<HTMLButtonElement>('.anomaly-link-btn')!;
    showRemovedBtn.click();
    await settle();
    expect(root.textContent).toContain('旧长日志消息（已被压缩）');

    const removedBtn = [...root.querySelectorAll<HTMLButtonElement>('.is-removed-row')].find((b) =>
      b.textContent?.includes('旧长日志消息（已被压缩）'),
    );
    removedBtn!.click();
    await settle();
    const deltaDialog = document.body.querySelector('.ui-dialog');
    expect(deltaDialog?.textContent).toContain('Full stacktrace from earlier run');
    deltaDialog!.querySelector<HTMLButtonElement>('[aria-label="关闭详情"]')!.click();
    await settle();

    showRemovedBtn.click();
    await settle();

    const searchInput = root.querySelector<HTMLInputElement>('.ctx-search-input')!;
    searchInput.value = 'Composer.vue';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(root.textContent).toContain('Composer.vue');
    searchInput.value = '';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();

    clickMainTab(root, '原始报文');
    await settle();
    expect(root.textContent).toContain('max_tokens');

    const wireSearch = root.querySelector<HTMLInputElement>('.ctx-search-input')!;
    expect(wireSearch.placeholder).toContain('搜索键名或报文内容');
    wireSearch.value = 'max_tokens';
    wireSearch.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(root.textContent).toContain('max_tokens');
    expect(root.textContent).not.toContain('temperature');
    wireSearch.value = '';
    wireSearch.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();

    clickSegment(root, '响应');
    await settle();
    expect(root.textContent).toContain('req_xyz_002');
  });

  it('renders explicit no-ledger empty state without legacy fallback on historical unrecorded or 404 sessions, and transitions to waterfall once a request is recorded', async () => {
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
      exchanges: [previewEx],
      events: [],
    });

    const root = await mountPanel(400);
    expect(mocks.getSessionContextItems).not.toHaveBeenCalled();
    expect(mocks.getSessionContextExchangeDetail).not.toHaveBeenCalled();
    expect(root.querySelector('.timeline-card')).toBeNull();
    expect(root.querySelector('.profiler-tabs')).toBeNull();
    expect(root.querySelector('.ui-empty')?.textContent).toContain('此会话无请求记录');
    expect(root.querySelector('.ui-empty')?.textContent).toContain('存量历史会话没有模型请求账本');

    await sessionInfoStore().refresh('s1');
    await settle();
    expect(root.querySelector('.ui-empty')).toBeNull();
    expect(root.querySelector('.timeline-card')).toBeTruthy();
    expect(root.querySelectorAll('.waterfall-col').length).toBe(3);

    cleanupMount();
    mocks.getSessionContextItems.mockClear();
    mocks.getSessionContextExchanges.mockRejectedValueOnce(
      Object.assign(new Error('404 Not Found'), { status: 404 }),
    );
    const root404 = await mountPanel(400);
    expect(mocks.getSessionContextItems).not.toHaveBeenCalled();
    expect(root404.querySelector('.timeline-card')).toBeNull();
    expect(root404.querySelector('.ui-empty')?.textContent).toContain('此会话无请求记录');

    cleanupMount();
    mocks.getSessionContextExchanges.mockResolvedValueOnce({
      session_id: 's1',
      agent_id: 'main',
      captured_at: 1_700_000_020_000,
      legacy_history: false,
      exchanges: [previewEx],
      events: [],
    });
    const rootEmpty = await mountPanel(400);
    expect(rootEmpty.querySelector('.timeline-card')).toBeNull();
    expect(rootEmpty.querySelector('.ui-empty')?.textContent).toContain('暂无模型请求记录');
  });

  it('attributes model to assistant items, formats concise tool targets, and inspects thinking trace in recorded exchanges', async () => {
    const fixture = buildFixtureExchanges();
    const longThinking =
      'We need respond to hi likely simple greeting. Even simple greeting check if user messages include system reminder.';
    const customDetail: SessionContextExchangeDetail = {
      ...fixture.details['req-2']!,
      items: [
        fixture.details['req-2']!.items[0]!,
        {
          id: 'msg-think',
          hash: 'hash-think',
          role: 'assistant',
          segment: 'thinking',
          model: 'free-tokens_kimi/coder',
          title: 'Thinking',
          preview: longThinking,
          tokens: 78,
          has_media: false,
          parts: [{ kind: 'think', text: `${longThinking}\nFull hydrated thinking trace.` }],
        },
        {
          id: 'msg-call',
          hash: 'hash-call',
          role: 'assistant',
          segment: 'tool_call',
          model: 'free-tokens_kimi/coder',
          name: 'Read',
          title: 'Read · packages/agent-core-v2/package.json',
          preview: '{"path":"packages/agent-core-v2/package.json"}',
          tokens: 10,
          has_media: false,
          tool_meta: {
            tool_name: 'Read',
            file_path: 'packages/agent-core-v2/package.json',
            args: { path: 'packages/agent-core-v2/package.json' },
          },
          parts: [{ kind: 'function', name: 'Read', data: { path: 'packages/agent-core-v2/package.json' } }],
        },
        {
          id: 'msg-res',
          hash: 'hash-res',
          role: 'tool',
          name: 'Read',
          title: 'Read · packages/agent-core-v2/package.json',
          preview: '1 { 2 "name": "@moonshot-ai/agent-core-v2" }',
          tokens: 320,
          has_media: false,
          tool_meta: {
            tool_name: 'Read',
            file_path: 'packages/agent-core-v2/package.json',
          },
          parts: [{ kind: 'text', text: '1 { 2 "name": "@moonshot-ai/agent-core-v2" }' }],
        },
      ],
    };
    mocks.getSessionContextExchangeDetail.mockImplementation(async (_sid: string, exchangeId: string) =>
      exchangeId === 'req-2' ? customDetail : fixture.details[exchangeId] ?? customDetail,
    );

    const root = await mountPanel(400);
    expect(root.querySelector('.headline-numbers')?.textContent).not.toContain('Kimi Coder');
    expect(root.querySelector('.row-model')?.textContent).toBe('Kimi Coder');
    expect(root.textContent).not.toContain('{"path"');
    expect(root.textContent).not.toContain('1 { 2 "name"');

    const readRows = [...root.querySelectorAll<HTMLButtonElement>('.seq-row')].filter((b) =>
      b.textContent?.includes('Read'),
    );
    expect(readRows.length).toBe(2);
    expect(readRows[1]!.textContent).toContain('packages/agent-core-v2/package.json');

    root.querySelector<HTMLButtonElement>('.role-chip[data-role-chip="assistant"]')!.click();
    await settle();

    const thinkingRow = [...root.querySelectorAll<HTMLButtonElement>('.item-row')].find((b) =>
      b.textContent?.includes('思考'),
    );
    expect(thinkingRow).toBeTruthy();
    thinkingRow!.click();
    await settle();
    expect(document.body.querySelector('.ui-dialog')?.textContent).toContain('Full hydrated thinking trace.');

    document.body.querySelector<HTMLButtonElement>('.ui-dialog [aria-label="关闭详情"]')!.click();
    await settle();
  });

  it('renders side-by-side dual-column workbench when expanded full screen and refreshes on status updates', async () => {
    const root = await mountPanel(1120);

    expect(root.querySelector('.dual-workbench')).toBeTruthy();
    expect(root.textContent).toContain('工具定义');
    expect(root.textContent).toContain('上下文已压缩');
    expect(root.textContent).toContain('压缩/改写');

    const rightTabs = [...root.querySelectorAll<HTMLButtonElement>('.dual-right [role="tab"]')];
    expect(rightTabs.map((b) => b.textContent?.trim())).toEqual(['变更对比', '原始报文']);
    rightTabs.find((b) => b.textContent?.trim() === '原始报文')!.click();
    await settle();
    expect(root.textContent).toContain('max_tokens');

    const callsBefore = mocks.getSessionContextExchanges.mock.calls.length;
    await sessionInfoStore().refresh('s1');
    await settle();
    expect(mocks.getSessionContextExchanges.mock.calls.length).toBeGreaterThan(callsBefore);
    expect(mocks.getSessionContextExchanges.mock.calls.at(-1)?.[2]).toBe(mocks.observation);
  });

  it('freezes background refreshes and preserves scroll stability while system prompt dialog is open during active turns', async () => {
    const root = await mountPanel(400);
    const sysRow = root.querySelector<HTMLButtonElement>('.seq-row[data-context-role="system"]');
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

  it('places request chart above connected selected-bar card without blue turn dividers or text slab, renders cache legends, and toggles bar selection', async () => {
    const fixture = buildFixtureExchanges();
    const step1: SessionContextExchangeSummary = {
      id: 'req-1',
      seq: 1,
      kind: 'turn',
      status: 'completed',
      attempt: 1,
      turn_id: 1,
      step: 1,
      started_at: 1_700_000_010_000,
      finished_at: 1_700_000_011_000,
      model: 'kimi-k2.5',
      tokens: { input: 9_050, measured: true, max: 256_000, output: 200 },
      groups: [
        { role: 'system', count: 1, tokens: 8_000 },
        { role: 'definition', count: 1, tokens: 1_000 },
        { role: 'user', count: 1, tokens: 50 },
      ],
      brief: { prompt: 'Step 1 prompt', reply: 'Read(a.ts)' },
    };
    const step2: SessionContextExchangeSummary = {
      id: 'req-2',
      seq: 2,
      kind: 'turn',
      status: 'completed',
      attempt: 1,
      turn_id: 1,
      step: 2,
      started_at: 1_700_000_015_000,
      finished_at: 1_700_000_016_000,
      model: 'kimi-k2.5',
      tokens: { input: 10_450, measured: true, max: 256_000, output: 500, delta_input: 1_400 },
      groups: [
        { role: 'system', count: 1, tokens: 8_000 },
        { role: 'definition', count: 1, tokens: 1_000 },
        { role: 'user', count: 1, tokens: 50 },
        { role: 'assistant', count: 1, tokens: 200 },
        { role: 'tool', count: 1, tokens: 1_200 },
      ],
      brief: { prompt: 'Step 1 prompt', entered: 'Read · a.ts', reply: 'Read a.ts done.' },
    };
    const step3: SessionContextExchangeSummary = {
      id: 'req-3',
      seq: 3,
      kind: 'turn',
      status: 'completed',
      attempt: 1,
      turn_id: 2,
      step: 1,
      started_at: 1_700_000_020_000,
      finished_at: 1_700_000_021_000,
      model: 'kimi-k2.5',
      tokens: { input: 11_050, measured: true, max: 256_000, output: 1_200, delta_input: 600 },
      groups: [
        { role: 'system', count: 1, tokens: 8_000 },
        { role: 'definition', count: 1, tokens: 1_000 },
        { role: 'user', count: 2, tokens: 150 },
        { role: 'assistant', count: 2, tokens: 700 },
        { role: 'tool', count: 1, tokens: 1_200 },
      ],
      brief: { prompt: 'Step 2 follow-up', reply: 'Final summary.' },
    };
    const nextEx: SessionContextExchangeSummary = {
      id: 'next',
      kind: 'next',
      status: 'preview',
      attempt: 1,
      model: 'kimi-k2.5',
      tokens: { input: 12_250, measured: false, max: 256_000, delta_input: 1_200 },
      groups: [
        { role: 'system', count: 1, tokens: 8_000 },
        { role: 'definition', count: 1, tokens: 1_000 },
        { role: 'user', count: 2, tokens: 150 },
        { role: 'assistant', count: 3, tokens: 1_900 },
        { role: 'tool', count: 1, tokens: 1_200 },
      ],
      brief: { prompt: 'Step 2 follow-up' },
    };
    const list4: SessionContextExchangesResponse = {
      session_id: 's1',
      agent_id: 'main',
      captured_at: 1_700_000_030_000,
      legacy_history: false,
      exchanges: [step1, step2, step3, nextEx],
      events: [],
    };
    const details4: Record<string, SessionContextExchangeDetail> = {
      'req-1': { ...fixture.details['req-1']!, exchange: step1 },
      'req-2': { ...fixture.details['req-2']!, exchange: step2 },
      'req-3': { ...fixture.details['req-2']!, exchange: step3 },
      next: { ...fixture.details['next']!, exchange: nextEx },
    };
    mocks.getSessionContextExchanges.mockResolvedValueOnce(list4);
    mocks.getSessionContextExchangeDetail.mockImplementation(
      async (_sid: string, exchangeId: string) => details4[exchangeId] ?? details4['req-3']!,
    );

    const root = await mountPanel(440);
    const detailHost = root.querySelector('.context-detail-host')!;
    const overviewHead = detailHost.querySelector('.context-overview-head')!;
    expect(root.querySelector('.timeline-top-band')).toBeNull();
    expect(detailHost.firstElementChild).toBe(overviewHead);
    expect(overviewHead.querySelector('.zoom-header')?.textContent).toContain('上下文用量');
    expect(overviewHead.querySelector('.zoom-header')?.textContent).not.toContain('共 3 次请求');
    expect(overviewHead.querySelector('.trend-count')).toBeNull();
    expect(overviewHead.querySelector('.timeline-card')).toBeTruthy();
    expect(overviewHead.querySelector('.composition-bar')).toBeTruthy();
    expect(detailHost.querySelector('.profiler-tabs')).toBeTruthy();
    expect(root.querySelector('.selected-zoom-card')).toBeNull();
    expect(root.querySelector('.timeline-toolbar')).toBeNull();
    expect(root.querySelector('.exchange-brief-card')).toBeNull();
    expect(root.querySelector('.is-turn-start')).toBeNull();

    const zoomHeader = overviewHead.querySelector('.zoom-header')!;
    expect(zoomHeader.firstElementChild?.classList.contains('primary-usage')).toBe(true);
    expect(zoomHeader.querySelector('.zoom-identity')).toBeNull();

    const bars = root.querySelectorAll<HTMLButtonElement>('.bar-slot');
    expect(bars.length).toBe(4);
    expect(root.querySelector('svg.area-plot-svg')).toBeTruthy();
    const wfCols = [...root.querySelectorAll<SVGGElement>('.waterfall-col')];
    expect(wfCols.length).toBe(4);
    expect(wfCols[0]!.querySelector('.wf-delta.is-init')).toBeTruthy();
    expect(root.querySelectorAll('.wf-bridge').length).toBe(3);
    expect(wfCols[3]!.querySelector('.wf-delta.is-preview')).toBeTruthy();

    const yTicks = [...root.querySelectorAll<HTMLElement>('.chart-y-axis .y-axis-tick')];
    expect(yTicks.length).toBeGreaterThanOrEqual(3);
    expect(yTicks.at(-1)!.textContent?.trim()).toBe('0');

    const toolChip = detailHost.querySelector<HTMLButtonElement>('.role-chip[data-role-chip="tool"]')!;
    toolChip.click();
    await settle();
    expect(root.querySelector('.wf-role-seg[data-context-role="tool"]')?.classList.contains('is-visible')).toBe(true);
    expect(root.querySelector('.wf-role-seg[data-context-role="system"]')?.classList.contains('is-dim')).toBe(true);
    detailHost.querySelector<HTMLButtonElement>('.role-chip[data-role-chip="all"]')!.click();
    await settle();

    const firstTopY = Math.min(
      Number.parseFloat(wfCols[0]!.querySelector('.wf-delta')!.getAttribute('y') || '0'),
      Number.parseFloat(wfCols[0]!.querySelector('.wf-base')?.getAttribute('y') || '999'),
    );
    const thirdTopY = Math.min(
      Number.parseFloat(wfCols[2]!.querySelector('.wf-delta')!.getAttribute('y') || '0'),
      Number.parseFloat(wfCols[2]!.querySelector('.wf-base')?.getAttribute('y') || '999'),
    );
    expect(firstTopY).toBeGreaterThan(thirdTopY);

    bars[0]!.click();
    await settle();
    expect(bars[0]!.getAttribute('aria-pressed')).toBe('true');
    expect(root.querySelector('.zoom-req-title')).toBeNull();
    expect(root.querySelector('.live-pill-btn')).toBeNull();

    bars[0]!.click();
    await settle();
    expect(bars[0]!.getAttribute('aria-pressed')).toBe('false');
    expect(bars[2]!.getAttribute('aria-pressed')).toBe('true');

    bars[3]!.click();
    await settle();
    expect(bars[3]!.getAttribute('aria-pressed')).toBe('true');
    bars[3]!.click();
    await settle();
    expect(bars[2]!.getAttribute('aria-pressed')).toBe('true');

    expect(overviewHead.querySelector('[role="switch"]')).toBeNull();
    expect(root.querySelector('.cache-legend-row')).toBeNull();
    expect(root.querySelector('.cache-disclaimer')).toBeNull();
    expect(root.querySelector('[data-cache-kind]')).toBeNull();
  });

  it('scrolls timeline bar layout horizontally on wheel without changing selected request and steps via keyboard arrows', async () => {
    const root = await mountPanel(440);
    const bars = root.querySelectorAll<HTMLButtonElement>('.bar-slot');
    expect(bars.length).toBe(3);
    expect(bars[1]!.classList.contains('is-selected')).toBe(true);
    expect(root.querySelector('.cache-legend-row')).toBeNull();

    const trendBars = root.querySelector<HTMLElement>('.trend-bars')!;
    Object.defineProperty(trendBars, 'clientWidth', { value: 300, configurable: true });
    Object.defineProperty(trendBars, 'scrollWidth', { value: 960, configurable: true });
    trendBars.scrollLeft = 100;

    trendBars.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: 120, deltaY: 0 }));
    await settle();
    expect(bars[1]!.classList.contains('is-selected')).toBe(true);

    trendBars.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: 0, deltaY: 80 }));
    await settle();
    expect(trendBars.scrollLeft).toBe(180);
    expect(bars[1]!.classList.contains('is-selected')).toBe(true);

    trendBars.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowRight' }));
    await settle();
    expect(bars[2]!.classList.contains('is-selected')).toBe(true);

    trendBars.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowLeft' }));
    await settle();
    expect(bars[1]!.classList.contains('is-selected')).toBe(true);

    trendBars.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowLeft' }));
    await settle();
    expect(bars[0]!.classList.contains('is-selected')).toBe(true);
  });

  it('keeps selected request card stable while hovering bars, renders structured Turn/Step + user/reply hover card, and adapts bar ticks from sparse to 43-turn dense sessions', async () => {
    const sparseRoot = await mountPanel(420);
    expect(sparseRoot.querySelector('.trend-bars')?.classList.contains('is-sparse')).toBe(true);
    expect(sparseRoot.querySelector('.zoom-req-title')).toBeNull();

    const sparseBars = sparseRoot.querySelectorAll<HTMLButtonElement>('.bar-slot');
    expect([...sparseBars].every((b) => !b.querySelector('.bar-tick')!.classList.contains('is-tick-hidden'))).toBe(true);

    sparseBars[0]!.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    await settle();
    expect(sparseRoot.querySelector('.headline-numbers .usage-used')?.textContent).toBe('41.3k');
    const sparseHoverCard = document.body.querySelector('.bar-hover-card');
    expect(sparseHoverCard?.querySelector('.bar-tip-title')?.textContent).toBe('请求 #1 · Turn 1');

    sparseBars[0]!.click();
    await settle();
    expect(sparseBars[0]!.getAttribute('aria-label')).toBe('请求 #1 · Turn 1');
    expect(sparseRoot.querySelector('.headline-numbers .usage-used')?.textContent).toBe('84.3k');

    app?.unmount();
    host?.remove();

    const baseFixture = buildFixtureExchanges();
    const manyExchanges = Array.from({ length: 43 }, (_, i) => {
      const seq = i + 1;
      const turnNum = Math.floor(i / 5) + 1;
      const stepNum = (i % 5) + 1;
      return {
        ...baseFixture.list.exchanges[0]!,
        id: `req-${seq}`,
        seq,
        turn_id: turnNum,
        step: stepNum,
        finish_reason: stepNum < 5 ? 'tool_calls' : 'stop',
        tokens: {
          input: 40_000 + seq * 2_500,
          measured: true,
          max: 1_000_000,
          output: 300,
          delta_input: 289,
        },
        brief: {
          prompt: `第 ${turnNum} 次提问内容`,
          ...(stepNum === 2
            ? { entered: `Skill · step-${turnNum}` }
            : stepNum > 2
              ? { entered: `Read · step-${stepNum}.ts` }
              : {}),
          reply:
            stepNum === 3
              ? `Bash(printf '=== workspace ===\\n'; git --no-opt status)`
              : stepNum < 5
                ? `Grep(step-${stepNum})`
                : `已完成第 ${turnNum} 轮修改`,
        },
      };
    });
    const next44 = {
      ...baseFixture.list.exchanges[2]!,
      brief: {},
      tokens: {
        input: 152_000,
        measured: false,
        max: 1_000_000,
        delta_input: 359,
      },
    };
    mocks.getSessionContextExchanges.mockResolvedValueOnce({
      ...baseFixture.list,
      exchanges: [...manyExchanges, next44],
    });
    mocks.getSessionContextExchangeDetail.mockImplementation(async (_sid: string, exchangeId: string) => {
      const matched = manyExchanges.find((ex) => ex.id === exchangeId);
      if (matched) {
        return {
          ...baseFixture.details['req-1']!,
          exchange: matched,
          response_meta: {
            usage: { input_tokens: matched.tokens.input, output_tokens: 300 },
            assistant_message: { role: 'assistant', content: null },
          },
        };
      }
      return {
        ...baseFixture.details.next!,
        exchange: next44,
      };
    });

    const denseRoot = await mountPanel(860);
    expect(denseRoot.querySelector('.trend-bars')?.classList.contains('is-dense')).toBe(true);
    expect(denseRoot.querySelector('.headline-numbers')?.textContent).not.toContain('+289');
    expect(denseRoot.querySelector('.exchange-brief-card')).toBeNull();
    expect(denseRoot.querySelector('.is-turn-start')).toBeNull();

    const denseBars = denseRoot.querySelectorAll<HTMLButtonElement>('.bar-slot');
    expect(denseBars.length).toBe(44);

    const visibleTickLabelsBefore = [...denseBars]
      .map((b) => b.querySelector('.bar-tick')!)
      .filter((tick) => !tick.classList.contains('is-tick-hidden'))
      .map((tick) => tick.textContent?.trim());
    expect(visibleTickLabelsBefore.length).toBeLessThan(15);
    expect(visibleTickLabelsBefore).toContain('#1');
    expect(visibleTickLabelsBefore).not.toContain('#23');

    denseBars[22]!.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    await settle();
    expect(denseBars[22]!.querySelector('.bar-tick')!.classList.contains('is-tick-hidden')).toBe(false);
    const hoverCard = document.body.querySelector('.bar-hover-card')!;
    expect(hoverCard).toBeTruthy();
    expect(hoverCard.querySelector('.bar-tip-title')?.textContent).toBe('请求 #23 · Turn 5 · Step 3');
    expect(hoverCard.textContent).toContain('用户');
    expect(hoverCard.textContent).toContain('第 5 次提问内容');
    expect(hoverCard.textContent).toContain('调用');
    expect(hoverCard.textContent).toContain('Bash · git --no-opt status');
    expect(hoverCard.textContent).not.toContain('拿到结果');
    expect(hoverCard.textContent).not.toContain('printf');

    denseBars[22]!.click();
    await settle();
    expect(denseBars[22]!.classList.contains('is-selected')).toBe(true);
    expect(denseBars[22]!.getAttribute('aria-label')).toBe('请求 #23 · Turn 5 · Step 3');
    expect(denseRoot.querySelector('.live-pill-btn')).toBeNull();
    expect(denseRoot.querySelector('.zoom-req-title')).toBeNull();

    denseBars[22]!.click();
    await settle();
    expect(denseBars[22]!.classList.contains('is-selected')).toBe(false);
    expect(denseBars[42]!.classList.contains('is-selected')).toBe(true);

    denseBars[43]!.click();
    await settle();
    expect(denseBars[43]!.classList.contains('is-selected')).toBe(true);
    denseBars[43]!.click();
    await settle();
    expect(denseBars[42]!.classList.contains('is-selected')).toBe(true);
  });

  it('steps requests with ArrowLeft and ArrowRight anywhere in the panel while yielding to inputs, editors, and external controls', async () => {
    const root = await mountPanel(420);
    const bars = root.querySelectorAll<HTMLButtonElement>('.bar-slot');
    expect(bars.length).toBe(3);
    expect(bars[1]!.classList.contains('is-selected')).toBe(true);

    window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowLeft' }));
    await settle();
    expect(bars[0]!.classList.contains('is-selected')).toBe(true);
    expect(root.querySelector('.headline-numbers .usage-used')?.textContent).toBe('84.3k');

    const roleChip = root.querySelector<HTMLButtonElement>('.role-chip[data-role-chip="all"]')!;
    roleChip.focus();
    roleChip.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowRight' }));
    await settle();
    expect(bars[1]!.classList.contains('is-selected')).toBe(true);
    expect(root.querySelector('.headline-numbers .usage-used')?.textContent).toBe('41.3k');

    bars[1]!.focus();
    bars[1]!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowRight' }));
    await settle();
    expect(bars[2]!.classList.contains('is-selected')).toBe(true);

    const searchInput = root.querySelector<HTMLInputElement>('.ctx-search-input')!;
    searchInput.focus();
    searchInput.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowLeft' }));
    await settle();
    expect(bars[2]!.classList.contains('is-selected')).toBe(true);

    searchInput.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
    await settle();
    expect(document.activeElement).not.toBe(searchInput);

    window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowLeft' }));
    await settle();
    expect(bars[1]!.classList.contains('is-selected')).toBe(true);

    const externalComposer = document.createElement('div');
    externalComposer.setAttribute('contenteditable', 'true');
    externalComposer.tabIndex = 0;
    document.body.appendChild(externalComposer);
    externalComposer.focus();
    externalComposer.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowLeft' }),
    );
    await settle();
    expect(bars[1]!.classList.contains('is-selected')).toBe(true);
    externalComposer.remove();

    const externalTabBtn = document.createElement('button');
    externalTabBtn.setAttribute('role', 'tab');
    document.body.appendChild(externalTabBtn);
    externalTabBtn.focus();
    externalTabBtn.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowLeft' }),
    );
    await settle();
    expect(bars[1]!.classList.contains('is-selected')).toBe(true);
    externalTabBtn.remove();
  });

  it('diffs adjacent requests by default, supports Shift+click arbitrary two-request diff, filters diff items, and marks cache breaks on timeline bars', async () => {
    const fixture = buildFixtureExchanges();
    const req1WithBreak = {
      ...fixture.list.exchanges[0]!,
      cache_break: {
        reason: 'tools_changed' as const,
        prev_cache_read: 90_000,
        curr_cache_read: 20_000,
      },
    };
    mocks.getSessionContextExchanges.mockResolvedValue({
      ...fixture.list,
      exchanges: [req1WithBreak, fixture.list.exchanges[1]!, fixture.list.exchanges[2]!],
    });
    mocks.getSessionContextExchangeDetail.mockImplementation(
      async (_sid: string, exchangeId: string) =>
        exchangeId === 'req-1'
          ? { ...fixture.details['req-1']!, exchange: req1WithBreak }
          : fixture.details[exchangeId] ?? fixture.details['req-2'],
    );

    const root = await mountPanel(420);
    const bars = root.querySelectorAll<HTMLButtonElement>('.bar-slot');
    expect(root.querySelector('.cache-break-mark[data-exchange-id="req-1"]')).toBeTruthy();
    expect(root.querySelector('.compaction-mark[data-exchange-id="req-2"]')).toBeTruthy();

    bars[0]!.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    await settle();
    expect(document.body.querySelector('.bar-hover-card')?.textContent).toContain('缓存回落 · 工具定义变更');
    bars[0]!.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
    await settle();

    clickMainTab(root, '变更对比');
    await settle();

    expect(root.querySelector('.delta-compare-bar')?.textContent).toContain('Shift+点击柱子选基准');
    expect(root.textContent).toContain('压缩/改写');
    expect(root.textContent).toContain('新增');
    expect(root.textContent).toContain('移除');
    expect(root.textContent).toContain('历史压缩/改写');

    const deltaSearch = root.querySelector<HTMLInputElement>('.ctx-search-input')!;
    deltaSearch.value = 'Composer.vue';
    deltaSearch.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(root.textContent).toContain('没有匹配的上下文项');

    deltaSearch.value = 'stacktrace';
    deltaSearch.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();

    const filteredRows = root.querySelectorAll<HTMLButtonElement>('.delta-item-row');
    expect(filteredRows.length).toBe(1);
    filteredRows[0]!.click();
    await settle();
    expect(document.body.querySelector('.ui-dialog')?.textContent).toContain(
      'Full stacktrace from earlier run',
    );
    document.body.querySelector<HTMLButtonElement>('.ui-dialog [aria-label="关闭详情"]')!.click();
    await settle();

    deltaSearch.value = '';
    deltaSearch.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();

    bars[2]!.click();
    await settle();
    expect(bars[2]!.classList.contains('is-selected')).toBe(true);

    bars[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
    await settle();
    expect(bars[0]!.classList.contains('is-compare-base')).toBe(true);
    expect(bars[2]!.classList.contains('is-selected')).toBe(true);
    expect(root.querySelector('.area-compare-band')).toBeTruthy();
    expect(root.querySelector('.wf-delta.is-compare-base')).toBeTruthy();
    expect(root.textContent).toContain('基准输入');
    expect(root.textContent).toContain('跨越请求');
    expect(root.textContent).toContain('目标输入');

    const resetBtn = root.querySelector<HTMLButtonElement>('.compare-reset-btn')!;
    expect(resetBtn.textContent?.trim()).toBe('恢复对比上一次');
    resetBtn.click();
    await settle();
    expect(bars[0]!.classList.contains('is-compare-base')).toBe(false);
    expect(root.textContent).toContain('上次输入');
  });

  it('unifies role chips and zoomed composition bar with stacked area bands, isolating layers on hover and filtering on click', async () => {
    const fixture = buildFixtureExchanges();
    const req1WithBreak = {
      ...fixture.list.exchanges[0]!,
      cache_break: {
        reason: 'tools_changed' as const,
        prev_cache_read: 90_000,
        curr_cache_read: 20_000,
      },
    };
    mocks.getSessionContextExchanges.mockResolvedValue({
      ...fixture.list,
      exchanges: [req1WithBreak, fixture.list.exchanges[1]!, fixture.list.exchanges[2]!],
    });
    mocks.getSessionContextExchangeDetail.mockImplementation(
      async (_sid: string, exchangeId: string) =>
        exchangeId === 'req-1'
          ? { ...fixture.details['req-1']!, exchange: req1WithBreak }
          : fixture.details[exchangeId] ?? fixture.details['req-2'],
    );

    const root = await mountPanel(420);
    const chipsGroup = root.querySelector('.role-filter-chips');
    expect(chipsGroup).toBeTruthy();
    expect(root.querySelector('.area-legend')).toBeNull();
    expect(chipsGroup?.querySelector('.area-legend-marker')).toBeNull();
    expect(root.querySelector('.zoom-header-meta .area-legend-marker.is-compaction')?.textContent).toContain('压缩');
    expect(root.querySelector('.zoom-header-meta .area-legend-marker.is-cache-break')?.textContent).toContain('缓存回落');

    const toolChipBtn = root.querySelector<HTMLButtonElement>(
      '.role-chip[data-role-chip="tool"]',
    )!;
    const toolCompSeg = root.querySelector<HTMLButtonElement>(
      '.comp-seg[data-context-role="tool"]',
    )!;
    const systemCompSeg = root.querySelector<HTMLButtonElement>(
      '.comp-seg[data-context-role="system"]',
    )!;
    const toolBand = root.querySelector('.wf-role-seg[data-context-role="tool"]')!;
    const systemBand = root.querySelector('.wf-role-seg[data-context-role="system"]')!;
    expect(toolChipBtn).toBeTruthy();
    expect(toolCompSeg).toBeTruthy();
    expect(toolBand.classList.contains('is-dim')).toBe(false);
    expect(systemBand.classList.contains('is-dim')).toBe(false);

    toolChipBtn.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    await settle();
    expect(toolBand.classList.contains('is-visible')).toBe(true);
    expect(toolBand.classList.contains('is-highlighted')).toBe(true);
    expect(toolBand.classList.contains('is-dim')).toBe(false);
    expect(systemBand.classList.contains('is-dim')).toBe(true);
    expect(systemCompSeg.classList.contains('is-dim')).toBe(true);

    toolChipBtn.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
    await settle();
    expect(toolBand.classList.contains('is-visible')).toBe(false);
    expect(toolBand.classList.contains('is-highlighted')).toBe(false);
    expect(systemBand.classList.contains('is-dim')).toBe(false);
    expect(systemCompSeg.classList.contains('is-dim')).toBe(false);

    toolCompSeg.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    await settle();
    expect(toolBand.classList.contains('is-visible')).toBe(true);
    expect(toolBand.classList.contains('is-highlighted')).toBe(true);
    expect(systemBand.classList.contains('is-dim')).toBe(true);

    toolCompSeg.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
    await settle();
    expect(toolBand.classList.contains('is-visible')).toBe(false);
    expect(toolBand.classList.contains('is-highlighted')).toBe(false);
    expect(systemBand.classList.contains('is-dim')).toBe(false);

    toolChipBtn.click();
    await settle();
    expect(toolChipBtn.getAttribute('aria-pressed')).toBe('true');
    expect(toolBand.classList.contains('is-visible')).toBe(true);
    expect(systemBand.classList.contains('is-dim')).toBe(true);
    expect(root.querySelector('.seq-row[data-context-role="system"]')).toBeNull();

    toolChipBtn.click();
    await settle();
    expect(toolChipBtn.getAttribute('aria-pressed')).toBe('false');
    expect(toolBand.classList.contains('is-visible')).toBe(false);
    expect(systemBand.classList.contains('is-dim')).toBe(false);
    expect(root.querySelector('.seq-row[data-context-role="system"]')).toBeTruthy();
  });

  it('renders smooth stacked area chart with turn boundary dividers and full-column slice highlight without bottom tick clutter', async () => {
    const baseFixture = buildFixtureExchanges();
    const req1Step2 = {
      ...baseFixture.list.exchanges[0]!,
      id: 'req-1b',
      seq: 2,
      turn_id: 1,
      step: 2,
    };
    const req2Turn2 = {
      ...baseFixture.list.exchanges[1]!,
      seq: 3,
      turn_id: 2,
      step: 1,
    };
    const multiStepExchanges = [
      baseFixture.list.exchanges[0]!,
      req1Step2,
      req2Turn2,
      baseFixture.list.exchanges[2]!,
    ];
    mocks.getSessionContextExchanges.mockResolvedValue({
      ...baseFixture.list,
      exchanges: multiStepExchanges,
    });
    mocks.getSessionContextExchangeDetail.mockImplementation(
      async (_sid: string, exchangeId: string) =>
        exchangeId === 'req-1b'
          ? { ...baseFixture.details['req-1']!, exchange: req1Step2 }
          : exchangeId === 'req-2'
            ? { ...baseFixture.details['req-2']!, exchange: req2Turn2 }
            : baseFixture.details[exchangeId] ?? baseFixture.details['req-2'],
    );

    const root = await mountPanel(420);

    expect(root.querySelector('.chart-style-switch')).toBeNull();
    expect(root.querySelector('.area-request-ticks')).toBeNull();
    expect(root.querySelector('.area-request-seams')).toBeNull();
    expect(root.querySelector('.area-turn-divider[data-turn-id="2"]')).toBeTruthy();
    expect(root.querySelector('.area-legend-marker.is-turn-divider')).toBeNull();
    expect(root.querySelector('.area-slice-band.is-selected')).toBeTruthy();

    const bars = root.querySelectorAll<HTMLButtonElement>('.bar-slot');
    bars[0]!.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    await settle();
    expect(root.querySelector('.area-slice-band.is-hovered')).toBeTruthy();
    bars[0]!.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
    await settle();
    expect(root.querySelector('.area-slice-band.is-hovered')).toBeNull();
  });

  it('throttles turn dividers cleanly at high request density while preserving slice highlight', async () => {
    const baseFixture = buildFixtureExchanges();
    const denseExchanges = Array.from({ length: 85 }, (_, i) => ({
      ...baseFixture.list.exchanges[0]!,
      id: `dense-${i + 1}`,
      seq: i + 1,
      turn_id: Math.floor(i / 5) + 1,
      step: (i % 5) + 1,
      tokens: {
        ...baseFixture.list.exchanges[0]!.tokens,
        input: 15_000 + i * 2_000,
      },
    }));
    mocks.getSessionContextExchanges.mockResolvedValue({
      ...baseFixture.list,
      exchanges: denseExchanges,
    });
    mocks.getSessionContextExchangeDetail.mockImplementation(async (_sid: string, id: string) => ({
      ...baseFixture.details['req-1']!,
      exchange: denseExchanges.find((e) => e.id === id) ?? denseExchanges.at(-1)!,
    }));

    const denseRoot = await mountPanel(420);
    expect(denseRoot.querySelector('.area-request-ticks')).toBeNull();
    expect(denseRoot.querySelectorAll('.area-turn-divider').length).toBeGreaterThan(5);
    expect(denseRoot.querySelector('.area-slice-band.is-selected')).toBeTruthy();
  });

  it('renders delta waterfall timeline with aligned Y-axis labels and proportional UI numeric typography', async () => {
    const root = await mountPanel(420);
    expect(root.querySelector('.variant-pill')).toBeNull();
    expect(root.querySelectorAll('.waterfall-col').length).toBe(3);
    expect(root.querySelector('.wf-delta.is-init')).toBeTruthy();
    expect(root.querySelector('.wf-delta.is-drop')).toBeTruthy();
    expect(root.querySelector('.wf-delta.is-preview')).toBeTruthy();
    expect(root.querySelector('.compaction-mark[data-exchange-id="req-2"]')).toBeTruthy();

    const yAxisTicks = [...root.querySelectorAll<HTMLElement>('.chart-y-axis .y-axis-tick')];
    const gridLines = [
      ...root.querySelectorAll<SVGLineElement>('svg.area-plot-svg .area-grid-line, svg.area-plot-svg .area-baseline'),
    ];
    expect(yAxisTicks.length).toBeGreaterThanOrEqual(3);
    expect(yAxisTicks.length).toBe(gridLines.length);
    expect(yAxisTicks[0]!.textContent?.trim()).toMatch(/k$/i);
    expect(yAxisTicks.at(-1)!.textContent?.trim()).toBe('0');

    for (let i = 0; i < yAxisTicks.length; i += 1) {
      const topPx = Number.parseFloat(yAxisTicks[i]!.style.top);
      const lineY = Number.parseFloat(gridLines[i]!.getAttribute('y1') || '0');
      expect(topPx).toBeCloseTo(lineY, 2);
    }
    expect(root.querySelectorAll('svg.area-plot-svg .area-x-tick').length).toBeGreaterThanOrEqual(2);

    const readRel = (relPath: string) =>
      readFileSync(resolve(import.meta.dirname, relPath), 'utf8');
    const contextPanelCss = readRel('../../src/renderer/inspector/ContextPanel.vue');
    expect(contextPanelCss).not.toContain('--font-mono');
    expect(contextPanelCss).not.toContain('tabular-nums');
    expect(contextPanelCss).toMatch(/\.perf-capsule\s*\{[^}]*border:\s*none;/);
    expect(contextPanelCss).toMatch(/\.timeline-card\s*\{[^}]*border:\s*none;/);
    expect(contextPanelCss).not.toMatch(/\.wf-delta\.is-grow\s*\{[^}]*--insp-today-blue/);
    expect(readRel('../../src/renderer/inspector/ContextCategoryBrowser.vue')).not.toContain('tabular-nums');
    expect(readRel('../../src/renderer/inspector/ContextDiagnosticsTabs.vue')).not.toContain('tabular-nums');
    expect(readRel('../../src/renderer/inspector/ContextItemDialog.vue')).not.toContain('tabular-nums');
  });

  it('guards all inspector and context CSS var() tokens against undefined design properties so shorthand padding never collapses', () => {
    const readRel = (relPath: string) =>
      readFileSync(resolve(import.meta.dirname, relPath), 'utf8');
    const contextPanelSource = readRel('../../src/renderer/inspector/ContextPanel.vue');
    const sources: Record<string, string> = {
      'ContextPanel.vue': contextPanelSource,
      'ContextCategoryBrowser.vue': readRel(
        '../../src/renderer/inspector/ContextCategoryBrowser.vue',
      ),
      'ContextDiagnosticsTabs.vue': readRel(
        '../../src/renderer/inspector/ContextDiagnosticsTabs.vue',
      ),
      'ContextItemDialog.vue': readRel('../../src/renderer/inspector/ContextItemDialog.vue'),
      'ContextPartView.vue': readRel('../../src/renderer/inspector/ContextPartView.vue'),
      'JsonTree.vue': readRel('../../src/renderer/inspector/JsonTree.vue'),
      'SessionInfoContext.vue': readRel('../../src/renderer/components/chat/SessionInfoContext.vue'),
      'ContextComposition.vue': readRel(
        '../../../../packages/app-components/src/composer/ContextComposition.vue',
      ),
      'ContextSummaryBody.vue': readRel(
        '../../../../packages/app-components/src/composer/ContextSummaryBody.vue',
      ),
    };

    const globalDesignTokensCss = readRel('../../../../packages/app-ui/src/style.css');
    const definedTokens = new Set<string>();
    for (const match of globalDesignTokensCss.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) {
      definedTokens.add(match[1]!);
    }
    for (const content of Object.values(sources)) {
      for (const match of content.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) {
        definedTokens.add(match[1]!);
      }
      for (const match of content.matchAll(/'(--[a-zA-Z0-9_-]+)'\s*:/g)) {
        definedTokens.add(match[1]!);
      }
    }

    const undefinedUsages: string[] = [];
    for (const [fileName, content] of Object.entries(sources)) {
      const styleBlock = content.match(/<style[^>]*>([\s\S]*?)<\/style>/)?.[1] ?? '';
      styleBlock.split('\n').forEach((line, index) => {
        for (const match of line.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)\s*(,)?/g)) {
          const token = match[1]!;
          const hasFallback = Boolean(match[2]);
          if (!hasFallback && !definedTokens.has(token)) {
            undefinedUsages.push(`${fileName}:${index + 1} -> ${token} (${line.trim()})`);
          }
        }
      });
    }

    expect(undefinedUsages).toEqual([]);
    expect(contextPanelSource).toMatch(
      /\.context-overview-head\s*\{[^}]*padding:\s*var\(--space-3\);/,
    );
  });

  it('renders skeleton screens instead of spinners while exchanges or details are loading', async () => {
    let resolveExchanges!: (value: ReturnType<typeof buildFixtureExchanges>['list']) => void;
    let resolveDetail!: (value: ReturnType<typeof buildFixtureExchanges>['details'][string]) => void;
    const fixture = buildFixtureExchanges();
    mocks.getSessionContextExchanges.mockImplementation(
      () => new Promise((resolve) => { resolveExchanges = resolve; }),
    );
    mocks.getSessionContextExchangeDetail.mockImplementation(
      () => new Promise((resolve) => { resolveDetail = resolve; }),
    );

    host = document.createElement('div');
    document.body.append(host);
    app = createApp(ContextPanel, { sessionId: 's1', initialWidth: 400 });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
    app.mount(host);
    await nextTick();

    expect(host.querySelector('.profiler-skeleton[role="status"]')).not.toBeNull();
    expect(host.querySelectorAll('.profiler-skeleton .ui-skeleton').length).toBeGreaterThanOrEqual(8);
    expect(host.querySelector('.ui-spinner')).toBeNull();

    resolveExchanges(fixture.list);
    await settle();

    expect(host.querySelector('.profiler-skeleton[role="status"]')).not.toBeNull();
    expect(host.querySelector('.ui-spinner')).toBeNull();

    resolveDetail(fixture.details['req-2']!);
    await settle();

    expect(host.querySelector('.profiler-skeleton')).toBeNull();
    expect(host.textContent).toContain('41.3k');
  });

  it('renders candidate 5 waterfall drop bar and selects post-compaction preview when compaction just finished', async () => {
    const fixture = buildFixtureExchanges();
    const wire1 = {
      ...fixture.list.exchanges[0]!,
      id: 'wire-1',
      seq: 1,
      tokens: {
        input: 80_040,
        measured: true,
        max: 262_144,
        output: 149,
        cache_read: 0,
        input_other: 80_040,
      },
    };
    const wire2 = {
      ...fixture.list.exchanges[0]!,
      id: 'wire-2',
      seq: 2,
      turn_id: 1,
      step: 1,
      tokens: {
        input: 80_194,
        measured: true,
        max: 262_144,
        output: 71,
        cache_read: 80_128,
        input_other: 66,
        delta_input: 154,
      },
    };
    const compactedNext = {
      ...fixture.list.exchanges[2]!,
      id: 'next',
      tokens: {
        input: 76_490,
        measured: false,
        max: 262_144,
        delta_input: -3_704,
      },
      groups: [
        { role: 'system', count: 1, tokens: 12_000 },
        { role: 'definition', count: 3, tokens: 60_000 },
        { role: 'compaction', count: 1, tokens: 4_000 },
        { role: 'user', count: 2, tokens: 490 },
      ],
    };

    mocks.getSessionContextExchanges.mockResolvedValueOnce({
      session_id: 's1',
      agent_id: 'main',
      captured_at: 1_700_000_030_000,
      legacy_history: false,
      exchanges: [wire1, wire2, compactedNext],
      events: [
        {
          id: 'ev-compacted-apply-next',
          exchange_id: 'next',
          kind: 'compaction',
          title: 'Context Window Compacted',
          tokens_before: 80_194,
          tokens_after: 76_490,
          tokens_delta: -3_704,
        },
      ],
    });
    mocks.getSessionContextExchangeDetail.mockImplementation(
      async (_sid: string, exchangeId: string) => ({
        ...fixture.details['req-2']!,
        exchange:
          exchangeId === 'wire-1'
            ? wire1
            : exchangeId === 'wire-2'
              ? wire2
              : compactedNext,
      }),
    );

    const root = await mountPanel(420);
    expect(root.querySelector('.timeline-card')).not.toBeNull();
    expect(root.querySelectorAll('.waterfall-col').length).toBe(3);
    expect(root.querySelector('.wf-delta.is-init')).toBeTruthy();
    expect(root.querySelector('.wf-delta.is-grow')).toBeTruthy();
    expect(root.querySelector('.wf-delta.is-drop.is-preview')).toBeTruthy();
    expect(root.querySelector('.compaction-mark[data-exchange-id="next"]')).toBeTruthy();
    expect(
      root.querySelector('.bar-slot[data-exchange-id="next"]')?.getAttribute('aria-pressed'),
    ).toBe('true');
    expect(root.textContent).toContain('74.7k');
    expect(root.textContent).toContain('上下文已压缩');
  });

  it('renders top-right visual perf capsule with cache ring, sparklines, and hover sync', async () => {
    expect(formatDurationMs(420)).toBe('420ms');
    expect(formatDurationMs(3_160)).toBe('3.16s');
    expect(formatDurationMs(172_600)).toBe('2m 53s');
    expect(formatDurationMs(3_900_000)).toBe('1h 5m');
    expect(formatTps(null)).toBe('—');
    expect(formatTps(62.74)).toBe('62.7');
    expect(formatTps(142.4)).toBe('142');

    expect(buildMetricSparkline([{ id: 'only', value: 300 }])).toBeNull();
    const downsampled = buildMetricSparkline(
      Array.from({ length: 30 }, (_, i) => ({ id: `r-${i}`, value: 200 + (i % 5) * 40 })),
      'r-29',
    );
    expect(downsampled).not.toBeNull();
    expect(downsampled?.linePath.startsWith('M')).toBe(true);
    expect(downsampled?.activePoint?.x).toBe(24);

    const flatZero = buildMetricSparkline([
      { id: 'z1', value: 0 },
      { id: 'z2', value: 0 },
    ]);
    expect(flatZero?.linePath).not.toContain('NaN');

    const fixture = buildFixtureExchanges();
    const fastMockEx: SessionContextExchangeSummary = {
      ...fixture.list.exchanges[0]!,
      id: 'req-fast',
      seq: 3,
      tokens: { input: 20_000, measured: true, output: 120, cache_read: 10_000 },
      timing: { ttft_ms: 610, stream_ms: 20, duration_ms: 630 },
    };
    expect(exchangeTps(fastMockEx)).toBeNull();

    const agg = computeSessionTelemetrySummary([
      fixture.list.exchanges[0]!,
      fixture.list.exchanges[1]!,
      fastMockEx,
      fixture.list.exchanges[2]!,
    ]);
    expect(agg.requestCount).toBe(3);
    expect(agg.cacheHitPct).toBe(Math.round((108_000 / 148_600) * 100));
    expect(agg.avgTtftMs).toBe(400);
    expect(agg.tpsSampleCount).toBe(2);
    expect(agg.avgTps).toBeCloseTo(800 / 1.46, 2);
    expect(agg.totalOutputTokens).toBe(920);
    expect(agg.totalDurationMs).toBe(2_700);

    const root = await mountPanel(960);
    expect(root.querySelector('.secondary-metrics')).toBeNull();

    const capacityMeter = root.querySelector<HTMLElement>(
      '.primary-usage [data-testid="usage-capacity-meter"]',
    );
    expect(capacityMeter).not.toBeNull();
    const capacityFill = capacityMeter?.querySelector<HTMLElement>('.usage-meter-fill');
    expect(Number.parseFloat(capacityFill?.style.width || '0')).toBeGreaterThan(15);

    const capsule = root.querySelector('.zoom-header-meta [data-testid="perf-capsule"]');
    expect(capsule).not.toBeNull();
    expect(capsule?.querySelector('.perf-ring-svg .perf-ring-arc')).not.toBeNull();
    expect(capsule?.querySelectorAll('.perf-spark-svg').length).toBe(2);
    expect(capsule?.textContent).toContain('缓存');
    expect(capsule?.textContent).toContain('76%');
    expect(capsule?.textContent).toContain('首字');
    expect(capsule?.textContent).toContain('295ms');
    expect(capsule?.textContent).toContain('548');
    expect(capsule?.textContent).toContain('tok/s');

    const ttftDot = () =>
      capsule?.querySelector<SVGCircleElement>('[data-perf-metric="ttft"] .perf-spark-dot');
    expect(Number(ttftDot()?.getAttribute('cx'))).toBe(24);

    const req1Bar = root.querySelector<HTMLButtonElement>('.bar-slot[data-exchange-id="req-1"]')!;
    req1Bar.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    await settle();
    expect(Number(ttftDot()?.getAttribute('cx'))).toBe(2);

    const tipText = document.body.querySelector('.bar-hover-card')?.textContent ?? '';
    expect(tipText).toContain('缓存 93%');
    expect(tipText).toContain('首字 280ms');
    expect(tipText).toContain('600 tok/s');
    req1Bar.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
  });

  it('renders cache ring without multi-point sparklines when only one request is recorded', async () => {
    const fixture = buildFixtureExchanges();
    const singleList: SessionContextExchangesResponse = {
      ...fixture.list,
      exchanges: [fixture.list.exchanges[0]!, fixture.list.exchanges[2]!],
      events: [],
    };
    mocks.getSessionContextExchanges.mockResolvedValueOnce(singleList);
    mocks.getSessionContextExchangeDetail.mockImplementation(
      async (_sid: string, exchangeId: string) => fixture.details[exchangeId] ?? fixture.details['req-1']!,
    );

    const root = await mountPanel(960);
    const capsule = root.querySelector('.zoom-header-meta [data-testid="perf-capsule"]');
    expect(capsule).not.toBeNull();
    expect(capsule?.querySelector('.perf-ring-svg')).not.toBeNull();
    expect(capsule?.querySelectorAll('.perf-spark-svg').length).toBe(0);
    expect(capsule?.textContent).toContain('93%');
    expect(capsule?.textContent).toContain('280ms');
    expect(capsule?.textContent).toContain('600');
  });

  it('does not render purple compaction drop bar on non-compacted preview or failed exchanges', async () => {
    const fixture = buildFixtureExchanges();
    const uncalibratedNext: SessionContextExchangeSummary = {
      ...fixture.list.exchanges[2]!,
      id: 'next',
      tokens: {
        input: 29_000,
        measured: false,
        max: 256_000,
        delta_input: -2_000,
      },
    };
    const failedUnmeasured: SessionContextExchangeSummary = {
      ...fixture.list.exchanges[0]!,
      id: 'req-fail',
      seq: 2,
      status: 'failed',
      tokens: {
        input: 31_000,
        measured: false,
        max: 256_000,
        delta_input: -55_300,
      },
    };
    mocks.getSessionContextExchanges.mockResolvedValueOnce({
      ...fixture.list,
      exchanges: [fixture.list.exchanges[0]!, failedUnmeasured, uncalibratedNext],
      events: [],
    });
    mocks.getSessionContextExchangeDetail.mockImplementation(
      async (_sid: string, exchangeId: string) => ({
        ...fixture.details['req-1']!,
        exchange:
          exchangeId === 'req-fail'
            ? failedUnmeasured
            : exchangeId === 'next'
              ? uncalibratedNext
              : fixture.list.exchanges[0]!,
      }),
    );

    const root = await mountPanel(960);
    expect(root.querySelector('.wf-delta.is-drop')).toBeNull();
    expect(root.querySelector('.compaction-mark')).toBeNull();
    expect(root.querySelectorAll('.wf-delta.is-steady').length).toBe(2);
  });

  it('unifies system prompt, modal tool definitions with inline tool diffs, and messages into one sequential list while formatting cache break hit-rate drops cleanly', async () => {
    const fixture = buildFixtureExchanges();
    const modelSwitchTurn: SessionContextExchangeSummary = {
      ...fixture.list.exchanges[0]!,
      id: 'req-23',
      seq: 23,
      kind: 'turn',
      model: 'kimi-for-coding',
      tokens: {
        input: 80_328,
        output: 222,
        cache_read: 768,
        measured: true,
        max: 1_048_576,
        delta_input: -109_372,
      },
      cache_break: {
        reason: 'model_changed',
        prev_cache_read: 187_100,
        curr_cache_read: 768,
      },
    };
    mocks.getSessionContextExchanges.mockResolvedValueOnce({
      ...fixture.list,
      exchanges: [fixture.list.exchanges[0]!, modelSwitchTurn],
      events: [],
    });
    mocks.getSessionContextExchangeDetail.mockImplementation(
      async (_sid: string, exchangeId: string) => ({
        ...fixture.details['req-2']!,
        exchange: exchangeId === 'req-23' ? modelSwitchTurn : fixture.list.exchanges[0]!,
        delta: {
          ...fixture.details['req-2']!.delta!,
          previous_input_tokens: 189_700,
          current_input_tokens: 80_328,
          net_delta_tokens: -109_372,
          prefix_intact: false,
          tools_added: [{ name: 'select_tools', tokens: 420 }],
          tools_removed: [{ name: 'Skill', tokens: 810 }],
        },
      }),
    );

    const root = await mountPanel(440);
    expect(root.querySelector('.prefix-card')).toBeNull();
    const browserSeqCards = root.querySelectorAll('.browser-root .seq-card');
    expect(browserSeqCards.length).toBe(1);

    const seqRows = [...browserSeqCards[0]!.querySelectorAll<HTMLButtonElement>(':scope > .seq-row')];
    expect(seqRows[0]?.getAttribute('data-context-role')).toBe('system');
    expect(seqRows[0]?.querySelector('.seq-index')?.textContent?.trim()).toBe('01');
    expect(seqRows[1]?.getAttribute('data-context-role')).toBe('definition');
    expect(seqRows[1]?.querySelector('.seq-index')?.textContent?.trim()).toBe('02');
    expect(seqRows[1]?.textContent).toContain('3 项');
    expect(seqRows[1]?.textContent).toContain('+select_tools');
    expect(seqRows[1]?.textContent).toContain('−Skill');
    expect(seqRows[2]?.querySelector('.seq-index')?.textContent?.trim()).toBe('03');

    expect(root.querySelector('.seq-fold-bar')).toBeNull();
    expect(root.textContent).not.toContain('上下文已压缩 · 替换');
    expect(root.textContent).toContain('缓存命中率 99% → 1%（768 / 78.4k）');
    expect(root.textContent).toContain('模型切换');

    seqRows[1]!.click();
    await settle();
    expect(root.querySelector('.seq-tools-drawer')).toBeNull();

    const dialogSection = document.body.querySelector<HTMLElement>('.context-message[data-context-role="definition"]');
    expect(dialogSection).toBeTruthy();
    expect(dialogSection?.querySelector('.message-title')?.textContent?.trim()).toBe('工具定义');
    expect(dialogSection?.querySelector('.message-position')?.textContent?.trim()).toMatch(/^2 \/ /);
    expect(dialogSection?.querySelectorAll('.tool-card-box').length).toBe(3);
    expect(dialogSection?.querySelector('.tool-card-detail')).toBeTruthy();

    const prevBtn = dialogSection?.querySelector<HTMLButtonElement>('button[aria-label="上一条"]');
    prevBtn?.click();
    await settle();
    const sysDialog = document.body.querySelector<HTMLElement>('.context-message[data-context-role="system"]');
    expect(sysDialog?.querySelector('.message-title')?.textContent?.trim()).toBe('系统提示词');
    expect(sysDialog?.querySelector('.message-position')?.textContent?.trim()).toMatch(/^1 \/ /);
  });
});
