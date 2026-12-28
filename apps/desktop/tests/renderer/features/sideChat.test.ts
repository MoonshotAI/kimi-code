// @vitest-environment jsdom
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { storeToRefs } from 'pinia';
import { effectScope, h, ref, type EffectScope } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/markdown', () => import('./helpers/plainMarkdown'));

import type { KimiWebApi, PromptSubmission, PromptSubmitResult } from '../../../src/renderer/core/api';
import type { ConversationItem, ToolCallItem, UserMessageItem } from '../../../src/renderer/core/conversation';
import { DaemonApiError } from '../../../src/renderer/core/api/errors';
import { getDraftPromotion } from '../../../src/renderer/client/client';
import { useActiveSession, useConversations, useConversationStatus, useKimiConnection, useMainTranscript, usePanelTabs, usePromptPipeline, useSessionSelection, useSideChat, useTaskViews, type PanelTab } from '../../../src/renderer/client/composables';
import type { BtwTabPayload } from '../../../src/renderer/client/panel';
import { agentStatesStore, sessionShellStore } from '../../../src/renderer/client/stores';
import { panelTabProps, type PanelAdapterCtx } from '../../../src/renderer/components/panel/panelAdapters';
import { liveComposerEditorFor } from '../../../src/renderer/editor/runtime';
import { AppToasts, SideChatPanel } from '../../../src/renderer/features';
import AgentDetailPanel from '../../../src/renderer/features/chat/AgentDetailPanel.vue';
import { cleanup, msg, press, render, screen, settle, textOf } from './helpers/dom';
import { addSession, enterConversation, eventually, exchange, reply, restoreLayout, stubBrowser, turnOf, userMessage, type ConversationOptions } from './helpers/conversationRig';

const talk = [exchange(0, 'Which port does it use?', 'It listens on 8080.')];
const accepted = (input: PromptSubmission): PromptSubmitResult => ({ promptId: input.promptId!, status: 'running' }) as never;
const refusal = (code: number, text: string) => new DaemonApiError({ code, msg: text, requestId: 'request-1' });
const toasts = (): string => [...document.querySelectorAll('[aria-live="polite"]')].map((el) => textOf(el)).join(' ');
const occurrences = (text: string): number => (document.querySelector('[data-panel-content]')?.textContent ?? '').split(text).length - 1;
const field = (): HTMLElement => document.querySelector<HTMLElement>('[contenteditable="true"]')!;

let scope: EffectScope | undefined;

async function openPanel(options: ConversationOptions = {}, question?: string) {
  let agents = 0;
  const submitPrompt = vi.fn(async (_sessionId: string, input: PromptSubmission) => accepted(input));
  const cancelSession = vi.fn(async (_sessionId: string, _options?: { agentId?: string }) => ({ cancelled: true }));
  const closeAgent = vi.fn(async (_sessionId: string, _agentId: string) => ({ closed: true as const }));
  const api: Partial<KimiWebApi> = {
    startBtw: async () => {
      agents += 1;
      return { agentId: `side-${agents}` };
    },
    submitPrompt,
    cancelSession,
    closeAgent,
    ...options.api,
  };
  const opened = await enterConversation({ turns: talk, ...options, api });
  const { sessionId } = opened;
  scope = effectScope();
  const { activeSessionId } = useActiveSession();
  const { mainView } = storeToRefs(sessionShellStore());
  const sideChat = useSideChat();
  const { startSessionAndOpenSideChat } = usePromptPipeline();
  const { turns, getFileUrl, getSessionMediaUrl } = useMainTranscript();
  const { activeAppTasks, findBashCommandForTask } = useTaskViews();
  const { auxiliaryConversations } = useConversations();
  const { watchTaskOutput, unwatchTaskOutput, taskOutputOf } = useKimiConnection();
  const { running: agentRunningOf } = agentStatesStore();
  const panel = scope.run(() => usePanelTabs({
    client: {
      activeSessionId,
      mainView,
      ...sideChat,
      turns,
      activeAppTasks,
      findBashCommandForTask,
      auxiliaryConversations,
      getFileUrl,
      getSessionMediaUrl,
      agentRunningOf,
      watchTaskOutput,
      unwatchTaskOutput,
      taskOutputOf,
      startSessionAndOpenSideChat,
      getDraftPromotion,
    },
    sideWidth: ref(240),
    t: msg,
    storage: undefined,
  }))!;
  const instance = ref<{ focusInput: () => void } | null>(null);
  const onOpenMedia = vi.fn();
  const { status, changes, gitInfo } = scope.run(() => useConversationStatus())!;
  const context = { client: { activeSessionId, ...sideChat, turns, status, changes, gitInfo }, panel, onOpenMedia } as unknown as PanelAdapterCtx;
  render({
    render: () => {
      const tab = panel.activeTab.value as PanelTab | undefined;
      return [
        tab?.type === 'btw' ? h(SideChatPanel as never, { ref: instance, key: tab.id, ...panelTabProps(tab, context) }) : undefined,
        tab?.type === 'agent' ? h(AgentDetailPanel as never, { key: tab.id, ...panelTabProps(tab, context) }) : undefined,
        h(AppToasts),
      ];
    },
  });
  const result = await panel.openSideChatTab(question);
  await settle();
  const agentId = () => (panel.activeTab.value!.payload as BtwTabPayload).agentId;
  const editor = () => liveComposerEditorFor(`sidechat:${agentId()}`)!;
  return {
    ...opened,
    panel,
    result,
    submitPrompt,
    cancelSession,
    closeAgent,
    onOpenMedia,
    agentId,
    focusInput: () => instance.value!.focusInput(),
    written: () => editor().getText(),
    write: async (text: string) => {
      editor().replaceTextRange({ start: 0, end: editor().getText().length }, text, { focus: true });
      await settle();
    },
    enter: async () => {
      press(field(), 'Enter');
      await settle();
    },
    visit: async (to: string) => {
      await useSessionSelection().selectSession(to);
      await eventually(() => { if (sessionShellStore().sessionLoading) throw new Error('Conversation is still loading'); });
      await settle();
    },
    begin: async (ordinal: number, question: string, promptId = submitPrompt.mock.calls.at(-1)![1].promptId, extra: Partial<UserMessageItem> = {}) => {
      const { items: _items, ended_at: _ended, outcome: _outcome, ...turn } = turnOf(ordinal, [], { status: 'running' });
      opened.frame({ type: 'turn.started', turn }, sessionId, agentId());
      opened.frame({ type: 'item.started', turn_id: turn.turn_id, item: userMessage(`q${ordinal}`, question, { prompt_ids: [promptId!], ...extra }) }, sessionId, agentId());
      await settle();
    },
    show: (item: ConversationItem) => {
      for (const type of ['item.started', 'item.ended'] as const) opened.frame({ type, turn_id: 't0', item }, sessionId, agentId());
    },
    answer: async (ordinal: number, text: string) => {
      const { items: _items, ...turn } = turnOf(ordinal, []);
      for (const type of ['item.started', 'item.ended'] as const) opened.frame({ type, turn_id: turn.turn_id, item: reply(`r${ordinal}`, text) }, sessionId, agentId());
      opened.frame({ type: 'turn.ended', turn }, sessionId, agentId());
      await eventually(() => expect([occurrences(text), sideChat.sideChatRunningOf(agentId())]).toEqual([1, false]));
      await settle();
    },
  };
}

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  scope?.stop();
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  restoreLayout();
});

describe('asking a side question', () => {
  it('sends it to the side agent only, shows it at once and then the answer', async () => {
    const sent = deferred<PromptSubmitResult>();
    const submitPrompt = vi.fn(async (_sessionId: string, _input: PromptSubmission) => sent.promise);
    const side = await openPanel({ api: { submitPrompt } });
    expect(occurrences('Read-only Q&A')).toBe(1);
    await side.write('  Why 8080?  ');
    await side.enter();
    await eventually(() => expect(submitPrompt).toHaveBeenCalledTimes(1));
    expect(submitPrompt).toHaveBeenCalledWith(side.sessionId, expect.objectContaining({ agentId: 'side-1', content: [{ type: 'text', text: 'Why 8080?' }] }));
    expect(side.written()).toBe('');
    expect([occurrences('Why 8080?'), occurrences('Read-only Q&A')]).toEqual([1, 0]);

    const { promptId } = submitPrompt.mock.calls[0]![1];
    sent.resolve({ promptId, status: 'running' } as never);
    await side.begin(0, 'Why 8080?', promptId);
    await side.answer(0, 'The old proxy expects it.');
    expect([occurrences('Why 8080?'), occurrences('The old proxy expects it.')]).toEqual([1, 1]);
    expect(submitPrompt).toHaveBeenCalledTimes(1);
  });

  it('keeps a question written during the answer and sends it once the answer is complete', async () => {
    const side = await openPanel({}, 'Why 8080?');
    await side.begin(0, 'Why 8080?');
    await side.write('And the host?');
    await side.enter();
    expect(side.submitPrompt).toHaveBeenCalledTimes(1);
    expect(side.written()).toBe('And the host?');

    await side.answer(0, 'The old proxy expects it.');
    await side.enter();
    await eventually(() => expect(side.submitPrompt).toHaveBeenCalledTimes(2));
    expect(side.submitPrompt).toHaveBeenLastCalledWith(side.sessionId, expect.objectContaining({ agentId: 'side-1', content: [{ type: 'text', text: 'And the host?' }] }));
    expect(side.written()).toBe('');
  });

  it('puts the question back when it cannot be sent, so that it can be sent again', async () => {
    const side = await openPanel();
    side.submitPrompt.mockRejectedValueOnce(refusal(42201, 'The model is not available'));
    await side.write('Why 8080?');
    await side.enter();
    await eventually(() => expect(toasts()).toContain('The model is not available'));
    expect(side.written()).toBe('Why 8080?');
    expect([occurrences('Why 8080?'), occurrences('Read-only Q&A')]).toEqual([0, 1]);

    await side.enter();
    await eventually(() => expect(side.submitPrompt).toHaveBeenCalledTimes(2));
    expect(side.submitPrompt.mock.calls.map(([, input]) => input.content)).toEqual([[{ type: 'text', text: 'Why 8080?' }], [{ type: 'text', text: 'Why 8080?' }]]);
    expect([side.written(), occurrences('Why 8080?')]).toEqual(['', 1]);
  });

  it('leaves what was written since alone and keeps the failed question one key away', async () => {
    const sent = deferred<PromptSubmitResult>();
    const side = await openPanel();
    side.submitPrompt.mockReturnValueOnce(sent.promise);
    await side.write('Why 8080?');
    await side.enter();
    await eventually(() => expect(side.submitPrompt).toHaveBeenCalledTimes(1));
    await side.write('And the host?');
    sent.reject(refusal(42201, 'The model is not available'));
    await eventually(() => expect(toasts()).toContain('The model is not available'));
    expect(side.written()).toBe('And the host?');
    await side.write('');
    press(field(), 'ArrowUp');
    await settle();
    expect(side.written()).toBe('Why 8080?');
  });

  it('keeps a question whose failure arrives while the user is in another conversation', async () => {
    const sent = deferred<PromptSubmitResult>();
    const side = await openPanel();
    side.submitPrompt.mockReturnValueOnce(sent.promise);
    await side.write('Why 8080?');
    await side.enter();
    await eventually(() => expect(side.submitPrompt).toHaveBeenCalledTimes(1));
    await side.visit(addSession(talk));
    expect(document.querySelector('[data-panel-content]')).toBeNull();
    sent.reject(refusal(42201, 'The model is not available'));
    await settle();
    await side.visit(side.sessionId);
    expect(side.written()).toBe('Why 8080?');
    expect(occurrences('Why 8080?')).toBe(0);
  });
});

describe('opening a side chat', () => {
  it('says why when it cannot be opened and shows no empty panel', async () => {
    const side = await openPanel({ api: { startBtw: async () => { throw refusal(42201, 'Side chats are switched off'); } } }, 'Why 8080?');
    expect(side.result).toEqual({ sessionId: side.sessionId, agentId: null, sent: false });
    expect(toasts()).toContain('Side chats are switched off');
    expect(side.panel.panelTabs.value).toEqual([]);
    expect(side.submitPrompt).not.toHaveBeenCalled();
  });

  it('has the first question ready to send again when only that failed', async () => {
    const submitPrompt = vi.fn(async (_sessionId: string, input: PromptSubmission) => accepted(input)).mockRejectedValueOnce(refusal(42201, 'The model is not available'));
    const side = await openPanel({ api: { submitPrompt } }, 'Why 8080?');
    expect(side.result.sent).toBe(false);
    expect(side.written()).toBe('Why 8080?');
    await side.write('');
    await side.visit(addSession(talk));
    await side.visit(side.sessionId);
    expect(side.written()).toBe('');
  });

  it('puts the cursor in its message field', async () => {
    const side = await openPanel();
    expect(document.activeElement).not.toBe(field());
    side.focusInput();
    expect(document.activeElement).toBe(field());
  });
});

it('keeps each side chat, its answer and its half-written question with its own conversation', async () => {
  const side = await openPanel({}, 'Why 8080?');
  await side.begin(0, 'Why 8080?');
  await side.answer(0, 'The old proxy expects it.');
  await side.write('And the ho');
  const other = addSession(talk);
  await side.visit(other);
  await side.panel.openSideChatTab();
  await settle();
  expect([side.agentId(), side.written(), occurrences('The old proxy expects it.')]).toEqual(['side-2', '', 0]);
  await side.write('Something else');

  await side.visit(side.sessionId);
  expect([side.agentId(), side.written(), occurrences('The old proxy expects it.')]).toEqual(['side-1', 'And the ho', 1]);
  await side.visit(other);
  expect([side.agentId(), side.written()]).toEqual(['side-2', 'Something else']);
});

describe('stopping a side answer with Escape', () => {
  const again = () => screen.queryByRole('button', { name: msg('composer.interruptConfirm') }) !== null;

  it('asks for a second press and stops only the side agent', async () => {
    const side = await openPanel({}, 'Why 8080?');
    await side.begin(0, 'Why 8080?');
    expect(press(field(), 'Escape').defaultPrevented).toBe(true);
    await settle();
    expect(again()).toBe(true);
    expect(side.cancelSession).not.toHaveBeenCalled();
    press(field(), 'Escape');
    await settle();
    expect(side.cancelSession.mock.calls).toEqual([[side.sessionId, { agentId: 'side-1' }]]);
    expect(again()).toBe(false);
  });

  it('forgets the first press once the answer was stopped with the button', async () => {
    const side = await openPanel({}, 'Why 8080?');
    await side.begin(0, 'Why 8080?');
    press(field(), 'Escape');
    await settle();
    screen.getByRole('button', { name: msg('composer.interruptConfirm') }).click();
    await settle();
    expect(side.cancelSession.mock.calls).toEqual([[side.sessionId, { agentId: 'side-1' }]]);
    expect(again()).toBe(false);
    press(field(), 'Escape');
    await settle();
    expect(side.cancelSession).toHaveBeenCalledTimes(1);
    expect(again()).toBe(true);
  });

  it('leaves the key to others when nothing is running', async () => {
    const side = await openPanel({}, 'Why 8080?');
    await side.begin(0, 'Why 8080?');
    await side.answer(0, 'The old proxy expects it.');
    const outside = vi.fn();
    document.addEventListener('keydown', outside, { once: true });
    expect(press(field(), 'Escape').defaultPrevented).toBe(false);
    press(field(), 'Escape');
    await settle();
    expect(outside).toHaveBeenCalledTimes(1);
    expect(again()).toBe(false);
    expect(side.cancelSession).not.toHaveBeenCalled();
  });
});

describe('a side chat that was closed', () => {
  it.each([
    { name: 'the server already forgot the agent', code: 40939, told: false, calls: 1 },
    { name: 'the server already forgot the conversation', code: 40401, told: false, calls: 1 },
    { name: 'the server refuses', code: 42201, told: true, calls: 1 },
    { name: 'the server fails', code: 50001, told: true, calls: 2 },
  ])('is gone at once when $name, and is tried again only if that can help', async ({ code, told, calls }) => {
    const side = await openPanel({}, 'Why 8080?');
    side.closeAgent.mockRejectedValueOnce(refusal(code, 'Closing failed'));
    vi.useFakeTimers();
    side.panel.closeTab(side.panel.activeTabId.value!);
    await vi.advanceTimersByTimeAsync(50);
    expect(document.querySelector('[data-panel-content]')).toBeNull();
    expect(toasts().includes('Closing failed')).toBe(told);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(side.closeAgent.mock.calls).toEqual(Array.from({ length: calls }, () => [side.sessionId, 'side-1']));
  });
});

it('shows a sub agent as working only until the server has removed it', async () => {
  const side = await openPanel();
  const working = () => document.querySelector('[data-panel-content]')!.textContent!.includes(msg('conversation.requesting'));
  side.agentStatus({ status: 'running' }, side.sessionId, 'agent-1');
  side.agentStatus({ status: 'running' }, side.sessionId, 'agent-2');
  side.panel.openAgentPanel('agent-1');
  await eventually(() => expect(working()).toBe(true));
  side.agentStatus({ status: 'ended' }, side.sessionId, 'agent-1');
  await eventually(() => expect(working()).toBe(false));
  side.panel.openAgentPanel('agent-2');
  await eventually(() => expect(working()).toBe(true));
});

describe('reading a side chat', () => {
  it('opens the picture that the side agent looked at', async () => {
    const side = await openPanel({}, 'What does it show?');
    await side.begin(0, 'What does it show?');
    const look = (name: string): ToolCallItem => ({
      type: 'tool_call', item_id: name, status: 'ended', outcome: 'completed', created_at: '2026-01-01T00:00:01.000Z', started_at: '2026-01-01T00:00:01.000Z',
      name: 'ReadMediaFile', input: { path: name }, output: 'done', media: [{ kind: 'image', url: `data:image/png;base64,${name}` }] as never,
    });
    side.show(look('one'));
    side.show(look('two'));
    await side.answer(0, 'A port table.');
    document.querySelector<HTMLButtonElement>('[data-panel-content] .ar-head')!.click();
    await settle();
    for (const row of screen.getAllByRole('button', { name: msg('tools.disclosure.expand') })) row.click();
    await settle();
    document.querySelector<HTMLImageElement>('img[src$="two"]')!.closest('button')!.click();
    expect(side.onOpenMedia.mock.calls).toEqual([[expect.objectContaining({ media: expect.objectContaining({ url: 'data:image/png;base64,two' }) })]]);
    expect(side.onOpenMedia.mock.calls[0]![0].images.map((image: { url: string }) => image.url)).toEqual(['data:image/png;base64,one', 'data:image/png;base64,two']);
  });

  it('offers the way back to the end once the user has scrolled up', async () => {
    await openPanel({}, 'Why 8080?');
    const body = document.querySelector<HTMLElement>('[data-panel-content]')!;
    Object.defineProperties(body, { clientHeight: { configurable: true, value: 600 }, scrollHeight: { configurable: true, value: 2000 } });
    const back = () => screen.queryByRole('button', { name: msg('conversation.backToBottom') });
    const scrollTo = (top: number) => {
      body.dispatchEvent(new WheelEvent('wheel', { deltaY: top - body.scrollTop, bubbles: true }));
      body.scrollTop = top;
      body.dispatchEvent(new Event('scroll'));
    };
    scrollTo(1400);
    await settle();
    expect(back()).toBeNull();
    scrollTo(200);
    await eventually(() => expect(back()).not.toBeNull());
    back()!.click();
    await eventually(() => expect(body.scrollTop).toBe(1400));
  });
});
