// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sessionsStore } from '../../../src/renderer/client/stores';
import { appSession } from '../../../src/renderer/client/testing';
import { setSessionMentions } from '../../../src/renderer/core/composables';
import { serializeAttachment, serializeMention, serializePastedText, serializeQuote } from '../../../src/renderer/editor/model';
import ComposerText from '../../../src/renderer/editor/transcript/ComposerText.vue';
import { closeComposer, dropFiles, eventually, field, installComposerBrowser, openComposer, pressKey, WORKSPACE, type ComposerPageOptions } from './helpers/composerPage';
import { containing, getByText, render, screen, settle, textOf } from './helpers/dom';

beforeEach(() => installComposerBrowser());
afterEach(() => {
  Reflect.deleteProperty(document, 'caretPositionFromPoint');
  window.getSelection()?.removeAllRanges();
  setSessionMentions(false);
  closeComposer();
});

function transfer(initial: Record<string, string> = {}): DataTransfer {
  const data = new Map(Object.entries(initial));
  return {
    getData: (type: string) => data.get(type) ?? '',
    setData: (type: string, value: string) => { data.set(type, value); },
    clearData: () => { data.clear(); },
    get types() { return [...data.keys()]; },
    items: [],
    files: [],
  } as unknown as DataTransfer;
}

async function clipboard(kind: 'copy' | 'cut' | 'paste', target: EventTarget, data: DataTransfer): Promise<Event> {
  const event = Object.assign(new Event(kind, { bubbles: true, cancelable: true }), { clipboardData: data });
  target.dispatchEvent(event);
  await settle();
  return event;
}

function pointAt(fragment: string, offset: number): void {
  const paragraph = field().querySelector('p')!;
  const node = [...paragraph.childNodes].find((child) => child.textContent!.includes(fragment))!;
  document.elementFromPoint = () => paragraph;
  Object.defineProperty(document, 'caretPositionFromPoint', { configurable: true, value: () => ({ offsetNode: node, offset }) });
}

async function selectText(from: [Node, number], to: [Node, number]): Promise<void> {
  const range = document.createRange();
  range.setStart(...from);
  range.setEnd(...to);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  document.dispatchEvent(new Event('selectionchange'));
  await settle();
}

async function dropText(data: Record<string, string>): Promise<Event> {
  const event = Object.assign(new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }), { dataTransfer: transfer(data) });
  field().dispatchEvent(event);
  await settle();
  return event;
}

const withUploads = (): Pick<ComposerPageOptions, 'api'> => ({
  api: {
    uploadFile: async ({ file, name = '' }) => ({ id: `id-${name}`, name, mediaType: file.type, size: file.size }),
    getFileUrl: (id) => `/files/${id}`,
  },
});

describe('dragging text into the message', () => {
  it('moves words dragged to another place in the message instead of doubling them', async () => {
    const page = await openComposer();
    await page.type('first second');
    const words = field().querySelector('p')!.firstChild!;
    await selectText([words, 0], [words, 'first '.length]);
    pointAt('first second', 2);
    const data = transfer();
    field().dispatchEvent(Object.assign(new MouseEvent('dragstart', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }), { dataTransfer: data }));
    pointAt('first second', 'first second'.length);
    field().dispatchEvent(Object.assign(new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }), { dataTransfer: data }));
    await settle();
    expect(page.text()).toBe('secondfirst ');
  });

  it('puts it where it is dropped and keeps a mentioned file a mention', async () => {
    const page = await openComposer();
    await page.type('explain now');
    pointAt('explain now', 'explain '.length);
    const guide = serializeMention({ kind: 'file', name: 'guide.md', path: 'docs/guide.md' });
    expect((await dropText({ 'text/plain': `${guide} right ` })).defaultPrevented).toBe(true);
    expect(page.text()).toBe(`explain ${guide} right now`);
    expect(textOf(field())).toBe('explain guide.md right now');
  });

  it('turns a dragged link into a link with its title', async () => {
    const page = await openComposer();
    await page.type('read first');
    pointAt('read first', 'read '.length);
    const url = 'https://example.com/docs';
    const event = await dropText({ 'text/plain': url, 'text/uri-list': url, 'text/html': `<a href="${url}">Release notes</a>` });
    expect(event.defaultPrevented).toBe(true);
    expect(page.text()).toMatch(/^read \[Release notes\]\(https:\/\/example\.com\/docs\) ?first$/);
    expect(textOf(field())).toContain('Release notes');
  });

  it('keeps only the name of an attachment that belongs to another message', async () => {
    const page = await openComposer();
    await page.type('see ');
    pointAt('see', 'see '.length);
    await dropText({ 'text/plain': serializeAttachment({ attId: 'other', name: 'secret.pdf', kind: 'file' }) });
    expect(page.text()).toBe('see secret.pdf');
  });

  it('puts a dropped document at the pointer and the next one right behind it', async () => {
    const page = await openComposer(withUploads());
    await page.type('read first');
    pointAt('read first', 'read '.length);
    await dropFiles(['one.txt', 'two.txt'].map((name) => new File([name], name, { type: 'text/plain' })), field(), {
      'text/plain': 'one.txt\ntwo.txt',
    });
    expect(textOf(field())).toBe('read one.txt two.txt first');
  });
});

describe('pasting a link to another session', () => {
  const link = 'kimi-code://sessions/other';

  it.each([
    ['shows the title of the session', true, `[Fix login](${link})`],
    ['keeps the address while session links are off', false, link],
  ])('%s', async (_name, enabled, wire) => {
    setSessionMentions(enabled);
    const page = await openComposer();
    sessionsStore().sessions = [...sessionsStore().sessions, appSession({ id: 'other', workspaceId: WORKSPACE, title: 'Fix login' })];
    await clipboard('paste', field(), transfer({ 'text/plain': link }));
    expect(page.text().trim()).toBe(wire);
  });

  it('looks up the title of a session that is not in the list', async () => {
    setSessionMentions(true);
    const getSession = vi.fn(async (id: string) => appSession({ id, workspaceId: WORKSPACE, title: 'Old work' }));
    const page = await openComposer({ api: { getSession } });
    await clipboard('paste', field(), transfer({ 'text/plain': 'kimi-code://sessions/archived' }));
    await eventually(() => expect(page.text().trim()).toBe('[Old work](kimi-code://sessions/archived)'));
    expect(getSession.mock.calls.map(([id]) => id)).toEqual(['archived']);
  });
});

describe('copying and pasting inside the message', () => {
  it('cuts a passage with a quote and an attachment and pastes it back whole', async () => {
    const page = await openComposer(withUploads());
    page.composer.insertQuote('const a = 1;', 'rename this', 'src/main.ts');
    await settle();
    await dropFiles([new File(['n'], 'notes.txt', { type: 'text/plain' })]);
    await page.type('please');
    const before = page.text();
    const shown = textOf(field());
    expect(before).toContain(serializeQuote({ text: 'const a = 1;', comment: 'rename this', source: 'src/main.ts' }));

    const data = transfer({ 'text/plain': 'older copy' });
    const nothing = await clipboard('copy', field(), data);
    expect(nothing.defaultPrevented).toBe(false);
    expect(data.getData('text/plain')).toBe('older copy');

    const paragraph = field().querySelector('p')!;
    const marked = () => ['[data-quote-text]', '[data-attachment-id]'].map((pill) => field().querySelector(pill)!.classList.contains('pill-in-selection'));
    await selectText([paragraph, 0], [paragraph, paragraph.childNodes.length]);
    expect(marked()).toEqual([true, true]);
    await selectText([paragraph, 0], [field().querySelector('.quote-pill-name')!.firstChild!, 3]);
    expect(marked()).toEqual([true, false]);
    await selectText([paragraph, 0], [paragraph, paragraph.childNodes.length]);
    expect((await clipboard('copy', field(), data)).defaultPrevented).toBe(true);
    expect(page.text()).toBe(before);
    expect(data.getData('text/plain')).toContain('const a = 1;');
    expect(data.getData('text/plain')).toContain('notes.txt');
    expect(data.getData('text/html')).toContain('const a = 1;');
    expect((await clipboard('cut', field(), data)).defaultPrevented).toBe(true);
    expect(page.text()).toBe('');
    await clipboard('paste', field(), data);
    expect(textOf(field())).toBe(shown);

    await pressKey('Enter');
    const [sent] = page.on.submit.mock.lastCall!;
    expect(sent.text).toContain('const a = 1;');
    expect(sent.attachments?.map((attachment) => attachment.fileId)).toEqual(['id-notes.txt']);
  });
});

describe('copying to another session', () => {
  it('takes the document and the quote of a copied passage along', async () => {
    const page = await openComposer(withUploads());
    page.composer.insertQuote('const a = 1;', 'rename this', 'src/main.ts');
    await settle();
    await dropFiles([new File(['n'], 'notes.txt', { type: 'text/plain' })]);
    const shown = textOf(field());
    const paragraph = field().querySelector('p')!;
    await selectText([paragraph, 0], [paragraph, paragraph.childNodes.length]);
    const data = transfer();
    expect((await clipboard('copy', field(), data)).defaultPrevented).toBe(true);
    page.unmount();

    const other = await openComposer(withUploads());
    await clipboard('paste', field(), data);
    expect(textOf(field())).toBe(shown);
    expect(field().querySelectorAll('[data-quote-text]')).toHaveLength(1);
    expect([...field().querySelectorAll<HTMLElement>('[data-attachment-id]')].map((pill) => pill.dataset.attachmentName)).toEqual(['notes.txt']);
    expect(other.sessionId).not.toBe(page.sessionId);
  });
});

describe('copying from a sent message', () => {
  const log = Array.from({ length: 45 }, (_, index) => `line ${index}`).join('\n');
  const snapshot = {
    version: 1,
    doc: { type: 'doc', content: [
      { type: 'paragraph', content: [
        { type: 'text', text: 'Compare ' },
        { type: 'mention', attrs: { kind: 'file', name: 'guide.md', path: 'docs/guide.md' } },
        { type: 'text', text: ' with ' },
        { type: 'link', attrs: { href: 'https://example.com/docs', label: 'Release notes', kind: 'web', customLabel: true } },
        { type: 'text', text: ' and ' },
        { type: 'pasted_text', attrs: { text: log } },
        { type: 'text', text: ' today' },
      ] },
    ] },
    attachments: [],
    attachmentOrder: [],
  };

  const nameNode = (message: HTMLElement, name: string) => getByText(message, name).firstChild!;
  const select = (start: Node, startOffset: number, end: Node, endOffset: number): void => {
    const range = document.createRange();
    range.setStart(start, startOffset);
    range.setEnd(end, endOffset);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
  };

  it('takes a half-selected reference along whole, and it stays a reference in the next message', async () => {
    const page = await openComposer();
    const message = render(ComposerText, { text: '', snapshot }).host;
    const data = transfer();
    select(nameNode(message, 'guide.md'), 3, nameNode(message, 'Release notes'), 4);
    expect((await clipboard('copy', message.firstElementChild!, data)).defaultPrevented).toBe(true);
    await clipboard('paste', field(), data);
    expect(page.text().trimEnd()).toBe('[guide.md](docs/guide.md) with [Release notes](https://example.com/docs)');
    expect(textOf(field())).toContain('guide.md with Release notes (https://example.com/docs)');

    const words = [...message.querySelectorAll('*')].flatMap((node) => [...node.childNodes]).find((node) => node.nodeType === Node.TEXT_NODE && node.textContent === ' with ')!;
    select(nameNode(message, 'guide.md'), 3, words, 5);
    await clipboard('copy', message.firstElementChild!, data);
    expect(data.getData('text/plain')).toBe('[guide.md](docs/guide.md) with');
    select(words, 1, nameNode(message, 'Release notes'), 4);
    await clipboard('copy', message.firstElementChild!, data);
    expect(data.getData('text/plain')).toBe('with [Release notes](https://example.com/docs)');
  });

  it('takes only the words when no reference is selected', async () => {
    const page = await openComposer();
    const message = render(ComposerText, { text: '', snapshot }).host;
    const data = transfer();
    const words = [...message.querySelectorAll('*')].flatMap((node) => [...node.childNodes]).find((node) => node.nodeType === Node.TEXT_NODE && node.textContent === ' with ')!;
    select(words, 1, words, 5);
    await clipboard('copy', message.firstElementChild!, data);
    await clipboard('paste', field(), data);
    expect(page.text()).toBe('with');
  });

  it('copies long pasted text in full', async () => {
    const page = await openComposer();
    const message = render(ComposerText, { text: '', snapshot }).host;
    const data = transfer();
    const label = getByText(message, containing('line 0')).firstChild!;
    select(label, 2, label, 4);
    await clipboard('copy', message.firstElementChild!, data);
    expect(data.getData('text/plain')).toBe(log);
    await clipboard('paste', field(), data);
    expect(page.text().trimEnd()).toBe(serializePastedText({ text: log }));
    expect(textOf(field())).toContain('line 0 · 45 lines');
  });

  it('leaves the clipboard alone when nothing in the message is selected', async () => {
    const message = render(ComposerText, { text: '', snapshot }).host;
    const outside = document.createElement('p');
    outside.textContent = 'elsewhere';
    document.body.append(outside);
    const data = transfer({ 'text/plain': 'older copy' });
    expect((await clipboard('copy', message.firstElementChild!, data)).defaultPrevented).toBe(false);
    select(outside.firstChild!, 0, outside.firstChild!, 3);
    expect((await clipboard('copy', message.firstElementChild!, data)).defaultPrevented).toBe(false);
    expect(data.getData('text/plain')).toBe('older copy');
    outside.remove();
    expect(screen.queryAllByRole('combobox')).toHaveLength(0);
  });
});
