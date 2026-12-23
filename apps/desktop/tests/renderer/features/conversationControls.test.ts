// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/markdown', () => import('./helpers/plainMarkdown'));

import { OpenInServiceKey } from '../../../src/renderer/client/contracts';
import { approvalsStore, sessionsStore } from '../../../src/renderer/client/stores';
import type { AppApprovalRequest, AppGoal } from '../../../src/renderer/core/api';
import { cleanup, containing, getByRole, msg, pointerDown, press, queryByRole, screen, settle, textOf } from './helpers/dom';
import { appSessionOf, eventually, exchange, openConversation, restoreLayout, stubBrowser, turnOf, userMessage } from './helpers/conversationRig';

const talk = [exchange(0, 'Which port does it use?', 'It listens on 8080.')];
const composer = (): HTMLElement => document.querySelector<HTMLElement>('[contenteditable="true"]')!;
const button = (name: string): HTMLButtonElement => screen.getByRole('button', { name }) as HTMLButtonElement;
const menuItem = (name: string): HTMLElement => screen.getByRole('menuitem', { name });
const openOptions = async () => {
  button(msg('header.options')).click();
  await settle();
};
const goalOf = (status: AppGoal['status']): AppGoal => ({
  goalId: 'g1', objective: 'Move every port', status, turnsUsed: 1, tokensUsed: 10, wallClockMs: 60_000,
  budget: { tokenBudget: null, remainingTokens: null, turnBudget: null, remainingTurns: null, wallClockBudgetMs: null, remainingWallClockMs: null, overBudget: false },
});
let writeText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;

beforeEach(() => {
  stubBrowser();
  writeText = vi.fn(async (_text: string) => {});
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'clipboard');
  restoreLayout();
});

describe('renaming the conversation from its header', () => {
  const start = async (updateSession = vi.fn(async () => ({}))) => {
    const rig = await openConversation({ turns: talk, session: { title: 'Old name' }, api: { updateSession } as never });
    await openOptions();
    menuItem(msg('header.renameSession')).click();
    await settle();
    const input = rig.host.querySelector<HTMLInputElement>('header input')!;
    const write = (value: string) => {
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    return { rig, input, write, updateSession };
  };

  it('starts from the current name and saves the new one with Enter', async () => {
    const { rig, input, write, updateSession } = await start();
    expect([input.value, document.activeElement]).toEqual(['Old name', input]);
    write('  New name ');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }));
    expect(updateSession).not.toHaveBeenCalled();
    press(input, 'Enter');
    await eventually(() => expect(textOf(rig.host.querySelector('header'))).toContain('New name'));
    expect(updateSession).toHaveBeenCalledWith(rig.sessionId, { title: 'New name' });
  });

  it.each(['   ', 'Old name '])('sends nothing when "%s" is left in the field', async (value) => {
    const { input, write, updateSession } = await start();
    write(value);
    input.dispatchEvent(new Event('blur'));
    await settle();
    expect(document.querySelector('header input')).toBeNull();
    expect(updateSession).not.toHaveBeenCalled();
    expect(textOf(document.querySelector('header'))).toContain('Old name');
  });
});

describe('the options of a conversation', () => {
  it('close with Escape, a click elsewhere or a second click on the button, without doing anything', async () => {
    await openConversation({ turns: talk });
    const closers = [
      () => press(document.activeElement!, 'Escape'),
      () => pointerDown(document.body),
      () => button(msg('header.options')).click(),
      () => window.dispatchEvent(new Event('resize')),
    ];
    for (const close of closers) {
      await openOptions();
      press(document.body, 'ArrowDown');
      pointerDown(menuItem(msg('header.forkSession')));
      await settle();
      expect(menuItem(msg('header.forkSession'))).toBeInstanceOf(HTMLElement);
      close();
      await eventually(() => expect(screen.queryByRole('menuitem', { name: msg('header.forkSession') })).toBeNull());
    }
    expect(writeText).not.toHaveBeenCalled();
  });

  it('copy the last answer or the id and mark only what was copied, until the clipboard refuses', async () => {
    const rig = await openConversation({ turns: talk });
    await openOptions();
    menuItem(msg('header.copyFinalSummary')).click();
    await eventually(() => expect(menuItem(msg('header.copied'))).toBeInstanceOf(HTMLElement));
    menuItem(msg('header.copySessionId')).click();
    await eventually(() => expect(screen.queryByRole('menuitem', { name: msg('header.copySessionId') })).toBeNull());
    expect(menuItem(msg('header.copyFinalSummary'))).toBeInstanceOf(HTMLElement);
    expect(writeText.mock.calls).toEqual([['It listens on 8080.'], [rig.sessionId]]);

    writeText.mockRejectedValueOnce(new Error('denied'));
    menuItem(msg('header.copyAll')).click();
    await eventually(() => expect(writeText).toHaveBeenCalledTimes(3));
    await settle();
    expect(screen.queryByRole('menuitem', { name: msg('header.copied') })).toBeNull();
  });

  it('pin, reload and archive exactly this conversation', async () => {
    const onTogglePin = vi.fn();
    const reloadSession = vi.fn(async (id: string) => appSessionOf(id));
    const archiveSession = vi.fn(async () => ({ archived: true as const }));
    const rig = await openConversation({ turns: talk, on: { onTogglePin }, api: { reloadSession, archiveSession } });
    const choose = async (name: string) => {
      await openOptions();
      menuItem(msg(name)).click();
      await eventually(() => expect(screen.queryByRole('menuitem', { name: msg('header.renameSession') })).toBeNull());
    };
    await choose('header.pinSession');
    expect(onTogglePin).toHaveBeenCalledExactlyOnceWith(rig.sessionId);
    await choose('header.reloadSession');
    await eventually(() => expect(reloadSession.mock.calls).toEqual([[rig.sessionId]]));
    await choose('header.archiveSession');
    await eventually(() => expect(archiveSession.mock.calls).toEqual([[rig.sessionId]]));
    await eventually(() => expect(sessionsStore().activeSessionId).not.toBe(rig.sessionId));
  });

  it('leave out what an archived conversation cannot do', async () => {
    await openConversation({ turns: talk, session: { archived: true } });
    await openOptions();
    expect(menuItem(msg('header.renameSession'))).toBeInstanceOf(HTMLElement);
    for (const name of ['header.pinSession', 'header.reloadSession', 'header.archiveSession']) {
      expect(screen.queryByRole('menuitem', { name: msg(name) })).toBeNull();
    }
  });
});

describe('opening the project in another application', () => {
  it('uses the suggested one, or another from the list, which then stays the choice', async () => {
    const open = vi.fn(async (_app: string, _target: { path: string }) => true);
    const catalog = vi.fn(async () => [{ id: 'finder', label: 'Finder' }, { id: 'editor', label: 'Editor' }]);
    await openConversation({ turns: talk, provide: [[OpenInServiceKey as never, { catalog, open, icon: () => '' }]] });
    const choose = async () => {
      button(msg('header.chooseOpenApp')).click();
      await settle();
    };
    const listed = () => screen.queryAllByRole('menuitem').map((item) => textOf(item));

    button(msg('header.openInApp', { app: 'Finder' })).click();
    expect(open.mock.calls).toEqual([['finder', { path: '/workspace' }]]);

    const closers = [
      () => press(document.body, 'Escape'),
      () => pointerDown(document.body),
      () => button(msg('header.chooseOpenApp')).click(),
      () => window.dispatchEvent(new Event('resize')),
    ];
    for (const close of closers) {
      await choose();
      expect(listed()).toEqual(expect.arrayContaining(['Finder', 'Editor']));
      close();
      await eventually(() => expect(listed()).toEqual([]));
    }
    expect(open).toHaveBeenCalledTimes(1);
    const reachesThePage = vi.fn();
    document.addEventListener('keydown', reachesThePage, { once: true });
    press(document.body, 'Escape');
    expect(reachesThePage).toHaveBeenCalledTimes(1);

    await choose();
    menuItem('Editor').click();
    await eventually(() => expect(listed()).toEqual([]));
    button(msg('header.openInApp', { app: 'Editor' })).click();
    expect(open.mock.calls.slice(1)).toEqual([['editor', { path: '/workspace' }], ['editor', { path: '/workspace' }]]);

    await choose();
    menuItem(msg('header.copyPath')).click();
    await eventually(() => expect(menuItem(msg('header.copied'))).toBeInstanceOf(HTMLElement));
    expect(writeText.mock.calls).toEqual([['/workspace']]);
    expect(open).toHaveBeenCalledTimes(3);
  });

  it('is not offered when there is none', async () => {
    await openConversation({ turns: talk });
    expect(screen.queryByRole('button', { name: msg('header.chooseOpenApp') })).toBeNull();
  });
});

describe('the goal of a conversation', () => {
  const pill = (status: string) => button(`${msg('status.goalLabel')} ${msg(status)}`);
  const open = async (status: AppGoal['status']) => {
    const updateSession = vi.fn(async () => ({}));
    const rig = await openConversation({ turns: talk, api: { updateSession } as never });
    rig.wire.onAgentGoal!(rig.sessionId, 'main', goalOf(status));
    await settle();
    return { rig, updateSession };
  };

  it('can be paused and resumed, and is put away once it is reached', async () => {
    const { rig, updateSession } = await open('active');
    pill('status.goalStatusActive').click();
    await settle();
    expect(document.body.textContent).toContain('Move every port');
    button(msg('status.goalPause')).click();
    expect(updateSession).toHaveBeenLastCalledWith(rig.sessionId, { goalControl: 'pause' });

    rig.wire.onAgentGoal!(rig.sessionId, 'main', goalOf('blocked'));
    await settle();
    expect(pill('status.goalStatusBlocked')).toBeInstanceOf(HTMLElement);
    expect(screen.queryByRole('button', { name: msg('status.goalPause') })).toBeNull();
    button(msg('status.goalResume')).click();
    expect(updateSession).toHaveBeenLastCalledWith(rig.sessionId, { goalControl: 'resume', towerMode: false });

    rig.wire.onAgentGoal!(rig.sessionId, 'main', goalOf('complete'));
    await eventually(() => expect(document.body.textContent).not.toContain('Move every port'));
    expect(screen.queryByRole('button', { name: containing(msg('status.goalLabel')) })).toBeNull();
    expect(updateSession).toHaveBeenCalledTimes(2);
  });

  it('opens above the composer and closes with Escape, a click elsewhere, its button or when the goal is gone', async () => {
    const { rig, updateSession } = await open('paused');
    const isOpen = () => queryByRole(document.body, 'button', { name: msg('status.goalResume') }) !== null;
    const interrupts = vi.fn();
    window.addEventListener('keydown', interrupts);
    const closers = [
      () => press(document.body, 'Escape'),
      () => pointerDown(document.querySelector('header')!),
      () => button(msg('tasks.closePanel')).click(),
      () => pill('status.goalStatusPaused').click(),
      () => rig.wire.onAgentGoal!(rig.sessionId, 'main', null),
    ];
    for (const close of closers) {
      pill('status.goalStatusPaused').click();
      await settle();
      expect(isOpen()).toBe(true);
      pointerDown(button(msg('status.goalResume')));
      await settle();
      expect(isOpen()).toBe(true);
      close();
      await eventually(() => expect(isOpen()).toBe(false));
    }
    window.removeEventListener('keydown', interrupts);
    expect(interrupts).not.toHaveBeenCalled();
    expect(updateSession).not.toHaveBeenCalled();
  });
});

describe('the list of steps', () => {
  it('counts what is done and lists every step', async () => {
    const rig = await openConversation({ turns: talk });
    rig.wire.onAgentTodos!(rig.sessionId, 'main', [
      { title: 'Find the port', status: 'done' }, { title: 'Change it', status: 'in_progress' }, { title: 'Run the tests', status: 'pending' },
    ]);
    await settle();
    button(`${msg('tasks.todoProgressTitle')} 1/3`).click();
    await settle();
    for (const step of ['Find the port', 'Change it', 'Run the tests']) expect(document.body.textContent).toContain(step);
    rig.wire.onAgentTodos!(rig.sessionId, 'main', []);
    await eventually(() => expect(document.body.textContent).not.toContain('Run the tests'));
  });
});

describe('the plan of a conversation', () => {
  it('stays at hand with the decision about it', async () => {
    const plan = {
      type: 'tool_call', item_id: 'plan-1', status: 'ended', outcome: 'completed', created_at: '2026-01-01T00:00:01.000Z', started_at: '2026-01-01T00:00:01.000Z',
      name: 'ExitPlanMode', display: { kind: 'plan_review', plan: 'Move every port to 9090', path: '/plans/ports.md', review: { state: 'approved' } },
    } as const;
    await openConversation({ turns: [...talk, turnOf(1, [userMessage('u1', 'Plan it'), plan])] });
    button(msg('status.planLabel')).click();
    await settle();
    const panel = document.body.textContent;
    expect(panel).toContain(msg('tools.plan.review.approved'));
    expect(screen.getByRole('button', { name: msg('tasks.openPanel') })).toBeInstanceOf(HTMLElement);
  });
});

describe('a request for approval', () => {
  const request = (approvalId: string, sessionId: string, command: string): AppApprovalRequest => ({
    approvalId, sessionId, toolCallId: `call-${approvalId}`, toolName: 'Bash', action: command, display: { kind: 'shell', command },
  });

  it('takes the place of the composer, is answered for this request only, and gives the composer back', async () => {
    let answer!: () => void;
    const respondApproval = vi.fn(() => new Promise<{ outcome: 'approved'; endedAt: string }>((resolve) => {
      answer = () => resolve({ outcome: 'approved', endedAt: '2026-01-01T00:00:07.000Z' });
    }));
    const rig = await openConversation({ turns: talk, api: { respondApproval }, props: { pendingApprovalActions: approvalsStore().pendingApprovalActions } });
    rig.pane.fillComposerDraft('unsent words');
    rig.startTurn(1, [userMessage('u1', 'Run it')]);
    rig.agentStatus({ permissionMode: 'manual' });
    await settle();
    button(msg('status.permissionManual')).click();
    await settle();
    expect(screen.getAllByRole('menuitemradio').length).toBeGreaterThan(1);
    rig.event({ type: 'approvalRequested', sessionId: rig.sessionId, approval: request('ap-1', rig.sessionId, 'pnpm test') });
    await settle();
    expect(document.body.textContent).toContain('$ pnpm test');
    expect(rig.pane.hasInsertableComposer()).toBe(false);
    await eventually(() => expect(document.querySelector('[role="menuitemradio"]')).toBeNull());

    const approve = () => getByRole(document.body, 'button', { name: containing(msg('approval.approveSession')) }) as HTMLButtonElement;
    const reject = () => getByRole(document.body, 'button', { name: containing(msg('approval.reject')) }) as HTMLButtonElement;
    expect(reject().disabled).toBe(false);
    approve().click();
    await settle();
    expect(respondApproval.mock.calls).toEqual([[rig.sessionId, 'ap-1', { decision: 'approved', scope: 'session' }]]);
    expect([approve().disabled, reject().disabled]).toEqual([true, true]);

    answer();
    await eventually(() => expect(document.body.textContent).not.toContain('$ pnpm test'));
    expect(rig.pane.hasInsertableComposer()).toBe(true);
    expect(textOf(composer())).toBe('unsent words');
  });

  it('says which sub agent is asking', async () => {
    const rig = await openConversation({ turns: talk });
    rig.startTurn(1, [userMessage('u1', 'Run it')]);
    rig.wire.onTask!(rig.sessionId, 'main', { taskId: 'task-1', kind: 'subagent', state: 'running', detached: false, description: 'Look for the port', agentId: 'agent-7' });
    rig.event({ type: 'approvalRequested', sessionId: rig.sessionId, approval: { ...request('ap-1', rig.sessionId, 'pnpm test'), agentId: 'agent-7' } });
    await eventually(() => expect(document.body.textContent).toContain(msg('approval.subagentBadge', { name: 'Look for the port' })));
  });
});

describe('a menu of the composer', () => {
  it.each(['add', 'model'])('is closed when a request takes its place: %s', async (which) => {
    const rig = await openConversation({ turns: talk });
    const opener = which === 'add' ? button(msg('composer.addMenu')) : getByRole(document.body, 'button', { name: containing('Thinking') });
    rig.startTurn(1, [userMessage('u1', 'Run it')]);
    await settle();
    opener.click();
    await settle();
    expect(opener.getAttribute('aria-expanded')).toBe('true');
    const approval = { approvalId: 'ap-1', sessionId: rig.sessionId, toolCallId: 'call-1', toolName: 'Bash', action: 'pnpm test', display: { kind: 'shell', command: 'pnpm test' } } as const;
    rig.event({ type: 'approvalRequested', sessionId: rig.sessionId, approval });
    await settle();
    expect(opener.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('writing from outside the composer', () => {
  it('adds quotes, paths and text to what is already there', async () => {
    const rig = await openConversation({ turns: talk });
    const additions = [
      () => rig.pane.fillComposerDraft('First line'),
      () => rig.pane.fillComposerDraft('Second line', 'append'),
      () => rig.pane.insertComposerPathMention('/workspace/src/port.ts', 'file'),
      () => rig.pane.insertComposerQuote('listens on 8080', 'is that right?'),
    ];
    for (const add of additions) {
      composer().blur();
      expect(add()).toBe(true);
      await settle();
      expect(document.activeElement).toBe(composer());
    }
    expect(composer().textContent).toMatch(/First line.*Second line.*port\.ts.*listens.*is that/s);
    expect(rig.pane.fillComposerDraft('Only this')).toBe(true);
    await settle();
    expect(textOf(composer())).toBe('Only this');
    composer().blur();
    expect(document.activeElement).not.toBe(composer());
    rig.pane.focusComposer();
    expect(document.activeElement).toBe(composer());
  });

  it('sends what was written with Enter', async () => {
    const onSubmit = vi.fn();
    const rig = await openConversation({ turns: talk, on: { onSubmit } });
    rig.pane.fillComposerDraft('Run the tests');
    await settle();
    press(composer(), 'Enter');
    await eventually(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ text: 'Run the tests' }));
  });

  it('keeps a file added to an earlier question that was called back with the arrow keys', async () => {
    const onSubmit = vi.fn();
    const rig = await openConversation({ turns: talk, on: { onSubmit } });
    rig.pane.fillComposerDraft('Run the tests');
    await settle();
    press(composer(), 'Enter');
    await eventually(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    rig.pane.clearComposerAfterDispatch();
    await settle();
    expect(textOf(composer())).toBe('');
    press(composer(), 'ArrowUp');
    await settle();
    expect(textOf(composer())).toBe('Run the tests');
    rig.pane.insertComposerPathMention('/workspace/src/port.ts', 'file');
    await settle();
    press(composer(), 'ArrowDown');
    await settle();
    expect(composer().textContent).toContain('Run the tests');
    expect(composer().textContent).toContain('port.ts');
  });

  it('is not sent, and not lost, while the project is not trusted', async () => {
    const onSubmit = vi.fn();
    const getWorkspaceTrust = vi.fn(async () => ({ trusted: false }));
    const rig = await openConversation({ turns: talk, on: { onSubmit }, session: { workspaceId: 'workspace-2', cwd: '/elsewhere' }, api: { getWorkspaceTrust } });
    await eventually(() => expect(getWorkspaceTrust).toHaveBeenCalled());
    await settle();
    rig.pane.fillComposerDraft('Run the tests');
    await settle();
    press(composer(), 'Enter');
    await eventually(() => expect(document.body.textContent).toContain(msg('workspace.trust.trustAction')));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(textOf(composer())).toBe('Run the tests');
  });
});

describe('choosing the project of a new conversation', () => {
  const chip = () => screen.getAllByRole('button').find((el) => el.getAttribute('aria-haspopup') === 'dialog' && textOf(el).includes('Workspace'))!;
  const dialog = () => screen.queryByRole('dialog', { name: msg('conversation.switchWorkspace') });

  it('works from the keyboard and leaves everything as it was with Escape', async () => {
    const onSelectWorkspace = vi.fn();
    await openConversation({ turns: [], on: { onSelectWorkspace } });
    chip().click();
    await settle();
    const search = getByRole(dialog()!, 'textbox') as HTMLInputElement;
    expect(document.activeElement).toBe(search);
    press(search, 'ArrowDown');
    expect(textOf(document.activeElement)).toContain('Workspace');
    expect(press(document.activeElement!, 'ArrowDown').defaultPrevented).toBe(true);
    expect(textOf(document.activeElement)).toContain('Elsewhere');
    expect(press(document.activeElement!, 'Escape').defaultPrevented).toBe(true);
    await settle();
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(chip());
    expect(onSelectWorkspace).not.toHaveBeenCalled();
  });

  it('on a phone finds a project by name, and offers to add one', async () => {
    const onSelectWorkspace = vi.fn();
    const onAddWorkspace = vi.fn();
    await openConversation({ turns: [], props: { mobile: true }, on: { onSelectWorkspace, onAddWorkspace } });
    chip().click();
    await settle();
    const sheet = () => screen.getByRole('listbox', { name: msg('conversation.switchWorkspace') });
    expect(getByRole(sheet(), 'option', { name: containing('Workspace') })).toBeInstanceOf(HTMLElement);
    const search = document.querySelector<HTMLInputElement>('input[type="search"]')!;
    search.value = 'else';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(queryByRole(sheet(), 'option', { name: containing('Workspace') })).toBeNull();
    getByRole(sheet(), 'option', { name: containing('Elsewhere') }).click();
    await settle();
    expect(onSelectWorkspace).toHaveBeenCalledExactlyOnceWith('workspace-2');

    chip().click();
    await settle();
    screen.getByRole('button', { name: containing(msg('conversation.addWorkspace')) }).click();
    expect(onAddWorkspace).toHaveBeenCalledTimes(1);
    expect(onSelectWorkspace).toHaveBeenCalledTimes(1);
  });
});

describe('stopping a running reply with Escape', () => {
  const again = () => screen.queryByRole('button', { name: msg('composer.interruptConfirm') }) !== null;
  const start = async () => {
    const onInterrupt = vi.fn();
    const rig = await openConversation({ turns: talk, on: { onInterrupt } });
    rig.startTurn(1, [userMessage('u1', 'Move it to 9090')]);
    await settle();
    return { rig, onInterrupt };
  };

  it('asks for a second press before it stops the reply', async () => {
    const { onInterrupt } = await start();
    press(document.body, 'Escape');
    await settle();
    expect(again()).toBe(true);
    expect(onInterrupt).not.toHaveBeenCalled();
    press(document.body, 'Escape');
    await settle();
    expect(onInterrupt).toHaveBeenCalledTimes(1);
    expect(again()).toBe(false);
  });

  it.each([
    { what: 'the options', open: openOptions, isOpen: () => screen.queryByRole('menuitem', { name: msg('header.forkSession') }) !== null },
    { what: 'the goal', open: async () => { button(`${msg('status.goalLabel')} ${msg('status.goalStatusPaused')}`).click(); await settle(); }, isOpen: () => screen.queryByRole('button', { name: msg('status.goalResume') }) !== null },
  ])('closes $what first, without counting that press', async ({ open, isOpen }) => {
    const { rig, onInterrupt } = await start();
    rig.wire.onAgentGoal!(rig.sessionId, 'main', goalOf('paused'));
    await settle();
    await open();
    expect(isOpen()).toBe(true);
    expect(press(document.body, 'Escape').defaultPrevented).toBe(true);
    await eventually(() => expect(isOpen()).toBe(false));
    expect(again()).toBe(false);
    press(document.body, 'Escape');
    await settle();
    expect(again()).toBe(true);
    expect(onInterrupt).not.toHaveBeenCalled();
  });

  it('does nothing once the reply is finished', async () => {
    const { rig, onInterrupt } = await start();
    rig.endTurn(1);
    await settle();
    press(document.body, 'Escape');
    press(document.body, 'Escape');
    await settle();
    expect(again()).toBe(false);
    expect(onInterrupt).not.toHaveBeenCalled();
  });
});
