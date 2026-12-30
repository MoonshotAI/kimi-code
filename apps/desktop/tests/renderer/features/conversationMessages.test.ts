// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

const preview = vi.hoisted(() => ({
  shown: [] as Array<{ images: Array<{ url: string }>; index: number; onClose: () => void }>,
}));

vi.mock('../../../src/renderer/markdown', () => import('./helpers/plainMarkdown'));
vi.mock('../../../src/renderer/client/lib/mediaPreview', () => ({
  openImagePreview: (options: (typeof preview.shown)[number]) => {
    preview.shown.push(options);
    return { close: () => {}, currentIndex: () => options.index, currentSrc: () => null };
  },
}));

import { useActiveSession } from '../../../src/renderer/client/composables/useActiveSession';
import { usePromptPipeline } from '../../../src/renderer/client/composables/usePromptPipeline';
import { useSessionSelection } from '../../../src/renderer/client/composables/useSessionSelection';
import { SelectionContextMenuKey, setComposerKeymapResolver } from '../../../src/renderer/client/contracts';
import type { AppQueuedInput } from '../../../src/renderer/core/api';
import type { CompactionItem, ConversationTurn } from '../../../src/renderer/core/conversation';
import { closeFileContextMenu, useFileContextMenuState } from '../../../src/renderer/features/chat/fileContextMenu';
import { ensureTableSelection } from '../../../src/renderer/markdown/lib/tableSelection';
import { cleanup, containing, getByRole, msg, press, queryByRole, screen, settle, textOf } from './helpers/dom';
import { addSession, appSessionOf, eventually, exchange, openConversation, reply, restoreLayout, stackMessages, stubBrowser, turnOf, userMessage, watchContinue, watchEditMessage, watchSizes, watchSteerQueued } from './helpers/conversationRig';

const talk = [exchange(0, 'Which port does it use?', 'It listens on 8080.'), exchange(1, 'Move it to 9090', 'Moved to 9090.')];

const messageOf = (id: string): HTMLElement => {
  const row = document.querySelector<HTMLElement>(`[role="listitem"][data-row-key="${id}"]`);
  if (row === null) throw new Error(`No message ${id}`);
  return row;
};
const shown = (): string[] => [...document.querySelectorAll('[role="listitem"][data-row-key]')].map((row) => row.getAttribute('data-row-key')!);
const composer = (): HTMLElement => document.querySelector<HTMLElement>('[contenteditable="true"]')!;
const toasts = (): string => [...document.querySelectorAll('[aria-live="polite"]')].map((el) => textOf(el)).join(' ');
const button = (name: string, within: ParentNode = document.body): HTMLButtonElement => getByRole(within, 'button', { name }) as HTMLButtonElement;

beforeEach(() => {
  stubBrowser();
  preview.shown = [];
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'clipboard');
  Reflect.deleteProperty(document, 'execCommand');
  setComposerKeymapResolver(null);
  restoreLayout();
});

describe('taking a message back', () => {
  it('asks first and hands over exactly the message whose undo was clicked', async () => {
    const onEditMessage = watchEditMessage();
    await openConversation({ turns: talk });
    const undo = button(msg('conversation.undoTooltip'), messageOf('u1'));

    undo.click();
    await settle();
    expect(textOf(screen.getByRole('dialog'))).toContain(msg('conversation.undoConfirm'));
    button(msg('common.cancel'), screen.getByRole('dialog')).click();
    await settle();
    expect(onEditMessage).not.toHaveBeenCalled();

    undo.click();
    await settle();
    getByRole(screen.getByRole('dialog'), 'button', { name: containing(msg('common.confirm')) }).click();
    await settle();
    expect(onEditMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: 'Move it to 9090', turnId: 't1' }));
  });

  it('puts the text and its attachments back into the composer and says so', async () => {
    const rig = await openConversation({ turns: talk });
    rig.pane.loadComposerForEdit('Move it to 9090', [{ kind: 'file', url: '', fileId: 'f1', name: 'notes.pdf', mediaType: 'application/pdf', size: 10 }]);
    rig.pane.notifyUndone();
    await settle();
    expect(textOf(composer())).toContain('Move it to 9090');
    expect(document.body.textContent).toContain('notes.pdf');
    expect(toasts()).toContain(msg('conversation.undone'));
  });

  it('is not offered for messages from before the context was compacted', async () => {
    const compaction: CompactionItem = {
      type: 'system', kind: 'compaction', item_id: 'c1', status: 'ended', outcome: 'completed', created_at: '2026-01-01T00:00:00.000Z', trigger: 'manual',
    };
    await openConversation({ turns: [talk[0]!, turnOf(5, [compaction]), exchange(6, 'And now?', 'Done.')] });
    expect(queryByRole(messageOf('u0'), 'button', { name: msg('conversation.undoTooltip') })).toBeNull();
    expect(button(msg('conversation.undoTooltip'), messageOf('u6'))).toBeInstanceOf(HTMLButtonElement);
  });

  it('is not offered while a reply is being written, and comes back once it has ended', async () => {
    const rig = await openConversation({ turns: talk });
    const offered = () => shown().filter((id) => id.startsWith('u') && queryByRole(messageOf(id), 'button', { name: msg('conversation.undoTooltip') }) !== null);
    expect(offered()).toEqual(['u0', 'u1']);

    rig.startTurn(2, [userMessage('u2', 'Restart it')]);
    await eventually(() => expect(shown()).toContain('u2'));
    expect(offered()).toEqual([]);

    rig.endTurn(2);
    await eventually(() => expect(offered()).toEqual(['u0', 'u1', 'u2']));
  });
});

describe('forking from a reply', () => {
  it('starts the copy at that reply and opens it, and is not offered twice while it runs', async () => {
    let finish!: (session: ReturnType<typeof appSessionOf>) => void;
    const forkSession = vi.fn(() => new Promise<ReturnType<typeof appSessionOf>>((resolve) => { finish = resolve; }));
    const rig = await openConversation({
      turns: [turnOf(0, [userMessage('u0', 'One'), reply('a0', 'First')], { turn_number: 7 }), turnOf(1, [userMessage('u1', 'Two'), reply('a1', 'Second')], { turn_number: 9 })],
      api: { forkSession },
    });
    const fork = (id: string) => button(msg('conversation.forkFromHere'), messageOf(id));

    fork('a0').click();
    await settle();
    expect(forkSession).toHaveBeenCalledExactlyOnceWith(rig.sessionId, { turnIndex: 7 });
    expect([fork('a0').disabled, fork('a1').disabled]).toEqual([true, true]);

    finish(appSessionOf('forked'));
    await eventually(() => expect(useActiveSession().activeSessionId.value).toBe('forked'));
  });

  it('says so and stays in the conversation when the copy cannot be made', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const forkSession = vi.fn(async () => { throw new Error('disk full'); });
    const rig = await openConversation({ turns: talk, api: { forkSession } });

    button(msg('conversation.forkFromHere'), messageOf('a1')).click();
    await eventually(() => expect(toasts()).toContain(msg('warnings.operationFailedTitle')));
    expect(useActiveSession().activeSessionId.value).toBe(rig.sessionId);
    expect(button(msg('conversation.forkFromHere'), messageOf('a1')).disabled).toBe(false);
  });
});

describe('older messages', () => {
  const older = { turns: [exchange(1, 'Earlier question', 'Earlier answer')], has_more: false };

  it('come in above the ones on screen when asked for, and the offer goes away at the start of the conversation', async () => {
    let answer!: (page: typeof older) => void;
    const getAgentTurns = vi.fn(() => new Promise<typeof older>((resolve) => { answer = resolve; }));
    const rig = await openConversation({ turns: [exchange(2, 'Latest question', 'Latest answer')], hasMore: true, api: { getAgentTurns } });

    button(msg('conversation.loadOlder')).click();
    await settle();
    expect(screen.queryByRole('button', { name: msg('conversation.loadOlder') })).toBeNull();
    expect(document.body.textContent).toContain(msg('conversation.loadingOlder'));
    expect(getAgentTurns).toHaveBeenCalledExactlyOnceWith(rig.sessionId, 'main', expect.objectContaining({ beforeOrdinal: 2 }));

    answer(older);
    await eventually(() => expect(shown()).toEqual(['u1', 'a1', 'u2', 'a2']));
    expect(document.body.textContent).not.toContain(msg('conversation.loadingOlder'));
    expect(screen.queryByRole('button', { name: msg('conversation.loadOlder') })).toBeNull();
  });

  it.each([{ on: 'a phone', mobile: true }, { on: 'a computer', mobile: false }])('leave the message that is being read where it is on $on', async ({ mobile }) => {
    const getAgentTurns = vi.fn(async () => older);
    const rig = await openConversation({ turns: [exchange(2, 'Latest question', 'Latest answer')], hasMore: true, api: { getAgentTurns }, props: { mobile } });
    const layout = stackMessages(rig.host);
    layout.pane.dispatchEvent(new WheelEvent('wheel', { deltaY: -500, bubbles: true }));
    layout.scrollTo(0);
    await settle();
    expect(layout.messageInView()).toContain('Latest question');
    button(msg('conversation.loadOlder')).click();
    await eventually(() => expect(shown()).toEqual(expect.arrayContaining(['a1', 'u2', 'a2'])));
    await settle();
    expect(layout.messageInView()).toContain('Latest question');
  });

  it('that arrive after switching away stay in their own conversation', async () => {
    let answer!: (page: typeof older) => void;
    const getAgentTurns = vi.fn(() => new Promise<typeof older>((resolve) => { answer = resolve; }));
    const rig = await openConversation({ turns: [exchange(2, 'Latest question', 'Latest answer')], hasMore: true, api: { getAgentTurns } });
    const other = addSession([exchange(4, 'Other question', 'Other answer')]);

    button(msg('conversation.loadOlder')).click();
    await settle();
    await useSessionSelection().selectSession(other);
    await eventually(() => expect(shown()).toEqual(['u4', 'a4']));
    answer(older);
    await settle();
    expect(shown()).toEqual(['u4', 'a4']);
    await useSessionSelection().selectSession(rig.sessionId);
    await eventually(() => expect(shown()).toContain('u2'));
    expect(shown()).not.toContain('u4');
  });
});

describe('a conversation that is slow to open', () => {
  it('shows that it is loading, not the previous conversation', async () => {
    const rig = await openConversation({ turns: talk });
    const slow = addSession(undefined);
    void useSessionSelection().selectSession(slow);
    await eventually(() => expect(document.body.textContent).toContain(msg('conversation.loading')));
    expect(shown()).toEqual([]);
    rig.frame({ type: 'turns', turns: [exchange(0, 'Slow question', 'Slow answer')], has_more: false }, slow);
    await eventually(() => expect(shown()).toEqual(['u0', 'a0']));
    expect(document.body.textContent).not.toContain(msg('conversation.loading'));
  });
});

describe('the marks context compaction leaves', () => {
  const compacted = (extra: Partial<CompactionItem>): ConversationTurn[] => [
    talk[0]!,
    turnOf(3, [{ type: 'system', kind: 'compaction', item_id: 'c1', status: 'ended', outcome: 'completed', created_at: '2026-01-01T00:00:00.000Z', trigger: 'manual', ...extra }]),
  ];
  const mark = () => screen.getByRole('separator');

  it.each([
    { name: 'by hand', extra: { tokens_before: 120 * 1024, tokens_after: 20 * 1024 }, text: `${msg('conversation.compactedPlain')} 120k → 20k tokens -100k` },
    { name: 'on its own', extra: { trigger: 'auto', tokens_before: 20 * 1024, tokens_after: 20 * 1024 }, text: `${msg('conversation.compactedAuto')} 20k → 20k tokens` },
    { name: 'without a count', extra: { tokens_before: 20 * 1024 }, text: msg('conversation.compactedPlain') },
  ] as const)('say how much was saved when it ran $name', async ({ extra, text }) => {
    await openConversation({ turns: compacted(extra) });
    expect(textOf(mark())).toBe(text);
  });

  it.each([
    { trigger: 'manual', title: 'conversation.compactionFailed', error: { code: 'provider.rate_limit', message: 'Too many requests', status_code: 429, request_id: 'req-7' }, detail: 'Too many requests\nprovider.rate_limit · HTTP 429 · req-7' },
    { trigger: 'auto', title: 'conversation.compactionFailedAuto', error: { code: 'internal', message: 'Broken pipe' }, detail: 'Broken pipe\ninternal' },
  ] as const)('explain a failed $trigger compaction', async ({ trigger, title, error, detail }) => {
    await openConversation({ turns: compacted({ trigger, outcome: 'failed', error } as Partial<CompactionItem>) });
    expect(textOf(mark())).toBe(`${msg(title)} ${error.message}`);
    expect(mark().querySelector('[title]')?.getAttribute('title')).toBe(detail);
  });
});

describe('copying the whole conversation', () => {
  it('puts both sides on the clipboard in reading order and leaves the compaction mark out', async () => {
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const compaction: CompactionItem = {
      type: 'system', kind: 'compaction', item_id: 'c1', status: 'ended', outcome: 'completed', created_at: '2026-01-01T00:00:00.000Z', trigger: 'manual', summary: 'Ports were discussed',
    };
    await openConversation({ turns: [talk[0]!, turnOf(1, [compaction]), exchange(2, 'Move it to 9090', 'Moved to 9090.')] });
    button(msg('header.options')).click();
    await settle();
    screen.getByRole('menuitem', { name: msg('header.copyAll') }).click();
    await eventually(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText).toHaveBeenCalledWith(
      '**User**\n\nWhich port does it use?\n\n---\n\n**Assistant**\n\nIt listens on 8080.\n\n---\n\n**User**\n\nMove it to 9090\n\n---\n\n**Assistant**\n\nMoved to 9090.',
    );
  });
});

describe('messages waiting in the queue', () => {
  const waiting = (promptId: string, text: string, extra: Partial<AppQueuedInput> = {}): AppQueuedInput => ({
    promptId, content: text === '' ? [] : [{ type: 'text', text }], createdAt: '2026-01-01T00:00:06.000Z', ...extra,
  });
  const open = async (options: Parameters<typeof openConversation>[0] = {}) => {
    const rig = await openConversation({ turns: [talk[0]!], ...options });
    rig.startTurn(1, [userMessage('u1', 'Move it to 9090')]);
    rig.queue([waiting('p1', 'Then run the tests'), waiting('p2', 'And push it')]);
    await settle();
    return rig;
  };

  it('are counted, and the first one can be sent into the running turn', async () => {
    const onSteerQueued = watchSteerQueued();
    await open();
    expect(document.body.textContent).toContain(msg('composer.queuePending', { n: 2 }));
    button(msg('composer.queueSteer')).click();
    expect(onSteerQueued).toHaveBeenCalledExactlyOnceWith('p1');
  });

  it('go back into the composer when clicked, and leave the queue', async () => {
    const abortQueuedPrompt = vi.fn(async () => ({ aborted: true }));
    const rig = await open({ api: { abortQueuedPrompt } });
    button('And push it').click();
    await eventually(() => expect(textOf(composer())).toBe('And push it'));
    expect(abortQueuedPrompt).toHaveBeenCalledExactlyOnceWith(rig.sessionId, 'main', 'p2');
    expect(screen.queryByRole('button', { name: 'And push it' })).toBeNull();
    expect(button('Then run the tests')).toBeInstanceOf(HTMLButtonElement);
  });

  it('are not taken out by a stray tap on a touch screen, only by the edit button', async () => {
    const abortQueuedPrompt = vi.fn(async () => ({ aborted: true }));
    await open({ api: { abortQueuedPrompt } });
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(hover: none)', addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    button('And push it').click();
    await settle();
    expect(abortQueuedPrompt).not.toHaveBeenCalled();
    screen.getAllByRole('button', { name: msg('composer.editQueued') })[1]!.click();
    await eventually(() => expect(textOf(composer())).toBe('And push it'));
  });

  it('disappear when removed without touching the composer', async () => {
    const abortQueuedPrompt = vi.fn(async () => ({ aborted: true }));
    const rig = await open({ api: { abortQueuedPrompt } });
    screen.getAllByRole('button', { name: msg('composer.remove') })[0]!.click();
    await eventually(() => expect(screen.queryByRole('button', { name: 'Then run the tests' })).toBeNull());
    expect(abortQueuedPrompt).toHaveBeenCalledExactlyOnceWith(rig.sessionId, 'main', 'p1');
    expect(document.body.textContent).toContain(msg('composer.queuePending', { n: 1 }));
    expect(textOf(composer())).toBe('');
  });

  it('stay where they were typed when the user has moved to another conversation meanwhile', async () => {
    let release!: (result: { aborted: boolean }) => void;
    const abortQueuedPrompt = vi.fn(() => new Promise<{ aborted: boolean }>((resolve) => { release = resolve; }));
    const rig = await open({ api: { abortQueuedPrompt } });
    const other = addSession([exchange(0, 'Other question', 'Other answer')]);
    button('And push it').click();
    await settle();
    await useSessionSelection().selectSession(other);
    release({ aborted: true });
    await settle();
    expect(textOf(composer())).toBe('');
    await useSessionSelection().selectSession(rig.sessionId);
    await eventually(() => expect(textOf(composer())).toBe('And push it'));
  });

  describe('while another one is still being sent', () => {
    const sending = async (api: Record<string, unknown>) => {
      const onSteerQueued = watchSteerQueued();
      const submitPrompt = vi.fn((_sid: string, _input: { promptId: string }) => new Promise(() => {}));
      const rig = await open({ api: { submitPrompt, ...api } as never });
      const { sendPrompt, createPromptEnvelope } = usePromptPipeline();
      void sendPrompt(createPromptEnvelope({ text: 'Tell the team' }));
      await eventually(() => expect(button('Tell the team').closest('[aria-busy="true"]')).not.toBeNull());
      return { rig, onSteerQueued, promptId: submitPrompt.mock.calls[0]![1].promptId };
    };

    it('move to the end when dropped just before it, because the server does not know it yet', async () => {
      const moveQueuedPrompt = vi.fn(async () => {});
      const { rig } = await sending({ moveQueuedPrompt });
      const drag = (type: string, target: Element) => target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientY: -1 }));
      const grips = document.querySelectorAll(`[title="${msg('composer.queueDragTitle')}"]`);

      drag('dragstart', grips[0]!);
      drag('dragover', button('Tell the team'));
      drag('drop', button('Tell the team'));
      await eventually(() => expect(moveQueuedPrompt).toHaveBeenCalledExactlyOnceWith(rig.sessionId, 'main', 'p1', undefined));
    });

    it('leave Ctrl+S nothing to send into the turn until the server has the message', async () => {
      const { rig, onSteerQueued, promptId } = await sending({});
      const ctrlS = () => composer().dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true }));
      rig.queue([]);
      await settle();

      ctrlS();
      expect(onSteerQueued).not.toHaveBeenCalled();

      rig.queue([waiting(promptId, 'Tell the team')]);
      await settle();
      ctrlS();
      expect(onSteerQueued).toHaveBeenCalledExactlyOnceWith(promptId);
    });
  });

  it('with only attachments say how many there are', async () => {
    const rig = await openConversation({ turns: [talk[0]!] });
    rig.startTurn(1, [userMessage('u1', 'Go')]);
    rig.queue([waiting('p1', '', { content: [
      { type: 'file', fileId: 'f1', name: 'notes.pdf', mediaType: 'application/pdf', size: 10 },
      { type: 'file', fileId: 'f2', name: 'plan.pdf', mediaType: 'application/pdf', size: 10 },
    ] })]);
    await settle();
    expect(document.body.textContent).toContain(msg('composer.queuedAttachments', { n: 2 }));
    expect(document.body.textContent).toContain('notes.pdf');
    expect(document.body.textContent).toContain('plan.pdf');
  });
});

describe('pictures in messages', () => {
  const picture = (name: string, ordinal: number, url = `https://pictures.example/${name}`) => ({ kind: 'image' as const, url, name, media_type: 'image/png', ordinal });

  it('open large on the one that was clicked, with all pictures of the conversation to step through', async () => {
    const same = 'https://pictures.example/same.png';
    await openConversation({
      turns: [
        turnOf(0, [userMessage('u0', 'Compare', { attachments: [picture('one.png', 1, same), picture('two.png', 2, same)] }), reply('a0', 'Done')]),
        turnOf(1, [userMessage('u1', 'And this', { attachments: [picture('three.png', 1)] }), reply('a1', 'Done')]),
      ],
    });
    button('two.png').click();
    await eventually(() => expect(preview.shown).toHaveLength(1));
    expect(preview.shown[0]).toMatchObject({ index: 1 });
    expect(preview.shown[0]!.images.map((image) => image.url)).toEqual([same, same, 'https://pictures.example/three.png']);

    preview.shown[0]!.onClose();
    await settle();
    button('three.png').click();
    await eventually(() => expect(preview.shown).toHaveLength(2));
    expect(preview.shown[1]).toMatchObject({ index: 2 });
  });

  it('leave room for the other files of the message', async () => {
    const notes = { kind: 'file' as const, file_id: 'f1', name: 'notes.pdf', media_type: 'application/pdf', size: 10, ordinal: 1 };
    await openConversation({ turns: [turnOf(0, [userMessage('u0', 'Compare', { attachments: [picture('one.png', 1), notes] as never }), reply('a0', 'Done')])] });
    expect(button('one.png', messageOf('u0'))).toBeInstanceOf(HTMLElement);
    expect(messageOf('u0').textContent).toContain('notes.pdf');
    expect(messageOf('u0').textContent!.split('one.png')).toHaveLength(1);
  });
});

describe('a video in a message', () => {
  const clip = { kind: 'video' as const, file_id: 'f1', name: 'demo.mp4', media_type: 'video/mp4', size: 10, ordinal: 1 };
  const openVideo = async () => {
    const videos: HTMLVideoElement[] = [];
    vi.stubGlobal('URL', Object.assign(Object.create(URL), { createObjectURL: () => 'blob:clip', revokeObjectURL: () => {} }));
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (this: HTMLMediaElement) {
      if (this.isConnected || videos.includes(this as HTMLVideoElement)) return;
      videos.push(this as HTMLVideoElement);
      for (const [key, value] of Object.entries({ duration: 0.05, videoWidth: 640, videoHeight: 480 })) Object.defineProperty(this, key, { configurable: true, value });
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: () => {}, font: '', measureText: () => ({ width: 7 }) } as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,frame');
    const getSessionMediaBlob = vi.fn(async () => new Blob(['clip'], { type: 'video/mp4' }));
    const rig = await openConversation({ turns: [turnOf(0, [userMessage('u0', 'Watch this', { attachments: [clip] }), reply('a0', 'Done')])], api: { getSessionMediaBlob } });
    const frame = () => messageOf('u0').querySelector('img')?.getAttribute('src');
    const load = async () => {
      await eventually(() => expect(videos).toHaveLength(1));
      expect(getSessionMediaBlob.mock.calls).toEqual([[rig.sessionId, clip.file_id, expect.objectContaining({ prefixBytes: 2 * 1024 * 1024 })]]);
      expect(frame()).toBeUndefined();
      videos[0]!.dispatchEvent(new Event('loadeddata'));
    };
    return { getSessionMediaBlob, frame, load };
  };

  it('shows one of its frames once it has been scrolled into view', async () => {
    const appear: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = [];
    vi.stubGlobal('IntersectionObserver', class {
      constructor(report: (typeof appear)[number]) { appear.push(report); }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    });
    const { getSessionMediaBlob, frame, load } = await openVideo();
    for (const report of appear) report([{ isIntersecting: false }]);
    await settle();
    expect(getSessionMediaBlob).not.toHaveBeenCalled();
    for (const report of appear) report([{ isIntersecting: true }]);
    await load();
    await eventually(() => expect(frame()).toBe('data:image/jpeg;base64,frame'));
  });

  it('shows one of its frames at once in a browser that cannot tell what is in view', async () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    const { frame, load } = await openVideo();
    await load();
    await eventually(() => expect(frame()).toBe('data:image/jpeg;base64,frame'));
  });
});

describe('a long message', () => {
  it('stays in view when the user folds it just before the reply comes in', async () => {
    const resize = watchSizes();
    const rig = await openConversation({ turns: talk });
    rig.startTurn(2, [userMessage('u2', 'A long log')]);
    await settle();
    const text = messageOf('u2').querySelector<HTMLElement>('.u-text')!;
    text.style.lineHeight = '20px';
    Object.defineProperty(text, 'scrollHeight', { configurable: true, value: 800 });
    resize(text);
    await settle();
    const layout = stackMessages(rig.host);
    messageOf('u2').querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!.click();
    await settle();
    resize(layout.pane);
    expect(layout.messageInView()).toContain('A long log');
    messageOf('u2').querySelector<HTMLButtonElement>('button[aria-expanded="true"]')!.click();
    await settle();
    rig.frame({ type: 'item.started', turn_id: 't2', item: reply('a2', 'It says that the port is taken.') });
    await eventually(() => expect(shown()).toContain('a2'));
    resize(layout.pane);
    await eventually(() => expect(button(msg('conversation.jumpToLatestAria'))).toBeInstanceOf(HTMLElement));
    expect(layout.messageInView()).toContain('A long log');
    button(msg('conversation.jumpToLatestAria')).click();
    await eventually(() => expect(layout.messageInView()).toContain('It says that the port is taken.'));
  });

  it('is folded, unfolds on request and folds again', async () => {
    const resize = watchSizes();
    const long = Array.from({ length: 40 }, (_, line) => `line ${line} of the log`).join('\n');
    await openConversation({ turns: [exchange(0, long, 'A long log.'), exchange(1, 'Thanks', 'You are welcome.')] });
    for (const id of ['u0', 'u1']) {
      const text = messageOf(id).querySelector<HTMLElement>('.u-text')!;
      text.style.lineHeight = '20px';
      Object.defineProperty(text, 'scrollHeight', { configurable: true, value: id === 'u0' ? 800 : 20 });
      resize(text);
    }
    await settle();
    const toggle = () => messageOf('u0').querySelector<HTMLButtonElement>('button[aria-expanded]')!;
    const folded = () => [toggle().getAttribute('aria-expanded'), textOf(toggle())];
    expect(messageOf('u1').querySelector('button[aria-expanded]')).toBeNull();
    const start = folded();
    expect(start[0]).toBe('false');
    toggle().click();
    await settle();
    expect(folded()[0]).toBe('true');
    expect(folded()[1]).not.toBe(start[1]);
    toggle().click();
    await settle();
    expect(folded()).toEqual(start);
  });
});

describe('selecting text in a reply', () => {
  const selectIn = (message: string | Element, text: string) => {
    const walker = document.createTreeWalker(typeof message === 'string' ? messageOf(message) : message, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node !== null && !node.textContent!.includes(text)) node = walker.nextNode();
    const from = node!.textContent!.indexOf(text);
    const range = document.createRange();
    range.setStart(node!, from);
    range.setEnd(node!, from + text.length);
    range.getBoundingClientRect = () => ({ x: 20, y: 40, left: 20, top: 40, width: 100, height: 20, right: 120, bottom: 60, toJSON: () => ({}) });
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    return node!.parentElement!;
  };
  const mouseup = (el: Element) => el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 30, clientY: 50 }));
  const actions = () => screen.queryAllByRole('menuitem').map((item) => textOf(item));

  it('offers to quote it and sends exactly the selected words', async () => {
    const onQuoteAction = vi.fn();
    await openConversation({ turns: talk, on: { onQuoteAction } });
    mouseup(selectIn('a0', 'listens on 8080'));
    await eventually(() => expect(actions()).toEqual([msg('selection.comment'), msg('selection.addToChat'), msg('selection.addToSideChat')]));
    screen.getByRole('menuitem', { name: msg('selection.addToChat') }).click();
    await settle();
    expect(onQuoteAction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: 'quote', quote: 'listens on 8080' }));
    expect(actions()).toEqual([]);
    expect(window.getSelection()!.isCollapsed).toBe(true);
  });

  it('puts the first action under the keyboard when selected with the keyboard, and Escape puts it away', async () => {
    const onQuoteAction = vi.fn();
    await openConversation({ turns: talk, on: { onQuoteAction } });
    const target = selectIn('a0', '8080');
    target.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', shiftKey: true, bubbles: true }));
    const comment = await eventually(() => screen.getByRole('menuitem', { name: msg('selection.comment') }));
    await eventually(() => expect(document.activeElement).toBe(comment));
    expect(press(comment, 'Enter').defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(comment);
    expect(press(comment, 'ArrowDown').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: msg('selection.addToChat') }));
    expect(press(document.activeElement!, 'ArrowDown').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: msg('selection.addToSideChat') }));
    press(document.activeElement!, 'Escape');
    await settle();
    expect(actions()).toEqual([]);
    expect(onQuoteAction).not.toHaveBeenCalled();

    composer().focus();
    const again = selectIn('a0', 'listens');
    document.dispatchEvent(new Event('selectionchange'));
    mouseup(again);
    await eventually(() => expect(actions()).toHaveLength(3));
    await settle();
    expect(document.activeElement).toBe(composer());

    press(document.body, 'Escape');
    await settle();
    messageOf('a0').dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true }));
    messageOf('a0').dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    selectIn('a0', '8080');
    document.dispatchEvent(new Event('selectionchange'));
    document.dispatchEvent(new MouseEvent('pointerup', { button: 0 }));
    await eventually(() => expect(actions()).toHaveLength(3));
    await settle();
    expect(document.activeElement).toBe(composer());
  });

  it('waits until the pointer is released, and does not bring the menu back once it was put away', async () => {
    await openConversation({ turns: talk });
    vi.useFakeTimers();
    const target = selectIn('a0', '8080');
    target.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    document.dispatchEvent(new Event('selectionchange'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(actions()).toEqual([]);
    document.dispatchEvent(new MouseEvent('pointerup', { button: 0 }));
    await vi.advanceTimersByTimeAsync(20);
    expect(actions()).toHaveLength(3);

    press(document.body, 'Escape');
    mouseup(target);
    await vi.advanceTimersByTimeAsync(1000);
    expect(actions()).toEqual([]);

    selectIn('a0', 'listens');
    document.dispatchEvent(new Event('selectionchange'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(actions()).toHaveLength(3);

    press(document.body, 'Escape');
    await vi.advanceTimersByTimeAsync(20);
    for (const words of ['It listens', 'It listens on', 'It listens on 8080']) {
      selectIn('a0', words);
      document.dispatchEvent(new Event('selectionchange'));
      await vi.advanceTimersByTimeAsync(200);
      expect(actions()).toEqual([]);
    }
    await vi.advanceTimersByTimeAsync(100);
    expect(actions()).toHaveLength(3);
  });

  it('keeps the comment that is being written when the text cursor moves into it', async () => {
    const onQuoteAction = vi.fn();
    await openConversation({ turns: talk, on: { onQuoteAction } });
    mouseup(selectIn('a0', 'listens on 8080'));
    (await eventually(() => screen.getByRole('menuitem', { name: msg('selection.comment') }))).click();
    await settle();
    const comment = document.querySelector('textarea')!;
    expect(document.activeElement).toBe(comment);
    comment.value = 'Is that right?';
    comment.dispatchEvent(new Event('input', { bubbles: true }));
    vi.useFakeTimers();
    window.getSelection()!.removeAllRanges();
    document.dispatchEvent(new Event('selectionchange'));
    await vi.advanceTimersByTimeAsync(1000);
    press(comment, 'Enter');
    expect(onQuoteAction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: 'comment', quote: 'listens on 8080', comment: 'Is that right?' }));
  });

  it('writes and sends the comment with the keys the user has chosen for that', async () => {
    const only = (wanted: Partial<KeyboardEventInit>) => ({
      matches: (event: KeyboardEvent) => event.key === 'Enter' && event.ctrlKey === (wanted.ctrlKey ?? false) && event.altKey === (wanted.altKey ?? false),
    });
    setComposerKeymapResolver((action) => ({ send: only({ ctrlKey: true }), newline: only({ altKey: true }), swallow: only({}) })[action]);
    const onQuoteAction = vi.fn();
    await openConversation({ turns: talk, on: { onQuoteAction } });
    mouseup(selectIn('a0', 'listens on 8080'));
    (await eventually(() => screen.getByRole('menuitem', { name: msg('selection.comment') }))).click();
    await settle();
    const comment = document.querySelector('textarea')!;
    const enter = (init: KeyboardEventInit) => {
      const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init });
      comment.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const write = (text: string) => {
      comment.value += text;
      comment.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    };
    Object.defineProperty(document, 'execCommand', { configurable: true, value: (_command: string, _ui: boolean, text: string) => write(text) });
    write('Is that');
    expect(enter({ altKey: true })).toBe(true);
    write('right?');
    expect(enter({})).toBe(true);
    expect(onQuoteAction).not.toHaveBeenCalled();
    expect(enter({ ctrlKey: true })).toBe(true);
    expect(onQuoteAction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: 'comment', comment: 'Is that\nright?' }));
  });

  it('goes away when the user selects something outside the conversation instead', async () => {
    const rig = await openConversation({ turns: talk });
    mouseup(selectIn('a0', 'listens on 8080'));
    await eventually(() => expect(actions()).toHaveLength(3));
    const elsewhere = document.createElement('p');
    elsewhere.textContent = 'Files changed';
    rig.host.after(elsewhere);
    onTestFinished(() => elsewhere.remove());
    selectIn(elsewhere, 'Files');
    document.dispatchEvent(new Event('selectionchange'));
    await eventually(() => expect(actions()).toEqual([]));
  });

  it('gives way to the menu of a file that is right-clicked', async () => {
    const systemMenu = vi.fn();
    await openConversation({ turns: [exchange(0, 'Look at [port.ts](src/port.ts)', 'It listens on 8080.')], provide: [[SelectionContextMenuKey as never, systemMenu]] });
    mouseup(selectIn('a0', '8080'));
    await eventually(() => expect(actions()).toHaveLength(3));
    const file = messageOf('u0').querySelector('[data-mention-path]')!;
    file.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 5, clientY: 6 }));
    await settle();
    expect(useFileContextMenuState()).toMatchObject({ open: true, path: 'src/port.ts', x: 5, y: 6 });
    expect(actions()).toEqual([]);
    closeFileContextMenu();

    selectIn('u0', 'port.ts');
    file.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 5, clientY: 6 }));
    await settle();
    expect(useFileContextMenuState()).toMatchObject({ open: true, path: 'src/port.ts' });
    expect(systemMenu).not.toHaveBeenCalled();
    closeFileContextMenu();
  });

  it('opens the menu of the table when cells of a table are selected', async () => {
    const systemMenu = vi.fn();
    const onQuoteAction = vi.fn();
    await openConversation({ turns: talk, on: { onQuoteAction }, provide: [[SelectionContextMenuKey as never, systemMenu]] });
    const table = document.createElement('div');
    table.className = 'table-node-wrapper';
    table.innerHTML = '<table><thead><tr><th>Name</th><th>Port</th></tr></thead><tbody><tr><td>web</td><td>8080</td></tr></tbody></table>';
    messageOf('a0').querySelector('p')!.after(table);
    ensureTableSelection(table, { selectColumn: 'Select column' });
    const [name, , web, port] = table.querySelectorAll('th, td');
    const mouse = (type: string, target: Element, init: MouseEventInit = {}) => target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init }));
    const rightClick = (target: Element) => mouse('contextmenu', target, { button: 2, clientX: 400, clientY: 300 });
    expect(rightClick(web!)).toBe(true);

    mouseup(selectIn('a0', 'listens on 8080'));
    await eventually(() => expect(actions()).toHaveLength(3));
    window.getSelection()!.removeAllRanges();
    mouse('pointerdown', name!, { clientX: 10, clientY: 10 });
    mouse('pointermove', port!, { clientX: 80, clientY: 50 });
    mouse('pointerup', port!, { clientX: 80, clientY: 50 });
    expect(rightClick(web!)).toBe(false);
    await eventually(() => expect(actions()).toContain(msg('conversation.selectWholeTable')));
    expect(actions()).not.toContain(msg('selection.comment'));
    screen.getByRole('menuitem', { name: msg('selection.addToChat') }).click();
    await settle();
    expect(onQuoteAction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: 'quote', quote: '| Name | Port |\n| --- | --- |\n| web | 8080 |' }));
    expect(systemMenu).not.toHaveBeenCalled();
  });

  it('leaves the right-click to the browser on the web, and next to the selection everywhere', async () => {
    const systemMenu = vi.fn();
    const rightClick = (clientX: number, clientY: number) =>
      selectIn('a0', 'listens on 8080').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX, clientY }));
    const web = await openConversation({ turns: talk });
    expect(rightClick(400, 15)).toBe(true);
    web.unmount();
    await openConversation({ turns: talk, provide: [[SelectionContextMenuKey as never, systemMenu]] });
    expect(rightClick(400, 500)).toBe(true);
    expect(systemMenu).not.toHaveBeenCalled();
    expect(rightClick(400, 15)).toBe(false);
    expect(systemMenu).toHaveBeenCalledTimes(1);
  });

  it('opens the menu as soon as the key is released', async () => {
    await openConversation({ turns: talk });
    vi.useFakeTimers();
    const target = selectIn('a0', '8080');
    document.dispatchEvent(new Event('selectionchange'));
    await vi.advanceTimersByTimeAsync(20);
    expect(actions()).toEqual([]);
    target.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', shiftKey: true, bubbles: true }));
    await vi.advanceTimersByTimeAsync(20);
    expect(actions()).toEqual([msg('selection.comment'), msg('selection.addToChat'), msg('selection.addToSideChat')]);
  });

  it('keeps the menu where it is when the selection is right-clicked for the system menu', async () => {
    const systemMenu = vi.fn();
    const { host } = await openConversation({ turns: talk, provide: [[SelectionContextMenuKey as never, systemMenu]] });
    host.querySelector('.chat')!.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
    const target = selectIn('a0', 'listens on 8080');
    const mouse = (type: string, button: number, clientX: number, clientY: number) =>
      target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button, clientX, clientY }));
    const place = () => {
      const { left, top, bottom } = screen.getByRole('menu').style;
      return { left, top, bottom };
    };
    mouse('mouseup', 0, 300, 15);
    await eventually(() => expect(place().left).toBe('300px'));
    const before = place();
    mouse('mouseup', 2, 500, 5);
    expect(mouse('contextmenu', 2, 500, 5)).toBe(false);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    await settle();
    expect(systemMenu).toHaveBeenCalledExactlyOnceWith('listens on 8080');
    expect(place()).toEqual(before);

    press(document.body, 'Escape');
    await settle();
    expect(actions()).toEqual([]);
    selectIn('a0', 'listens on 8080');
    document.dispatchEvent(new Event('selectionchange'));
    mouse('pointerdown', 2, 400, 15);
    mouse('contextmenu', 2, 400, 15);
    await eventually(() => expect(place().left).toBe('400px'));

    press(document.body, 'Escape');
    await settle();
    selectIn('a0', '8080');
    document.dispatchEvent(new Event('selectionchange'));
    await eventually(() => expect(actions()).toHaveLength(3));
  });

  it('offers nothing for the user\'s own message, or for a reply shown in another panel', async () => {
    await openConversation({ turns: talk });
    const panel = messageOf('a0').closest('.chat')!.cloneNode(true) as Element;
    vi.useFakeTimers();
    mouseup(selectIn('u0', 'Which port'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(actions()).toEqual([]);
    mouseup(selectIn('a0', '8080'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(actions()).toHaveLength(3);
    press(document.body, 'Escape');
    document.body.append(panel);
    selectIn(panel, 'listens on 8080');
    document.dispatchEvent(new Event('selectionchange'));
    document.dispatchEvent(new MouseEvent('pointerup', { button: 0 }));
    await vi.advanceTimersByTimeAsync(20);
    expect(actions()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    panel.remove();
    expect(actions()).toEqual([]);
  });
});

describe('a reply that fails', () => {
  it('says why, and can be resumed until the next one runs', async () => {
    const onContinue = watchContinue();
    const rig = await openConversation({ turns: talk });
    const resume = () => screen.queryByRole('button', { name: containing(msg('conversation.turnFailedResume')) });
    rig.startTurn(2, [userMessage('u2', 'Restart it')]);
    rig.frame({ type: 'turn.updated', turn_id: 't2', retry: { attempt: 1, next_attempt: 2, max_attempts: 3, delay_ms: 60_000, error: { name: 'RateLimitError', message: 'Too many requests' } } });
    await eventually(() => expect(document.body.textContent).toContain(msg('conversation.workingRetry', { n: 2, max: 3 })));
    rig.endTurn(2, 'failed', { error: { code: 'provider.rate_limit', name: 'RateLimitError', message: 'Too many requests', retryable: true, status_code: 429 } });
    await eventually(() => expect(resume()).toBeInstanceOf(HTMLElement));
    expect(document.body.textContent).toContain('Too many requests');
    resume()!.click();
    expect(onContinue).toHaveBeenCalledTimes(1);

    rig.startTurn(3, [userMessage('u3', 'Go on')]);
    await eventually(() => expect(resume()).toBeNull());
    expect(document.body.textContent).not.toContain('Too many requests');
  });
});

describe('looking back while the conversation goes on', () => {
  it('offers the way to the latest message once the user has scrolled up, and goes there', async () => {
    const rig = await openConversation({ turns: [...talk, exchange(2, 'Restart it', 'Restarted.')] });
    const layout = stackMessages(rig.host);
    const latest = () => screen.queryByRole('button', { name: msg('conversation.jumpToLatestAria') });
    const question = () => document.querySelector(`nav[aria-label="${msg('conversation.toc')}"] [aria-current]`)?.getAttribute('aria-label');
    layout.scrollTo(5.4);
    await settle();
    expect(latest()).toBeNull();
    expect(question()).toBe('Restart it');
    layout.pane.dispatchEvent(new WheelEvent('wheel', { deltaY: -2400, bubbles: true }));
    layout.scrollTo(3);
    await eventually(() => expect(latest()).not.toBeNull());
    expect(question()).toBe('Move it to 9090');
    latest()!.click();
    await eventually(() => expect(layout.messageInView()).toContain('Restarted.'));

    layout.pane.dispatchEvent(new WheelEvent('wheel', { deltaY: -2400, bubbles: true }));
    layout.scrollTo(3);
    await eventually(() => expect(latest()).not.toBeNull());
    rig.pane.fillComposerDraft('Thanks');
    await settle();
    press(composer(), 'Enter');
    await eventually(() => expect(layout.messageInView()).toContain('Restarted.'));
  });

  it('shows the end again when a message is taken back after scrolling up', async () => {
    const rig = await openConversation({ turns: [...talk, exchange(2, 'Restart it', 'Restarted.')] });
    const layout = stackMessages(rig.host);
    layout.scrollTo(5.4);
    await settle();
    layout.pane.dispatchEvent(new WheelEvent('wheel', { deltaY: -2400, bubbles: true }));
    layout.scrollTo(3);
    await eventually(() => expect(screen.queryByRole('button', { name: msg('conversation.jumpToLatestAria') })).not.toBeNull());
    expect(layout.messageInView()).not.toContain('Restarted.');
    button(msg('conversation.undoTooltip'), messageOf('u2')).click();
    await settle();
    getByRole(screen.getByRole('dialog'), 'button', { name: containing(msg('common.confirm')) }).click();
    await eventually(() => expect(layout.messageInView()).toContain('Restarted.'));
  });

  it('stays where the user went with the keyboard when the next message comes in, but not for keys pressed in a menu', async () => {
    const rig = await openConversation({ turns: [turnOf(0, [reply('a0', 'It started earlier.')]), exchange(1, 'Move it to 9090', 'Moved to 9090.'), exchange(2, 'Thanks', 'You are welcome.')] });
    const layout = stackMessages(rig.host);
    const question = () => document.querySelector(`nav[aria-label="${msg('conversation.toc')}"] [aria-current]`)?.getAttribute('aria-label');
    layout.scrollTo(4.4);
    await settle();
    const menu = button(msg('composer.addMenu'));
    menu.click();
    await settle();
    press(document.body, 'ArrowUp');
    menu.click();
    await settle();
    rig.startTurn(3, [userMessage('u3', 'Restart it')]);
    await eventually(() => expect(layout.messageInView()).toContain('Restart it'));

    press(document.body, 'PageUp');
    rig.frame({ type: 'item.started', turn_id: 't3', item: reply('a3', 'Restarted.') });
    await eventually(() => expect(shown()).toContain('a3'));
    await settle();
    expect(layout.messageInView()).toContain('Restart it');
    layout.scrollTo(0);
    await settle();
    expect(layout.messageInView()).toContain('It started earlier.');
    expect(question()).toBe('Move it to 9090');
  });

  it('keeps every message of a selection when the user scrolls far away from it in a long conversation', async () => {
    const rig = await openConversation({ turns: Array.from({ length: 30 }, (_, index) => exchange(index, `Question ${index}.`, `Answer ${index}.`)) });
    const layout = stackMessages(rig.host);
    const wheel = (deltaY: number) => layout.pane.dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true }));
    wheel(-60_000);
    layout.scrollTo(1.2);
    await eventually(() => expect(shown()).toHaveLength(5));
    const nearby = shown();
    const selected = nearby.slice(0, 3);
    const textIn = (id: string) => messageOf(id).querySelector('[data-turn-id]')!;
    const range = document.createRange();
    range.setStartBefore(textIn(selected[0]!));
    range.setEndAfter(textIn(selected[2]!));
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    await settle();
    wheel(60_000);
    layout.scrollTo(12);
    await eventually(() => expect(shown()).not.toEqual(nearby));
    expect(layout.messageInView()).toMatch(/Question|Answer/);
    expect(shown()).toEqual(expect.arrayContaining(selected));
    const words = window.getSelection()!.toString();
    for (const id of selected) expect(words).toContain(`${id.startsWith('u') ? 'Question' : 'Answer'} ${id.slice(1)}.`);
  });

  it('shows text right away when a quick swipe on a phone moves three screens in a long conversation', async () => {
    const rig = await openConversation({ turns: Array.from({ length: 30 }, (_, index) => exchange(index, `Question ${index}.`, `Answer ${index}.`)), props: { mobile: true } });
    const layout = stackMessages(rig.host);
    layout.pane.dispatchEvent(new WheelEvent('wheel', { deltaY: -60_000, bubbles: true }));
    layout.scrollTo(12);
    await settle();
    const start = layout.pane.scrollTop;
    expect(layout.messageInView()).toMatch(/Question|Answer/);
    layout.pane.scrollTop = start - 3 * layout.pane.clientHeight;
    expect(layout.messageInView()).toMatch(/Question|Answer/);
    layout.pane.scrollTop = start + 3 * layout.pane.clientHeight;
    expect(layout.messageInView()).toMatch(/Question|Answer/);
  });

  it('goes to the latest message at once when the user has asked for less motion', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)', addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const rig = await openConversation({ turns: talk });
    const layout = stackMessages(rig.host);
    layout.scrollTo(3.4);
    layout.scrollTo(0);
    const latest = await eventually(() => button(msg('conversation.jumpToLatestAria')));
    latest.click();
    expect(layout.messageInView()).toContain('Moved to 9090.');
  });

  it('lists the files that the reply changed in this conversation', async () => {
    const getTurnFileChanges = vi.fn(async (sessionId: string, turnNumber: number) =>
      turnNumber === 2 ? [{ path: `/workspace/src/${sessionId}.ts`, status: 'modified' as const, additions: 3, deletions: 1 }] : []);
    const rig = await openConversation({ turns: talk, api: { getTurnFileChanges } });
    await eventually(() => expect(messageOf('a1').textContent).toContain(`${rig.sessionId}.ts`));
    expect(messageOf('a1').textContent).toContain(msg('conversation.turnFiles.titleOne', { number: 1 }));
    expect(messageOf('a0').textContent).not.toContain(`${rig.sessionId}.ts`);
  });
});
