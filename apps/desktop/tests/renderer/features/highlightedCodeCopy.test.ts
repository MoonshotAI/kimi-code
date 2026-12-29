// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import HighlightedCode from '../../../src/renderer/features/HighlightedCode.vue';

vi.mock('../../../src/renderer/core/composables', () => ({
  useIsDark: () => ref(false),
}));

vi.mock('../../../src/renderer/core/lib', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/renderer/core/lib')>()),
  codeLanguageFromPath: () => undefined,
  logWarn: vi.fn(),
}));

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  window.getSelection()?.removeAllRanges();
});

interface ClipboardPayload {
  plain: string | null;
  html: string | null;
  defaultPrevented: boolean;
}

function dispatchCopy(target: Element): ClipboardPayload {
  const data = new Map<string, string>();
  const event = new Event('copy', { bubbles: true, cancelable: true }) as ClipboardEvent;
  Object.defineProperty(event, 'clipboardData', {
    value: {
      setData: (mime: string, value: string) => { data.set(mime, value); },
    },
  });
  target.dispatchEvent(event);
  return {
    plain: data.get('text/plain') ?? null,
    html: data.get('text/html') ?? null,
    defaultPrevented: event.defaultPrevented,
  };
}

function mountCode(code: string | string[], lineNumbers: number[] = [1, 2, 3, 4, 5, 6, 7]): HTMLElement {
  const wrapper = document.createElement('div');
  wrapper.className = 'fp-body';
  host.append(wrapper);
  app = createApp({ render: () => h(HighlightedCode, { code, lineNumbers, framed: false }) });
  app.mount(wrapper);
  return wrapper;
}

function selectAllAndCopy(wrapper: HTMLElement): ClipboardPayload {
  window.getSelection()!.selectAllChildren(wrapper);
  return dispatchCopy(wrapper.querySelector('.hl-text')!);
}

describe('HighlightedCode copy serialization with string code prop', () => {
  it('preserves blank lines, HTML escaping, and the trailing newline for LF input', () => {
    const source = 'if (a < b && c > d) {\n  "x & y"\n}\n\nexport const third = 3;\n';
    const wrapper = mountCode(source);

    const copied = selectAllAndCopy(wrapper);

    expect(copied.defaultPrevented).toBe(true);
    expect(copied.plain).toBe(source);
    expect(copied.html).not.toContain('hl-gutter');
    expect(copied.html).toContain('&lt;');
    expect(copied.html).toContain('&gt;');
    expect(copied.html).toContain('&amp;');
    expect(copied.html).toContain('<br>');
  });

  it('keeps LF input without a trailing newline free of an extra terminator', () => {
    const source = 'alpha\n\nbeta';
    const wrapper = mountCode(source);

    const copied = selectAllAndCopy(wrapper);

    expect(copied.defaultPrevented).toBe(true);
    expect(copied.plain).toBe(source);
  });

  it('preserves CRLF line endings and the trailing CRLF for multi-line input without doubling CR', () => {
    const source = 'export const first = 1;\r\n\r\nexport const second = 2;\r\n';
    const wrapper = mountCode(source);

    const copied = selectAllAndCopy(wrapper);

    expect(copied.defaultPrevented).toBe(true);
    expect(copied.plain).toBe(source);
    expect(copied.plain).not.toContain('\r\r\n');
  });

  it('preserves a single-line CRLF string without leaving a bare carriage return', () => {
    const source = 'echo hello\r\n';
    const wrapper = mountCode(source);

    const copied = selectAllAndCopy(wrapper);

    expect(copied.defaultPrevented).toBe(true);
    expect(copied.plain).toBe(source);
  });

  it('preserves mixed CRLF and LF separators byte-for-byte on select-all', () => {
    for (const source of ['a\r\nb\nc\n', 'a\nb\r\nc', 'a\r\n\nb\nc\r\n']) {
      const wrapper = mountCode(source);
      const copied = selectAllAndCopy(wrapper);
      expect(copied.defaultPrevented).toBe(true);
      expect(copied.plain).toBe(source);
      app!.unmount();
      wrapper.remove();
    }
  });

  it('preserves per-row separators in partial mixed-EOL selections without adding trailing EOL on clamped rows', () => {
    const wrapper = mountCode('aa\r\nbb\ncc\r\ndd\n');
    const texts = [...wrapper.querySelectorAll('.hl-text')];
    const firstText = [...texts[0]!.childNodes].find(n => (n.nodeValue ?? '').length > 0)!;
    const thirdText = [...texts[2]!.childNodes].find(n => (n.nodeValue ?? '').length > 0)!;
    const range = document.createRange();
    range.setStart(firstText, 1);
    range.setEnd(thirdText, 1);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    const copied = dispatchCopy(texts[0]!);

    expect(copied.defaultPrevented).toBe(true);
    expect(copied.plain).toBe('a\r\nbb\nc');
  });

  it('does not append a trailing separator when a mixed-EOL partial selection ends at a middle row end', () => {
    const wrapper = mountCode('aa\r\nbb\ncc\r\n');
    const texts = [...wrapper.querySelectorAll('.hl-text')];
    const firstText = [...texts[0]!.childNodes].find(n => (n.nodeValue ?? '').length > 0)!;
    const secondText = [...texts[1]!.childNodes].find(n => (n.nodeValue ?? '').length > 0)!;
    const range = document.createRange();
    range.setStart(firstText, 1);
    range.setEnd(secondText, secondText.nodeValue!.length);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    const copied = dispatchCopy(texts[0]!);

    expect(copied.defaultPrevented).toBe(true);
    expect(copied.plain).toBe('a\r\nbb');
  });

  it('uses CRLF inside a partial selection across blank rows without appending a trailing CRLF', () => {
    const wrapper = mountCode('alpha\r\n\r\nbeta\r\n');
    const texts = [...wrapper.querySelectorAll('.hl-text')];
    const firstText = [...texts[0]!.childNodes].find(n => (n.nodeValue ?? '').length > 0)!;
    const thirdText = [...texts[2]!.childNodes].find(n => (n.nodeValue ?? '').length > 0)!;
    const range = document.createRange();
    range.setStart(firstText, 2);
    range.setEnd(thirdText, 3);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    const copied = dispatchCopy(texts[0]!);

    expect(copied.defaultPrevented).toBe(true);
    expect(copied.plain).toBe('pha\r\n\r\nbet');
  });
});

describe('HighlightedCode copy serialization with array code and diff props', () => {
  it('keeps array row behavior unchanged for LF and CRLF inputs', () => {
    const lf = 'alpha\n\nbeta\n';
    const wrapper = mountCode(lf.split('\n'));
    expect(selectAllAndCopy(wrapper).plain).toBe(lf);
    app!.unmount();
    wrapper.remove();

    const crlf = 'alpha\r\n\r\nbeta\r\n';
    const crlfWrapper = mountCode(crlf.split('\n'));
    expect(selectAllAndCopy(crlfWrapper).plain).toBe(crlf);
  });

  it('preserves blank lines inside a partial selection across rows', () => {
    const wrapper = mountCode('alpha\n\n\nbeta\ngamma');
    const texts = [...wrapper.querySelectorAll('.hl-text')];
    const firstText = [...texts[0]!.childNodes].find(n => (n.nodeValue ?? '').length > 0)!;
    const fourthText = [...texts[3]!.childNodes].find(n => (n.nodeValue ?? '').length > 0)!;
    const range = document.createRange();
    range.setStart(firstText, 2);
    range.setEnd(fourthText, 3);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    const copied = dispatchCopy(texts[0]!);

    expect(copied.defaultPrevented).toBe(true);
    expect(copied.plain).toBe('pha\n\n\nbet');
  });

  it('does not add a trailing blank row when the selection ends at column zero of the next row', () => {
    const wrapper = mountCode('alpha\nbeta\ngamma');
    const rows = [...wrapper.querySelectorAll('.hl-row')];
    const firstText = [...rows[0]!.querySelector('.hl-text')!.childNodes].find(n => (n.nodeValue ?? '').length > 0)!;
    const range = document.createRange();
    range.setStart(firstText, 0);
    range.setEnd(rows[1]!, 0);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    const copied = dispatchCopy(rows[0]!);

    expect(copied.defaultPrevented).toBe(true);
    expect(copied.plain).toBe('alpha');
  });

  it('leaves cross-block selections to the default copy path', () => {
    const wrapper = mountCode('alpha\n\nbeta');
    const outside = document.createElement('p');
    outside.textContent = 'OUTSIDE_PROSE';
    host.append(outside);
    const firstText = [...wrapper.querySelector('.hl-text')!.childNodes].find(n => (n.nodeValue ?? '').length > 0)!;
    const range = document.createRange();
    range.setStart(firstText, 0);
    range.setEnd(outside.firstChild!, 5);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    const copied = dispatchCopy(wrapper.querySelector('.hl-text')!);

    expect(copied.defaultPrevented).toBe(false);
    expect(copied.plain).toBeNull();
  });

  it('preserves blank diff rows without diff signs or old/new line numbers', () => {
    const wrapper = document.createElement('div');
    host.append(wrapper);
    app = createApp({
      render: () => h(HighlightedCode, {
        lines: [
          { type: 'ctx', text: 'const a = 1;', oldNo: 1, newNo: 1 },
          { type: 'del', text: '', oldNo: 2 },
          { type: 'add', text: '', newNo: 2 },
          { type: 'add', text: 'const b = 2;', newNo: 3 },
        ],
        lineNumbers: true,
        framed: false,
      }),
    });
    app.mount(wrapper);

    const copied = selectAllAndCopy(wrapper);

    expect(copied.defaultPrevented).toBe(true);
    expect(copied.plain).toBe('const a = 1;\n\n\nconst b = 2;');
    expect(copied.html).not.toContain('hl-sign');
    expect(copied.html).not.toContain('hl-gutter');
  });
});

describe('HighlightedCode container-level Cmd/Ctrl+A copy when virtualized', () => {
  it('copies the full source when copy fires on ancestor [data-panel-content] without interfering with sibling elements or double-firing', async () => {
    const lineCount = 400;
    const rawLines = Array.from({ length: lineCount }, (_, i) => `export const row_${i + 1} = ${i + 1};`);
    const source = `${rawLines.join('\n')}\n`;

    const panelContent = document.createElement('div');
    panelContent.className = 'fp-body';
    panelContent.setAttribute('data-panel-content', '');
    panelContent.style.overflowY = 'auto';
    Object.defineProperty(panelContent, 'clientHeight', { configurable: true, value: 400 });
    vi.spyOn(panelContent, 'getBoundingClientRect').mockReturnValue({
      top: 0, bottom: 400, left: 0, right: 800, width: 800, height: 400, x: 0, y: 0, toJSON: () => {},
    });

    const input = document.createElement('input');
    input.value = 'editable text';
    const siblingHeading = document.createElement('p');
    siblingHeading.className = 'non-code-sibling';
    siblingHeading.textContent = 'HEADER_TEXT';
    const codeHost = document.createElement('div');
    codeHost.className = 'fp-code';
    panelContent.append(codeHost);
    host.append(panelContent);

    app = createApp({
      render: () => h(HighlightedCode, {
        code: source,
        lineNumbers: Array.from({ length: lineCount }, (_, i) => i + 1),
        framed: false,
        virtualize: true,
      }),
    });
    app.mount(codeHost);
    await nextTick();
    await nextTick();

    const hlRoot = panelContent.querySelector<HTMLElement>('.hl-code')!;
    vi.spyOn(hlRoot, 'getBoundingClientRect').mockReturnValue({
      top: 0, bottom: lineCount * 20, left: 0, right: 800, width: 800, height: lineCount * 20, x: 0, y: 0, toJSON: () => {},
    });
    panelContent.dispatchEvent(new Event('scroll'));
    await nextTick();

    expect(panelContent.querySelectorAll('.hl-row').length).toBeLessThan(lineCount);

    window.getSelection()!.selectAllChildren(panelContent);
    const writes: string[] = [];
    const containerCopyEvent = new Event('copy', { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(containerCopyEvent, 'clipboardData', {
      value: { setData: (mime: string, value: string) => { if (mime === 'text/plain') writes.push(value); } },
    });
    panelContent.dispatchEvent(containerCopyEvent);
    expect(containerCopyEvent.defaultPrevented).toBe(true);
    expect(writes).toEqual([source]);

    const firstRowText = panelContent.querySelector<HTMLElement>('.hl-row[data-row-index="0"] .hl-text')!;
    const secondRowText = panelContent.querySelector<HTMLElement>('.hl-row[data-row-index="1"] .hl-text')!;
    const innerRange = document.createRange();
    innerRange.setStart(firstRowText, 0);
    innerRange.setEnd(secondRowText, secondRowText.childNodes.length);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(innerRange);
    const innerWrites: string[] = [];
    const innerCopyEvent = new Event('copy', { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(innerCopyEvent, 'clipboardData', {
      value: { setData: (mime: string, value: string) => { if (mime === 'text/plain') innerWrites.push(value); } },
    });
    firstRowText.dispatchEvent(innerCopyEvent);
    expect(innerCopyEvent.defaultPrevented).toBe(true);
    expect(innerWrites).toEqual([`${rawLines[0]!}\n${rawLines[1]!}`]);

    panelContent.prepend(siblingHeading, input);
    const siblingRange = document.createRange();
    siblingRange.selectNodeContents(siblingHeading);
    sel.removeAllRanges();
    sel.addRange(siblingRange);
    const siblingCopy = dispatchCopy(panelContent);
    expect(siblingCopy.defaultPrevented).toBe(false);
    expect(siblingCopy.plain).toBeNull();

    sel.selectAllChildren(panelContent);
    const editableCopy = dispatchCopy(input);
    expect(editableCopy.defaultPrevented).toBe(false);
    expect(editableCopy.plain).toBeNull();

    const mixedCopy = dispatchCopy(panelContent);
    expect(mixedCopy.defaultPrevented).toBe(false);
    expect(mixedCopy.plain).toBeNull();

    siblingHeading.remove();
    input.remove();
    app.unmount();
    app = null;

    sel.selectAllChildren(panelContent);
    const afterUnmountCopy = dispatchCopy(panelContent);
    expect(afterUnmountCopy.defaultPrevented).toBe(false);
    expect(afterUnmountCopy.plain).toBeNull();
  });
});
