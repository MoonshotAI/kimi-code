// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createComposerEditor } from '../../src/runtime/createEditor';
import { updateComposerLink } from '../../src/runtime/editorRegistry';
import type { ComposerEditorApi, ComposerEditorOptions } from '../../src/runtime/contracts';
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

  it('edits and unlinks branded Kimi links through the tooltip registry path', () => {
    const editor = mountEditor();
    const url = 'https://www.kimi.com/chat/123';
    pasteData(editor, { 'text/plain': url });
    const pill = editor.dom.querySelector<HTMLElement>('.link-pill')!;
    expect(pill.dataset.linkKind).toBe('kimi');
    expect(updateComposerLink(pill, { href: url, label: 'Renamed Kimi chat', kind: 'kimi', customLabel: true })).toBe(true);
    expect(editor.getText()).toBe(`[Renamed Kimi chat](${url}) `);
    expect(updateComposerLink(editor.dom.querySelector<HTMLElement>('.link-pill')!, null)).toBe(true);
    expect(editor.getText().trimEnd()).toBe(url);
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
