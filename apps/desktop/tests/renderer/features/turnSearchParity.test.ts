// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App, type Component, type InjectionKey } from 'vue';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { HistoryStateKey } from '../../../src/renderer/core/contracts';
import { LatestNotifyToolCallIdKey } from '../../../src/renderer/client/contracts';
import { IconResolverKey } from '../../../src/renderer/ui';
import type { ChatTurn, ToolCall } from '../../../src/renderer/core/client/types';
import {
  collectMatchRanges,
  compileSearchQuery,
  compileSearchSegments,
  countCompiledMatches,
} from '../../../src/renderer/core/lib';
import {
  extractTurnSearchSegments,
  type TurnSearchContext,
} from '../../../src/renderer/features/chat/turnSearchText';
import type { AssistantRenderBlock } from '../../../src/renderer/features/chatTurnRendering';
import TurnFold from '../../../src/renderer/features/chat/TurnFold.vue';
import NotifyUserTool from '../../../src/renderer/features/chat/tool-calls/NotifyUserTool.vue';
import CronTool from '../../../src/renderer/features/chat/tool-calls/CronTool.vue';
import WaitForTool from '../../../src/renderer/features/chat/tool-calls/WaitForTool.vue';
import EditTool from '../../../src/renderer/features/chat/tool-calls/EditTool.vue';
import OutputPanel from '../../../src/renderer/features/chat/tool-calls/OutputPanel.vue';
import Markdown from '../../../src/renderer/markdown/Markdown.vue';
import { msg } from './helpers/dom';

vi.mock('markstream-vue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('markstream-vue')>()),
  enableKatex: () => {},
  enableMermaid: () => {},
}));
vi.mock('../../../src/renderer/markdown/lib/markdownWorkers', () => ({ ensureMarkdownWorkers: () => {} }));

beforeAll(() => {
  if (typeof HTMLElement !== 'undefined' && !('inert' in HTMLElement.prototype)) {
    Object.defineProperty(HTMLElement.prototype, 'inert', {
      configurable: true,
      get(this: HTMLElement) {
        return this.hasAttribute('inert');
      },
      set(this: HTMLElement, value: boolean) {
        if (value) this.setAttribute('inert', '');
        else this.removeAttribute('inert');
      },
    });
  }
  if (typeof CSSStyleSheet !== 'undefined' && typeof CSSStyleSheet.prototype.replaceSync !== 'function') {
    CSSStyleSheet.prototype.replaceSync = () => {};
  }
  if (typeof ShadowRoot !== 'undefined' && !('adoptedStyleSheets' in ShadowRoot.prototype)) {
    Object.defineProperty(ShadowRoot.prototype, 'adoptedStyleSheets', {
      get: () => [],
      set: () => {},
      configurable: true,
    });
  }
});

function isHiddenInLayout(node: Node): boolean {
  let el: Element | null = node instanceof Element ? node : node.parentElement;
  while (el !== null) {
    if (el instanceof HTMLElement && el.style.display === 'none') return true;
    const parent = el.parentElement;
    if (parent instanceof HTMLDetailsElement && !parent.open) {
      const firstSummary = Array.from(parent.children).find((child) => child.tagName === 'SUMMARY');
      if (el !== firstSummary) return true;
    }
    if (
      parent?.classList.contains('markdown-preview-active') &&
      !el.classList.contains('code-block-header') &&
      !el.classList.contains('markdown-code-preview')
    ) {
      return true;
    }
    el = parent;
  }
  return false;
}

function makeContext(overrides: Partial<TurnSearchContext> = {}): TurnSearchContext {
  return {
    t: (key, params) => msg(key, params),
    locale: 'en',
    cwd: '/workspace',
    inspector: false,
    turnFolding: false,
    activityRunFolding: false,
    notifyUserEnabled: true,
    showDebugContext: false,
    streamingTurnId: null,
    latestNotifyToolCallId: undefined,
    isMobile: false,
    turnFilesInteractive: true,
    mediaLabels: { image: 'Image', video: 'Video' },
    pastedTextMeta: (n) => `${n} lines`,
    userTextContent: (turn) => turn.text || null,
    turnSnapshot: () => undefined,
    editRefillAttachments: (turn) => turn.attachments ?? [],
    fileAttachments: (turn) => (turn.attachments ?? []).filter((a) => a.kind === 'file'),
    rowState: () => undefined,
    turnFileChanges: () => undefined,
    browserContexts: new Map(),
    assistantRun: () => [],
    isAssistantRunEnd: () => true,
    assistantRunHasOutput: () => true,
    assistantRunFinalText: (index) => String(index),
    forkEntryAvailable: () => false,
    interruptedTurnId: null,
    isNextTurnSteered: () => false,
    steerReceiptText: () => '',
    turnTimeLabel: () => '',
    clampableUserTurns: new Set(),
    expandedUserTurns: new Set(),
    ...overrides,
  };
}

function modelCount(turn: ChatTurn, query: string, overrides: Partial<TurnSearchContext> = {}): number {
  const segments = extractTurnSearchSegments(turn, 0, makeContext(overrides));
  return countCompiledMatches(compileSearchSegments(segments), compileSearchQuery(query)).count;
}

function domCount(root: HTMLElement, query: string): number {
  return collectMatchRanges(root, query).ranges.length;
}

let activeApps: App[] = [];
let host: HTMLDivElement;
let uaStyle: HTMLStyleElement;

function mountComponent(
  component: Component,
  props: Record<string, unknown>,
  provides: Array<[InjectionKey<unknown> | symbol, unknown]> = [],
): App {
  const app = createApp({ render: () => h(component, props) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
  for (const [key, value] of provides) app.provide(key, value);
  app.mount(host);
  activeApps.push(app);
  return app;
}

beforeEach(() => {
  activeApps = [];
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ x: 0, y: 0, top: 0, left: 0, right: 600, bottom: 200, width: 600, height: 200, toJSON() { return this; } }) as DOMRect,
  );
  Object.defineProperty(Range.prototype, 'getClientRects', {
    configurable: true,
    value(this: Range) {
      if (isHiddenInLayout(this.startContainer)) return [];
      return [{ x: 0, y: 0, top: 0, left: 0, width: 100, height: 20, right: 100, bottom: 20, toJSON: () => ({}) }];
    },
  });
  uaStyle = document.createElement('style');
  uaStyle.textContent = [
    'span, a, b, strong, em, i, code, small, mark, sub, sup { display: inline; }',
    'button { display: inline-block; }',
    '.cron-job > span { display: block; }',
  ].join('\n');
  document.head.append(uaStyle);
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  for (const app of activeApps) app.unmount();
  activeApps = [];
  host.remove();
  uaStyle.remove();
  Reflect.deleteProperty(Range.prototype, 'getClientRects');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('mounted component DOM vs offscreen search model parity', () => {
  it('isolates TurnFold markdown stateKey per text block and matches DOM vs model counts', async () => {
    const firstMd = '<details><summary>Alpha summary</summary><p>ALPHA_FOLD_SECRET</p></details>';
    const secondMd = '<details><summary>Beta summary</summary><p>BETA_FOLD_SECRET</p></details>';
    const items: AssistantRenderBlock[] = [
      { kind: 'text', text: firstMd, sourceIndex: 0 },
      { kind: 'text', text: secondMd, sourceIndex: 1 },
    ];
    const rowState = new Map<string, unknown>([['turn-fold', true]]);
    const app = mountComponent(
      TurnFold,
      { items, live: false, durationMs: 2000 },
      [[HistoryStateKey, rowState]],
    );

    let detailsEls: HTMLDetailsElement[] = [];
    await vi.waitFor(async () => {
      await nextTick();
      detailsEls = Array.from(host.querySelectorAll<HTMLDetailsElement>('details'));
      expect(detailsEls).toHaveLength(2);
      expect(host.textContent).toContain('ALPHA_FOLD_SECRET');
      expect(host.textContent).toContain('BETA_FOLD_SECRET');
    });

    detailsEls[1]!.open = true;
    await nextTick();

    const domCounts = {
      alphaSummary: domCount(host, 'Alpha summary'),
      alphaSecret: domCount(host, 'ALPHA_FOLD_SECRET'),
      betaSummary: domCount(host, 'Beta summary'),
      betaSecret: domCount(host, 'BETA_FOLD_SECRET'),
    };
    expect(domCounts).toEqual({
      alphaSummary: 1,
      alphaSecret: 0,
      betaSummary: 1,
      betaSecret: 1,
    });

    app.unmount();
    activeApps = [];

    const foldBlocks = rowState.get('blocks:turn-fold') as Map<string, Map<string, unknown>>;
    expect(foldBlocks.get('text-0')?.has('markdown:text-0')).toBe(true);
    expect(foldBlocks.get('text-1')?.has('markdown:text-1')).toBe(true);
    expect(foldBlocks.get('text-0')?.has('markdown:body')).toBe(false);

    const turn: ChatTurn = {
      id: 'a-fold',
      role: 'assistant',
      no: 1,
      text: 'Final line',
      durationMs: 2000,
      blocks: [
        { kind: 'text', text: firstMd },
        { kind: 'text', text: secondMd },
        { kind: 'text', text: 'Final line', final: true },
      ],
    };
    const ctxOpts: Partial<TurnSearchContext> = { turnFolding: true, rowState: () => rowState };
    expect(modelCount(turn, 'Alpha summary', ctxOpts)).toBe(domCounts.alphaSummary);
    expect(modelCount(turn, 'ALPHA_FOLD_SECRET', ctxOpts)).toBe(domCounts.alphaSecret);
    expect(modelCount(turn, 'Beta summary', ctxOpts)).toBe(domCounts.betaSummary);
    expect(modelCount(turn, 'BETA_FOLD_SECRET', ctxOpts)).toBe(domCounts.betaSecret);
  });

  it('matches mounted NotifyUserTool details state under markdown:notify:${tool.id}', async () => {
    const message = '<details><summary>Progress details</summary><p>NOTIFY_PARITY_SECRET</p></details>';
    const tool: ToolCall = {
      id: 'nu-parity',
      name: 'NotifyUser',
      arg: JSON.stringify({ title: 'Deploy update', message }),
      status: 'ok',
    };
    const blockState = new Map<string, unknown>();
    const visibleBlocks = new Map<string, Map<string, unknown>>([['nu-parity', blockState]]);
    const rowState = new Map<string, unknown>([['blocks:visible-blocks', visibleBlocks]]);

    const app = mountComponent(
      NotifyUserTool,
      { tool },
      [
        [HistoryStateKey, blockState],
        [LatestNotifyToolCallIdKey, ref('nu-parity')],
      ],
    );

    let details: HTMLDetailsElement | null = null;
    await vi.waitFor(async () => {
      await nextTick();
      details = host.querySelector<HTMLDetailsElement>('details');
      expect(details).not.toBeNull();
      expect(host.textContent).toContain('NOTIFY_PARITY_SECRET');
    });

    details!.open = true;
    await nextTick();

    const domTitle = domCount(host, 'Deploy update');
    const domSummary = domCount(host, 'Progress details');
    const domSecret = domCount(host, 'NOTIFY_PARITY_SECRET');
    expect([domTitle, domSummary, domSecret]).toEqual([1, 1, 1]);

    app.unmount();
    activeApps = [];
    expect(blockState.has('markdown:notify:nu-parity')).toBe(true);

    const turn: ChatTurn = {
      id: 'a-notify-parity',
      role: 'assistant',
      no: 1,
      text: '',
      blocks: [{ kind: 'tool', tool }],
    };
    const ctxOpts: Partial<TurnSearchContext> = {
      latestNotifyToolCallId: 'nu-parity',
      rowState: () => rowState,
    };
    expect(modelCount(turn, 'Deploy update', ctxOpts)).toBe(domTitle);
    expect(modelCount(turn, 'Progress details', ctxOpts)).toBe(domSummary);
    expect(modelCount(turn, 'NOTIFY_PARITY_SECRET', ctxOpts)).toBe(domSecret);
  });

  it('matches mounted CronTool CronList jobMeta against offscreen turnSearchText', async () => {
    const tool: ToolCall = {
      id: 'cron-list-1',
      name: 'CronList',
      arg: '{}',
      status: 'ok',
      defaultExpanded: true,
      output: [
        'cron_jobs: 1',
        'id: job_88',
        'cron: 0 9 * * *',
        'prompt: "Check nightly deploy"',
        'recurring: true',
        'nextFireAt: null',
        'stale: true',
      ],
    };
    mountComponent(CronTool, { tool });
    await nextTick();

    const turn: ChatTurn = {
      id: 'a-cron-parity',
      role: 'assistant',
      no: 1,
      text: '',
      blocks: [{ kind: 'tool', tool }],
    };
    const queries = [
      'Check nightly deploy',
      'job_88',
      'job_88 ·',
      msg('tools.cron.recurring.yes'),
      msg('conversation.cron.finalDelivery'),
      '—',
    ];
    for (const q of queries) {
      expect(domCount(host, q), q).toBeGreaterThan(0);
      expect(modelCount(turn, q), q).toBe(domCount(host, q));
    }
  });

  it('matches mounted WaitForTool expanded fields against offscreen turnSearchText', async () => {
    const tool: ToolCall = {
      id: 'wf-parity',
      name: 'WaitFor',
      arg: '{}',
      status: 'ok',
      defaultExpanded: true,
      output: [
        'wait_status: timed_out',
        'waited_ms: 45000',
        'timeout_ms: 60000',
        '',
        '[completed_during_wait]',
        'task_id: done_1',
        'Use TaskOutput with one of the task_id values above to read the full output.',
        '',
        '[still_running]',
        'active_background_tasks: 4',
        'task_id: bg_1',
        'description: Frontend bundle build',
        'status: running',
        '---',
        'task_id: bg_2',
        'description: Typecheck workspace',
        'status: running',
        '---',
        'task_id: bg_3',
        'description: CSS token watch',
        'status: running',
        '---',
        'task_id: bg_4',
        'description: Hidden fourth worker',
        'status: running',
      ],
    };
    mountComponent(WaitForTool, { tool });
    await nextTick();

    const turn: ChatTurn = {
      id: 'a-wf-parity',
      role: 'assistant',
      no: 1,
      text: '',
      blocks: [{ kind: 'tool', tool }],
    };
    const queries = [
      msg('tools.waitfor.timedOut'),
      msg('tools.waitfor.field.timeout'),
      '1m',
      '45s',
      msg('tools.waitfor.field.finishedDuringWait'),
      msg('tools.waitfor.field.stillRunning'),
      'Frontend bundle build',
      'CSS token watch',
      msg('tools.waitfor.moreRunning', { count: 1 }),
      'Hidden fourth worker',
    ];
    for (const q of queries) {
      expect(modelCount(turn, q), q).toBe(domCount(host, q));
    }
  });

  it('matches mounted EditTool diff block boundaries and OutputPanel line boundaries', async () => {
    const editTool: ToolCall = {
      id: 'edit-parity',
      name: 'Edit',
      arg: JSON.stringify({
        file_path: 'src/demo.txt',
        old_string: 'const oldItem = 1;',
        new_string: 'const newItem = 2;',
      }),
      status: 'ok',
    };
    const editBlockState = new Map<string, unknown>([['tool:edit-parity:open', true]]);
    const openKey = 'activity:edit-parity';
    const runState = new Map<string, unknown>([
      [openKey, true],
      [`blocks:${openKey}`, new Map([['edit-parity', editBlockState]])],
    ]);
    const editRowState = new Map<string, unknown>([
      ['blocks:visible-blocks', new Map([['activity-run-0', runState]])],
    ]);
    mountComponent(EditTool, { tool: editTool }, [[HistoryStateKey, editBlockState]]);
    await vi.waitFor(async () => {
      await nextTick();
      expect(host.querySelectorAll('.hl-row').length).toBeGreaterThan(0);
    });
    for (const row of host.querySelectorAll<HTMLElement>('.hl-row')) {
      row.style.display = 'flex';
      for (const child of Array.from(row.children)) {
        if (child instanceof HTMLElement) child.style.display = 'block';
      }
    }

    const editTurn: ChatTurn = {
      id: 'a-edit-parity',
      role: 'assistant',
      no: 1,
      text: '',
      blocks: [{ kind: 'tool', tool: editTool }],
    };
    for (const q of ['src/demo.txt', 'const newItem = 2;', '+const newItem', '-const oldItem']) {
      expect(modelCount(editTurn, q, { rowState: () => editRowState }), q).toBe(domCount(host, q));
    }

    for (const app of activeApps) app.unmount();
    activeApps = [];
    host.replaceChildren();

    mountComponent(OutputPanel, { lines: ['firstOutputLine', 'secondOutputLine'] });
    await nextTick();
    const bashTool: ToolCall = {
      id: 'bash-parity',
      name: 'Bash',
      arg: JSON.stringify({ command: 'echo test' }),
      status: 'ok',
      output: ['firstOutputLine', 'secondOutputLine'],
    };
    const bashCard = new Map<string, unknown>([['tool:bash-parity:open', true]]);
    const bashOpenKey = 'activity:bash-parity';
    const bashRunState = new Map<string, unknown>([
      [bashOpenKey, true],
      [`blocks:${bashOpenKey}`, new Map([['bash-parity', bashCard]])],
    ]);
    const bashOpen = new Map<string, unknown>([
      ['blocks:visible-blocks', new Map([['activity-run-0', bashRunState]])],
    ]);
    const bashTurn: ChatTurn = {
      id: 'a-bash-parity',
      role: 'assistant',
      no: 2,
      text: '',
      blocks: [{ kind: 'tool', tool: bashTool }],
    };
    for (const q of ['firstOutputLine', 'secondOutputLine', 'firstOutputLine secondOutputLine']) {
      expect(modelCount(bashTurn, q, { rowState: () => bashOpen }), q).toBe(domCount(host, q));
    }
  });

  it('matches mounted Markdown.vue nested details cursor restoration against turnSearchText', async () => {
    const mdText = [
      '<details>',
      '<summary>Outer closed</summary>',
      '',
      '<details>',
      '<summary>Nested closed</summary>',
      '',
      'NESTED_HIDDEN_BODY',
      '',
      '</details>',
      '',
      '</details>',
      '',
      '<details>',
      '<summary>Following details</summary>',
      '',
      'FOLLOWING_OPEN_BODY',
      '',
      '</details>',
    ].join('\n');
    const blockState = new Map<string, unknown>();
    const rowState = new Map<string, unknown>([
      ['blocks:visible-blocks', new Map([['text-0', blockState]])],
    ]);
    const app = mountComponent(
      Markdown,
      { text: mdText, stateKey: 'text-0' },
      [[HistoryStateKey, blockState]],
    );

    let detailsEls: HTMLDetailsElement[] = [];
    await vi.waitFor(async () => {
      await nextTick();
      detailsEls = Array.from(host.querySelectorAll<HTMLDetailsElement>('details'));
      expect(detailsEls).toHaveLength(3);
      expect(host.textContent).toContain('NESTED_HIDDEN_BODY');
      expect(host.textContent).toContain('FOLLOWING_OPEN_BODY');
    });

    detailsEls[2]!.open = true;
    await nextTick();

    const domResults = {
      outer: domCount(host, 'Outer closed'),
      nestedSummary: domCount(host, 'Nested closed'),
      nestedHidden: domCount(host, 'NESTED_HIDDEN_BODY'),
      following: domCount(host, 'FOLLOWING_OPEN_BODY'),
    };
    expect(domResults).toEqual({ outer: 1, nestedSummary: 0, nestedHidden: 0, following: 1 });

    app.unmount();
    activeApps = [];

    const turn: ChatTurn = { id: 'a-md-details', role: 'assistant', no: 1, text: mdText };
    const ctxOpts: Partial<TurnSearchContext> = { rowState: () => rowState };
    expect(modelCount(turn, '<details>', ctxOpts)).toBe(0);
    expect(modelCount(turn, 'Outer closed', ctxOpts)).toBe(domResults.outer);
    expect(modelCount(turn, 'Nested closed', ctxOpts)).toBe(domResults.nestedSummary);
    expect(modelCount(turn, 'NESTED_HIDDEN_BODY', ctxOpts)).toBe(domResults.nestedHidden);
    expect(modelCount(turn, 'FOLLOWING_OPEN_BODY', ctxOpts)).toBe(domResults.following);
  });
});
