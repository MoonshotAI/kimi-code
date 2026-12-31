// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick, ref, type App, type Component } from 'vue';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../i18n';
import { HistoryStateKey } from '../core/contracts';
import { resolveCodeBlockViewport } from './lib/codeScrollbars';
import Markdown from './Markdown.vue';

const renderPropsLog = vi.hoisted(() => [] as Array<{
  content: unknown;
  mode: unknown;
  batchRendering: unknown;
  deferNodesUntilVisible: unknown;
  viewportPriority: unknown;
}>);

vi.mock('markstream-vue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('markstream-vue')>();
  return {
    ...actual,
    enableKatex: () => {},
    enableMermaid: () => {},
    MarkdownRender: defineComponent({
      name: 'TrackedMarkdownRender',
      inheritAttrs: false,
      props: ['content', 'mode', 'batchRendering', 'deferNodesUntilVisible', 'viewportPriority'],
      setup(props, { attrs, slots }) {
        renderPropsLog.push({
          content: props.content,
          mode: props.mode,
          batchRendering: props.batchRendering,
          deferNodesUntilVisible: props.deferNodesUntilVisible,
          viewportPriority: props.viewportPriority,
        });
        return () => {
          const definedProps: Record<string, unknown> = {};
          for (const [key, value] of Object.entries(props)) {
            if (value !== undefined) definedProps[key] = value;
          }
          return h(actual.MarkdownRender as Component, { ...attrs, ...definedProps }, slots);
        };
      },
    }),
  };
});
vi.mock('./lib/markdownWorkers', () => ({ ensureMarkdownWorkers: () => {} }));

beforeAll(() => {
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

let app: App | null = null;
let host: HTMLDivElement;
let resizeCallbacks: ResizeObserverCallback[] = [];

beforeEach(() => {
  renderPropsLog.length = 0;
  resizeCallbacks = [];
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: ResizeObserverCallback) {
      resizeCallbacks.push(cb);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ x: 0, y: 0, top: 0, left: 0, right: 600, bottom: 200, width: 600, height: 200, toJSON() { return this; } }) as DOMRect,
  );
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Markdown interaction regressions', () => {
  it('passes sync chat rendering props to .markdown-code-preview MarkdownRender', async () => {
    const mdText = '```markdown\nPreview **target** line\n```';
    const historyState = new Map<string, unknown>([
      [
        'markdown:body',
        {
          text: mdText,
          code: [],
          tables: [],
          details: [],
          scroll: [],
          wraps: [],
          numbers: [],
          previews: [0],
        },
      ],
    ]);
    app = createApp({ render: () => h(Markdown, { text: mdText }) });
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(HistoryStateKey, historyState);
    app.mount(host);

    await vi.waitFor(
      async () => {
        await nextTick();
        expect(host.querySelector('.markdown-code-preview')).not.toBeNull();
      },
      { timeout: 10_000 },
    );

    const previewCall = renderPropsLog.find(
      (entry) => typeof entry.content === 'string' && entry.content.trim() === 'Preview **target** line',
    );
    expect(previewCall).toEqual({
      content: expect.any(String),
      mode: 'chat',
      batchRendering: false,
      deferNodesUntilVisible: false,
      viewportPriority: false,
    });
  });

  it('re-applies md-punctuation-run when Vue PatchFlags.CLASS strips it without changing text', async () => {
    const streaming = ref(false);
    const mdText = '`alpha`，`beta`。';
    app = createApp({ render: () => h(Markdown, { text: mdText, streaming: streaming.value }) });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);

    let punctuationNode: HTMLElement | undefined;
    await vi.waitFor(async () => {
      await nextTick();
      punctuationNode = Array.from(host.querySelectorAll<HTMLElement>('.text-node')).find(
        (el) => el.textContent === '，',
      );
      expect(punctuationNode?.classList.contains('md-punctuation-run')).toBe(true);
    });

    punctuationNode!.className = 'text-node whitespace-pre-wrap break-words';
    expect(punctuationNode!.classList.contains('md-punctuation-run')).toBe(false);

    const marker = document.createElement('span');
    host.querySelector('.md')!.append(marker);
    await vi.waitFor(async () => {
      await nextTick();
      expect(punctuationNode!.classList.contains('md-punctuation-run')).toBe(true);
    });
  });

  it('does not overwrite search scroll when code block viewport swaps to a new shadow DOM element', async () => {
    const mdText = '```ts\nconst longLine = "searchable_tail_token";\n```';
    const historyState = new Map<string, unknown>([
      [
        'markdown:body',
        {
          text: mdText,
          code: [],
          tables: [],
          details: [],
          scroll: [{ top: 0, left: 180 }],
          wraps: [],
          numbers: [],
        },
      ],
    ]);
    app = createApp({ render: () => h(Markdown, { text: mdText }) });
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(HistoryStateKey, historyState);
    app.mount(host);

    let container: HTMLElement | null = null;
    let initialViewport: HTMLElement | null = null;
    await vi.waitFor(
      async () => {
        await nextTick();
        container = host.querySelector<HTMLElement>('.code-block-container');
        initialViewport = container ? resolveCodeBlockViewport(container) : null;
        expect(initialViewport).not.toBeNull();
        expect(initialViewport!.scrollLeft).toBe(180);
      },
      { timeout: 10_000 },
    );

    initialViewport!.scrollLeft = 520;

    for (const old of container!.querySelectorAll('.code-editor-container')) old.remove();
    const editor = document.createElement('div');
    editor.className = 'code-editor-container';
    const diffs = document.createElement('diffs-container');
    const shadow = diffs.shadowRoot ?? diffs.attachShadow({ mode: 'open' });
    const enhancedCode = document.createElement('code');
    enhancedCode.setAttribute('data-code', '');
    enhancedCode.textContent = 'const longLine = "searchable_tail_token";';
    enhancedCode.scrollLeft = 520;
    shadow.replaceChildren(enhancedCode);
    editor.append(diffs);
    container!.prepend(editor);
    expect(resolveCodeBlockViewport(container!)).toBe(enhancedCode);
    container!.setAttribute('data-markstream-enhancement-state', 'ready');

    for (const cb of resizeCallbacks) cb([], {} as ResizeObserver);
    await nextTick();
    expect(enhancedCode.scrollLeft).toBe(520);

    enhancedCode.scrollLeft = 0;
    for (const cb of resizeCallbacks) cb([], {} as ResizeObserver);
    await nextTick();
    expect(enhancedCode.scrollLeft).toBe(0);
  });

  it('restores saved scroll to fresh enhanced code viewport when handoff completes before first rAF or fallback resets to 0', async () => {
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrameId = 1;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const id = nextFrameId++;
      frames.set(id, cb);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      frames.delete(id);
    });

    const mdText = '```ts\nconst longLine = "restore_target_token";\n```';
    const historyState = new Map<string, unknown>([
      [
        'markdown:body',
        {
          text: mdText,
          code: [],
          tables: [],
          details: [],
          scroll: [{ top: 0, left: 180 }],
          wraps: [],
          numbers: [],
        },
      ],
    ]);
    app = createApp({ render: () => h(Markdown, { text: mdText }) });
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(HistoryStateKey, historyState);
    app.mount(host);

    let container: HTMLElement | null = null;
    let initialViewport: HTMLElement | null = null;
    await vi.waitFor(
      async () => {
        await nextTick();
        container = host.querySelector<HTMLElement>('.code-block-container');
        initialViewport = container ? resolveCodeBlockViewport(container) : null;
        expect(initialViewport).not.toBeNull();
        expect(initialViewport!.scrollLeft).toBe(180);
      },
      { timeout: 10_000 },
    );

    initialViewport!.scrollLeft = 0;
    initialViewport!.remove();

    for (const old of container!.querySelectorAll('.code-editor-container')) old.remove();
    const editor = document.createElement('div');
    editor.className = 'code-editor-container';
    const diffs = document.createElement('diffs-container');
    const shadow = diffs.shadowRoot ?? diffs.attachShadow({ mode: 'open' });
    const enhancedCode = document.createElement('code');
    enhancedCode.setAttribute('data-code', '');
    enhancedCode.textContent = 'const longLine = "restore_target_token";';
    enhancedCode.scrollLeft = 0;
    shadow.replaceChildren(enhancedCode);
    editor.append(diffs);
    container!.prepend(editor);
    expect(resolveCodeBlockViewport(container!)).toBe(enhancedCode);
    container!.setAttribute('data-markstream-enhancement-state', 'ready');

    await vi.waitFor(async () => {
      await nextTick();
      expect(enhancedCode.scrollLeft).toBe(180);
    });
    while (frames.size > 0) {
      const batch = Array.from(frames.values());
      frames.clear();
      for (const cb of batch) cb(0);
    }
    expect(enhancedCode.scrollLeft).toBe(180);
  });
});
