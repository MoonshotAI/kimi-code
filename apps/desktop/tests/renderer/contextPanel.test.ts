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
    epoch: 1,
    kind: 'turn' as const,
    status: 'completed' as const,
    attempt: 1,
    turn_id: 0,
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
    epoch: 2,
    kind: 'turn' as const,
    status: 'completed' as const,
    attempt: 1,
    turn_id: 1,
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
    epoch: 2,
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
        origin_exchange_id: 'req-2',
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
        origin_exchange_id: 'req-2',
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
        origin_exchange_id: 'req-2',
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
    items: [
      baseDetail.items[0]!,
      {
        id: 'old-usr-1',
        hash: 'h-old',
        role: 'user',
        title: '旧长日志消息（已被压缩）',
        preview: 'Full stacktrace from earlier run',
        tokens: 68_000,
        has_media: false,
        entered_exchange_id: 'req-1',
        entered_seq: 1,
        origin_exchange_id: 'req-1',
        parts: [{ kind: 'text', text: 'Full stacktrace from earlier run', tokens: 68_000 }],
      },
    ],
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

const chapterLabels = {
  prefix: '固定前缀',
  handoff: '压缩交接',
  handoffSub: (n: number) => `承接上一页 · ${n} 项`,
  compaction: '压缩请求',
  next: '下一次请求',
  nextShort: '当前',
  turn: (n: number) => `Turn ${n}`,
  turnContinued: (n: number) => `Turn ${n}（续）`,
  turnShort: (n: number) => `T${n}`,
};

let app: App | undefined;
let host: HTMLDivElement | undefined;
const status = ref({ ctxUsed: 42_300, ctxMax: 256_000, modelId: 'kimi-k2.5' });
const activity = ref('idle');

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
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
  const buttons = [
    ...scope.querySelectorAll<HTMLButtonElement>(
      '.ui-seg [role="tab"], .wire-side-switch [role="tab"], .dlg-mode-switch [role="tab"]',
    ),
  ];
  const match = buttons.find((b) => b.textContent?.includes(labelIncludes));
  if (!match) throw new Error(`Segment containing "${labelIncludes}" not found`);
  match.click();
}

async function openTocPopover(root: HTMLElement): Promise<HTMLElement> {
  const trigger = root.querySelector<HTMLButtonElement>('[data-testid="toc-popover-trigger"]');
  if (!trigger) throw new Error('TOC popover trigger not found');
  if (trigger.getAttribute('aria-expanded') !== 'true') {
    trigger.click();
    await settle();
  }
  const card = root.querySelector<HTMLElement>('.toc-popover-card');
  if (!card) throw new Error('TOC popover card did not open');
  return card;
}

describe('ContextPanel HTTP Exchange Profiler', () => {
  it('renders clean window capacity bar without model clutter, two-tab switch bar, and Collapse/Expand All chapter control', async () => {
    const root = await mountPanel(400);

    expect(mocks.getSessionContextExchanges).toHaveBeenCalledWith('s1', undefined, undefined);
    expect(mocks.getSessionContextExchangeDetail).toHaveBeenCalledWith('s1', 'req-2', undefined, undefined);

    const headline = root.querySelector('.headline-numbers')!;
    expect(headline.textContent).toContain('41.3k');
    expect(headline.textContent).toContain('16.5%');
    expect(root.querySelector('[data-testid="context-current-model"]')).toBeNull();
    expect(headline.textContent).not.toContain('上下文用量');
    expect(headline.textContent).not.toContain('剩 ');
    expect(root.querySelector('.primary-usage')?.getAttribute('aria-label')).toBe('上下文用量');
    expect(root.querySelector('.primary-usage .usage-meter')).toBeNull();
    expect(root.querySelector('.zoom-header-meta .area-legend-marker')).toBeNull();

    expect(root.querySelector('.chapters-host .row-model')).toBeNull();

    const allToolbarTabs = [...root.querySelectorAll('.detail-switch-bar [role="tab"]')].map((el) =>
      el.textContent?.trim(),
    );
    expect(allToolbarTabs).toEqual(['上下文构成', '原始报文']);
    expect(root.querySelector('.detail-switch-bar .ui-seg')).toBeNull();
    expect(root.querySelectorAll('.detail-switch-bar .underline-tab').length).toBe(2);

    const foldAllBtn = root.querySelector<HTMLButtonElement>('[data-testid="toggle-all-chapters"]')!;
    expect(foldAllBtn).toBeTruthy();
    expect(foldAllBtn.getAttribute('aria-label')).toBe('收起全部');
    foldAllBtn.click();
    await settle();
    expect(foldAllBtn.getAttribute('aria-label')).toBe('展开全部');
    const chapterHeads = [...root.querySelectorAll<HTMLButtonElement>('.chapter-head')];
    expect(chapterHeads.length).toBeGreaterThan(1);
    expect(chapterHeads.every((h) => h.getAttribute('aria-expanded') === 'false')).toBe(true);
    expect(root.querySelector('.chapter-model')?.textContent?.trim()).toBe('Kimi K2.5');
    foldAllBtn.click();
    await settle();
    expect(chapterHeads.every((h) => h.getAttribute('aria-expanded') === 'true')).toBe(true);

    const searchLabel = root.querySelector<HTMLLabelElement>('.detail-switch-bar .ctx-search')!;
    expect(searchLabel.classList.contains('is-active')).toBe(false);
    searchLabel.click();
    expect(document.activeElement).toBe(searchLabel.querySelector('.ctx-search-input'));
    expect(root.querySelector('.delta-filter-btn')).toBeNull();

    const popCard1 = await openTocPopover(root);
    const reqChips1 = [...popCard1.querySelectorAll<HTMLButtonElement>('.toc-req-chip')];
    expect(reqChips1.map((chip) => chip.dataset.exchangeId)).toEqual(['req-2', 'next']);

    popCard1.querySelector<HTMLButtonElement>('.toc-req-chip[data-exchange-id="next"]')!.click();
    await settle();
    expect(mocks.getSessionContextExchangeDetail).toHaveBeenCalledWith('s1', 'next', undefined, undefined);
    expect(root.querySelector('.headline-numbers .usage-used')?.textContent).toBe('43.5k');
    expect(root.querySelector('.live-pill-btn')).toBeNull();
    expect(root.querySelector('.zoom-req-title')).toBeNull();
    expect(root.querySelector('.primary-usage .ui-tip')).toBeNull();

    const popCard2 = await openTocPopover(root);
    popCard2.querySelector<HTMLButtonElement>('.toc-req-chip[data-exchange-id="next"]')!.click();
    await settle();
    expect(root.textContent).toContain('41.3k');
    expect(root.querySelector('.aux-pill')).toBeNull();

    const pagePill = () => root.querySelector<HTMLElement>('.detail-switch-bar [data-testid="context-page-pill"]');
    expect(root.querySelector('.page-bar')).toBeNull();
    expect(pagePill()?.textContent?.trim()).toBe('2/2 页');
    expect(pagePill()?.getAttribute('aria-label')).toBe('第 2/2 页 · #2 – 当前');
    expect(root.querySelector('[data-testid="page-continue"]')).toBeNull();
    pagePill()!.querySelector<HTMLButtonElement>('button[aria-label="上一页"]')!.click();
    await settle();
    expect(mocks.getSessionContextExchangeDetail).toHaveBeenCalledWith('s1', 'req-1', undefined, undefined);
    expect(root.querySelector('.headline-numbers .usage-used')?.textContent).toBe('84.3k');
    expect(pagePill()?.textContent?.trim()).toBe('1/2 页');
    expect(pagePill()?.getAttribute('aria-label')).toBe('第 1/2 页 · #1 · 已压缩');
    expect(root.querySelector('[data-testid="page-continue"]')?.textContent).toContain('已压缩 · 摘要见第 2 页');

    pagePill()!.querySelector<HTMLButtonElement>('button[aria-label="下一页"]')!.click();
    await settle();
    expect(root.querySelector('.headline-numbers .usage-used')?.textContent).toBe('41.3k');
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
    expect(root.querySelector('.role-chip[data-role-chip="all"]')).toBeNull();
    sysChip.click();
    await settle();
    expect(sysChip.getAttribute('aria-pressed')).toBe('true');
    expect(root.querySelector('.role-chip[data-role-chip="all"]')).toBeTruthy();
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
    expect(defSeg.getAttribute('aria-pressed')).toBe('false');
    expect(root.querySelector('.role-chip[data-role-chip="all"]')).toBeNull();
  });

  it('keeps compacted messages inspectable on the previous page, file/command search, and inline switch to raw wire JSON view', async () => {
    const root = await mountPanel(400);

    expect(root.textContent).not.toContain('上下文已压缩');
    expect(root.querySelector('.seq-fold-bar')).toBeNull();
    expect(root.textContent).not.toContain('旧长日志消息（已被压缩）');
    const handoff = root.querySelector<HTMLElement>('.chapter-section[data-chapter-id="handoff"]')!;
    expect(handoff.querySelector('.chapter-title')?.textContent?.trim()).toBe('压缩交接');
    expect(handoff.querySelector('.seq-row[data-context-role="compaction"]')).toBeTruthy();

    root.querySelector<HTMLButtonElement>('[data-testid="context-page-pill"] button[aria-label="上一页"]')!.click();
    await settle();
    const compactedRow = [...root.querySelectorAll<HTMLButtonElement>('.seq-row')].find((b) =>
      b.textContent?.includes('Full stacktrace from earlier run'),
    );
    expect(compactedRow).toBeTruthy();
    compactedRow!.click();
    await settle();
    const compactedDialog = document.body.querySelector('.ui-dialog');
    expect(compactedDialog?.textContent).toContain('Full stacktrace from earlier run');
    compactedDialog!.querySelector<HTMLButtonElement>('[aria-label="关闭详情"]')!.click();
    await settle();

    vi.mocked(Element.prototype.scrollIntoView).mockClear();
    root.querySelector<HTMLButtonElement>('[data-testid="page-continue"]')!.click();
    await settle();
    expect(root.querySelector('.headline-numbers .usage-used')?.textContent).toBe('41.3k');
    expect(
      root.querySelector('.chapter-section[data-chapter-id="handoff"] > .chapter-head')?.classList.contains('is-toc-focused'),
    ).toBe(true);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();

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
    expect(root.textContent).toContain('200 OK');
    clickSegment(root, 'Request');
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

    clickSegment(root, 'Response');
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
    expect(root.querySelector('.timeline-card')).toBeNull();
    expect(root.querySelector('[data-testid="toc-popover-trigger"]')).toBeTruthy();
    const popCard = await openTocPopover(root);
    expect(popCard.querySelectorAll('.toc-req-chip').length).toBe(2);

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
          origin_exchange_id: 'req-2',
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
          origin_exchange_id: 'req-2',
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
          origin_exchange_id: 'req-2',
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
    expect(root.textContent).not.toContain('上下文已压缩');
    expect(root.querySelector('.dual-left [data-testid="context-page-pill"]')?.textContent?.trim()).toBe('2/2 页');
    expect(root.querySelector('.dual-left .chapter-section[data-chapter-id="handoff"]')).toBeTruthy();
    expect(root.querySelector('.dual-right .dual-col-label')?.textContent?.trim()).toBe('原始报文');
    expect(root.querySelector('.dual-right .ui-seg')).toBeNull();
    expect(root.textContent).toContain('200 OK');
    clickSegment(root.querySelector('.dual-right')!, 'Request');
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
      epoch: 1,
      kind: 'turn',
      status: 'completed',
      attempt: 1,
      turn_id: 0,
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
      epoch: 1,
      kind: 'turn',
      status: 'completed',
      attempt: 1,
      turn_id: 0,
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
      epoch: 1,
      kind: 'turn',
      status: 'completed',
      attempt: 1,
      turn_id: 1,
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
      epoch: 1,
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
    expect(overviewHead.querySelector('.zoom-header')?.textContent).toContain('10.8k');
    expect(overviewHead.querySelector('.zoom-header')?.textContent).not.toContain('上下文用量');
    expect(overviewHead.querySelector('.zoom-header')?.textContent).not.toContain('共 3 次请求');
    expect(overviewHead.querySelector('.trend-count')).toBeNull();
    expect(overviewHead.querySelector('.timeline-card')).toBeNull();
    expect(overviewHead.querySelector('.composition-bar')).toBeTruthy();
    expect(detailHost.querySelector('.profiler-tabs')).toBeTruthy();
    expect(root.querySelector('.selected-zoom-card')).toBeNull();
    expect(root.querySelector('.timeline-toolbar')).toBeNull();
    expect(root.querySelector('.exchange-brief-card')).toBeNull();
    expect(root.querySelector('.is-turn-start')).toBeNull();

    const zoomHeader = overviewHead.querySelector('.zoom-header')!;
    expect(zoomHeader.firstElementChild?.classList.contains('primary-usage')).toBe(true);
    expect(zoomHeader.querySelector('.zoom-identity')).toBeNull();

    const toolChip = detailHost.querySelector<HTMLButtonElement>('.role-chip[data-role-chip="tool"]')!;
    toolChip.click();
    await settle();
    expect(root.querySelector('.comp-seg[data-context-role="system"]')?.classList.contains('is-dim')).toBe(true);
    detailHost.querySelector<HTMLButtonElement>('.role-chip[data-role-chip="all"]')!.click();
    await settle();

    let popCard = await openTocPopover(root);
    expect(popCard.querySelectorAll('.toc-req-chip').length).toBe(4);
    popCard.querySelector<HTMLButtonElement>('.toc-req-chip[data-exchange-id="req-1"]')!.click();
    await settle();
    expect(root.querySelector('.zoom-req-title')).toBeNull();
    expect(root.querySelector('.live-pill-btn')).toBeNull();

    popCard = await openTocPopover(root);
    expect(popCard.querySelector('.toc-req-chip[data-exchange-id="req-1"]')?.getAttribute('aria-pressed')).toBe('true');
    popCard.querySelector<HTMLButtonElement>('.toc-req-chip[data-exchange-id="req-1"]')!.click();
    await settle();

    popCard = await openTocPopover(root);
    expect(popCard.querySelector('.toc-req-chip[data-exchange-id="req-1"]')?.getAttribute('aria-pressed')).toBe('false');
    expect(popCard.querySelector('.toc-req-chip[data-exchange-id="req-3"]')?.getAttribute('aria-pressed')).toBe('true');

    popCard.querySelector<HTMLButtonElement>('.toc-req-chip[data-exchange-id="next"]')!.click();
    await settle();
    popCard = await openTocPopover(root);
    expect(popCard.querySelector('.toc-req-chip[data-exchange-id="next"]')?.getAttribute('aria-pressed')).toBe('true');
    popCard.querySelector<HTMLButtonElement>('.toc-req-chip[data-exchange-id="next"]')!.click();
    await settle();
    popCard = await openTocPopover(root);
    expect(popCard.querySelector('.toc-req-chip[data-exchange-id="req-3"]')?.getAttribute('aria-pressed')).toBe('true');

    expect(overviewHead.querySelector('[role="switch"]')).toBeNull();
    expect(root.querySelector('.cache-legend-row')).toBeNull();
    expect(root.querySelector('.cache-disclaimer')).toBeNull();
    expect(root.querySelector('[data-cache-kind]')).toBeNull();
  });

  it('keeps selected request card stable while hovering TOC request chips, renders structured Turn/Step + user/reply hover card, and scales cleanly to 43-step dense sessions', async () => {
    const singlePage = buildFixtureExchanges().list;
    mocks.getSessionContextExchanges.mockResolvedValueOnce({
      ...singlePage,
      exchanges: singlePage.exchanges.map((ex) => ({ ...ex, epoch: 1 })),
    });
    const sparseRoot = await mountPanel(420);
    expect(sparseRoot.querySelector('.zoom-req-title')).toBeNull();

    const sparsePop = await openTocPopover(sparseRoot);
    const req1Chip = sparsePop.querySelector<HTMLButtonElement>('.toc-req-chip[data-exchange-id="req-1"]')!;
    req1Chip.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    await settle();
    expect(sparseRoot.querySelector('.headline-numbers .usage-used')?.textContent).toBe('41.3k');
    const sparseHoverCard = document.body.querySelector('.bar-hover-card');
    expect(sparseHoverCard?.querySelector('.bar-tip-title')?.textContent).toBe('请求 #1 · Turn 1');

    req1Chip.click();
    await settle();
    expect(req1Chip.getAttribute('aria-label')).toBe('请求 #1 · Turn 1');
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
        turn_id: turnNum - 1,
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
      epoch: 1,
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
    expect(denseRoot.querySelector('.headline-numbers')?.textContent).not.toContain('+289');
    expect(denseRoot.querySelector('.exchange-brief-card')).toBeNull();
    expect(denseRoot.querySelector('.is-turn-start')).toBeNull();

    let densePop = await openTocPopover(denseRoot);
    const denseChips = densePop.querySelectorAll<HTMLButtonElement>('.toc-req-chip');
    expect(denseChips.length).toBe(44);

    const chip23 = densePop.querySelector<HTMLButtonElement>('.toc-req-chip[data-exchange-id="req-23"]')!;
    chip23.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    await settle();
    const hoverCard = document.body.querySelector('.bar-hover-card')!;
    expect(hoverCard).toBeTruthy();
    expect(hoverCard.querySelector('.bar-tip-title')?.textContent).toBe('请求 #23 · Turn 5 · Step 3');
    expect(hoverCard.textContent).toContain('用户');
    expect(hoverCard.textContent).toContain('第 5 次提问内容');
    expect(hoverCard.textContent).toContain('调用');
    expect(hoverCard.textContent).toContain('Bash · git --no-opt status');
    expect(hoverCard.textContent).not.toContain('拿到结果');
    expect(hoverCard.textContent).not.toContain('printf');

    chip23.click();
    await settle();
    expect(chip23.getAttribute('aria-label')).toBe('请求 #23 · Turn 5 · Step 3');
    expect(denseRoot.querySelector('.live-pill-btn')).toBeNull();
    expect(denseRoot.querySelector('.zoom-req-title')).toBeNull();

    densePop = await openTocPopover(denseRoot);
    expect(densePop.querySelector('.toc-req-chip[data-exchange-id="req-23"]')?.classList.contains('is-selected')).toBe(true);
    densePop.querySelector<HTMLButtonElement>('.toc-req-chip[data-exchange-id="req-23"]')!.click();
    await settle();

    densePop = await openTocPopover(denseRoot);
    expect(densePop.querySelector('.toc-req-chip[data-exchange-id="req-23"]')?.classList.contains('is-selected')).toBe(false);
    expect(densePop.querySelector('.toc-req-chip[data-exchange-id="req-43"]')?.classList.contains('is-selected')).toBe(true);

    densePop.querySelector<HTMLButtonElement>('.toc-req-chip[data-exchange-id="next"]')!.click();
    await settle();
    densePop = await openTocPopover(denseRoot);
    expect(densePop.querySelector('.toc-req-chip[data-exchange-id="next"]')?.classList.contains('is-selected')).toBe(true);
    densePop.querySelector<HTMLButtonElement>('.toc-req-chip[data-exchange-id="next"]')!.click();
    await settle();
    densePop = await openTocPopover(denseRoot);
    expect(densePop.querySelector('.toc-req-chip[data-exchange-id="req-43"]')?.classList.contains('is-selected')).toBe(true);
  });

  it('steps requests with ArrowLeft and ArrowRight anywhere in the panel while yielding to inputs, editors, and external controls', async () => {
    const root = await mountPanel(420);
    expect(root.querySelector('.headline-numbers .usage-used')?.textContent).toBe('41.3k');

    window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowLeft' }));
    await settle();
    expect(root.querySelector('[data-testid="toc-popover-trigger"] .toc-trigger-val')?.textContent).toBe('#1');
    expect(root.querySelector('.headline-numbers .usage-used')?.textContent).toBe('84.3k');

    const roleChip = root.querySelector<HTMLButtonElement>('.role-chip[data-role-chip="system"]')!;
    roleChip.focus();
    roleChip.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowRight' }));
    await settle();
    expect(root.querySelector('.headline-numbers .usage-used')?.textContent).toBe('41.3k');

    const tocTrigger = root.querySelector<HTMLButtonElement>('[data-testid="toc-popover-trigger"]')!;
    tocTrigger.focus();
    tocTrigger.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowRight' }));
    await settle();
    expect(root.querySelector('[data-testid="toc-popover-trigger"] .toc-trigger-val')?.textContent).toBe('当前');

    const searchInput = root.querySelector<HTMLInputElement>('.ctx-search-input')!;
    searchInput.focus();
    searchInput.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowLeft' }));
    await settle();
    expect(root.querySelector('[data-testid="toc-popover-trigger"] .toc-trigger-val')?.textContent).toBe('当前');

    searchInput.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
    await settle();
    expect(document.activeElement).not.toBe(searchInput);

    window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowLeft' }));
    await settle();
    expect(root.querySelector('.headline-numbers .usage-used')?.textContent).toBe('41.3k');

    const externalComposer = document.createElement('div');
    externalComposer.setAttribute('contenteditable', 'true');
    externalComposer.tabIndex = 0;
    document.body.appendChild(externalComposer);
    externalComposer.focus();
    externalComposer.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowLeft' }),
    );
    await settle();
    expect(root.querySelector('.headline-numbers .usage-used')?.textContent).toBe('41.3k');
    externalComposer.remove();

    const externalTabBtn = document.createElement('button');
    externalTabBtn.setAttribute('role', 'tab');
    document.body.appendChild(externalTabBtn);
    externalTabBtn.focus();
    externalTabBtn.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowLeft' }),
    );
    await settle();
    expect(root.querySelector('.headline-numbers .usage-used')?.textContent).toBe('41.3k');
    externalTabBtn.remove();
  });

  it('captures Cmd+F / Ctrl+F when focus is inside the panel, highlights matches in both context chapters and raw JSON tree, and clears on Escape', async () => {
    const root = await mountPanel(420);

    let leakedToConversationFind = false;
    const docListener = (ev: KeyboardEvent) => {
      if (!ev.defaultPrevented && (ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'f') {
        leakedToConversationFind = true;
      }
    };
    document.addEventListener('keydown', docListener);

    try {
      const profilerSection = root.querySelector<HTMLElement>('.context-profiler')!;
      profilerSection.focus();

      const findEvent = new KeyboardEvent('keydown', {
        key: 'f',
        code: 'KeyF',
        metaKey: true,
        bubbles: true,
        cancelable: true,
      });
      profilerSection.dispatchEvent(findEvent);
      await settle();

      expect(findEvent.defaultPrevented).toBe(true);
      expect(leakedToConversationFind).toBe(false);
      const searchInput = root.querySelector<HTMLInputElement>('.ctx-search-input')!;
      expect(document.activeElement).toBe(searchInput);

      searchInput.value = 'Composer.vue';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      await settle();

      const browserMarks = [...root.querySelectorAll<HTMLElement>('.browser-root mark.ctx-hl')];
      expect(browserMarks.length).toBeGreaterThan(0);
      expect(browserMarks.some((m) => m.textContent?.toLowerCase() === 'composer.vue')).toBe(true);
      expect(root.querySelector('.chapters-host')).toBeTruthy();

      searchInput.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
      await settle();
      expect(searchInput.value).toBe('');
      expect(root.querySelectorAll('.browser-root mark.ctx-hl').length).toBe(0);

      clickMainTab(root, '原始报文');
      await settle();
      expect(root.querySelector('.diag-root .ui-seg')).toBeNull();
      const wireTabs = [...root.querySelectorAll<HTMLButtonElement>('.wire-side-switch [role="tab"]')].map(
        (b) => b.textContent?.trim(),
      );
      expect(wireTabs).toEqual(['Headers', 'Request', 'Response']);

      clickSegment(root, 'Request');
      await settle();

      const ctrlFindEvent = new KeyboardEvent('keydown', {
        key: 'f',
        code: 'KeyF',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      profilerSection.dispatchEvent(ctrlFindEvent);
      await settle();

      const wireInput = root.querySelector<HTMLInputElement>('.ctx-search-input')!;
      expect(document.activeElement).toBe(wireInput);
      wireInput.value = 'max_tokens';
      wireInput.dispatchEvent(new Event('input', { bubbles: true }));
      await settle();

      const jsonMarks = [...root.querySelectorAll<HTMLElement>('.diag-root mark.ctx-hl')];
      expect(jsonMarks.some((m) => m.textContent === 'max_tokens')).toBe(true);

      const outsideInput = document.createElement('input');
      document.body.appendChild(outsideInput);
      outsideInput.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      outsideInput.focus();
      const externalFind = new KeyboardEvent('keydown', {
        key: 'f',
        code: 'KeyF',
        metaKey: true,
        bubbles: true,
        cancelable: true,
      });
      outsideInput.dispatchEvent(externalFind);
      expect(externalFind.defaultPrevented).toBe(false);
      expect(leakedToConversationFind).toBe(true);
      outsideInput.remove();
    } finally {
      document.removeEventListener('keydown', docListener);
    }
  });

  it('unifies borderless role legend chips and composition bar, dimming peer segments on hover and filtering on click without header legend clutter', async () => {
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
    expect(root.querySelector('.area-legend-marker')).toBeNull();
    expect(chipsGroup?.querySelector('[data-role-chip="all"]')).toBeNull();

    const toolChipBtn = root.querySelector<HTMLButtonElement>(
      '.role-chip[data-role-chip="tool"]',
    )!;
    const systemChipBtn = root.querySelector<HTMLButtonElement>(
      '.role-chip[data-role-chip="system"]',
    )!;
    const toolCompSeg = root.querySelector<HTMLButtonElement>(
      '.comp-seg[data-context-role="tool"]',
    )!;
    const systemCompSeg = root.querySelector<HTMLButtonElement>(
      '.comp-seg[data-context-role="system"]',
    )!;
    expect(toolChipBtn).toBeTruthy();
    expect(toolCompSeg).toBeTruthy();

    toolChipBtn.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    await settle();
    expect(toolCompSeg.classList.contains('is-highlighted')).toBe(true);
    expect(systemCompSeg.classList.contains('is-dim')).toBe(true);
    expect(systemChipBtn.classList.contains('is-dim')).toBe(true);

    toolChipBtn.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
    await settle();
    expect(toolCompSeg.classList.contains('is-highlighted')).toBe(false);
    expect(systemCompSeg.classList.contains('is-dim')).toBe(false);
    expect(systemChipBtn.classList.contains('is-dim')).toBe(false);

    toolCompSeg.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    await settle();
    expect(toolCompSeg.classList.contains('is-highlighted')).toBe(true);
    expect(systemCompSeg.classList.contains('is-dim')).toBe(true);
    expect(systemChipBtn.classList.contains('is-dim')).toBe(true);

    toolCompSeg.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
    await settle();
    expect(toolCompSeg.classList.contains('is-highlighted')).toBe(false);
    expect(systemCompSeg.classList.contains('is-dim')).toBe(false);

    toolChipBtn.click();
    await settle();
    expect(toolChipBtn.getAttribute('aria-pressed')).toBe('true');
    expect(systemCompSeg.classList.contains('is-dim')).toBe(true);
    expect(chipsGroup?.querySelector('[data-role-chip="all"]')).toBeTruthy();
    expect(root.querySelector('.seq-row[data-context-role="system"]')).toBeNull();

    toolChipBtn.click();
    await settle();
    expect(toolChipBtn.getAttribute('aria-pressed')).toBe('false');
    expect(systemCompSeg.classList.contains('is-dim')).toBe(false);
    expect(chipsGroup?.querySelector('[data-role-chip="all"]')).toBeNull();
    expect(root.querySelector('.seq-row[data-context-role="system"]')).toBeTruthy();
  });

  it('enforces borderless perf-capsule aesthetic across role chips, TOC trigger, chapter headers, and proportional UI numeric typography', async () => {
    const root = await mountPanel(420);
    expect(root.querySelector('.variant-pill')).toBeNull();
    expect(root.querySelector('.timeline-card')).toBeNull();
    expect(root.querySelector('.area-legend-marker')).toBeNull();
    expect(root.querySelector('.chapter-pct')).toBeNull();
    expect(root.querySelector('.seq-index')).toBeNull();

    const readRel = (relPath: string) =>
      readFileSync(resolve(import.meta.dirname, relPath), 'utf8');
    const contextPanelCss = readRel('../../src/renderer/inspector/ContextPanel.vue');
    const browserCss = readRel('../../src/renderer/inspector/ContextCategoryBrowser.vue');
    expect(contextPanelCss).not.toContain('--font-mono');
    expect(contextPanelCss).not.toContain('tabular-nums');
    expect(contextPanelCss).toMatch(/\.perf-capsule\s*\{[^}]*border:\s*none;/);
    expect(contextPanelCss).toMatch(/\.role-chip\s*\{[^}]*border:\s*none;/);
    expect(contextPanelCss).toMatch(/\.toc-popover-trigger\s*\{[^}]*border:\s*none;/);
    expect(browserCss).toMatch(/\.seq-card\s*\{[^}]*border:\s*none;/);
    expect(browserCss).toMatch(/\.seq-kind\s*\{[^}]*border:\s*none;/);
    expect(browserCss).not.toContain('inset 2px 0 0');
    expect(browserCss).not.toContain('tabular-nums');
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

  it('opens the post-compaction preview as the current page when compaction just finished', async () => {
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
    expect(root.querySelector('.timeline-card')).toBeNull();
    const popCard = await openTocPopover(root);
    expect(
      popCard.querySelector('.toc-req-chip[data-exchange-id="next"]')?.getAttribute('aria-pressed'),
    ).toBe('true');
    expect(root.textContent).toContain('74.7k');
    expect(root.querySelector('[data-testid="context-page-pill"]')?.textContent?.trim()).toBe('2/2 页');
    expect(root.textContent).not.toContain('上下文已压缩');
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

    mocks.getSessionContextExchanges.mockResolvedValueOnce({
      ...fixture.list,
      exchanges: fixture.list.exchanges.map((ex) => ({ ...ex, epoch: 1 })),
    });
    const root = await mountPanel(960);
    expect(root.querySelector('.secondary-metrics')).toBeNull();

    expect(
      root.querySelector('.primary-usage [data-testid="usage-capacity-meter"]'),
    ).toBeNull();
    expect(root.querySelector('.primary-usage .usage-used')?.textContent).toBe('41.3k');
    expect(root.querySelector('.primary-usage .usage-max')?.textContent).toContain('/ 250k');
    expect(root.querySelector('.primary-usage .usage-pct')?.textContent?.trim()).toBe('16.5%');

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

    const popCard = await openTocPopover(root);
    const req1Chip = popCard.querySelector<HTMLButtonElement>('.toc-req-chip[data-exchange-id="req-1"]')!;
    req1Chip.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    await settle();
    expect(Number(ttftDot()?.getAttribute('cx'))).toBe(2);

    const tipText = document.body.querySelector('.bar-hover-card')?.textContent ?? '';
    expect(tipText).toContain('缓存 93%');
    expect(tipText).toContain('首字 280ms');
    expect(tipText).toContain('600 tok/s');
    req1Chip.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
  });

  it('renders cache ring without multi-point sparklines when only one request is recorded', async () => {
    const fixture = buildFixtureExchanges();
    const singleList: SessionContextExchangesResponse = {
      ...fixture.list,
      exchanges: [fixture.list.exchanges[0]!, { ...fixture.list.exchanges[2]!, epoch: 1 }],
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
      epoch: 1,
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
    expect(root.querySelector('.dual-left .anomaly-bar')).toBeNull();
    const popCard = await openTocPopover(root);
    expect(popCard.querySelector('.toc-req-chip[data-exchange-id="req-fail"]')?.textContent?.trim()).toBe('#2');
    expect(popCard.querySelector('.toc-req-chip[data-exchange-id="next"]')?.textContent).not.toContain('✂');
  });

  it('unifies system prompt, modal tool definitions with inline tool diffs, and messages into chaptered context rows without sequence line numbers while formatting cache break hit-rate drops cleanly', async () => {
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
        items: fixture.details['req-2']!.items.map((it) =>
          it.origin_exchange_id === undefined ? it : { ...it, origin_exchange_id: 'req-23' },
        ),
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
    expect(root.querySelectorAll('.browser-root .chapter-section').length).toBeGreaterThanOrEqual(2);
    expect(root.querySelector('.browser-root .seq-index')).toBeNull();
    expect(root.querySelector('.browser-root .chapter-pct')).toBeNull();

    const seqRows = [...root.querySelectorAll<HTMLButtonElement>('.browser-root .seq-card > .seq-row')];
    expect(seqRows[0]?.getAttribute('data-context-role')).toBe('system');
    expect(seqRows[1]?.getAttribute('data-context-role')).toBe('definition');
    expect(seqRows[1]?.textContent).toContain('3 项');
    expect(seqRows[1]?.textContent).toContain('+select_tools');
    expect(seqRows[1]?.textContent).toContain('−Skill');

    expect(root.querySelector('.seq-fold-bar')).toBeNull();
    expect(root.textContent).not.toContain('上下文已压缩 · 替换');
    expect(root.querySelector('.anomaly-bar')).toBeNull();
    expect(root.textContent).not.toContain('缓存回落');
    expect(root.querySelector('[data-testid="context-current-model"]')).toBeNull();
    expect(root.querySelector('.chapter-model.is-switched')?.textContent?.trim()).toBe(
      'kimi-for-coding',
    );
    expect(root.querySelector('.chapter-cache')).toBeNull();
    expect(root.querySelector('.chapter-cache-dot')).toBeNull();
    expect(root.querySelector('.chapter-share-track')).toBeNull();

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

  it('renders bespoke per-archetype dialog views for system, tools atlas, shell/diff calls, tool outputs, and unwrapped reminders', async () => {
    const fixture = buildFixtureExchanges();
    const longShellCommand =
      'pnpm --filter @moonshot-ai/agent-core-v2 exec vitest run --reporter=agent ' +
      'packages/agent-core-v2/test/agent/loop/loopService.test.ts ' +
      'packages/agent-core-v2/test/agent/loop/requestObservation.test.ts ' +
      'packages/kap-server/test/context.test.ts --bail=1 --passWithNoTests && echo DONE_MARKER_TAIL';
    expect(longShellCommand.length).toBeGreaterThan(270);

    const richDetail: SessionContextExchangeDetail = {
      ...fixture.details['req-2']!,
      items: [
        fixture.details['req-2']!.items[0]!,
        fixture.details['req-2']!.items[1]!,
        {
          id: 'call-shell',
          hash: 'h-cs',
          role: 'assistant',
          segment: 'tool_call',
          name: 'Bash',
          model: 'kimi-k2.5',
          title: 'Bash · pnpm test',
          preview: 'pnpm test',
          tokens: 520,
          has_media: false,
          tool_meta: {
            tool_name: 'Bash',
            command: longShellCommand,
            args: {
              command: longShellCommand,
              description: 'Run loop and context verification suites',
              timeout: 30_000,
            },
          },
          parts: [{ kind: 'function', name: 'Bash', data: { command: longShellCommand } }],
        },
        {
          id: 'call-diff',
          hash: 'h-cd',
          role: 'assistant',
          segment: 'tool_call',
          name: 'StrReplace',
          model: 'kimi-k2.5',
          title: 'StrReplace · src/App.vue',
          preview: 'StrReplace',
          tokens: 610,
          has_media: false,
          tool_meta: {
            tool_name: 'StrReplace',
            file_path: 'apps/desktop/src/renderer/App.vue',
            args: {
              path: 'apps/desktop/src/renderer/App.vue',
              old_string: 'const legacy = true;\nrenderLegacy();',
              new_string: 'const modern = true;\nrenderModern();\nverifyState();',
              replace_all: true,
            },
          },
          parts: [{ kind: 'function', name: 'StrReplace', data: {} }],
        },
        {
          id: 'res-native-lines',
          hash: 'h-rn',
          role: 'tool',
          name: 'Read',
          title: 'Read · src/App.vue',
          preview: '1\timport Vue',
          tokens: 1_400,
          has_media: false,
          line_count: 3,
          tool_meta: {
            tool_name: 'Read',
            file_path: 'apps/desktop/src/renderer/App.vue',
            duration_ms: 18,
            args: { file_path: 'apps/desktop/src/renderer/App.vue' },
          },
          parts: [
            {
              kind: 'text',
              text: '     1\timport { computed } from "vue";\n     2\tconst ready = true;\n     3\texport { ready };',
            },
          ],
        },
        {
          id: 'res-err',
          hash: 'h-re',
          role: 'tool',
          name: 'Bash',
          title: 'Bash · exit 1',
          preview: 'ERR_ASSERTION',
          tokens: 800,
          has_media: false,
          is_error: true,
          line_count: 2,
          tool_meta: {
            tool_name: 'Bash',
            command: 'pnpm test:broken',
            duration_ms: 420,
            args: { command: 'pnpm test:broken' },
          },
          parts: [{ kind: 'text', text: 'AssertionError: expected 1 to be 2\n  at test.ts:14:9' }],
        },
        {
          id: 'rem-1',
          hash: 'h-rem',
          role: 'reminder',
          name: 'plan_mode',
          title: 'Injection · plan_mode',
          preview: '<system-reminder>',
          tokens: 300,
          has_media: false,
          parts: [
            {
              kind: 'text',
              text: '<system-reminder>\nRead-only planning mode is active.\n</system-reminder>',
            },
          ],
        },
      ],
    };

    mocks.getSessionContextExchangeDetail.mockResolvedValue(richDetail);
    const root = await mountPanel(440);
    const seqRows = [...root.querySelectorAll<HTMLButtonElement>('.browser-root .seq-card > .seq-row')];
    expect(seqRows.length).toBe(8);

    seqRows[0]!.click();
    await settle();
    const sysDlg = document.body.querySelector<HTMLElement>('.context-message[data-archetype="system"]')!;
    expect(sysDlg).toBeTruthy();
    expect(sysDlg.querySelector('.dlg-token-capsule')).toBeNull();
    expect(sysDlg.querySelector('.dlg-share-track')).toBeNull();
    expect(sysDlg.querySelector('.dlg-token-val.is-hoverable')?.textContent?.trim()).toBe('6.2k');
    expect(sysDlg.querySelector('.sys-map-card')).toBeNull();
    expect(sysDlg.querySelectorAll('.sys-sec-item').length).toBe(2);
    expect(sysDlg.querySelectorAll('.dlg-mode-switch [role="tab"]').length).toBe(2);
    expect(sysDlg.querySelector('.context-part')).toBeNull();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    await settle();
    const toolsDlg = document.body.querySelector<HTMLElement>('.context-message[data-archetype="tools_catalog"]')!;
    expect(toolsDlg).toBeTruthy();
    expect(toolsDlg.querySelector('.tools-spectrum-bar')).toBeNull();
    expect(toolsDlg.querySelector('.tool-row-meter')).toBeNull();
    expect(toolsDlg.querySelectorAll('.tool-card-box').length).toBe(3);
    expect(toolsDlg.querySelectorAll('.tool-source-pill').length).toBe(1);
    expect(toolsDlg.querySelector('.tool-source-pill')?.textContent?.trim()).toBe('MCP');
    expect(toolsDlg.querySelector('.param-sig-opt')?.textContent).toBe('?');

    const unusedChip = [...toolsDlg.querySelectorAll<HTMLButtonElement>('.quick-chip')].find((b) =>
      b.textContent?.includes('未调用'),
    )!;
    unusedChip.click();
    await settle();
    expect(toolsDlg.querySelectorAll('.tool-card-box').length).toBe(2);
    unusedChip.click();
    await settle();
    expect(toolsDlg.querySelectorAll('.tool-card-box').length).toBe(3);

    toolsDlg.querySelector<HTMLButtonElement>('button[aria-label="下一条"]')!.click();
    await settle();
    const compactDlg = document.body.querySelector<HTMLElement>('.context-message[data-archetype="compaction"]')!;
    expect(compactDlg).toBeTruthy();
    expect(compactDlg.querySelector('.artifact-banner.is-compaction')?.textContent).toContain('1');

    compactDlg.querySelector<HTMLButtonElement>('button[aria-label="下一条"]')!.click();
    await settle();
    const shellCallDlg = document.body.querySelector<HTMLElement>('.context-message[data-archetype="tool_call"]')!;
    expect(shellCallDlg.querySelector('.call-terminal-well')?.textContent).toContain('DONE_MARKER_TAIL');
    expect(shellCallDlg.textContent).toContain('Run loop and context verification suites');
    expect(shellCallDlg.textContent).toContain('30000');

    shellCallDlg.querySelector<HTMLButtonElement>('button[aria-label="下一条"]')!.click();
    await settle();
    const diffCallDlg = document.body.querySelector<HTMLElement>('.context-message[data-archetype="tool_call"]')!;
    expect(diffCallDlg.querySelector('.diff-pane.is-del')?.textContent).toContain('renderLegacy()');
    expect(diffCallDlg.querySelector('.diff-pane.is-add')?.textContent).toContain('verifyState()');
    expect(diffCallDlg.textContent).toContain('全局替换');
    expect(diffCallDlg.textContent).toContain('−2');
    expect(diffCallDlg.textContent).toContain('+3');

    diffCallDlg.querySelector<HTMLButtonElement>('button[aria-label="下一条"]')!.click();
    await settle();
    const readResDlg = document.body.querySelector<HTMLElement>('.context-message[data-archetype="tool_result"]')!;
    expect(readResDlg.querySelector('.code-lines')?.classList.contains('has-gutter')).toBe(false);

    readResDlg.querySelector<HTMLButtonElement>('button[aria-label="下一条"]')!.click();
    await settle();
    const errResDlg = document.body.querySelector<HTMLElement>('.context-message[data-archetype="tool_result"]')!;
    expect(errResDlg.querySelector('.tool-output-card')?.classList.contains('is-error')).toBe(true);
    expect(errResDlg.querySelector('.code-lines')?.classList.contains('has-gutter')).toBe(true);

    errResDlg.querySelector<HTMLButtonElement>('button[aria-label="下一条"]')!.click();
    await settle();
    const remDlg = document.body.querySelector<HTMLElement>('.context-message[data-archetype="reminder"]')!;
    expect(remDlg.querySelector('.artifact-banner')).toBeNull();
    expect(remDlg.querySelector('.message-title')?.textContent?.trim()).toBe('plan_mode');
    expect(remDlg.querySelector('.editorial-doc')?.textContent).toContain('Read-only planning mode is active.');
    expect(remDlg.querySelector('.editorial-doc')?.textContent).not.toContain('</system-reminder>');

    clickSegment(remDlg, '原文');
    await settle();
    expect(remDlg.querySelector('.raw-wire-pre')?.textContent).toContain('</system-reminder>');
  });

  it('orchestrates expanded dual-column workbench with request stepper, streamlined raw wire pane, per-turn cache rings, and mid-session model switch telemetry without cache-break text banners', async () => {
    const fixture = buildFixtureExchanges();
    const turn2Ex: SessionContextExchangeSummary = {
      ...fixture.list.exchanges[1]!,
      epoch: 1,
      kind: 'turn',
      turn_id: 1,
      step: 1,
      model: 'kimi-for-coding',
      tokens: {
        input: 41_300,
        output: 600,
        cache_read: 4_000,
        measured: true,
        max: 250_000,
        delta_input: 1_200,
      },
      cache_break: {
        reason: 'model_changed',
        prev_cache_read: 70_000,
        curr_cache_read: 4_000,
      },
    };
    const multiTurnDetail: SessionContextExchangeDetail = {
      ...fixture.details['req-2']!,
      exchange: turn2Ex,
      items: [
        ...fixture.details['req-1']!.items,
        {
          id: 'item-u-t2-switch',
          hash: 'h-u-t2-switch',
          role: 'user',
          title: 'User Prompt',
          preview: '切到 coding 模型继续分析',
          tokens: 180,
          has_media: false,
          entered_seq: 2,
          entered_exchange_id: 'req-2',
          origin_exchange_id: 'req-2',
          parts: [{ kind: 'text', text: '切到 coding 模型继续分析' }],
        },
        {
          id: 'item-a-t2-switch',
          hash: 'h-a-t2-switch',
          role: 'assistant',
          segment: 'reply',
          model: 'kimi-for-coding',
          title: 'Reply',
          preview: '已切换模型继续处理。',
          tokens: 240,
          has_media: false,
          entered_seq: 2,
          entered_exchange_id: 'req-2',
          origin_exchange_id: 'req-2',
          parts: [{ kind: 'text', text: '已切换模型继续处理。' }],
        },
      ],
    };

    mocks.getSessionContextExchanges.mockResolvedValue({
      ...fixture.list,
      events: [],
      exchanges: [fixture.list.exchanges[0]!, turn2Ex, { ...fixture.list.exchanges[2]!, epoch: 1 }],
    });
    mocks.getSessionContextExchangeDetail.mockImplementation(async (_sid: string, exchangeId: string) =>
      exchangeId === 'req-2' ? multiTurnDetail : fixture.details[exchangeId] ?? multiTurnDetail,
    );

    const root = await mountPanel(1280);
    expect(root.querySelector('.dual-workbench')).toBeTruthy();
    expect(root.querySelector('.dual-left [data-testid="toc-popover-trigger"]')).toBeTruthy();

    expect(root.textContent).not.toContain('缓存回落');
    expect(root.querySelector('.anomaly-bar')).toBeNull();

    const turn2Section = root.querySelector<HTMLElement>('.chapter-section[data-chapter-id="turn-2"]')!;
    expect(turn2Section).toBeTruthy();
    expect(turn2Section.querySelector('.chapter-model.is-switched')?.textContent?.trim()).toBe(
      'kimi-for-coding',
    );
    expect(turn2Section.querySelector('.chapter-cache')).toBeNull();
    expect(turn2Section.querySelector('.chapter-share-track')).toBeNull();

    const turn2Meta = turn2Section.querySelector<HTMLElement>('.chapter-meta')!;
    turn2Meta.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    await settle();
    const chapterTipText = document.body.querySelector('.chapter-hover-card')?.textContent ?? '';
    expect(chapterTipText).toContain('Turn 2');
    expect(chapterTipText).toContain('kimi-for-coding');
    expect(chapterTipText).toContain('窗口占比');
    expect(chapterTipText).toContain('缓存命中');
    expect(chapterTipText).toContain('10%');
    expect(chapterTipText).toContain('首字耗时');
    expect(chapterTipText).toContain('tok/s');
    expect(chapterTipText).toContain('缓存回落 · 模型切换');
    turn2Meta.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
    await settle();
    expect(document.body.querySelector('.chapter-hover-card')).toBeNull();

    const popCard = await openTocPopover(root);
    const req2Chip = popCard.querySelector<HTMLButtonElement>('.toc-req-chip[data-exchange-id="req-2"]')!;
    req2Chip.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    await settle();
    const hoverCardText = document.body.querySelector('.bar-hover-card')?.textContent ?? '';
    expect(hoverCardText).toContain('kimi-for-coding');
    expect(hoverCardText).toContain('缓存 10%');
    expect(hoverCardText).toContain('模型切换');
    expect(hoverCardText).not.toContain('缓存回落');
    req2Chip.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settle();

    expect(root.querySelector('.dual-right .wire-bar .wire-meta-seq')?.textContent?.trim()).toBe('#2');
    expect(root.querySelector('.dual-right .wire-steps-panel')).toBeNull();

    const prevStepBtn = root.querySelector<HTMLButtonElement>('.workbench-req-capsule button[aria-label="上一次请求"]')!;
    prevStepBtn.click();
    await settle();
    expect(root.querySelector('.req-active-label')?.textContent).toContain('请求 #1');
    expect(root.querySelector('[data-testid="context-current-model"]')).toBeNull();
    const resetLiveBtn = root.querySelector<HTMLButtonElement>('.workbench-reset-live')!;
    expect(resetLiveBtn).toBeTruthy();
    resetLiveBtn.click();
    await settle();
    expect(root.querySelector('.workbench-reset-live')).toBeNull();
  });

  it('drives finalized inline TOC popover (Scheme E) with chapter jumps, multi-step request chips, collapsible chapters, and outside/Escape dismissal', async () => {
    const step2: SessionContextExchangeSummary = {
      id: 'req-3',
      seq: 3,
      epoch: 2,
      kind: 'turn',
      status: 'completed',
      attempt: 1,
      started_at: 1_700_000_020_000,
      timing: { ttft_ms: 210, duration_ms: 820 },
      model: 'kimi-k2.5',
      turn_id: 1,
      step: 2,
      tokens: {
        input: 56_900,
        output: 410,
        cache_read: 40_000,
        measured: true,
      },
      groups: [
        { role: 'system', count: 1, tokens: 4_100 },
        { role: 'definition', count: 3, tokens: 12_000 },
        { role: 'user', count: 2, tokens: 2_000 },
        { role: 'assistant', count: 2, tokens: 1_200 },
        { role: 'tool', count: 3, tokens: 37_600 },
      ],
      brief: {
        prompt: '排查 config.toml 加载耗时',
        entered: 'Read · ~/.kimi-code/config.toml',
        reply: '定位完成',
      },
    };

    const baseFx = buildFixtureExchanges();
    const multiStepDetail: SessionContextExchangeDetail = {
      ...baseFx.details['req-2']!,
      exchange: step2,
      items: [
        ...baseFx.details['req-2']!.items,
        {
          id: 'item-u-t2',
          hash: 'h-u-t2',
          role: 'user',
          title: 'User Prompt',
          preview: '排查 config.toml 加载耗时',
          tokens: 120,
          has_media: false,
          entered_seq: 2,
          entered_exchange_id: 'req-2',
          origin_exchange_id: 'req-2',
          parts: [{ kind: 'text', text: '排查 config.toml 加载耗时' }],
        },
        {
          id: 'item-tool-t2-s2',
          hash: 'h-tool-t2-s2',
          role: 'tool',
          title: 'Read · config.toml',
          preview: '[providers]',
          tokens: 14_600,
          has_media: false,
          entered_seq: 3,
          entered_exchange_id: 'req-3',
          origin_exchange_id: 'req-2',
          parts: [{ kind: 'text', text: '[providers]' }],
        },
      ],
    };

    mocks.getSessionContextExchanges.mockResolvedValue({
      ...baseFx.list,
      exchanges: [baseFx.list.exchanges[0]!, baseFx.list.exchanges[1]!, step2],
    });
    mocks.getSessionContextExchangeDetail.mockImplementation(async (_sid: string, exId: string) => {
      if (exId === 'req-3') return multiStepDetail;
      return baseFx.details[exId] ?? multiStepDetail;
    });

    const root = await mountPanel(420);
    expect(root.querySelector('[data-testid="scheme-lab-bar"]')).toBeNull();
    expect(root.querySelector('.timeline-card')).toBeNull();

    const popTrigger = root.querySelector<HTMLButtonElement>('[data-testid="toc-popover-trigger"]')!;
    expect(popTrigger).toBeTruthy();
    expect(popTrigger.querySelector('.toc-trigger-label')?.textContent).toBe('目录');
    expect(popTrigger.querySelector('.toc-trigger-val')?.textContent).toBe('T2');
    expect(popTrigger.textContent).not.toContain('(#');

    const prefixHead = root.querySelector<HTMLButtonElement>('.chapter-section[data-chapter-id="prefix"] > .chapter-head')!;
    expect(prefixHead.querySelector('.chapter-pct')).toBeNull();
    expect(prefixHead.querySelector('.chapter-cache')).toBeNull();
    expect(prefixHead.querySelector('.chapter-share-track')).toBeNull();
    expect(prefixHead.querySelector('.chapter-meta')?.textContent).not.toContain('%');
    prefixHead.click();
    await settle();
    expect(prefixHead.getAttribute('aria-expanded')).toBe('false');
    prefixHead.click();
    await settle();
    expect(prefixHead.getAttribute('aria-expanded')).toBe('true');

    vi.mocked(Element.prototype.scrollIntoView).mockClear();
    popTrigger.click();
    await settle();
    const popCard = root.querySelector<HTMLElement>('.toc-popover-card')!;
    expect(popCard).toBeTruthy();
    expect(popCard.querySelector('.toc-req-chip[data-exchange-id="req-1"]')).toBeNull();
    expect(root.querySelector('[data-testid="context-page-pill"]')?.textContent?.trim()).toBe('2/2 页');
    expect(popCard.querySelectorAll('.toc-pop-item .toc-pop-steps .toc-req-chip').length).toBe(2);

    const popItems = [...popCard.querySelectorAll<HTMLElement>('.toc-pop-item')];
    expect(popItems[0]?.querySelector('.toc-req-chip')).toBeNull();

    const popRows = [...popCard.querySelectorAll<HTMLButtonElement>('.toc-pop-row')];
    expect(popRows.length).toBeGreaterThanOrEqual(2);
    popRows[0]!.click();
    await settle();
    expect(root.querySelector('.toc-popover-card')).toBeNull();
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
    expect(popTrigger.querySelector('.toc-trigger-val')?.textContent).toBe('固定前缀');

    popTrigger.click();
    await settle();
    expect(root.querySelector('.toc-popover-card')).toBeTruthy();
    window.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    await settle();
    expect(root.querySelector('.toc-popover-card')).toBeNull();

    popTrigger.click();
    await settle();
    expect(root.querySelector('.toc-popover-card')).toBeTruthy();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settle();
    expect(root.querySelector('.toc-popover-card')).toBeNull();
  });

  it('groups closing assistant replies with their originating 0-based turn and strips system-reminder noise', async () => {
    const { buildContextTimelineChapters } = await import(
      '../../src/renderer/inspector/contextProfilerHelpers'
    );
    const chapters = buildContextTimelineChapters({
      systemItems: [
        {
          id: 'sys-1',
          hash: 'hs',
          role: 'system',
          title: 'System',
          preview: 'sys',
          tokens: 10_000,
          has_media: false,
          parts: [],
        },
      ],
      toolsTokens: 20_000,
      toolsCount: 12,
      streamItems: [
        {
          id: 'u0-rem',
          hash: 'h1',
          role: 'user',
          title: 'User',
          preview: '<system-reminder> <tools_added> mcp__foo',
          tokens: 110,
          has_media: false,
          entered_seq: 1,
          entered_exchange_id: 'r1',
          origin_exchange_id: 'r1',
          parts: [],
        },
        {
          id: 'u0-hi',
          hash: 'h2',
          role: 'user',
          title: 'User',
          preview: '你好',
          tokens: 10,
          has_media: false,
          entered_seq: 1,
          entered_exchange_id: 'r1',
          origin_exchange_id: 'r1',
          parts: [],
        },
        {
          id: 'a0-reply',
          hash: 'h3',
          role: 'assistant',
          segment: 'reply',
          title: 'Reply',
          preview: '你好！很高兴为你服务',
          tokens: 90,
          has_media: false,
          entered_seq: 2,
          entered_exchange_id: 'r2',
          origin_exchange_id: 'r1',
          parts: [],
        },
        {
          id: 'u1-next',
          hash: 'h4',
          role: 'user',
          title: 'User',
          preview: '看看 K31 有多快',
          tokens: 25,
          has_media: false,
          entered_seq: 2,
          entered_exchange_id: 'r2',
          origin_exchange_id: 'r2',
          parts: [],
        },
      ],
      exchanges: [
        {
          id: 'r1',
          seq: 1,
          epoch: 1,
          kind: 'turn',
          status: 'completed',
          attempt: 1,
          started_at: 1,
          turn_id: 0,
          tokens: { input: 30_120, output: 90, cache_read: 30_000, measured: true },
          groups: [],
          brief: {},
        },
        {
          id: 'r2',
          seq: 2,
          epoch: 1,
          kind: 'turn',
          status: 'completed',
          attempt: 1,
          started_at: 2,
          turn_id: 1,
          tokens: { input: 30_235, output: 120, cache_read: 0, measured: true },
          cache_break: { reason: 'model_changed', prev_cache_read: 30_000, curr_cache_read: 0 },
          groups: [],
          brief: {},
        },
      ],
      epoch: 1,
      totalInputTokens: 30_235,
      labels: chapterLabels,
    });

    expect(chapters.map((c) => c.shortLabel)).toEqual(['固定前缀', 'T1', 'T2']);
    const t1 = chapters[1]!;
    const t2 = chapters[2]!;
    expect(t1.promptSnippet).toBe('你好');
    expect(t1.itemIds).toEqual(['u0-rem', 'u0-hi', 'a0-reply']);
    expect(t1.seqRangeLabel).toBe('#1');
    expect(t1.hasCacheBreak).toBe(false);
    expect(t2.promptSnippet).toBe('看看 K31 有多快');
    expect(t2.itemIds).toEqual(['u1-next']);
    expect(t2.seqRangeLabel).toBe('#2');
    expect(t2.hasCacheBreak).toBe(true);
  });

  it('pages the composition at compaction: the compaction request closes page 1, carried input stays out of turn chapters, and turn labels match the raw steps', async () => {
    const base = buildFixtureExchanges();
    const exchange = (
      overrides: Partial<SessionContextExchangeSummary> & Pick<SessionContextExchangeSummary, 'id' | 'epoch' | 'kind'>,
    ): SessionContextExchangeSummary => ({
      status: 'completed',
      attempt: 1,
      model: 'kimi-k2.5',
      tokens: { input: 30_000, measured: true, max: 256_000, output: 60, cache_read: 0 },
      timing: { ttft_ms: 300, stream_ms: 600, duration_ms: 900 },
      groups: [{ role: 'system', count: 1, tokens: 6_300 }],
      brief: {},
      ...overrides,
    });
    const r1 = exchange({ id: 'r1', seq: 1, epoch: 1, kind: 'turn', turn_id: 0, step: 1, brief: { prompt: 'hello there' } });
    const r2 = exchange({ id: 'r2', seq: 2, epoch: 1, kind: 'turn', turn_id: 1, step: 1, brief: { prompt: 'benchmark K31' } });
    const r3 = exchange({ id: 'r3', seq: 3, epoch: 1, kind: 'compaction', turn_id: 1, tokens: { input: 30_900, measured: true, output: 600 } });
    const r4 = exchange({
      id: 'r4',
      seq: 4,
      epoch: 2,
      kind: 'turn',
      turn_id: 1,
      step: 2,
      model: 'kimi-for-coding',
      model_alias: 'kimi-code/kimi-for-coding',
      brief: { prompt: 'benchmark K31' },
    });
    const client = mocks.client as { models: { value: Array<Record<string, string>> } };
    client.models.value = [
      ...client.models.value,
      { id: 'kimi-code/kimi-for-coding', model: 'kimi-code/kimi-for-coding', displayName: 'K2.8 Preview', provider: 'managed:kimi-code' },
    ];
    const next = exchange({ id: 'next', epoch: 2, kind: 'next', status: 'preview', tokens: { input: 22_100, measured: false } });

    const row = (
      id: string,
      role: string,
      preview: string,
      stamps: Pick<SessionContextExchangeDetail['items'][number], 'entered_exchange_id' | 'origin_exchange_id' | 'carried'>,
      extra: Partial<SessionContextExchangeDetail['items'][number]> = {},
    ): SessionContextExchangeDetail['items'][number] => ({
      id,
      hash: `h-${id}`,
      role,
      title: preview,
      preview,
      tokens: 100,
      has_media: false,
      parts: [{ kind: 'text', text: preview }],
      ...stamps,
      ...extra,
    });
    const system = base.details['req-2']!.items[0]!;
    const closingItems = [
      system,
      row('u0', 'user', 'hello there', { entered_exchange_id: 'r1', origin_exchange_id: 'r1' }),
      row('a0', 'assistant', 'Hi! How can I help?', { entered_exchange_id: 'r2', origin_exchange_id: 'r1' }, { segment: 'reply' }),
      row('u1', 'user', 'benchmark K31', { entered_exchange_id: 'r2', origin_exchange_id: 'r2' }),
      row('tool', 'tool', 'K31 decodes 83 tok/s', { entered_exchange_id: 'r3', origin_exchange_id: 'r2' }),
      row('instr', 'user', 'Summarize the conversation so far.', { entered_exchange_id: 'r3', origin_exchange_id: 'r3' }),
    ];
    const openingItems = [
      system,
      row('ku0', 'user', 'hello there', { entered_exchange_id: 'r4', carried: true }),
      row('ku1', 'user', 'benchmark K31', { entered_exchange_id: 'r4', carried: true }),
      row('sum', 'compaction', 'Summary: greeted the user and benchmarked K31.', { entered_exchange_id: 'r4', origin_exchange_id: 'r3' }),
      row('cont', 'reminder', 'Context compaction is complete.', { entered_exchange_id: 'r4', origin_exchange_id: 'r3' }, { name: 'compaction_continuation' }),
      row('upd', 'reminder', 'Tool "Read" has an update.', { entered_exchange_id: 'r4', origin_exchange_id: 'r4' }, { name: 'tool_update_pending' }),
    ];
    const details: Record<string, SessionContextExchangeDetail> = {
      r1: { ...base.details['req-1']!, exchange: r1 },
      r2: { ...base.details['req-1']!, exchange: r2 },
      r3: { ...base.details['req-2']!, exchange: r3, items: closingItems, delta: null },
      r4: { ...base.details['req-2']!, exchange: r4, items: openingItems },
      next: { ...base.details['req-2']!, exchange: next, items: openingItems },
    };
    mocks.getSessionContextExchanges.mockResolvedValue({ ...base.list, exchanges: [r1, r2, r3, r4, next], events: [] });
    mocks.getSessionContextExchangeDetail.mockImplementation(async (_sid: string, id: string) => details[id]);

    const root = await mountPanel(420);
    expect(mocks.getSessionContextExchangeDetail).toHaveBeenCalledWith('s1', 'r4', undefined, undefined);
    const pagePill = () => root.querySelector<HTMLElement>('[data-testid="context-page-pill"]');
    const chapterIds = () =>
      [...root.querySelectorAll<HTMLElement>('.browser-root .chapter-section')].map((s) => s.dataset.chapterId);
    const chapterTitles = () =>
      [...root.querySelectorAll('.browser-root .chapter-title')].map((el) => el.textContent?.trim());
    const rowIdsIn = (chapterId: string) =>
      [...root.querySelectorAll<HTMLElement>(`.chapter-section[data-chapter-id="${chapterId}"] .seq-row[data-item-id]`)].map(
        (el) => el.dataset.itemId,
      );

    expect(pagePill()?.textContent?.trim()).toBe('2/2 页');
    expect(pagePill()?.getAttribute('aria-label')).toBe('第 2/2 页 · #4 – 当前');
    expect(root.querySelector('[data-testid="page-continue"]')).toBeNull();
    expect(chapterIds()).toEqual(['prefix', 'handoff', 'turn-2']);
    expect(chapterTitles()).toEqual(['固定前缀', '压缩交接', 'Turn 2（续）']);
    expect(rowIdsIn('handoff')).toEqual(['ku0', 'ku1', 'sum', 'cont']);
    expect(rowIdsIn('turn-2')).toEqual(['upd']);
    expect(root.querySelector('.chapter-section[data-chapter-id="turn-2"] .chapter-model')?.textContent?.trim()).toBe(
      'K2.8 Preview',
    );

    root.querySelector<HTMLElement>('[data-item-id="sum"] .item-right')!.dispatchEvent(
      new MouseEvent('mouseenter', { bubbles: false }),
    );
    await settle();
    expect(document.body.querySelector('.chapter-hover-card')?.textContent).toContain('#3 · 压缩');

    pagePill()!.querySelector<HTMLButtonElement>('button[aria-label="上一页"]')!.click();
    await settle();
    expect(mocks.getSessionContextExchangeDetail).toHaveBeenCalledWith('s1', 'r3', undefined, undefined);
    expect(pagePill()?.textContent?.trim()).toBe('1/2 页');
    expect(pagePill()?.getAttribute('aria-label')).toBe('第 1/2 页 · #1 – #3 · 已压缩');
    expect(root.querySelector('[data-testid="page-continue"]')?.textContent).toContain('已压缩 · 摘要见第 2 页');
    expect(chapterIds()).toEqual(['prefix', 'turn-1', 'turn-2', 'compaction-3']);
    expect(chapterTitles()).toEqual(['固定前缀', 'Turn 1', 'Turn 2', '压缩请求']);
    expect(rowIdsIn('turn-1')).toEqual(['u0', 'a0']);
    expect(rowIdsIn('compaction-3')).toEqual(['instr']);
    const popCard = await openTocPopover(root);
    expect([...popCard.querySelectorAll<HTMLElement>('.toc-req-chip')].map((chip) => chip.dataset.exchangeId)).toEqual([
      'r1',
      'r2',
    ]);
    expect([...popCard.querySelectorAll('.toc-pop-title')].map((el) => el.textContent?.trim())).toEqual([
      '固定前缀',
      'Turn 1',
      'Turn 2',
    ]);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settle();

    clickMainTab(root, '原始报文');
    await settle();
    root.querySelector<HTMLButtonElement>('[data-testid="wire-steps-toggle"]')!.click();
    await settle();
    expect([...root.querySelectorAll('.wire-page-divider')].map((el) => el.textContent?.trim())).toEqual([
      '第 1/2 页',
      '第 2/2 页',
    ]);
    const scopeOf = (id: string) =>
      root.querySelector(`[data-testid="wire-step-row"][data-exchange-id="${id}"] .step-scope`)?.textContent?.trim();
    expect([scopeOf('r1'), scopeOf('r2'), scopeOf('r3'), scopeOf('r4')]).toEqual([
      'Turn 1',
      'Turn 2 · Step 1',
      '压缩',
      'Turn 2 · Step 2',
    ]);
  });

  it('links multi-step chapter pills into DevTools-style Raw Steps & HTTP Headers inspector', async () => {
    const fixture = buildFixtureExchanges();
    const step2a: SessionContextExchangeSummary = {
      ...fixture.list.exchanges[1]!,
      kind: 'turn',
      turn_id: 1,
      step: 1,
    };
    const step2b: SessionContextExchangeSummary = {
      ...step2a,
      id: 'req-3',
      seq: 3,
      turn_id: 1,
      step: 2,
      tokens: {
        input: 44_200,
        measured: true,
        max: 250_000,
        output: 310,
        cache_read: 41_000,
        delta_input: 2_900,
      },
      timing: { ttft_ms: 360, stream_ms: 820, duration_ms: 1_180 },
      brief: { prompt: 'Run tests', reply: 'All tests passed' },
    };

    mocks.getSessionContextExchanges.mockResolvedValue({
      ...fixture.list,
      exchanges: [fixture.list.exchanges[0]!, step2a, step2b, fixture.list.exchanges[2]!],
    });
    mocks.getSessionContextExchangeDetail.mockImplementation(async (_sid: string, exchangeId: string) => {
      const base =
        exchangeId === 'req-1'
          ? fixture.details['req-1']!
          : exchangeId === 'req-3'
            ? { ...fixture.details['req-2']!, exchange: step2b }
            : exchangeId === 'next'
              ? fixture.details['next']!
              : { ...fixture.details['req-2']!, exchange: step2a };
      return {
        ...base,
        http: {
          method: 'POST',
          url: 'https://api.example.test/v1/chat/completions',
          status_code: 200,
          status_text: 'OK',
          headers_captured: true,
          request_headers: {
            'content-type': 'application/json',
            accept: 'text/event-stream',
            authorization: 'Bearer ••••••••',
            'x-msh-platform': 'kimi-desktop',
          },
          response_headers: {
            'content-type': 'text/event-stream; charset=utf-8',
            'x-request-id': `trace-${exchangeId}`,
          },
        },
      };
    });

    const root = await mountPanel(420);

    const stepTrigger = root.querySelector<HTMLElement>('[data-testid="chapter-steps-trigger"]')!;
    expect(stepTrigger).toBeTruthy();
    expect(stepTrigger.textContent?.trim()).toBe('2 steps');

    stepTrigger.click();
    await settle();

    expect(root.querySelector('[data-testid="toc-popover-trigger"]')).toBeNull();
    expect(root.querySelector('.devtools-headers')).toBeTruthy();
    expect(root.querySelector('.step-waterfall')).toBeNull();
    const stepRows = [...root.querySelectorAll<HTMLButtonElement>('[data-testid="wire-step-row"]')];
    expect(stepRows.map((r) => r.getAttribute('data-exchange-id'))).toEqual(['req-2', 'req-3']);
    expect(stepRows[0]?.textContent).toContain('Turn 2 · Step 1');
    expect(stepRows[1]?.textContent).toContain('Turn 2 · Step 2');

    const headersText = root.querySelector('.devtools-headers')?.textContent ?? '';
    expect(headersText).toContain('General');
    expect(headersText).toContain('Response Headers');
    expect(headersText).toContain('Request Headers');
    expect(headersText).toContain('https://api.example.test/v1/chat/completions');
    expect(headersText).toContain('POST');
    expect(headersText).toContain('200 OK');
    expect(headersText).toContain('Bearer ••••••••');
    expect(headersText).toContain('x-msh-platform');
    expect(headersText).toContain('trace-req-3');

    stepRows[0]!.click();
    await settle();
    expect(root.querySelector('.devtools-headers')?.textContent).toContain('trace-req-2');

    const clearTurnChip = root.querySelector<HTMLButtonElement>('[data-testid="wire-clear-turn-filter"]')!;
    clearTurnChip.click();
    await settle();
    expect(root.querySelectorAll('[data-testid="wire-step-row"]').length).toBe(4);

    const stepRightMetrics = root.querySelector<HTMLElement>(
      '[data-testid="wire-step-row"][data-exchange-id="req-3"] .step-right-metrics',
    )!;
    expect(stepRightMetrics).toBeTruthy();
    expect(stepRightMetrics.classList.contains('is-hoverable')).toBe(true);
    const previewRightMetrics = root.querySelector<HTMLElement>(
      '[data-testid="wire-step-row"][data-exchange-id="next"] .step-right-metrics',
    )!;
    expect(previewRightMetrics.classList.contains('is-hoverable')).toBe(false);
    stepRightMetrics.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
    await settle();

    const stepHoverCard = document.body.querySelector<HTMLElement>('.step-hover-card');
    expect(stepHoverCard).toBeTruthy();
    expect(stepHoverCard?.textContent).toContain('#3');
    expect(stepHoverCard?.textContent).toContain('Turn 2 · Step 2');
    expect(stepHoverCard?.textContent).toContain('TTFT');
    expect(stepHoverCard?.textContent).toContain('360ms');
    expect(stepHoverCard?.textContent).toContain('Stream');
    expect(stepHoverCard?.textContent).toContain('820ms');
    expect(stepHoverCard?.textContent).toContain('tok/s');

    stepRightMetrics.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
    await settle();
    expect(document.body.querySelector('.step-hover-card')).toBeNull();
  });

  it('renders structured step hover cards on step-backed stream sub-rows and skips plain user rows', async () => {
    const fixture = buildFixtureExchanges();
    const step2a: SessionContextExchangeSummary = {
      ...fixture.list.exchanges[1]!,
      id: 'req-2',
      seq: 2,
      kind: 'turn',
      status: 'completed',
      turn_id: 1,
      step: 1,
      model: 'kimi-k2-5',
      tokens: {
        input: 41_300,
        measured: true,
        max: 250_000,
        output: 180,
        cache_read: 38_500,
      },
      timing: { ttft_ms: 420, stream_ms: 600, duration_ms: 1_020 },
    };
    const step2b: SessionContextExchangeSummary = {
      ...step2a,
      id: 'req-3',
      seq: 3,
      turn_id: 1,
      step: 2,
      tokens: {
        input: 44_200,
        measured: true,
        max: 250_000,
        output: 310,
        cache_read: 41_000,
      },
      timing: { ttft_ms: 360, stream_ms: 620, duration_ms: 980 },
    };

    const multiStepItems: SessionContextExchangeDetail['items'] = [
      fixture.details['next']!.items[0]!,
      {
        id: 'm2-u',
        hash: 'h-m2-u',
        role: 'user',
        title: 'Inspect and run tests',
        preview: 'Inspect and run tests',
        tokens: 120,
        has_media: false,
        entered_exchange_id: 'req-2',
        entered_seq: 2,
        origin_exchange_id: 'req-2',
        parts: [{ kind: 'text', text: 'Inspect and run tests', tokens: 120 }],
      },
      {
        id: 'm2-call',
        hash: 'h-m2-call',
        role: 'assistant',
        segment: 'tool_call',
        title: 'Shell(pnpm test)',
        preview: 'pnpm test',
        tokens: 180,
        has_media: false,
        entered_exchange_id: 'req-3',
        entered_seq: 3,
        origin_exchange_id: 'req-2',
        parts: [{ kind: 'function', name: 'Shell', text: 'pnpm test', tokens: 180 }],
      },
      {
        id: 'm2-tool',
        hash: 'h-m2-tool',
        role: 'tool',
        title: 'Shell · pnpm test',
        preview: '12 passed',
        tokens: 640,
        has_media: false,
        line_count: 18,
        entered_exchange_id: 'req-3',
        entered_seq: 3,
        origin_exchange_id: 'req-2',
        tool_meta: {
          tool_name: 'Shell',
          duration_ms: 1_450,
        },
        parts: [{ kind: 'text', text: '12 passed', tokens: 640 }],
      },
      {
        id: 'm2-reply',
        hash: 'h-m2-reply',
        role: 'assistant',
        segment: 'reply',
        title: 'Assistant Reply',
        preview: 'All tests passed cleanly.',
        tokens: 310,
        has_media: false,
        entered_exchange_id: 'next',
        origin_exchange_id: 'req-3',
        parts: [{ kind: 'text', text: 'All tests passed cleanly.', tokens: 310 }],
      },
    ];

    mocks.getSessionContextExchanges.mockResolvedValue({
      ...fixture.list,
      exchanges: [fixture.list.exchanges[0]!, step2a, step2b, fixture.list.exchanges[2]!],
    });
    mocks.getSessionContextExchangeDetail.mockImplementation(async (_sid: string, exchangeId: string) => ({
      ...(exchangeId === 'req-1'
        ? fixture.details['req-1']!
        : exchangeId === 'next'
          ? fixture.details['next']!
          : fixture.details['req-2']!),
      items: multiStepItems,
    }));

    const root = await mountPanel(420);

    const userRight = root.querySelector<HTMLElement>('[data-item-id="m2-u"] .item-right')!;
    expect(userRight).toBeTruthy();
    expect(userRight.querySelector('.row-tokens')?.classList.contains('is-hoverable')).toBe(false);
    userRight.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
    await settle();
    expect(document.body.querySelector('.chapter-hover-card')).toBeNull();

    expect(
      root.querySelector('.chapter-section[data-chapter-id="turn-2"] .chapter-tok')?.classList.contains('is-hoverable'),
    ).toBe(true);

    const step1CallRight = root.querySelector<HTMLElement>('[data-item-id="m2-call"] .item-right')!;
    expect(step1CallRight).toBeTruthy();
    expect(step1CallRight.querySelector('.row-tokens')?.classList.contains('is-hoverable')).toBe(true);
    step1CallRight.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
    await settle();

    let hoverCard = document.body.querySelector<HTMLElement>('.chapter-hover-card');
    expect(hoverCard).toBeTruthy();
    expect(hoverCard?.textContent).toContain('#2 · Turn 2 · Step 1');
    expect(hoverCard?.textContent).toContain('420ms');
    expect(hoverCard?.textContent).toContain('600ms');
    expect(hoverCard?.textContent).toContain('300 tok/s');

    step1CallRight.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
    await settle();
    expect(document.body.querySelector('.chapter-hover-card')).toBeNull();

    const step2ReplyRight = root.querySelector<HTMLElement>('[data-item-id="m2-reply"] .item-right')!;
    step2ReplyRight.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
    await settle();

    hoverCard = document.body.querySelector<HTMLElement>('.chapter-hover-card');
    expect(hoverCard).toBeTruthy();
    expect(hoverCard?.textContent).toContain('#3 · Turn 2 · Step 2');
    expect(hoverCard?.textContent).toContain('360ms');
    expect(hoverCard?.textContent).toContain('500 tok/s');

    step2ReplyRight.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
    await settle();

    const toolRight = root.querySelector<HTMLElement>('[data-item-id="m2-tool"] .item-right')!;
    toolRight.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
    await settle();

    hoverCard = document.body.querySelector<HTMLElement>('.chapter-hover-card');
    expect(hoverCard).toBeTruthy();
    expect(hoverCard?.textContent).toContain('1.45s');
    expect(hoverCard?.textContent).toContain('18 行');
    expect(hoverCard?.textContent).toContain('#3 · Turn 2 · Step 2');

    toolRight.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
    await settle();
    expect(document.body.querySelector('.chapter-hover-card')).toBeNull();
  });
});
