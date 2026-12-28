// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/markdown', async () => {
  const vue = await import('vue');
  return {
    Markdown: vue.defineComponent({
      props: ['text'],
      setup: (props) => () => vue.h('div', String(props.text ?? '')),
    }),
    createHistoryImageCache: () => ({}),
    HistoryImageCacheKey: Symbol('historyImageCache'),
  };
});

vi.mock('../../../src/renderer/client/stores', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/stores')>()),
    configStore: () => vue.reactive({ experimentalFlags: vue.ref({}) }),
    warningsStore: () => vue.reactive({ pushWarning: vi.fn() }),
  };
});
vi.mock('../../../src/renderer/client/composables', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/composables')>()),
    useWorkspaceFiles: () => ({ resolveImageUrl: (src: string) => src }),
    useActiveSkills: () => ({ skills: vue.ref([]) }),
    usePromptPipeline: () => ({ unqueue: vi.fn(), cancelScheduledCompaction: vi.fn() }),
    useActiveSession: () => ({ activeSessionId: vue.ref(null) }),
  };
});
vi.mock('../../../src/renderer/client/client', async () => {
  return {
    getClientApi: () => ({}),
  };
});

import type { ChatTurn, TurnHookRun } from '../../../src/renderer/core/client/types';
import ChatPane from '../../../src/renderer/features/chat/ChatPane.vue';
import TurnHooksIndicator from '../../../src/renderer/features/chat/TurnHooksIndicator.vue';
import { cleanup, getByText, msg, press, queryAllByRole, render, screen, settle, textOf, translator } from './helpers/dom';

const OPEN_DELAY_MS = 120;
const CLOSE_DELAY_MS = 160;

const hooks: TurnHookRun[] = [
  { event: 'PreToolUse', source: 'command', command: 'echo pre', matcher: 'Bash', count: 1 },
  { event: 'Stop', source: 'command', command: 'echo stop', count: 1 },
  { event: 'PreToolUse', source: 'command', command: 'echo other', matcher: 'Bash', count: 1 },
  { event: 'PreToolUse', source: 'plugin', pluginId: 'acme.guard', matcher: 'Write|Edit', count: 1 },
];

const hooksLabel = msg('conversation.turnHooksAria', { n: 4 });

const hover = (target: EventTarget): void => {
  target.dispatchEvent(new Event('pointerenter'));
};
const leave = (target: EventTarget): void => {
  target.dispatchEvent(new Event('pointerleave'));
};
const card = (): HTMLElement | null => screen.queryByRole('dialog', { name: msg('conversation.turnHooksTitle') });
const rows = (): string[] => [...(card()?.querySelectorAll('[data-turn-hook]') ?? [])].map((row) => textOf(row));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the hooks card of a reply', () => {
  const open = async (): Promise<HTMLElement> => {
    const { host } = render(TurnHooksIndicator, { hooks });
    const button = screen.getByRole('button', { name: hooksLabel });
    expect(host.contains(button)).toBe(true);
    hover(button);
    await vi.advanceTimersByTimeAsync(OPEN_DELAY_MS);
    await settle();
    return button;
  };

  it('renders nothing for a reply that ran no hooks', async () => {
    const { host } = render(TurnHooksIndicator, { hooks: [] });
    await settle();

    expect(queryAllByRole(host, 'button')).toEqual([]);
    expect(card()).toBeNull();
  });

  it('stays closed until the pointer rests on the icon', async () => {
    render(TurnHooksIndicator, { hooks });
    const button = screen.getByRole('button', { name: hooksLabel });
    expect(button.getAttribute('aria-expanded')).toBe('false');

    hover(button);
    await vi.advanceTimersByTimeAsync(OPEN_DELAY_MS - 1);
    expect(card()).toBeNull();

    leave(button);
    await vi.advanceTimersByTimeAsync(OPEN_DELAY_MS + CLOSE_DELAY_MS);
    expect(card()).toBeNull();
  });

  it('lists one row per event with how many times its hooks ran, adding up every hook of the event and never showing a command, matcher or plugin', async () => {
    const button = await open();
    const dialog = card()!;

    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(button.getAttribute('aria-controls')).toBe(dialog.id);
    expect(textOf(dialog)).toContain(msg('conversation.turnHooksTotal', { n: 4 }, 4));
    expect(queryAllByRole(dialog, 'listitem')).toHaveLength(2);
    expect(rows()).toEqual(['PreToolUse ×3', 'Stop ×1']);
    expect([...dialog.querySelectorAll('[title]')]).toEqual([]);
    for (const hidden of ['echo', 'Bash', 'Write|Edit', 'acme.guard']) expect(dialog.outerHTML).not.toContain(hidden);
  });

  it('stays open while the pointer moves onto the card and closes after it leaves', async () => {
    const button = await open();

    leave(button);
    await vi.advanceTimersByTimeAsync(CLOSE_DELAY_MS - 1);
    hover(card()!);
    await vi.advanceTimersByTimeAsync(CLOSE_DELAY_MS * 2);
    expect(card()).not.toBeNull();

    leave(card()!);
    await vi.advanceTimersByTimeAsync(CLOSE_DELAY_MS);
    await settle();
    expect(card()).toBeNull();
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });

  it('opens at once on keyboard focus and closes on Escape', async () => {
    render(TurnHooksIndicator, { hooks });
    const button = screen.getByRole('button', { name: hooksLabel });

    button.dispatchEvent(new FocusEvent('focus'));
    await settle();
    expect(card()).not.toBeNull();

    const event = press(window, 'Escape');
    await settle();
    expect(card()).toBeNull();
    expect(event.defaultPrevented).toBe(true);
  });

  it('closes when the page scrolls or the window resizes, but not when the card itself scrolls', async () => {
    await open();
    card()!.dispatchEvent(new Event('scroll'));
    await settle();
    expect(card()).not.toBeNull();

    document.body.dispatchEvent(new Event('scroll'));
    await settle();
    expect(card()).toBeNull();

    cleanup();
    await open();
    window.dispatchEvent(new Event('resize'));
    await settle();
    expect(card()).toBeNull();
  });

  it('closes on a press outside the card', async () => {
    await open();
    card()!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    await settle();
    expect(card()).not.toBeNull();

    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    await settle();
    expect(card()).toBeNull();
  });

  it('labels the icon and the card in Chinese', async () => {
    const zh = translator('zh');
    render(TurnHooksIndicator, { hooks }, { locale: 'zh' });
    const button = screen.getByRole('button', { name: zh('conversation.turnHooksAria', { n: 4 }) });

    button.dispatchEvent(new FocusEvent('focus'));
    await settle();
    const dialog = screen.getByRole('dialog', { name: zh('conversation.turnHooksTitle') });
    expect(textOf(dialog)).toContain(zh('conversation.turnHooksTotal', { n: 4 }, 4));
    expect(rows()).toEqual(['PreToolUse ×3', 'Stop ×1']);
  });
});

describe('the hooks icon at the end of a reply', () => {
  const turn = (over: Partial<ChatTurn>): ChatTurn => ({ id: 't', role: 'user', no: 1, text: '', ...over }) as ChatTurn;
  const reply = (id: string, no: number, text: string, over: Partial<ChatTurn> = {}): ChatTurn =>
    turn({ id, role: 'assistant', no, text, blocks: [{ kind: 'text', text, final: true }], ...over });
  const footerOf = (host: HTMLElement, text: string): HTMLElement => {
    const row = getByText(host, text).closest<HTMLElement>('.a-msg');
    const footer = row?.querySelector<HTMLElement>('.a-msg-ft') ?? null;
    if (footer === null) throw new Error(`No footer under ${text}`);
    return footer;
  };
  const hookButtons = (host: HTMLElement): HTMLElement[] =>
    queryAllByRole(host, 'button', { name: (name) => name.startsWith(msg('conversation.turnHooksAria', { n: '' }).split('(')[0]!) });

  const conversation = [
    turn({ id: 'u1', no: 1, text: 'Which port does the server use?' }),
    reply('a1', 2, 'It listens on 8080.'),
    turn({ id: 'u2', no: 3, text: 'Change it to 9090' }),
    reply('a2', 4, 'Changed.', { hooks }),
  ];

  it('sits in the footer of the reply whose turn ran hooks, before the time, and nowhere else', async () => {
    const { host } = render(ChatPane, { turns: conversation });
    await settle();

    const buttons = hookButtons(host);
    expect(buttons).toHaveLength(1);
    const footer = footerOf(host, 'Changed.');
    expect(footer.contains(buttons[0]!)).toBe(true);
    expect(buttons[0]!.getAttribute('aria-label')).toBe(hooksLabel);
    expect(hookButtons(footerOf(host, 'It listens on 8080.'))).toEqual([]);
  });

  it('adds up the hooks of every part of the reply', async () => {
    const { host } = render(ChatPane, {
      turns: [
        turn({ id: 'u1', no: 1, text: 'Go' }),
        reply('a1', 2, 'First part.', { hooks: [hooks[0]!] }),
        reply('a2', 3, 'Second part.', { hooks: [hooks[0]!, hooks[2]!, hooks[1]!] }),
      ],
    });
    await settle();

    const buttons = hookButtons(host);
    expect(buttons).toHaveLength(1);
    expect(buttons[0]!.getAttribute('aria-label')).toBe(msg('conversation.turnHooksAria', { n: 4 }));

    buttons[0]!.dispatchEvent(new FocusEvent('focus'));
    await settle();
    expect(rows()).toEqual(['PreToolUse ×3', 'Stop ×1']);
  });

  it('is left out of the inspector view', async () => {
    const { host } = render(ChatPane, { turns: conversation, inspector: true });
    await settle();

    expect(hookButtons(host)).toEqual([]);
  });
});
