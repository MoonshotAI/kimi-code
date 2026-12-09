// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createComposerEditor } from '../../src/runtime/createEditor';
import { runComposerMenuEdit, updateComposerLink } from '../../src/runtime/editorRegistry';
import type { ComposerEditorApi, ComposerEditorOptions } from '../../src/runtime/contracts';
import { startMentionTooltip } from '../../src/transcript/mentionTooltip';
const editors: ComposerEditorApi[] = [];

function mountEditor(options: Partial<ComposerEditorOptions> = {}): ComposerEditorApi {
  const host = document.createElement('div');
  document.body.append(host);
  const editor = createComposerEditor(host, {
    initialText: '',
    onChange: () => {},
    handleKeyDown: () => false,
    ...options,
  });
  editors.push(editor);
  return editor;
}

function pasteData(editor: ComposerEditorApi, data: Record<string, string>): void {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', {
    value: { getData: (type: string) => data[type] ?? '', types: Object.keys(data), items: [], files: [] },
  });
  editor.dom.dispatchEvent(event);
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
});

describe('pasting links into the composer', () => {
  it('shows the PR number immediately and updates to the resolved title asynchronously', async () => {
    let resolveTitle!: (label: string | null) => void;
    const resolver = vi.fn(() => new Promise<string | null>((resolve) => { resolveTitle = resolve; }));
    const editor = mountEditor({ resolveLinkTitle: resolver });
    const url = 'https://github.com/example-org/example-repo/pull/5501';
    pasteData(editor, { 'text/plain': url });

    const pill = editor.dom.querySelector<HTMLElement>('.link-pill')!;
    expect(pill.dataset.linkLabel).toBe('#5501');
    expect(pill.dataset.linkKind).toBe('github');
    expect(editor.getText()).toBe(`[#5501](${url}) `);

    editor.insertTextAt(editor.getText().length, 'please review');
    resolveTitle('#5501 Support pasted link titles');
    await Promise.resolve();
    await Promise.resolve();

    expect(editor.getText()).toBe(`[#5501 Support pasted link titles](${url}) please review`);
    expect(editor.dom.querySelector<HTMLElement>('.link-pill')?.dataset.linkLabel).toBe('#5501 Support pasted link titles');
  });

  it('renders long titles in full and leaves visual ellipsizing to CSS', async () => {
    const longTitle = '#5387 fix(desktop): bundle Bash parser and tree-sitter into the CLI binary';
    const editor = mountEditor({ resolveLinkTitle: async () => longTitle });
    pasteData(editor, { 'text/plain': 'https://github.com/example-org/example-repo/pull/5387' });
    await Promise.resolve();
    await Promise.resolve();
    expect(editor.dom.querySelector('.link-pill .mention-pill-name')?.textContent).toBe(longTitle);
  });

  it('uses selected text as a custom label and skips title fetching', () => {
    const resolver = vi.fn(async () => '#5501 should not overwrite');
    const editor = mountEditor({ initialText: 'read this section now', resolveLinkTitle: resolver });
    editor.setSelectionRange(5, 18);
    const url = 'https://github.com/example-org/example-repo/pull/5501';
    pasteData(editor, { 'text/plain': url });

    expect(editor.getText()).toBe(`read [this section](${url}) now`);
    expect(editor.dom.querySelector<HTMLElement>('.link-pill')?.dataset.linkCustomLabel).toBe('true');
    expect(resolver).not.toHaveBeenCalled();
  });

  it('adopts a single HTML anchor from rich clipboard content', () => {
    const resolver = vi.fn(async () => null);
    const editor = mountEditor({ resolveLinkTitle: resolver });
    pasteData(editor, {
      'text/plain': 'Release notes',
      'text/html': '<html><body><a href="https://example.com/releases">Release notes</a></body></html>',
    });
    expect(editor.getText()).toBe('[Release notes](https://example.com/releases) ');
    expect(resolver).not.toHaveBeenCalled();
  });

  it('keeps prose containing URLs as plain text', () => {
    const resolver = vi.fn(async () => 'unused');
    const editor = mountEditor({ resolveLinkTitle: resolver });
    const text = 'see https://github.com/example-org/example-repo/pull/5501 and https://example.com for details';
    pasteData(editor, { 'text/plain': text });
    expect(editor.getText()).toBe(text);
    expect(editor.dom.querySelector('.link-pill')).toBeNull();
    expect(resolver).not.toHaveBeenCalled();
  });

  it('keeps the fallback label when title resolution fails or returns null', async () => {
    const editor = mountEditor({ resolveLinkTitle: async () => null });
    pasteData(editor, { 'text/plain': 'https://github.com/example-org/private-repo/pull/9999' });
    await Promise.resolve();
    await Promise.resolve();
    expect(editor.dom.querySelector<HTMLElement>('.link-pill')?.dataset.linkLabel).toBe('#9999');
  });

  it('does not resurrect a deleted pill or overwrite a manually edited label', async () => {
    let resolveTitle!: (label: string | null) => void;
    const editor = mountEditor({
      resolveLinkTitle: () => new Promise<string | null>((resolve) => { resolveTitle = resolve; }),
    });
    const url = 'https://github.com/example-org/example-repo/issues/2333';
    pasteData(editor, { 'text/plain': url });
    const pill = editor.dom.querySelector<HTMLElement>('.link-pill')!;
    updateComposerLink(pill, { href: url, label: 'custom issue label', kind: 'github', customLabel: true });

    resolveTitle('#2333 Fetched title');
    await Promise.resolve();
    await Promise.resolve();
    expect(editor.dom.querySelector<HTMLElement>('.link-pill')?.dataset.linkLabel).toBe('custom issue label');
  });

  it('keeps a pasted web URL as plain text until its title resolves, then converts it in place', async () => {
    let resolveTitle!: (label: string | null) => void;
    const editor = mountEditor({
      initialText: 'see ',
      resolveLinkTitle: () => new Promise<string | null>((resolve) => { resolveTitle = resolve; }),
    });
    editor.setSelectionRange(4, 4);
    const url = 'https://docs.example.com/guide';
    pasteData(editor, { 'text/plain': `${url}\n` });
    expect(editor.getText()).toBe(`see ${url}`);
    expect(editor.dom.querySelector('.link-pill')).toBeNull();

    editor.insertTextAt(editor.getText().length, ' now');
    resolveTitle('Getting started');
    await Promise.resolve();
    await Promise.resolve();

    expect(editor.getText()).toBe(`see [Getting started](${url}) now`);
    expect(editor.dom.querySelector<HTMLElement>('.link-pill')?.dataset.linkKind).toBe('web');
  });

  it('leaves a pasted web URL as plain text when the title cannot be resolved', async () => {
    const failing = mountEditor({ resolveLinkTitle: async () => { throw new Error('offline'); } });
    pasteData(failing, { 'text/plain': 'https://example.feishu.cn/docx/abc' });
    const empty = mountEditor({ resolveLinkTitle: async () => null });
    pasteData(empty, { 'text/plain': 'https://www.kimi.com/chat/123' });
    const unresolved = mountEditor();
    pasteData(unresolved, { 'text/uri-list': 'https://example.com/a' });
    await Promise.resolve();
    await Promise.resolve();

    expect(failing.getText()).toBe('https://example.feishu.cn/docx/abc');
    expect(empty.getText()).toBe('https://www.kimi.com/chat/123');
    expect(unresolved.getText()).toBe('https://example.com/a');
    for (const editor of [failing, empty, unresolved]) expect(editor.dom.querySelector('.link-pill')).toBeNull();
  });

  it('does not convert a pending URL the user edited before its title arrived', async () => {
    let resolveTitle!: (label: string | null) => void;
    const editor = mountEditor({
      resolveLinkTitle: () => new Promise<string | null>((resolve) => { resolveTitle = resolve; }),
    });
    pasteData(editor, { 'text/plain': 'https://example.com/page' });
    editor.replaceTextRange({ start: 20, end: 24 }, 'other');
    resolveTitle('Example page');
    await Promise.resolve();
    await Promise.resolve();

    expect(editor.getText()).toBe('https://example.com/other');
    expect(editor.dom.querySelector('.link-pill')).toBeNull();
  });

  it('undoes an automatic conversion back to the plain URL', async () => {
    const editor = mountEditor({ resolveLinkTitle: async () => 'Example page' });
    const url = 'https://example.com/page';
    pasteData(editor, { 'text/plain': url });
    await Promise.resolve();
    await Promise.resolve();
    expect(editor.getText()).toBe(`[Example page](${url})`);

    runComposerMenuEdit(editor.dom, 'undo');
    expect(editor.getText()).toBe(url);
    runComposerMenuEdit(editor.dom, 'undo');
    expect(editor.getText()).toBe('');
  });

  it('edits and unlinks branded Kimi links through the tooltip registry path', async () => {
    const editor = mountEditor({ resolveLinkTitle: async () => 'Kimi Chat' });
    const url = 'https://www.kimi.com/chat/123';
    pasteData(editor, { 'text/plain': url });
    await Promise.resolve();
    await Promise.resolve();
    const pill = editor.dom.querySelector<HTMLElement>('.link-pill')!;
    expect(pill.dataset.linkKind).toBe('kimi');
    expect(updateComposerLink(pill, { href: url, label: 'Renamed Kimi chat', kind: 'kimi', customLabel: true })).toBe(true);
    expect(editor.getText()).toBe(`[Renamed Kimi chat](${url})`);
    expect(updateComposerLink(editor.dom.querySelector<HTMLElement>('.link-pill')!, null)).toBe(true);
    expect(editor.getText()).toBe(url);
  });

  it('saves edits from the inline hover-card form back into the composer', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
    const stopTooltip = startMentionTooltip({});
    try {
      const editor = mountEditor();
      const url = 'https://github.com/example-org/example-repo/issues/2333';
      pasteData(editor, { 'text/plain': url });
      const pill = editor.dom.querySelector<HTMLElement>('.link-pill')!;
      for (const [target, x] of [[document.body, 1], [document.body, 2], [pill, 10]] as const) {
        target.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: x, clientY: x }));
      }
      await vi.runOnlyPendingTimersAsync();
      document.querySelector<HTMLButtonElement>('.link-card .link-card-edit')!.click();

      const [labelInput] = [...document.querySelectorAll<HTMLInputElement>('.link-edit-input')];
      labelInput!.value = 'Tracking issue';
      labelInput!.dispatchEvent(new Event('input', { bubbles: true }));
      labelInput!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));

      expect(editor.getText()).toBe(`[Tracking issue](${url}) `);
      expect(editor.dom.querySelector<HTMLElement>('.link-pill')?.dataset.linkCustomLabel).toBe('true');
      expect(document.querySelector('.mention-tip.positioned')).toBeNull();
      expect(document.activeElement).toBe(editor.dom);
    } finally {
      stopTooltip();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('unlinks back to a plain URL and re-resolves when the URL is edited without a custom label', async () => {
    const resolver = vi.fn(async (href: string) => href.endsWith('/77') ? '#77 New PR title' : null);
    const editor = mountEditor({ resolveLinkTitle: resolver });
    const firstUrl = 'https://github.com/example-org/example-repo/pull/5501';
    pasteData(editor, { 'text/plain': firstUrl });
    const pill = editor.dom.querySelector<HTMLElement>('.link-pill')!;
    const nextUrl = 'https://github.com/example-org/example-repo/pull/77';
    expect(updateComposerLink(pill, { href: nextUrl, label: '#5501', kind: 'github' })).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(editor.dom.querySelector<HTMLElement>('.link-pill')?.dataset.linkLabel).toBe('#77 New PR title');

    expect(updateComposerLink(editor.dom.querySelector<HTMLElement>('.link-pill')!, null)).toBe(true);
    expect(editor.dom.querySelector('.link-pill')).toBeNull();
    expect(editor.getText().trimEnd()).toBe(nextUrl);
  });
});
