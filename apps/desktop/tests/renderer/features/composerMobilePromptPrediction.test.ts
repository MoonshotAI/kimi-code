// @vitest-environment jsdom
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { h, provide, ref } from 'vue';

import { MobilePredictionHostKey, noopProductTracker, setProductTracker } from '../../../src/renderer/client/contracts';
import type { ConversationTurn } from '../../../src/renderer/core/conversation';
import Composer from '../../../src/renderer/features/composer/Composer.vue';
import { settle, useLiveUi } from '../support/liveUi';
import { press } from './helpers/dom';

const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const originalUserAgent = window.navigator.userAgent;
const SESSION_IDS = Array.from({ length: 8 }, (_, index) => `sess-pred-${String(index + 1)}`);

let suggested: string | Promise<string> | null = null;

const ui = useLiveUi({
  locale: 'zh',
  sessions: SESSION_IDS.map((id) => ({ id })),
  server: {
    predictNextPrompt: async () => suggested,
    cancelPromptPrediction: async () => true,
  },
});

let host: HTMLElement;
let submits: string[] = [];
let sessionSeq = 0;
let currentSid = '';

function useViewport(mobile: boolean): void {
  Object.defineProperty(window.navigator, 'userAgent', { configurable: true, value: mobile ? IPHONE_UA : originalUserAgent });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: mobile && query.includes('max-width'),
    media: query,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
}

function turn(ordinal: number): ConversationTurn {
  const at = new Date().toISOString();
  const id = String(ordinal);
  return {
    turn_id: `t${id}`,
    ordinal,
    turn_number: ordinal + 1,
    kind: 'agent',
    status: 'ended',
    outcome: 'completed',
    started_at: at,
    ended_at: at,
    steps: [],
    items: [
      {
        type: 'user_message', item_id: `u${id}`, status: 'ended', outcome: 'completed', created_at: at, placement: 'opener',
        prompt_ids: [`u${id}`], origin: { kind: 'user' }, text: `问题 ${id}`, attachments: [], skills: [],
      },
      { type: 'assistant_message', item_id: `a${id}`, status: 'ended', outcome: 'completed', created_at: at, text: `回答 ${id}` },
    ],
  };
}

async function finishTurn(ordinal: number, suggestion: string | Promise<string>): Promise<void> {
  suggested = suggestion;
  const asked = ui.sent('predictNextPrompt').length;
  const turns = Array.from({ length: ordinal + 1 }, (_, index) => turn(index));
  ui.server.onConversation?.(currentSid, 'main', { type: 'turns', turns, has_more: false });
  await vi.waitFor(() => { expect(ui.sent('predictNextPrompt').length).toBeGreaterThan(asked); });
  await settle();
}

async function agentStartsWorking(): Promise<void> {
  ui.server.onAgentState?.(currentSid, 'main', { status: 'running', compacting: false, planMode: false, swarmMode: false, towerMode: false });
  await settle();
}

async function showComposer(options: { mobile: boolean; dockHost?: HTMLElement }): Promise<void> {
  useViewport(options.mobile);
  submits = [];
  currentSid = SESSION_IDS[sessionSeq++]!;
  await ui.openSession(currentSid);
  const dockHost = options.dockHost;
  const shown = await ui.mount(dockHost === undefined
    ? () => h(Composer, { onSubmit: (payload: { text: string }) => { submits.push(payload.text); } })
    : {
        setup() {
          provide(MobilePredictionHostKey, ref(dockHost));
          return () => h(Composer, { onSubmit: (payload: { text: string }) => { submits.push(payload.text); } });
        },
      });
  host = shown.host;
}

function chip(): HTMLButtonElement | null {
  return document.body.querySelector<HTMLButtonElement>('button[aria-label^="填入建议："]');
}

function editorDom(): HTMLElement {
  return host.querySelector<HTMLElement>('[aria-label="消息输入框"]')!;
}

afterEach(() => {
  suggested = null;
  Object.defineProperty(window.navigator, 'userAgent', { configurable: true, value: originalUserAgent });
});

describe('late prompt predictions', () => {
  async function submit(field: HTMLElement, expected: string) {
    await settle();
    expect.soft(field.textContent).toBe(expected);
    expect(submits).toEqual([]);
    press(field, 'Enter');
    await settle();
    expect(submits).toEqual([expected]);
  }

  it('sends the typed draft once when a suggestion arrives before Enter', async () => {
    await showComposer({ mobile: false });
    const late = deferred<string>();
    await finishTurn(0, late.promise);
    const field = editorDom();
    field.focus();
    const draft = '只看差异，先别提交';
    const line = field.querySelector('p') ?? field;
    line.textContent = draft;
    document.getSelection()?.collapse(line, line.childNodes.length);
    await settle();
    expect(field.textContent).toBe(draft);

    late.resolve('提交所有改动');
    await settle();
    press(field, 'ArrowRight');
    await submit(field, draft);
  });

  it('accepts the current suggestion even when the previous turn replies last', async () => {
    await showComposer({ mobile: false });
    const previous = deferred<string>();
    await finishTurn(0, previous.promise);
    await finishTurn(1, '跑一下测试');
    const field = editorDom();
    expect(field.getAttribute('aria-placeholder')).toContain('跑一下测试');

    previous.resolve('提交所有改动');
    await settle();
    field.focus();
    press(field, 'Tab');
    await submit(field, '跑一下测试');
  });
});

describe('mobile prompt prediction', () => {
  it('keeps placeholder prediction without a chip on desktop', async () => {
    await showComposer({ mobile: false });
    await finishTurn(0, '跑一下测试');

    expect(chip()).toBeNull();
    expect(editorDom().getAttribute('aria-placeholder')).toContain('跑一下测试');
  });

  it('renders a chip above the card and keeps the plain placeholder on mobile', async () => {
    await showComposer({ mobile: true });
    await finishTurn(0, '跑一下测试看看有没有挂');

    const el = chip();
    expect(el).not.toBeNull();
    expect(el!.textContent?.trim()).toBe('跑一下测试看看有没有挂');
    expect(el!.getAttribute('aria-label')).toBe('填入建议：跑一下测试看看有没有挂');
    expect(el!.compareDocumentPosition(editorDom()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(editorDom().getAttribute('aria-placeholder')).toBe('输入消息…');
  });

  it('teleports the chip into the dock host above the workbar when provided', async () => {
    const outer = document.createElement('div');
    const dockHost = document.createElement('div');
    const workbar = document.createElement('div');
    outer.append(dockHost, workbar);
    document.body.append(outer);

    await showComposer({ mobile: true, dockHost });
    await finishTurn(0, '合了吧');

    expect(dockHost.contains(chip())).toBe(true);
    expect(chip()!.textContent).toContain('合了吧');
    expect(host.contains(chip())).toBe(false);
  });

  it('fills the editor without submitting when the chip is clicked', async () => {
    await showComposer({ mobile: true });
    await finishTurn(0, '跑一下测试');

    const tracked: Array<[string, Record<string, unknown> | undefined]> = [];
    setProductTracker({ track: (event, payload) => { tracked.push([event, payload]); } });

    chip()!.click();
    await settle();
    setProductTracker(noopProductTracker);

    expect(tracked.filter(([event]) => event === 'prediction_accepted')).toEqual([
      ['prediction_accepted', expect.objectContaining({ key: 'tab', prediction_chars: 5 })],
    ]);
    expect(editorDom().textContent).toBe('跑一下测试');
    expect(chip()).toBeNull();
    expect(submits).toEqual([]);
    expect(document.activeElement).toBe(document.body);
  });

  it('stops showing a dismissed prediction when the editor gains focus, and shows the next prediction', async () => {
    await showComposer({ mobile: true });
    await finishTurn(0, '第一条建议');
    expect(chip()).not.toBeNull();

    editorDom().focus();
    await settle();
    expect(chip()).toBeNull();

    editorDom().blur();
    await settle();
    expect(chip()).toBeNull();

    await finishTurn(1, '第二条建议');

    expect(chip()).not.toBeNull();
    expect(chip()!.textContent?.trim()).toBe('第二条建议');
  });

  it('hides the chip while the session is running', async () => {
    await showComposer({ mobile: true });
    await finishTurn(0, '继续执行');
    expect(chip()).not.toBeNull();

    await agentStartsWorking();

    expect(chip()).toBeNull();
  });
});
