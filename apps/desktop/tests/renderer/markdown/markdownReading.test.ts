// @vitest-environment jsdom
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, reactive, type InjectionKey } from 'vue';
import type { FilePreviewRequest } from '../../../src/renderer/core/client';
import {
  HistoryStateKey,
  OpenPluginLinkKey,
  OpenSidebarBrowserUrlKey,
  type ResolveOpenPluginLink,
} from '../../../src/renderer/core/contracts';
import { createKimiI18n } from '../../../src/renderer/i18n';
import type { FilePathResolution } from '../../../src/renderer/markdown/lib/filePathLinks';
import { cleanup, press, render, screen, settle, textOf } from '../features/helpers/dom';

vi.mock('markstream-vue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('markstream-vue')>();
  const drawing = {
    initialize() {},
    parse: async () => true,
    render: async () => ({ svg: '<svg viewBox="0 0 10 10"><a href="src/node.ts"><text>Node</text></a></svg>' }),
  };
  return { ...actual, enableKatex: () => {}, enableMermaid: () => actual.enableMermaid(() => drawing) };
});
vi.mock('../../../src/renderer/markdown/lib/markdownWorkers', () => ({ ensureMarkdownWorkers: () => {} }));

import Markdown from '../../../src/renderer/markdown/Markdown.vue';

interface Reply {
  text: string;
  shown: boolean;
  streaming: boolean;
  resolveFilePath?: (path: string) => FilePathResolution | null;
  resolveImage?: (src: string) => Promise<string>;
}

let openFile: ReturnType<typeof vi.fn<(target: FilePreviewRequest) => void>>;
let openWindow: ReturnType<typeof vi.fn>;
let copied: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;
let resized: ((entries: ResizeObserverEntry[]) => void)[];

function show(
  text: string,
  options: Partial<Reply> & { filesOpen?: boolean; provide?: [InjectionKey<unknown>, unknown][] } = {},
) {
  const { filesOpen = true, provide = [], ...rest } = options;
  const reply = reactive<Reply>({ text, shown: true, streaming: false, ...rest });
  const i18n = createKimiI18n({ locale: 'en' });
  const message = defineComponent(() => () => h('div', { class: 'a-msg' }, h('div', { class: 'msg' }, reply.shown
    ? [h(Markdown, {
        text: reply.text,
        streaming: reply.streaming,
        openFile: filesOpen ? openFile : undefined,
        resolveFilePath: reply.resolveFilePath,
        resolveImage: reply.resolveImage,
      })]
    : [])));
  render(message, {}, { i18n, provide });
  return { reply, i18n };
}

const labelled = () => [...document.querySelectorAll<HTMLElement>('button[aria-label]')];
const names = (pattern: RegExp) => labelled().map(item => item.getAttribute('aria-label')!).filter(name => pattern.test(name));
const buttons = (name: string) => labelled().filter(item => item.getAttribute('aria-label') === name);
const link = (text: string): HTMLElement => {
  const found = [...document.querySelectorAll<HTMLElement>('.md a')].find(item => textOf(item) === text);
  if (found === undefined) throw new Error(`No link ${text}`);
  return found;
};
const ready = (check: () => void) => vi.waitFor(check, { interval: 5 });
const settled = (text: string) => ready(() => expect(link(text).getAttribute('role')).toBe('button'));
const layoutChanged = () => {
  for (const read of resized) read([]);
};


async function use(target: HTMLElement, name = 'click', init: MouseEventInit = {}): Promise<boolean> {
  const event = new MouseEvent(name, { bubbles: true, cancelable: true, button: 0, ...init });
  let handled: boolean | undefined;
  const outside = (seen: Event) => {
    handled = seen.defaultPrevented;
    seen.preventDefault();
  };
  document.addEventListener(name, outside);
  const untouched = target.dispatchEvent(event);
  document.removeEventListener(name, outside);
  await settle();
  return handled ?? !untouched;
}

beforeAll(() => {
  CSSStyleSheet.prototype.replaceSync ??= () => {};
  const adopted = new WeakMap<ShadowRoot, CSSStyleSheet[]>();
  Object.defineProperty(ShadowRoot.prototype, 'adoptedStyleSheets', {
    configurable: true,
    get(this: ShadowRoot) {
      return adopted.get(this) ?? [];
    },
    set(this: ShadowRoot, sheets: CSSStyleSheet[]) {
      adopted.set(this, sheets);
    },
  });
});

beforeEach(() => {
  resized = [];
  vi.stubGlobal('ResizeObserver', class {
    constructor(read: (entries: ResizeObserverEntry[]) => void) {
      resized.push(read);
    }

    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  openFile = vi.fn();
  openWindow = vi.fn();
  copied = vi.fn(async (_text: string) => {});
  vi.stubGlobal('open', openWindow);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copied } });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function write(text: string, options: Parameters<typeof show>[1] = {}) {
  vi.useFakeTimers();
  const shown = show(text, { streaming: true, ...options });
  await vi.runAllTimersAsync();
  return shown;
}

it('shows a picture written as HTML when its file is read after the text arrived but before the reply ends', async () => {
  const file = deferred<string>();
  const url = 'data:image/png;base64,Zm9v';
  await write('<img src="chart.png" alt="Chart">\n\nMore to come', { resolveImage: () => file.promise });
  expect(document.body.textContent).toContain('More to come');

  file.resolve(url);
  await vi.runAllTimersAsync();

  expect(document.querySelector('img[alt="Chart"]')?.getAttribute('src')).toBe(url);
});

describe('links in a reply that is still being written', () => {
  const inProject = (path: string) => (path === 'src/main.ts' ? { path: '/work/app/src/main.ts', assumed: false } : null);

  it.each<[name: string, href: string, opened: FilePreviewRequest | null, web: string | null]>([
    ['a project file at its line', 'src/main.ts:12', { path: '/work/app/src/main.ts', line: 12 }, null],
    ['a file that is not in the project list', 'docs/notes.md', { path: 'docs/notes.md' }, null],
    ['a page of the project at its section', 'site/index.html?tab=2#intro', { path: 'site/index.html', urlSuffix: '?tab=2#intro' }, null],
    ['a web page in a new window', 'https://docs.example/a?b=1', null, 'https://docs.example/a?b=1'],
    ['nothing for a folder', 'src/components/', null, null],
    ['nothing for a plugin item', 'kimi-code://plugins/acme-board/task-42', null, null],
  ])('open %s', async (_name, href, opened, web) => {
    await write(`See [target](${href}) for more`, { resolveFilePath: inProject });
    expect(await use(link('target'))).toBe(true);
    expect(await use(link('target'), 'auxclick', { button: 1 })).toBe(true);
    expect(openFile.mock.calls).toEqual(opened === null ? [] : [[opened], [opened]]);
    expect(openWindow.mock.calls).toEqual(web === null ? [] : [[web, '_blank', 'noopener'], [web, '_blank', 'noopener']]);
  });

  it('leave the right button to the context menu and a jump inside the reply to the page', async () => {
    await write('See [site](https://docs.example/a) and [below](#setup)');
    expect(await use(link('site'), 'auxclick', { button: 2 })).toBe(false);
    expect(await use(link('below'))).toBe(false);
    expect(await use(document.querySelector<HTMLElement>('.md p')!)).toBe(false);
    expect(openWindow).not.toHaveBeenCalled();
    expect(openFile).not.toHaveBeenCalled();
  });

  it('leave a link inside a diagram to the diagram', async () => {
    await write('```mermaid\ngraph TD\n  A-->B\n```\n\nand on');
    const node = [...document.querySelectorAll<HTMLElement>('.md svg text')].find(item => item.textContent === 'Node')!;
    expect(await use(node)).toBe(false);
    expect(openWindow).not.toHaveBeenCalled();
    expect(openFile).not.toHaveBeenCalled();
  });

  it('do not leave the page for a file where files cannot be opened', async () => {
    await write('See [main](src/main.ts:12)', { filesOpen: false });
    expect(await use(link('main'))).toBe(true);
    expect(openWindow).not.toHaveBeenCalled();
  });
});

describe('links in a finished reply', () => {
  it('open a file with Enter or Space, and with no other key', async () => {
    show('See [main](src/main.ts:12)', { resolveFilePath: path => ({ path: `/work/app/${path}`, assumed: false }) });
    await settled('main');
    press(link('main'), 'a');
    expect(openFile).not.toHaveBeenCalled();
    expect(press(link('main'), 'Enter').defaultPrevented).toBe(true);
    expect(press(link('main'), ' ').defaultPrevented).toBe(true);
    const target = { path: '/work/app/src/main.ts', line: 12 };
    expect(openFile.mock.calls).toEqual([[target], [target]]);
  });

  it('point to the file of the folder the conversation moved to', async () => {
    const { reply } = show('See [main](src/main.ts) and [gone](old.ts)', { resolveFilePath: path => ({ path: `/one/${path}`, assumed: false }) });
    await ready(() => expect(link('gone').dataset.mentionPath).toBe('/one/old.ts'));
    reply.resolveFilePath = path => (path === 'src/main.ts' ? { path: `/two/${path}`, assumed: false } : null);
    await settle();
    expect(link('main').dataset).toMatchObject({ mentionPath: '/two/src/main.ts', mentionActionPath: '/two/src/main.ts' });
    expect(link('gone').dataset).toMatchObject({ mentionPath: '/one/old.ts' });
    await use(link('main'));
    expect(openFile.mock.calls).toEqual([[{ path: '/two/src/main.ts' }]]);
  });

  it('open an item of a plugin by click or keyboard while the plugin is on', async () => {
    const openPlugin = vi.fn();
    const plugin: { open: ReturnType<ResolveOpenPluginLink> } = { open: openPlugin };
    const provide: [InjectionKey<unknown>, unknown][] = [[OpenPluginLinkKey, () => plugin.open]];
    show('Do [Task 42](kimi-code://plugins/acme-board/task-42) then [Task 43](kimi-code://plugins/acme-board/task-43)', { provide });
    await settled('Task 43');
    await use(link('Task 42'));
    press(link('Task 43'), 'Enter');
    press(link('Task 43'), 'x');
    expect(openPlugin.mock.calls).toEqual([['kimi-code://plugins/acme-board/task-42'], ['kimi-code://plugins/acme-board/task-43']]);
    plugin.open = undefined;
    expect(await use(link('Task 42'))).toBe(true);
    expect(openPlugin).toHaveBeenCalledTimes(2);
    expect(openFile).not.toHaveBeenCalled();
  });

  it('offer to open a web page outside or in the side panel', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const openInPanel = vi.fn();
    const { i18n } = show('See [first](https://docs.example/a) and [second](https://docs.example/b)', { provide: [[OpenSidebarBrowserUrlKey, () => openInPanel]] });
    await ready(() => link('second'));
    const hover = async (name: string, x: number) => {
      link(name).dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: x, clientY: 5 }));
      await vi.advanceTimersByTimeAsync(200);
    };
    await hover('first', 1);
    await hover('second', 2);
    const bubble = screen.getByRole('tooltip').parentElement!;
    link('second').getBoundingClientRect = () => ({ top: 100, bottom: 120, left: 200, right: 240, width: 40, height: 20 }) as DOMRect;
    layoutChanged();
    expect(bubble.style).toMatchObject({ top: '94px', left: '220px' });
    await use(screen.getByRole('button', { name: 'Right panel' }));
    expect(openInPanel.mock.calls).toEqual([['https://docs.example/b']]);
    await hover('first', 3);
    await use(screen.getByRole('button', { name: 'External' }));
    expect(openWindow.mock.calls.map(([url]) => url as string)).toEqual(['https://docs.example/a']);
    expect(openInPanel).toHaveBeenCalledTimes(1);

    i18n.global.locale.value = 'zh';
    await hover('second', 4);
    screen.getByRole('button', { name: '外部打开' });
    screen.getByRole('button', { name: '右侧面板打开' });
  });
});

const fence = (language: string, ...lines: string[]) => [`\`\`\`${language}`, ...lines, '```'].join('\n');
const table = (...rows: string[]) => [rows[0], '| --- | --- |', ...rows.slice(1)].join('\n');
const PATCH = ['@@ -1,2 +1,2 @@', '-old', '+new', ' same', '\\ No newline at end of file'];

describe('choices made while reading', () => {
  const FRUIT = table('| Name | Colour |', '| Apple | red |');
  const PLANTS = table('| Plant | Height |', '| Fern | 40 |');
  const details = (title: string) => `<details><summary>${title}</summary>\n\n${title} text\n\n</details>`;
  const WIDE = [fence('ts', 'const first = 1;'), fence('ts', 'const second = 2;'), FRUIT, PLANTS].join('\n\n');
  const LONG = [
    WIDE,
    fence('diff', ...PATCH),
    fence('diff', '-a', '+b'),
    details('One'),
    details('Two'),
  ].join('\n\n');
  const wraps = () => names(/word wrap$/);
  const numbers = () => names(/line numbers$/);
  const widths = () => names(/^(Widen table|Restore default width)$/);
  const opened = () => [...document.querySelectorAll('details')].map(item => item.open);
  const surfaces = () => [
    ...document.querySelectorAll<HTMLElement>('[aria-label="Code block: ts"]'),
    ...[...document.querySelectorAll('table')].map(item => item.parentElement!),
  ];
  const complete = (blocks: number) => ready(() => {
    expect(wraps()).toHaveLength(blocks);
    expect(numbers()).toHaveLength(blocks);
    expect(widths()).toHaveLength(2);
  });

  it('are still there after the reply was scrolled out of view and back', async () => {
    const { reply } = show(LONG, { provide: [[HistoryStateKey, new Map()]] });
    await complete(4);
    await use(buttons('Enable word wrap')[1]!);
    await use(buttons('Enable word wrap')[1]!);
    await use(buttons('Show line numbers')[0]!);
    await use(buttons('Show line numbers')[2]!);
    await use(buttons('Widen table')[1]!);
    document.querySelectorAll('details')[1]!.open = true;
    const chosen = {
      wraps: ['Enable word wrap', 'Disable word wrap', 'Disable word wrap', 'Enable word wrap'],
      numbers: ['Hide line numbers', 'Show line numbers', 'Show line numbers', 'Hide line numbers'],
      widths: ['Widen table', 'Restore default width'],
      opened: [false, true],
    };
    const seen = () => ({ wraps: wraps(), numbers: numbers(), widths: widths(), opened: opened() });
    expect(seen()).toEqual(chosen);

    reply.shown = false;
    await settle();
    expect(wraps()).toEqual([]);
    reply.shown = true;
    await complete(4);
    await ready(() => expect(seen()).toEqual(chosen));

    await use(buttons('Disable word wrap')[0]!);
    await use(buttons('Restore default width')[0]!);
    document.querySelectorAll('details')[1]!.open = false;
    layoutChanged();
    expect(seen()).toEqual({
      ...chosen,
      wraps: ['Enable word wrap', 'Enable word wrap', 'Disable word wrap', 'Enable word wrap'],
      widths: ['Widen table', 'Widen table'],
      opened: [false, false],
    });
  });

  it('return a scrolled code block and table to their place once there is room to scroll', async () => {
    let room = true;
    for (const side of ['scrollLeft', 'scrollTop'] as const) {
      const offsets = new WeakMap<Element, number>();
      vi.spyOn(Element.prototype, side, 'get').mockImplementation(function (this: Element) {
        return offsets.get(this) ?? 0;
      });
      vi.spyOn(Element.prototype, side, 'set').mockImplementation(function (this: Element, value: number) {
        offsets.set(this, room ? value : 0);
      });
    }
    const places = () => surfaces().map(item => [item.scrollLeft, item.scrollTop]);
    const { reply } = show(WIDE, { provide: [[HistoryStateKey, new Map()]] });
    await complete(2);
    Object.assign(surfaces()[1]!, { scrollLeft: 120, scrollTop: 60 });
    surfaces()[3]!.scrollLeft = 35;
    reply.shown = false;
    await settle();
    room = false;
    reply.shown = true;
    await complete(2);
    expect(places()).toEqual([[0, 0], [0, 0], [0, 0], [0, 0]]);
    room = true;
    layoutChanged();
    expect(places()).toEqual([[0, 0], [120, 60], [0, 0], [35, 0]]);
    surfaces()[1]!.scrollTop = 10;
    layoutChanged();
    expect(places()).toEqual([[0, 0], [120, 10], [0, 0], [35, 0]]);
  });

  it('copies the table next to the button, or only the chosen column', async () => {
    show([fence('markdown', table('| Quoted | Table |', '| x | y |')), FRUIT, PLANTS].join('\n\n'));
    await ready(() => expect(buttons('Copy table')).toHaveLength(2));
    await ready(() => screen.getByRole('tab', { name: 'Preview' }));
    await use(screen.getByRole('tab', { name: 'Preview' }));
    await ready(() => expect(document.querySelectorAll('table')).toHaveLength(3));
    await use(buttons('Copy table')[1]!);
    expect(copied.mock.calls).toEqual([[PLANTS]]);

    const header = [...document.querySelectorAll('th')].find(cell => textOf(cell).startsWith('Height'))!;
    await use(header, 'pointerdown');
    await use(header, 'pointerup');
    await use(buttons('Copy table')[1]!);
    await use(buttons('Copy table')[0]!);
    expect(copied.mock.calls.slice(1)).toEqual([['Height\n40'], [FRUIT]]);
  });

  it('shows a patch line by line and marks the patch that was copied for a moment', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    show([fence('diff', '-a', '+b'), fence('diff', ...PATCH)].join('\n\n'));
    await settle();
    const patches = [...document.querySelectorAll('pre')];
    expect([...patches[1]!.querySelector('code')!.children].map(line => line.textContent)).toEqual(['@@ -1,2 +1,2 @@', '-old', '+new', 'same', '\\ No newline at end of file']);
    const marks = () => buttons('Copy code').map(item => item.innerHTML);
    const [idle] = marks();
    copied.mockRejectedValueOnce(new Error('denied'));
    await use(buttons('Copy code')[1]!);
    expect(marks()).toEqual([idle, idle]);
    await use(buttons('Copy code')[1]!);
    expect(copied.mock.calls).toEqual([[PATCH.join('\n')], [PATCH.join('\n')]]);
    expect(marks()[0]).toBe(idle);
    expect(marks()[1]).not.toBe(idle);
    await vi.advanceTimersByTimeAsync(1400);
    expect(marks()).toEqual([idle, idle]);
  });

  it('leaves room for line numbers only next to the patch that shows them', async () => {
    show([fence('diff', '-a', '+b'), fence('diff', ...PATCH)].join('\n\n'));
    await settle();
    const room = () => [...document.querySelectorAll('pre')].map(item => item.style.getPropertyValue('--md-nums-gutter'));
    await use(buttons('Show line numbers')[1]!);
    expect(numbers()).toEqual(['Show line numbers', 'Hide line numbers']);
    expect(room()).toEqual(['', '4ch']);
    await use(buttons('Hide line numbers')[0]!);
    expect(room()).toEqual(['', '']);
  });

  it('puts the buttons of an open reply in the language that was just chosen', async () => {
    const { i18n } = show(`${fence('ts', 'const a = 1;')}\n\n${FRUIT}`);
    await ready(() => expect([...wraps(), ...numbers(), ...widths()]).toEqual(['Enable word wrap', 'Show line numbers', 'Widen table']));
    i18n.global.locale.value = 'zh';
    await settle();
    expect(names(/换行|行号|表格/).toSorted()).toEqual(['加宽表格', '复制表格', '开启自动换行', '显示行号'].toSorted());
    expect([...document.querySelectorAll('th')].map(cell => cell.getAttribute('aria-label'))).toEqual(['Name，选择整列', 'Colour，选择整列']);
    expect([...wraps(), ...numbers(), ...widths()]).toEqual([]);
  });

  it('puts the buttons of a table without any code around it in that language too', async () => {
    const { i18n } = show(FRUIT);
    await ready(() => expect(widths()).toEqual(['Widen table']));
    i18n.global.locale.value = 'zh';
    await settle();
    expect(names(/表格|table/i).toSorted()).toEqual(['加宽表格', '复制表格'].toSorted());
    expect([...document.querySelectorAll('th')].map(cell => cell.getAttribute('aria-label'))).toEqual(['Name，选择整列', 'Colour，选择整列']);
  });
});

it.each([
  ['99. almost\n100. there\n\ntext\n\n1. first\n2. second', ['5ch', '3ch']],
  ['<ol start="1000"><li>late</li></ol>', ['6ch']],
  [`<ol reversed>${'<li>step</li>'.repeat(12)}</ol>`, ['4ch']],
])('makes room for the numbers of a long list', async (text, widths) => {
  show(text);
  const room = () => [...document.querySelectorAll('ol')].map(list => list.style.getPropertyValue('--md-list-marker-width'));
  await ready(() => expect(room()).toEqual(widths));
});

describe('Markdown quoted in a reply', () => {
  const NOTES = [fence('markdown', '# Plan', '- step'), fence('md', '# Notes', '- idea')].join('\n\n');
  const headings = () => screen.queryAllByRole('heading').map(item => textOf(item));
  const tabs = (name: string) => screen.queryAllByRole('tab', { name });
  const sourceHidden = () => [...document.querySelectorAll('.code-block-container')].map(item => item.classList.contains('markdown-preview-active'));
  const chosen = () => screen.queryAllByRole('tab').filter(item => item.getAttribute('aria-selected') === 'true').map(item => textOf(item));

  it('is shown as a page on request, also after the reply was scrolled away and back', async () => {
    const { reply } = show(NOTES, { provide: [[HistoryStateKey, new Map()]] });
    await ready(() => expect(tabs('Preview')).toHaveLength(2));
    expect(headings()).toEqual([]);
    await use(tabs('Preview')[1]!);
    await ready(() => expect(headings()).toEqual(['Notes']));
    expect(chosen()).toEqual(['Code', 'Preview']);
    expect(sourceHidden()).toEqual([false, true]);

    reply.shown = false;
    await settle();
    reply.shown = true;
    await ready(() => expect(headings()).toEqual(['Notes']));
    expect(chosen()).toEqual(['Code', 'Preview']);
    expect(sourceHidden()).toEqual([false, true]);
    await use(tabs('Code')[1]!);
    expect(headings()).toEqual([]);
    expect(sourceHidden()).toEqual([false, false]);
    expect(chosen()).toEqual(['Code', 'Code']);
  });

  it('starts as source again when the reply is written anew', async () => {
    const { reply } = show(NOTES);
    await ready(() => expect(tabs('Preview')).toHaveLength(2));
    await use(tabs('Preview')[0]!);
    await use(tabs('Preview')[1]!);
    await ready(() => expect(headings()).toEqual(['Plan', 'Notes']));
    reply.text = fence('markdown', '# Plan B');
    await ready(() => expect(tabs('Preview')).toHaveLength(1));
    expect(headings()).toEqual([]);
    await use(tabs('Preview')[0]!);
    await ready(() => expect(headings()).toEqual(['Plan B']));

    reply.text = fence('ts', 'const plan = 1;');
    await ready(() => expect(tabs('Preview')).toEqual([]));
    expect(sourceHidden()).toEqual([false]);
  });
});

describe('pictures of a reply', () => {
  const PIXEL = 'data:image/png;base64,AAAA';
  const OTHER = 'data:image/png;base64,BBBB';
  const picture = (alt: string) => document.querySelector(`img[alt="${alt}"]`)?.getAttribute('src');

  it('asks once for a picture that cannot be read while the reply goes on', async () => {
    const resolveImage = vi.fn(async (src: string) => {
      if (src === 'gone.png') throw new Error('not found');
      return PIXEL;
    });
    const { reply } = await write('![Gone](gone.png)', { resolveImage });
    expect(picture('Gone')).toBe('gone.png');
    reply.text += '\n\nand then\n\n![Chart](chart.png)';
    await vi.runAllTimersAsync();
    expect(picture('Chart')).toBe(PIXEL);
    reply.streaming = false;
    await settle();
    expect(picture('Gone')).toBe('gone.png');
    expect(resolveImage.mock.calls).toEqual([['gone.png'], ['chart.png']]);

    const elsewhere = vi.fn(resolveImage.getMockImplementation());
    reply.resolveImage = elsewhere;
    await vi.runAllTimersAsync();
    reply.text += '\n\nand on';
    await vi.runAllTimersAsync();
    expect(elsewhere.mock.calls).toEqual([['gone.png'], ['chart.png']]);
  });

  it('keeps the new picture when the old request fails late', async () => {
    const slow = deferred<string>();
    const { reply } = show('![Chart](chart.png)', { resolveImage: () => slow.promise });
    await settle();
    const moved = vi.fn(async (_src: string) => OTHER);
    reply.resolveImage = moved;
    await ready(() => expect(picture('Chart')).toBe(OTHER));
    slow.reject(new Error('not found'));
    await settle();
    expect(picture('Chart')).toBe(OTHER);
    reply.text += '\n\nand more';
    await settle();
    expect(moved.mock.calls).toEqual([['chart.png']]);
  });

  it('finds a file whose name has a percent sign', async () => {
    const resolveImage = vi.fn(async (_src: string) => PIXEL);
    show('<img src="assets/100%.png" alt="Full">', { resolveImage });
    await ready(() => expect(picture('Full')).toBe(PIXEL));
    expect(resolveImage.mock.calls).toEqual([['assets/100%.png']]);
  });
});
