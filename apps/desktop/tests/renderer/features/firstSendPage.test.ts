// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/markdown', () => import('./helpers/plainMarkdown'));

import { usePromptSubmission } from '../../../src/renderer/client/composables/usePromptSubmission';
import { useWorkspaceNavigation } from '../../../src/renderer/client/composables/useWorkspaceNavigation';
import { cleanup, msg, queryByRole, settle, textOf } from './helpers/dom';
import { addSession, appSessionOf, eventually, exchange, openConversation, restoreLayout, stubBrowser } from './helpers/conversationRig';

const QUESTION = 'Move it to 9090';
let finish: (() => Promise<void>) | undefined;

beforeEach(() => stubBrowser());

afterEach(async () => {
  vi.useRealTimers();
  await finish?.();
  finish = undefined;
  cleanup();
  vi.unstubAllGlobals();
  restoreLayout();
  sessionStorage.clear();
});

const messages = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>('[role="listitem"][data-row-key]')].filter((row) => textOf(row).includes(QUESTION));
const requesting = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>('[role="status"]')].find((status) => textOf(status).includes(msg('conversation.requesting')));
const sidePanel = (host: HTMLElement) => queryByRole(host, 'complementary', { name: msg('header.sessionInfo') });

function look(host: HTMLElement) {
  return {
    messages: messages(host).map((row) => row.dataset['rowKey']),
    requesting: requesting(host) !== undefined,
    header: host.querySelector('header') !== null,
    loading: textOf(host).includes(msg('conversation.loading')),
    sidePanel: sidePanel(host) !== null,
  };
}

async function sendFirst(options: { conversationWidth?: number; attachments?: unknown[]; slowToLoad?: boolean } = {}) {
  const created = addSession(options.slowToLoad ? undefined : []);
  let create!: () => void;
  let refuse!: (error: Error) => void;
  let accept!: () => void;
  const accepted = new Promise<void>((resolve) => { accept = resolve; });
  const createSession = vi.fn(() => new Promise((resolve, reject) => {
    create = () => resolve(appSessionOf(created));
    refuse = reject;
  }));
  const submitPrompt = vi.fn(async (_sessionId: string, request: { promptId: string }) => {
    await accepted;
    return { promptId: request.promptId };
  });
  const rig = await openConversation({
    turns: [exchange(0, 'Which port does it use?', 'It listens on 8080.')],
    props: { conversationWidth: options.conversationWidth ?? 1200 },
    api: { createSession, submitPrompt, updateSession: async () => appSessionOf(created) } as never,
  });
  useWorkspaceNavigation().openWorkspaceDraft('workspace-1');
  await settle();
  const seen: ReturnType<typeof look>[] = [];
  const observer = new MutationObserver(() => seen.push(look(rig.host)));
  const sent = usePromptSubmission().submit({ text: QUESTION, attachments: options.attachments ?? [], skills: [] } as never);
  await eventually(() => expect(createSession).toHaveBeenCalledTimes(1));
  await settle();
  observer.observe(rig.host, { childList: true, subtree: true });
  finish = async () => {
    observer.disconnect();
    create();
    accept();
    await sent;
  };
  return { rig, created, sent, submitPrompt, seen, create, refuse, accept };
}

it('shows the first message in the conversation at once and leaves it in place when the conversation exists', async () => {
  const page = await sendFirst();
  const waiting = look(page.rig.host);
  expect(waiting).toEqual({ messages: [expect.any(String)], requesting: true, header: true, loading: false, sidePanel: true });
  const face = requesting(page.rig.host);

  page.create();
  await eventually(() => expect(page.submitPrompt).toHaveBeenCalledTimes(1));
  await settle();
  page.accept();
  await page.sent;
  await settle();

  expect(page.seen.length).toBeGreaterThan(0);
  expect(page.seen.filter((step) => JSON.stringify(step) !== JSON.stringify(waiting))).toEqual([]);
  expect(requesting(page.rig.host)).toBe(face);
});

it('leaves the first message in place while the new conversation is slow to load', async () => {
  const page = await sendFirst({ slowToLoad: true });
  const waiting = look(page.rig.host);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  page.create();
  await vi.waitFor(() => expect(page.submitPrompt).toHaveBeenCalledTimes(1));
  await vi.advanceTimersByTimeAsync(1000);
  vi.useRealTimers();
  page.rig.frame({ type: 'turns', turns: [], has_more: false }, page.created);
  await settle();
  page.accept();
  await page.sent;
  await settle();
  expect(page.seen.filter((step) => JSON.stringify(step) !== JSON.stringify(waiting))).toEqual([]);
});

it('keeps the first message on screen when it is accepted before the conversation loads', async () => {
  const page = await sendFirst({ slowToLoad: true });
  const waiting = look(page.rig.host);
  page.create();
  page.accept();
  await page.sent;
  await settle();
  expect(look(page.rig.host).messages).toEqual(waiting.messages);
  page.rig.frame({ type: 'turns', turns: [], has_more: false }, page.created);
  await settle();
  expect(look(page.rig.host).messages).toEqual(waiting.messages);
});

it('returns to the new conversation page with the text when it cannot be created', async () => {
  const page = await sendFirst();
  expect(messages(page.rig.host)).toHaveLength(1);
  page.refuse(new Error('disk full'));
  await page.sent;
  await settle();
  expect(look(page.rig.host)).toEqual({ messages: [], requesting: false, header: false, loading: false, sidePanel: false });
  expect(textOf(page.rig.host.querySelector('[contenteditable="true"]'))).toContain(QUESTION);
  expect(page.submitPrompt).not.toHaveBeenCalled();
});

it('keeps the side panel closed while the first message waits in a narrow window', async () => {
  const page = await sendFirst({ conversationWidth: 700 });
  expect(look(page.rig.host)).toEqual({ messages: [expect.any(String)], requesting: true, header: true, loading: false, sidePanel: false });
});

it('lists the files of the first message while it waits', async () => {
  const page = await sendFirst({ attachments: [{ kind: 'file', fileId: 'f1', name: 'notes.pdf', mediaType: 'application/pdf', size: 10 }] });
  expect(textOf(messages(page.rig.host)[0])).toContain('notes.pdf');
  page.create();
  await eventually(() => expect(page.submitPrompt).toHaveBeenCalledTimes(1));
  await settle();
  expect(textOf(messages(page.rig.host)[0])).toContain('notes.pdf');
});
