// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { h, ref } from 'vue';

import { composerSchema, createComposerSnapshot, textToDoc, type ComposerDocumentSnapshot } from '../../../src/renderer/editor/model';
import { createComposerEditor } from '../../../src/renderer/editor/runtime';
import Composer from '../../../src/renderer/features/composer/Composer.vue';
import { settle, useLiveUi } from '../support/liveUi';
import { press } from './helpers/dom';

const LONG_TEXT = '撤回后必须保留的大段输入\n'.repeat(200);
const NEW_CHAT = null;

const ui = useLiveUi({
  locale: 'zh',
  sessions: [{ id: 'created-session' }, { id: 'other-session' }],
});

interface Recall {
  loadForEdit(value: string, snapshot?: ComposerDocumentSnapshot): void;
  clearAfterDispatch(snapshot: ComposerDocumentSnapshot): void;
}

async function open(scope: string | null): Promise<void> {
  if (scope === NEW_CHAT) await ui.openNewChat();
  else await ui.openSession(scope);
}

async function showComposer(props: Record<string, unknown> = {}) {
  const shown: { composer: Recall | null } = { composer: null };
  const { host, screen } = await ui.mount(() => h(Composer, {
    ...props,
    ref: (value: unknown) => { if (value !== null) shown.composer = value as Recall; },
  }));
  const input = (): HTMLElement => screen.getByRole('combobox', { name: '消息输入框' });
  return { host, input, text: () => input().textContent ?? '', composer: () => shown.composer! };
}

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, String(value)); },
    removeItem: (key: string) => { storage.delete(key); },
    clear: () => storage.clear(),
    key: (index: number) => [...storage.keys()][index] ?? null,
    get length() { return storage.size; },
  });
});

describe('a composer that waits for the dispatch before it clears', () => {
  it('keeps the text after Enter and clears it only when the dispatch is confirmed', async () => {
    await open(NEW_CHAT);
    const shown = await showComposer({ deferSubmitReset: true });
    const submitted = createComposerSnapshot(textToDoc('保留到真正发送'), [], []);
    shown.composer().loadForEdit('保留到真正发送', submitted);
    await settle();

    press(shown.input(), 'Enter');
    await settle();
    expect(shown.text()).toBe('保留到真正发送');

    shown.composer().clearAfterDispatch(submitted);
    await settle();
    expect(shown.text()).toBe('');
  });

  it('keeps newer input when the dispatch of an older message finishes', async () => {
    await open(NEW_CHAT);
    const shown = await showComposer({ deferSubmitReset: true });
    const submitted = createComposerSnapshot(textToDoc('第一条'), [], []);
    shown.composer().loadForEdit('第一条', submitted);
    await settle();
    press(shown.input(), 'Enter');
    await settle();

    shown.composer().loadForEdit('下一条', createComposerSnapshot(textToDoc('下一条'), [], []));
    await settle();
    shown.composer().clearAfterDispatch(submitted);
    await settle();

    expect(shown.text()).toBe('下一条');
  });

  it('keeps browser reference edits made while the dispatch finishes', async () => {
    await open(NEW_CHAT);
    const shown = await showComposer({ deferSubmitReset: true });
    const doc = composerSchema.nodes.doc.create(null, composerSchema.nodes.paragraph.create(null, composerSchema.nodes.browser_reference.create({ refId: 'ref-1', label: 'Page' })));
    const current = createComposerSnapshot(doc, [], [], { references: [{ id: 'ref-1', captureId: 'cap-1', comment: 'new comment', includeScreenshot: false }], captures: [] });
    const submitted = { ...current, browserReferences: [{ id: 'ref-1', captureId: 'cap-1', comment: 'old comment', includeScreenshot: true }] };
    shown.composer().loadForEdit('', current);
    await settle();

    shown.composer().clearAfterDispatch(submitted);
    await settle();

    expect(shown.text()).toContain('Page');
  });
});

describe('a recalled message across session switches', () => {
  it.each([NEW_CHAT, 'created-session'])('comes back when the user returns to where it was recalled (%s)', async (firstScope) => {
    await open(NEW_CHAT);
    const shown = await showComposer();
    await open(firstScope);
    shown.composer().loadForEdit(LONG_TEXT, createComposerSnapshot(textToDoc(LONG_TEXT), [], []));
    await settle();
    expect(shown.text()).toContain('撤回后必须保留的大段输入');

    await open('other-session');
    await vi.waitFor(() => expect(shown.text()).not.toContain('撤回后必须保留的大段输入'));

    await open(firstScope);
    await vi.waitFor(() => expect(shown.text()).toContain('撤回后必须保留的大段输入'));
  });

  it('survives undo swapping the docked composer for the one on the empty session page', async () => {
    const hasTurns = ref(true);
    await open('created-session');
    const shown = await showComposer({ get key() { return hasTurns.value ? 'docked' : 'empty'; } });

    hasTurns.value = false;
    await settle();
    shown.composer().loadForEdit(LONG_TEXT, createComposerSnapshot(textToDoc(LONG_TEXT), [], []));
    await settle();
    expect(shown.text()).toContain('撤回后必须保留的大段输入');

    hasTurns.value = true;
    await open('other-session');
    expect(shown.text()).not.toContain('撤回后必须保留的大段输入');

    hasTurns.value = false;
    await open('created-session');
    expect(shown.text()).toContain('撤回后必须保留的大段输入');
  });

  it.each([NEW_CHAT, 'created-session'])('is not replaced by an older empty draft kept for the same place (%s)', async (firstScope) => {
    const scope = firstScope ?? '__new__';
    await open(NEW_CHAT);
    const shown = await showComposer();
    await open(firstScope);
    const staleHost = document.createElement('div');
    shown.host.append(staleHost);
    const stale = createComposerEditor(staleHost, { initialText: '', onChange: () => {}, handleKeyDown: () => false });
    stale.stashState(scope);
    stale.destroy();
    staleHost.remove();

    shown.composer().loadForEdit(LONG_TEXT, createComposerSnapshot(textToDoc(LONG_TEXT), [], []));
    await settle();

    const probeHost = document.createElement('div');
    shown.host.append(probeHost);
    const probe = createComposerEditor(probeHost, { initialText: '', onChange: () => {}, handleKeyDown: () => false });
    expect(probe.restoreState(scope)).toBe(false);
    expect(probe.getText()).toBe('');
    expect(localStorage.getItem(`kimi-web.draft-snapshot.${scope}`)).toContain('撤回后必须保留的大段输入');
    probe.destroy();
    probeHost.remove();
  });
});
