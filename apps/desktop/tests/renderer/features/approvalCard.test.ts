// @vitest-environment jsdom
import { reactive } from 'vue';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/markdown', () => import('./helpers/plainMarkdown'));

import { initClientApi } from '../../../src/renderer/client/client/api';
import { startKimiClient } from '../../../src/renderer/client/client/startKimiClient';
import { panelApiKey } from '../../../src/renderer/client/panel';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing';
import ApprovalCard from '../../../src/renderer/components/chat/ApprovalCard.vue';
import type { ApprovalBlock } from '../../../src/renderer/types';
import { cleanup, containing, getByRole, msg, press, render, screen, settle, textOf } from './helpers/dom';

const command: ApprovalBlock = { kind: 'shell', command: 'pnpm test' };
const plan: ApprovalBlock = { kind: 'plan_review', plan: 'Move the port to 9090', path: '/workspace/plan.md' };
const choice: ApprovalBlock = { ...plan, options: [{ label: 'Small steps', description: 'Safer' }, { label: 'All at once' }] };

const decide = vi.fn();
const openFile = vi.fn();

function show(block: ApprovalBlock, extra: Record<string, unknown> = {}) {
  const props = reactive<Record<string, unknown>>({ block, onDecide: decide, ...extra });
  render(ApprovalCard, () => props, { provide: [[panelApiKey as symbol as never, { openFile }]] });
  return props;
}
const key = (name: string, init: KeyboardEventInit = {}) =>
  document.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init }));
const button = (name: string) => screen.getByRole('button', { name: containing(name) }) as HTMLButtonElement;
const isFolded = (el: HTMLElement) => el.closest('[style*="height: 0px"]') !== null;
const comment = () => screen.getByRole('textbox') as HTMLTextAreaElement;
const write = (text: string) => {
  comment().value = text;
  comment().dispatchEvent(new Event('input', { bubbles: true }));
};

beforeAll(() => {
  initClientApi(createFakeKimiWebApi({}));
  startKimiClient();
});

beforeEach(() => {
  vi.useFakeTimers();
  decide.mockReset();
  openFile.mockReset();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('answering a request to run something', () => {
  it.each([
    { press: 'Enter', sends: { decision: 'approved' } },
    { press: '1', sends: { decision: 'approved' } },
    { press: '2', sends: { decision: 'approved', scope: 'session' } },
    { press: '3', sends: { decision: 'rejected' } },
    { press: 'Escape', sends: { decision: 'rejected' } },
  ])('with the $press key sends $sends', async ({ press: name, sends }) => {
    show(command);
    key(name);
    expect(decide.mock.calls).toEqual([[sends]]);
  });

  it.each([
    { label: msg('approval.approveSession'), sends: { decision: 'approved', scope: 'session' } },
    { label: msg('approval.reject'), sends: { decision: 'rejected' } },
  ])('with the $label button sends $sends', async ({ label, sends }) => {
    show(command);
    button(label).click();
    expect(decide.mock.calls).toEqual([[sends]]);
  });

  it('renders JavaScript approvals with the JavaScript title and no shell prompt', () => {
    show({ kind: 'shell', command: 'const a = 1;\na + 1', cwd: '/w', language: 'javascript' });
    expect(screen.getByText(msg('approval.title.javascript'))).toBeTruthy();
    expect(document.querySelector('.shell-cmd')?.textContent).toBe('const a = 1;\na + 1');
    cleanup();
    show(command);
    expect(document.querySelector('.shell-cmd')?.textContent).toBe('$ pnpm test');
  });

  it('ignores keys while the answer is on its way, and takes them again if it did not go through', async () => {
    const props = show(command);
    button(msg('approval.reject')).click();
    props.busy = true;
    await settle();
    expect(button(msg('approval.reject')).getAttribute('aria-busy')).toBe('true');
    for (const name of ['Enter', '1', '2', '3', '4', 'Escape']) key(name);
    expect(decide).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('textbox')).toBeNull();
    props.busy = false;
    await settle();
    expect(button(msg('approval.reject')).disabled).toBe(false);
    key('Enter');
    expect(decide).toHaveBeenLastCalledWith({ decision: 'approved' });
  });

  it('does not take keys meant for a text field or held with Shift', () => {
    show(command);
    const field = document.createElement('input');
    document.body.append(field);
    field.focus();
    key('1');
    field.remove();
    key('1', { shiftKey: true });
    key('Enter', { repeat: true });
    expect(decide).not.toHaveBeenCalled();
  });
});

describe('rejecting with a comment', () => {
  const start = async (block: ApprovalBlock) => {
    const props = show(block);
    key(block.kind === 'plan_review' ? '2' : '4');
    await vi.runAllTimersAsync();
    return props;
  };

  it('sends the trimmed comment with Enter, but not with Shift+Enter or while composing', async () => {
    await start(command);
    expect(document.activeElement).toBe(comment());
    write('  use the npm script  ');
    comment().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }));
    comment().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }));
    expect(decide).not.toHaveBeenCalled();
    expect(press(comment(), 'Enter').defaultPrevented).toBe(true);
    expect(decide.mock.calls).toEqual([[{ decision: 'rejected', feedback: 'use the npm script' }]]);
  });

  it('asks for a new version of a plan', async () => {
    await start(plan);
    write('keep the old port as well');
    button(msg('approval.feedbackSubmit')).click();
    expect(decide.mock.calls).toEqual([[{ decision: 'rejected', selectedLabel: 'Revise', feedback: 'keep the old port as well' }]]);
  });

  it('goes back to the choices with Escape without answering', async () => {
    await start(command);
    write('never mind');
    expect(press(comment(), 'a').defaultPrevented).toBe(false);
    expect(press(comment(), 'Escape').defaultPrevented).toBe(true);
    await vi.runAllTimersAsync();
    expect(decide).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(button(msg('approval.reject')).disabled).toBe(false);
  });

  it('goes back to the choices with its Cancel button without answering', async () => {
    await start(command);
    write('never mind');
    button(msg('approval.feedbackCancel')).click();
    await vi.runAllTimersAsync();
    expect(decide).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(button(msg('approval.reject')).disabled).toBe(false);
    key('4');
    await vi.runAllTimersAsync();
    expect(comment().value).toBe('');
  });
});

describe('reviewing a plan', () => {
  it.each([
    { block: plan, press: 'Enter', sends: [[{ decision: 'approved' }]] },
    { block: plan, press: '1', sends: [[{ decision: 'approved' }]] },
    { block: plan, press: '3', sends: [[{ decision: 'rejected', selectedLabel: 'Reject and Exit' }]] },
    { block: plan, press: 'Escape', sends: [[{ decision: 'rejected', selectedLabel: 'Reject and Exit' }]] },
    { block: choice, press: '2', sends: [[{ decision: 'approved', selectedLabel: 'All at once' }]] },
    { block: choice, press: '3', sends: [] },
    { block: choice, press: 'Enter', sends: [] },
  ])('with $block.options.length options, $press sends $sends', ({ block, press: name, sends }) => {
    show(block);
    key(name);
    expect(decide.mock.calls).toEqual(sends);
  });

  it('approves the option that was clicked, and offers no general approval next to the options', () => {
    show(choice);
    expect(screen.queryByRole('button', { name: containing(msg('approval.approvePlan')) })).toBeNull();
    button('Small steps').click();
    expect(decide.mock.calls).toEqual([[{ decision: 'approved', selectedLabel: 'Small steps' }]]);
  });

  it('opens the plan with the text under review', () => {
    show(plan);
    button('/workspace/plan.md').click();
    expect(openFile).toHaveBeenCalledExactlyOnceWith({ path: '/workspace/plan.md', content: 'Move the port to 9090' });
  });
});

describe('the buttons of a plan', () => {
  it.each([
    { label: msg('approval.approvePlan'), sends: { decision: 'approved' } },
    { label: msg('approval.rejectAndExit'), sends: { decision: 'rejected', selectedLabel: 'Reject and Exit' } },
  ])('with $label sends $sends', ({ label, sends }) => {
    show(plan);
    button(label).click();
    expect(decide.mock.calls).toEqual([[sends]]);
  });

  it('gives a long plan more room and takes it back', async () => {
    show(plan);
    button(msg('approval.expandPlan')).click();
    await settle();
    expect(document.querySelector('.expanded')).not.toBeNull();
    button(msg('approval.collapsePlan')).click();
    await settle();
    expect(document.querySelector('.expanded')).toBeNull();
    expect(decide).not.toHaveBeenCalled();
  });
});

describe('putting the request aside', () => {
  it('keeps what it is about in view, stops the keys, and comes back with a click', async () => {
    show(command);
    button(msg('question.minimize')).click();
    await vi.runAllTimersAsync();
    expect(textOf(document.body)).toContain('pnpm test');
    expect(screen.queryByRole('button', { name: containing(msg('approval.reject')) })).toBeNull();
    for (const name of ['Enter', '1', 'Escape']) key(name);
    expect(decide).not.toHaveBeenCalled();

    screen.getByText(msg('approval.title.shell')).click();
    await vi.runAllTimersAsync();
    key('Enter');
    expect(decide.mock.calls).toEqual([[{ decision: 'approved' }]]);
    expect(button(msg('approval.reject'))).toBeInstanceOf(HTMLButtonElement);
    expect(isFolded(button(msg('approval.reject')))).toBe(false);
  });

  it('stays open when it is brought back before it has folded away', async () => {
    show(command);
    button(msg('question.minimize')).click();
    await vi.advanceTimersByTimeAsync(100);
    expect(isFolded(screen.getByText('$ pnpm test'))).toBe(true);
    button(msg('question.expand')).click();
    await vi.advanceTimersByTimeAsync(1000);
    expect(button(msg('approval.approveSession')).disabled).toBe(false);
    expect(isFolded(button(msg('approval.approveSession')))).toBe(false);
  });

  it.each<{ block: ApprovalBlock; title: string; peek: string }>([
    { block: { kind: 'fileop', op: 'write', path: '/workspace/src/port.ts' }, title: 'Allow Kimi Code to write port.ts', peek: '/workspace/src/port.ts' },
    { block: { kind: 'fileop', op: 'chmod', path: '/workspace/run.sh' }, title: msg('approval.title.fileop'), peek: '/workspace/run.sh' },
    { block: { kind: 'url', url: 'https://example.com/a', method: 'GET' }, title: msg('approval.title.url'), peek: 'https://example.com/a' },
    { block: { kind: 'search', query: 'port 9090' }, title: msg('approval.title.search'), peek: 'port 9090' },
    { block: { kind: 'generic', summary: 'Send a mail' }, title: msg('approval.title.generic'), peek: 'Send a mail' },
    { block: plan, title: msg('approval.title.plan_review'), peek: '' },
  ])('names the request "$title $peek"', async ({ block, title, peek }) => {
    show(block);
    button(msg('question.minimize')).click();
    await vi.runAllTimersAsync();
    expect(textOf(document.body)).toBe([title, peek, msg('question.expand')].filter(Boolean).join(' '));
  });
});

describe('a browser action', () => {
  it('shows its exact parameters only when asked', async () => {
    show({ kind: 'browser', input: { action: 'click', ref: 'button-7' } });
    expect(document.body.textContent).not.toContain('button-7');
    screen.getByText(msg('approval.browserDetails')).click();
    await settle();
    expect(document.body.textContent).toContain('"ref": "button-7"');
    screen.getByText(msg('approval.browserDetails')).click();
    await settle();
    expect(document.body.textContent).not.toContain('button-7');
    expect(getByRole(document.body, 'button', { name: containing(msg('approval.reject')) })).toBeInstanceOf(HTMLButtonElement);
  });
});
