// @vitest-environment jsdom
import { reactive } from 'vue';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/markdown', () => import('./helpers/plainMarkdown'));

import { initClientApi } from '../../../src/renderer/client/client/api';
import { startKimiClient } from '../../../src/renderer/client/client/startKimiClient';
import { ModelDisplayKey, SubagentEffortKey } from '../../../src/renderer/client/contracts';
import { panelApiKey, type PanelApi } from '../../../src/renderer/client/panel';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing';
import type { AgentMember, ChatTurn } from '../../../src/renderer/core/client/types';
import AgentDetailPanel from '../../../src/renderer/features/chat/AgentDetailPanel.vue';
import { cleanup, containing, msg, render, screen, textOf } from './helpers/dom';
import { restoreLayout, stackMessages, stubBrowser, watchSizes } from './helpers/conversationRig';

const member = (extra: Partial<AgentMember> = {}): AgentMember => ({
  id: 'agent-1', name: 'Look for the port', phase: 'completed', kind: 'subagent', status: 'completed', prompt: 'Find where the port is set', ...extra,
});
const asked = (text: string, extra: Partial<ChatTurn> = {}): ChatTurn => ({ id: 'q1', role: 'user', no: 1, text, ...extra });
const answered = (id: string, text: string): ChatTurn =>
  ({ id, role: 'assistant', no: 2, text, blocks: [{ kind: 'text', text, final: true }], daemonTurnState: 'completed' });

const frames = async () => { await vi.advanceTimersByTimeAsync(60); };
const occurrences = (text: string) => document.body.textContent!.split(text).length - 1;

async function show(extra: Record<string, unknown> = {}, panelApi?: Partial<PanelApi>) {
  const props = reactive<Record<string, unknown>>({
    member: member(), turns: [], running: false, loading: false, loadError: false, hasMore: false, loadingMore: false, loadMoreError: false, ...extra,
  });
  const provide = [
    [ModelDisplayKey as symbol as never, (model?: string) => (model === undefined ? undefined : `Model ${model}`)],
    [SubagentEffortKey as symbol as never, (effort?: string) => effort],
    [panelApiKey, panelApi],
  ] as never;
  render(AgentDetailPanel, () => props, { provide });
  await frames();
  return props;
}

beforeAll(() => {
  initClientApi(createFakeKimiWebApi({}));
  startKimiClient();
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date'] });
  stubBrowser();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  restoreLayout();
});

describe('looking into a sub agent', () => {
  it('shows what it was asked once, with its steps below, and who it is', async () => {
    await show({
      member: member({ subagentType: 'explore', model: 'k2', thinkingEffort: 'high' }),
      turns: [asked('Find where the port is set'), answered('a1', 'It is set in config.ts')],
    });
    expect(occurrences('Find where the port is set')).toBe(1);
    expect([...document.querySelectorAll('[data-row-key]')].map((row) => row.getAttribute('data-row-key'))).toEqual(['meta', 'prompt', 'a1']);
    expect(textOf(document.body)).toMatch(/^Explore · Model k2 · high Find where the port is set .*It is set in config\.ts/);
  });

  it('keeps a first message that differs from the task', async () => {
    await show({ turns: [asked('Also check the tests'), answered('a1', 'Done')] });
    expect(occurrences('Find where the port is set')).toBe(1);
    expect(occurrences('Also check the tests')).toBe(1);
  });

  it('keeps the pictures that came with the task, without repeating its text', async () => {
    const picture = { kind: 'image' as const, url: 'data:image/png;base64,one', name: 'screen.png' };
    await show({ turns: [asked('Find where the port is set', { attachments: [picture] }), answered('a1', 'Done')] });
    expect(occurrences('Find where the port is set')).toBe(1);
    expect(document.querySelectorAll('img[src="data:image/png;base64,one"]')).toHaveLength(1);
  });

  it('numbers a picture that the task refers to, as it was numbered when the task was written', async () => {
    const task = 'Compare with [screen.png](kimi-code-composer://attachments/m1)';
    const picture = { kind: 'image' as const, url: 'data:image/png;base64,one', name: 'screen.png', mediaOrdinal: 3 };
    await show({ member: member({ prompt: task }), turns: [asked(task, { inlineAttachments: [picture] }), answered('a1', 'Done')] });
    expect(textOf(document.body)).toMatch(new RegExp(`^Compare with ${msg('composer.attachmentImage')} 3 `));
  });

  it('offers neither undo nor fork, since the steps cannot be changed', async () => {
    await show({ turns: [asked('Another question', { undoTurnId: 't1' }), { ...answered('a1', 'Done'), daemonTurnId: 1, forkTurnIndex: 1 }] });
    expect(document.body.textContent).toContain('Done');
    expect(screen.queryByRole('button', { name: msg('conversation.undoTooltip') })).toBeNull();
    expect(screen.queryByRole('button', { name: msg('conversation.forkFromHere') })).toBeNull();
  });

  it('opens the file that the task names', async () => {
    const openFile = vi.fn();
    await show({ member: member({ prompt: 'Read [config.ts](src/config.ts) and [server.ts](src/server.ts)' }) }, { openFile });
    screen.getByRole('button', { name: containing('server.ts') }).click();
    expect(openFile.mock.calls).toEqual([[expect.objectContaining({ path: 'src/server.ts' })]]);
  });

  it('expands a compaction summary inline without offering the side panel that cannot open', async () => {
    const openCompaction = vi.fn();
    const compacted: ChatTurn = { id: 'c1', role: 'compaction', no: 2, text: 'The port is in config.ts', compaction: { trigger: 'auto', status: 'completed' } as never };
    await show({ turns: [answered('a1', 'Reading'), compacted, answered('a2', 'Done')] }, { openCompaction });
    const mark = document.querySelector<HTMLElement>('.compaction-notice[data-turn-id="c1"]')!;
    expect(textOf(mark.querySelector('.tl-head'))).toContain(msg('conversation.compactedAuto'));
    expect(mark.querySelector(`[aria-label="${msg('conversation.compaction.openPanel')}"]`)).toBeNull();
    mark.querySelector<HTMLElement>('.tl-head')!.click();
    await frames();
    expect(mark.querySelector('.tool-line')?.classList.contains('open')).toBe(true);
    expect(openCompaction).not.toHaveBeenCalled();
  });

  it('leaves the user where they scrolled to, and goes back to the end with one click', async () => {
    const resize = watchSizes();
    const turns = [answered('a1', 'Reading'), answered('a2', 'Still reading')];
    const props = await show({ turns: [...turns], running: true });
    const layout = stackMessages(document.body, { scroller: '[data-panel-content]', rows: '[data-row-key]' });
    const back = () => screen.queryByRole('button', { name: msg('conversation.backToBottom') });
    const nextStep = async (id: string, text: string) => {
      turns.push(answered(id, text));
      props['turns'] = [...turns];
      await frames();
      resize(layout.pane);
      await frames();
    };
    await nextStep('a3', 'Comparing');
    expect([layout.messageInView(), back()]).toEqual([expect.stringContaining('Comparing'), null]);
    layout.pane.dispatchEvent(new WheelEvent('wheel', { deltaY: -2000, bubbles: true }));
    layout.scrollTo(1);
    await frames();
    expect(layout.messageInView()).toContain('Reading');
    expect(back()).not.toBeNull();
    await nextStep('a4', 'Writing');
    expect(layout.messageInView()).toContain('Reading');
    back()!.click();
    await vi.advanceTimersByTimeAsync(1000);
    expect([layout.messageInView(), back()]).toEqual([expect.stringContaining('Writing'), null]);
    await nextStep('a5', 'Done');
    expect(layout.messageInView()).toContain('Done');
  });

  it('mounts only the steps around the view in a long run, and brings earlier ones in as the user scrolls up', async () => {
    const resize = watchSizes();
    const turns = Array.from({ length: 30 }, (_, index) => answered(`a${index + 1}`, `Step ${index + 1} output`));
    await show({ turns });
    const layout = stackMessages(document.body, { scroller: '[data-panel-content]', rows: '[data-row-key]' });
    resize(layout.pane);
    await frames();

    const mountedRows = () => [...document.querySelectorAll<HTMLElement>('[role="listitem"][data-row-key]')];
    const leadSpacerHeight = () =>
      Number.parseFloat(document.querySelector<HTMLElement>('.transcript-space')?.style.height ?? '0');

    expect(layout.messageInView()).toContain('Step 30 output');
    expect(mountedRows().length).toBeGreaterThan(0);
    expect(mountedRows().length).toBeLessThan(10);
    expect(document.querySelectorAll('.chat-row').length).toBeLessThan(10);
    expect(leadSpacerHeight()).toBeGreaterThan(0);

    layout.pane.dispatchEvent(new WheelEvent('wheel', { deltaY: -5000, bubbles: true }));
    layout.scrollTo(1);
    await frames();

    expect(layout.messageInView()).toContain('Step 1 output');
    expect(mountedRows().map((row) => row.getAttribute('data-row-key'))).toContain('a1');
  });

  it('asks for earlier steps when told to', async () => {
    const onLoadOlderMessages = vi.fn();
    await show({ turns: [answered('a1', 'Done')], hasMore: true, onLoadOlderMessages });
    screen.getByRole('button', { name: msg('conversation.loadOlder') }).click();
    expect(onLoadOlderMessages).toHaveBeenCalledTimes(1);
  });

  it('switches to another sub agent without leaving anything of the first behind', async () => {
    const props = await show({ turns: [answered('a1', 'First result')] });
    Object.assign(props, { member: member({ id: 'agent-2', prompt: 'Run the tests' }), turns: [answered('b1', 'Second result')] });
    await frames();
    expect(occurrences('First result') + occurrences('Find where the port is set')).toBe(0);
    expect(occurrences('Run the tests')).toBe(1);
    expect(occurrences('Second result')).toBe(1);
    Object.assign(props, { member: member({ id: 'agent-3', prompt: undefined }), turns: [asked('Clean up'), answered('c1', 'Third result')] });
    await frames();
    expect(occurrences('Second result') + occurrences('Run the tests')).toBe(0);
    expect([occurrences('Clean up'), occurrences('Third result')]).toEqual([1, 1]);
  });
});

describe('a sub agent without a conversation to show', () => {
  it('says that loading failed and still shows the output there is, without repeating it', async () => {
    await show({
      loadError: true,
      member: member({ suspendedReason: 'Rate limited', text: 'Rate limited', outputLines: ['line one', 'line two'] }),
    });
    const text = textOf(document.body);
    expect(text).toContain(msg('tasks.transcriptLoadError'));
    expect(occurrences('Rate limited')).toBe(1);
    expect(text).toContain('line one line two');
  });

  it.each([
    { name: 'a tool that printed nothing', extra: { kind: 'tool' }, shows: 'tools.output.empty', not: 'tools.output.waiting' },
    { name: 'output that is still being fetched', extra: { kind: 'tool', outputLoading: true }, shows: 'tools.output.waiting', not: 'tools.output.empty' },
    { name: 'a running task with output', extra: { kind: 'tool', status: 'running', phase: 'working', text: 'compiling' }, shows: 'conversation.working', not: 'conversation.requesting' },
    { name: 'a queued task', extra: { kind: 'tool', status: 'running', phase: 'queued', text: 'waiting' }, shows: undefined, not: 'conversation.working' },
  ])('tells $name apart', async ({ extra, shows, not }) => {
    await show({ member: member(extra as Partial<AgentMember>) });
    const text = textOf(document.body);
    expect(text).toContain(shows === undefined ? 'waiting' : msg(shows));
    expect(text).not.toContain(msg(not));
  });

  it('does not show the command again as the output of a shell task', async () => {
    await show({ member: member({ kind: 'bash', prompt: 'pnpm test', text: '$ pnpm test', outputLines: ['42 passed'] }) });
    expect(occurrences('pnpm test')).toBe(1);
    expect(document.body.textContent).toContain('42 passed');
  });

  it('shows a shell command to the letter', async () => {
    const command = 'grep "[port](src/port.ts)" README.md';
    await show({ member: member({ kind: 'bash', prompt: command, text: '', outputLines: ['1 match'] }) });
    expect(document.body.textContent).toContain(command);
  });
});

describe('a long task description', () => {
  const lines = (count: number) => {
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ lineHeight: '20px', overflowY: 'visible', getPropertyValue: () => '' } as unknown as CSSStyleDeclaration);
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(count * 20);
  };

  it('is folded, opens and folds again, and is folded for the next sub agent', async () => {
    lines(7);
    const props = await show();
    const toggle = () => screen.getByRole('button', { name: (name) => name === msg('tasks.expand') || name === msg('tasks.collapse') });
    const state = () => [textOf(toggle()), toggle().getAttribute('aria-expanded')];
    expect(state()).toEqual([msg('tasks.expand'), 'false']);
    toggle().click();
    await frames();
    expect(state()).toEqual([msg('tasks.collapse'), 'true']);
    toggle().click();
    await frames();
    expect(state()).toEqual([msg('tasks.expand'), 'false']);
    for (const next of [member({ prompt: 'Another long task' }), member({ id: 'agent-2', prompt: 'Another long task' })]) {
      toggle().click();
      props['member'] = next;
      await frames();
      expect(state()).toEqual([msg('tasks.expand'), 'false']);
    }
  });

  it.each([
    { does: 'opens it', name: 'tasks.expand', inView: 'Find where the port is set' },
    { does: 'folds it', name: 'tasks.collapse', inView: 'Find where the port is set' },
    { does: 'opens a step', name: 'thinking.panelTitle', inView: 'Where could it be?' },
  ])('leaves the view where it is when the user $does while the next step comes in below', async ({ name, inView }) => {
    lines(7);
    const resize = watchSizes();
    const thought: ChatTurn = { ...answered('a1', 'Reading'), blocks: [{ kind: 'thinking', thinking: 'Where could it be?' }, { kind: 'text', text: 'Reading', final: true }] };
    const turns = inView === 'Where could it be?' ? [thought] : [];
    const props = await show({ turns, running: true });
    const layout = stackMessages(document.body, { scroller: '[data-panel-content]', rows: '[data-row-key]' });
    if (name === 'tasks.collapse') screen.getByRole('button', { name: msg('tasks.expand') }).click();
    resize(layout.pane);
    await frames();
    expect(layout.messageInView()).toContain(inView);
    screen.getByRole('button', { name: containing(msg(name)) }).click();
    await frames();
    props['turns'] = [...turns, answered('a2', 'Found it')];
    await frames();
    resize(layout.pane);
    await frames();
    expect(document.body.textContent).toContain('Found it');
    expect(layout.messageInView()).toContain(inView);
  });

  it('is not folded when it fits, until the panel gets narrower or the task longer', async () => {
    const sizes: Array<(entries: never[]) => void> = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly changed: (entries: never[]) => void) {}
      observe(): void { sizes.push(this.changed); }
      unobserve(): void {}
      disconnect(): void {}
    });
    lines(6);
    const props = await show();
    const folded = () => screen.queryByRole('button', { name: msg('tasks.expand') }) !== null;
    expect(folded()).toBe(false);
    lines(7);
    for (const changed of sizes) changed([]);
    await frames();
    expect(folded()).toBe(true);
    lines(6);
    props['member'] = member({ prompt: 'A short task' });
    await frames();
    expect(folded()).toBe(false);
  });
});
