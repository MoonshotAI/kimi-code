// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { authStore, configStore, goalStore, modelsStore, promptStore, sessionsStore } from '../../../src/renderer/client/stores';
import { appSession } from '../../../src/renderer/client/testing';
import { useConversations } from '../../../src/renderer/client/composables/useConversations';
import type { SessionContextSummary } from '../../../src/renderer/core/api';
import { closeComposer, eventually, field, installComposerBrowser, openComposer, pressKey, WORKSPACE } from './helpers/composerPage';
import { containing, getByRole, msg, press, screen, settle, textOf } from './helpers/dom';

beforeEach(() => installComposerBrowser());
afterEach(() => {
  closeComposer();
});

const AT = '2026-01-01T00:00:00.000Z';
const addButton = () => screen.getByRole('button', { name: msg('composer.addMenu') });
const openAddMenu = async (): Promise<void> => {
  addButton().click();
  await settle();
};
const addItem = (key: string) => screen.getByRole('menuitem', { name: (text) => text.startsWith(msg(key)) });
const pickAddItem = async (key: string): Promise<void> => {
  await openAddMenu();
  addItem(key).click();
  await menuClosed();
};
const menuClosed = () => eventually(() => expect(screen.queryByRole('menu')).toBeNull());
const focusedName = () => textOf(document.activeElement);
const placeholder = () => field().getAttribute('aria-placeholder');

describe('the Add menu', () => {
  it('moves with the arrow keys, wraps around, and closes on Escape without turning anything on', async () => {
    const page = await openComposer();
    await openAddMenu();
    const names = screen.getAllByRole('menuitem').map(textOf);
    expect(names).toEqual([
      `${msg('composer.addFiles')} ${msg('composer.addFilesDesc')}`,
      `${msg('status.goalLabel')} ${msg('composer.addGoalDesc')}`,
      `${msg('status.planLabel')} ${msg('composer.addPlanDesc')}`,
      `${msg('status.swarmLabel')} ${msg('composer.addSwarmDesc')}`,
    ]);
    expect(focusedName()).toBe(names[0]);

    expect(press(document.activeElement!, 'ArrowDown').defaultPrevented).toBe(true);
    expect(focusedName()).toBe(names[1]);
    press(document.activeElement!, 'ArrowUp');
    press(document.activeElement!, 'ArrowUp');
    expect(focusedName()).toBe(names[3]);
    press(document.activeElement!, 'ArrowDown');
    expect(focusedName()).toBe(names[0]);
    press(document.activeElement!, 'x');
    expect(focusedName()).toBe(names[0]);

    expect(press(document.activeElement!, 'Escape').defaultPrevented).toBe(true);
    await menuClosed();
    expect(document.activeElement).toBe(field());
    expect(addButton().getAttribute('aria-expanded')).toBe('false');
    expect(page.updateSession).not.toHaveBeenCalled();

    await openAddMenu();
    press(document.activeElement!, 'Tab');
    await menuClosed();
  });

  it.each([
    ['Tab', () => { press(document.activeElement!, 'Tab'); }],
    ['a click elsewhere', () => { document.body.click(); }],
    ['Escape in the message field', () => { press(field(), 'Escape'); }],
    ['a second click on the button', () => { addButton().click(); }],
  ])('closes on %s and leaves the message alone', async (_how, close) => {
    const page = await openComposer();
    page.composer.fillDraft('half a thought');
    await openAddMenu();
    close();
    await menuClosed();
    expect(textOf(field())).toBe('half a thought');
    expect(page.updateSession).not.toHaveBeenCalled();
    expect(page.on.submit).not.toHaveBeenCalled();
  });

  it('turns Swarm on for this session, does not turn it off when picked again, and turns it off from its chip', async () => {
    const page = await openComposer();
    await pickAddItem('status.swarmLabel');
    expect(page.updateSession.mock.calls).toEqual([[page.sessionId, { swarmMode: true, towerMode: false }]]);
    expect(document.activeElement).toBe(field());

    await pickAddItem('status.swarmLabel');
    expect(page.updateSession).toHaveBeenCalledTimes(1);

    screen.getByRole('button', { name: msg('status.swarmDismiss') }).click();
    await settle();
    expect(page.updateSession.mock.lastCall).toEqual([page.sessionId, { swarmMode: false }]);
    expect(screen.queryByRole('button', { name: msg('status.swarmDismiss') })).toBeNull();
  });

  it.each([
    ['status.towerLabel', 'status.towerDismiss', { tower: true }, { towerMode: true, swarmMode: false, planMode: false }, { towerMode: false }],
    ['status.pluginDevLabel', 'status.pluginDevDismiss', { ui_plugins: true }, { pluginDevMode: true }, { pluginDevMode: false }],
  ])('offers %s only where it is enabled and keeps the server in step', async (label, dismiss, flags, on, off) => {
    const plain = await openComposer();
    await openAddMenu();
    expect(screen.queryByRole('menuitem', { name: containing(msg(label)) })).toBeNull();
    plain.unmount();

    const page = await openComposer({ flags });
    await pickAddItem(label);
    expect(page.updateSession.mock.calls).toEqual([[page.sessionId, on]]);
    await pickAddItem(label);
    expect(page.updateSession).toHaveBeenCalledTimes(1);

    screen.getByRole('button', { name: msg(dismiss) }).click();
    await settle();
    expect(page.updateSession.mock.lastCall).toEqual([page.sessionId, off]);
    expect(screen.queryByRole('button', { name: msg(dismiss) })).toBeNull();
  });

  it('arms Plan or Goal for the next message, one at a time, and Backspace at the start leaves the mode', async () => {
    const page = await openComposer();
    await pickAddItem('status.planLabel');
    expect(placeholder()).toBe(msg('status.planPlaceholder'));
    const leave = () => screen.getByRole('button', { name: msg('status.workModeDismiss') });
    await eventually(() => expect(getComputedStyle(leave()).visibility).toBe('visible'));
    leave().click();
    await settle();
    expect(placeholder()).not.toBe(msg('status.planPlaceholder'));
    await pickAddItem('status.planLabel');
    expect(placeholder()).toBe(msg('status.planPlaceholder'));
    await pickAddItem('status.planLabel');
    expect(placeholder()).toBe(msg('status.planPlaceholder'));

    await pickAddItem('status.goalLabel');
    expect(placeholder()).toBe(msg('status.goalPlaceholder'));
    await pickAddItem('status.goalLabel');
    expect(placeholder()).toBe(msg('status.goalPlaceholder'));

    page.composer.fillDraft('ship');
    await settle();
    await pressKey('Backspace');
    expect(placeholder()).toBe(msg('status.goalPlaceholder'));

    page.composer.fillDraft('');
    await settle();
    await pressKey('Backspace', { shiftKey: true });
    expect(placeholder()).toBe(msg('status.goalPlaceholder'));
    expect((await pressKey('Backspace')).defaultPrevented).toBe(true);
    expect(placeholder()).not.toBe(msg('status.goalPlaceholder'));
    expect(placeholder()).not.toBe(msg('status.planPlaceholder'));

    await pickAddItem('status.planLabel');
    await pressKey('Backspace');
    expect(placeholder()).not.toBe(msg('status.planPlaceholder'));
  });

  it('switches from Goal to Plan without keeping both', async () => {
    await openComposer();
    await pickAddItem('status.goalLabel');
    await pickAddItem('status.planLabel');
    expect(placeholder()).toBe(msg('status.planPlaceholder'));
    await pressKey('Backspace');
    expect(placeholder()).not.toBe(msg('status.goalPlaceholder'));
  });

  it.each([
    ['next to it', 'inline', { reserved: { inline: '60px', block: '0px' }, hint: 'translate3d(70px, 10px, 0)' }],
    ['above it on a touch screen', 'block', { reserved: { inline: '0px', block: '23px' }, hint: 'translate3d(10px, 33px, 0)' }],
  ])('puts the Plan label at the start of the text and makes room %s', async (_where, lane, expected) => {
    const page = await openComposer();
    const style = document.createElement('style');
    style.textContent = `[data-work-mode] { margin: 2px 6px 3px 4px; --wm-pill-lane: ${lane}; }`;
    page.host.append(style);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect(this: HTMLElement) {
      if (this.tagName === 'P') return new DOMRect(110, 210, 300, 20);
      if (this.dataset.workMode !== undefined) return new DOMRect(0, 0, 50, 18);
      return new DOMRect(100, 200, 400, 60);
    });
    await pickAddItem('status.planLabel');
    const label = () => document.querySelector<HTMLElement>('[data-work-mode="plan"]')!;
    await eventually(() => expect(label().style.transform).toBe('translate3d(10px, 10px, 0)'));
    expect(getComputedStyle(label()).visibility).toBe('visible');
    const room = (direction: string) => field().style.getPropertyValue(`--wm-pill-${direction}-reserve`);
    expect({ inline: room('inline'), block: room('block') }).toEqual(expected.reserved);
    const hint = [...field().parentElement!.querySelectorAll<HTMLElement>('span')].find((el) => el.textContent === msg('status.planPlaceholder'))!;
    expect(hint.style.transform).toBe(expected.hint);

    await pressKey('Backspace');
    await eventually(() => expect(room('inline') + room('block')).toBe(''));
    expect(label()).toBeNull();
  });

  it('shows how much of a long menu is hidden, and nothing once the window is tall enough', async () => {
    const resized: Array<() => void> = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly changed: () => void) {}
      observe(target: Element): void { if (target === screen.queryByRole('menu')) resized.push(this.changed); }
      unobserve(): void {}
      disconnect(): void {}
    });
    let visible = 100;
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(() => visible);
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(400);
    await openComposer();
    await openAddMenu();
    const thumb = () => document.querySelector<HTMLElement>('.scroll-thumb')?.style;
    expect([thumb()?.top, thumb()?.height]).toEqual(['0px', '25px']);
    screen.getByRole('menu').scrollTop = 300;
    screen.getByRole('menu').dispatchEvent(new Event('scroll'));
    await settle();
    expect([thumb()?.top, thumb()?.height]).toEqual(['75px', '25px']);
    visible = 400;
    for (const changed of resized) changed();
    await settle();
    expect(thumb()).toBeUndefined();
    press(document.activeElement!, 'Escape');
    await menuClosed();
    await openAddMenu();
    expect(thumb()).toBeUndefined();
  });

  it('shows the running goal instead of arming a second one', async () => {
    const page = await openComposer();
    goalStore().goalBySession[page.sessionId] = { goalId: 'g1', objective: 'Ship it', status: 'active', turnsUsed: 1, tokensUsed: 0, wallClockMs: 0 } as never;
    await settle();
    await pickAddItem('status.goalLabel');
    expect(page.on.focusGoal).toHaveBeenCalledTimes(1);
    expect(placeholder()).not.toBe(msg('status.goalPlaceholder'));
  });

  it('takes a screenshot or opens the shortcut settings, whichever was clicked', async () => {
    const onCaptureScreenshot = vi.fn();
    const onConfigureScreenshotShortcut = vi.fn();
    await openComposer({ props: { onCaptureScreenshot, onConfigureScreenshotShortcut, screenshotShortcutKeys: ['Ctrl', 'Shift', '2'] } });
    await openAddMenu();
    expect(textOf(screen.getByRole('menuitem', { name: msg('shortcuts.edit') }))).toBe('Ctrl Shift 2');
    screen.getByRole('menuitem', { name: msg('shortcuts.edit') }).click();
    await menuClosed();
    expect(onConfigureScreenshotShortcut).toHaveBeenCalledTimes(1);
    expect(onCaptureScreenshot).not.toHaveBeenCalled();

    await pickAddItem('composer.addScreenshot');
    expect(onCaptureScreenshot).toHaveBeenCalledTimes(1);
    expect(onConfigureScreenshotShortcut).toHaveBeenCalledTimes(1);
  });
});

describe('the approval mode menu', () => {
  const pill = () => screen.getByRole('button', { name: msg('status.permissionManual') });

  it.each([
    ['status.permissionYolo', 'yolo'],
    ['status.permissionAuto', 'auto'],
  ])('tells the server when the user picks %s', async (label, permissionMode) => {
    const page = await openComposer();
    press(pill(), 'Enter');
    await settle();
    const options = screen.getAllByRole('menuitemradio');
    expect(options.map((option) => option.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
    screen.getByRole('menuitemradio', { name: containing(msg(label)) }).click();
    await menuClosed();
    expect(page.updateSession.mock.calls).toEqual([[page.sessionId, { permissionMode }]]);
  });

  it.each([
    ['macOS or Linux', '/home/me/.kimi-code', 'status.permissionManualDesc'],
    ['Windows', 'C:\\Users\\me\\.kimi-code', 'status.permissionManualDescWindows'],
    ['a server that has not answered yet', '', 'status.permissionManualDesc'],
  ])('says what Always Ask asks about when the server runs on %s', async (_system, homeDir, description) => {
    configStore().homeDir = homeDir;
    onTestFinished(() => { configStore().homeDir = ''; });
    await openComposer();
    press(pill(), 'Enter');
    await settle();
    expect(textOf(screen.getAllByRole('menuitemradio')[0]!)).toBe(`${msg('status.permissionManual')} ${msg(description)}`);
  });

  it('closes on a click elsewhere, Escape, or another menu, and keeps the mode', async () => {
    const page = await openComposer();
    for (const close of [() => { document.body.click(); }, () => { press(field(), 'Escape'); }, () => { pill().click(); }]) {
      pill().click();
      await settle();
      expect(screen.getAllByRole('menuitemradio')).toHaveLength(3);
      close();
      await menuClosed();
    }
    pill().click();
    await settle();
    addButton().click();
    await eventually(() => expect(screen.queryAllByRole('menuitemradio')).toHaveLength(0));
    expect(screen.getAllByRole('menuitem')).toHaveLength(4);
    expect(page.updateSession).not.toHaveBeenCalled();
  });
});

describe('the context card', () => {
  const summary = (id: string, used: number): SessionContextSummary => ({
    session_id: id,
    agent_id: 'main',
    captured_at: 0,
    tokens: { used, max: 200_000 },
    groups: [{ role: 'user', count: 3, tokens: used }],
  });
  const ring = () => screen.getByRole('button', { name: containing(' left of ') });
  const card = () => screen.getByRole('dialog', { name: msg('inspector.title') });
  const usage = { contextTokens: 50_000, contextLimit: 200_000 } as never;


  it('loads what fills the context and compacts it without touching the draft', async () => {
    const getSessionContextSummary = vi.fn(async (id: string) => summary(id, 50_000));
    const page = await openComposer({ session: { usage, mainTurnActive: true }, api: { getSessionContextSummary } });
    page.composer.fillDraft('unsent words');
    await settle();
    ring().click();
    await settle();
    expect(getSessionContextSummary.mock.calls[0]?.[0]).toBe(page.sessionId);
    expect(textOf(card())).toContain('25% used');
    expect(textOf(card())).toContain(msg('inspector.role.user'));

    getByRole(card(), 'button', { name: msg('inspector.compactContext') }).click();
    await eventually(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(page.on.command.mock.calls).toEqual([[{ cmd: '/compact', attachments: [], preserveDraft: true }]]);
    expect(textOf(field())).toBe('unsent words');
  });

  it('takes the place of an open menu and closes on a click elsewhere', async () => {
    await openComposer({ session: { usage }, api: { getSessionContextSummary: async (id) => summary(id, 50_000) } });
    const closesOnClickElsewhere = async () => {
      expect(textOf(card())).toContain('25% used');
      document.body.click();
      await eventually(() => expect(screen.queryByRole('dialog')).toBeNull());
    };
    ring().click();
    await settle();
    await closesOnClickElsewhere();
    await openAddMenu();
    ring().click();
    await menuClosed();
    await closesOnClickElsewhere();
  });

  it('says why the context could not be read, and reads it again for the next session', async () => {
    const getSessionContextSummary = vi.fn(async (id: string) => summary(id, 100_000));
    getSessionContextSummary.mockRejectedValueOnce(new Error('context is busy'));
    const page = await openComposer({ session: { usage }, api: { getSessionContextSummary } });
    ring().click();
    await settle();
    expect(textOf(screen.getByRole('alert'))).toBe('context is busy');

    sessionsStore().sessions = [...sessionsStore().sessions, appSession({ id: 'other', workspaceId: WORKSPACE, model: 'acme/atlas', usage })];
    sessionsStore().activeSessionId = 'other';
    await eventually(() => expect(screen.queryByRole('dialog')).toBeNull());
    ring().click();
    await settle();
    expect(getSessionContextSummary.mock.lastCall?.[0]).toBe('other');
    expect(textOf(card())).toContain('50% used');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(page.on.command).not.toHaveBeenCalled();
  });

  it('keeps a late failure of the session that was left out of the card of the next one', async () => {
    let failLate = (): void => {};
    let answer = (): void => {};
    const page = await openComposer({
      session: { usage },
      api: {
        getSessionContextSummary: (id: string) => id === 'other'
          ? new Promise((resolve) => { answer = () => resolve(summary(id, 100_000)); })
          : new Promise((_resolve, reject) => { failLate = () => reject(new Error('context is busy')); }),
      },
    });
    ring().click();
    await settle();
    sessionsStore().sessions = [...sessionsStore().sessions, appSession({ id: 'other', workspaceId: WORKSPACE, model: 'acme/atlas', usage })];
    sessionsStore().activeSessionId = 'other';
    await eventually(() => expect(screen.queryByRole('dialog')).toBeNull());
    ring().click();
    await settle();
    failLate();
    await settle();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(textOf(card())).not.toContain(msg('inspector.noContext'));
    answer();
    await settle();
    expect(textOf(card())).toContain('50% used');
    expect(page.on.command).not.toHaveBeenCalled();
  });
});

describe('the context card of a session that cannot be compacted now', () => {
  const usage = { contextTokens: 50_000, contextLimit: 200_000 } as never;
  const ring = () => screen.getByRole('button', { name: containing(' left of ') });


  it('keeps Compact disabled until the session has a message', async () => {
    const page = await openComposer({ session: { usage }, api: { getSessionContextSummary: async () => ({ session_id: 's', agent_id: 'main', captured_at: 0, tokens: { used: 0 }, groups: [] }) } });
    ring().click();
    await settle();
    const compact = screen.getByRole('button', { name: msg('inspector.compactContext') }) as HTMLButtonElement;
    expect(compact.disabled).toBe(true);
    expect(textOf(screen.getByRole('dialog'))).toContain(msg('inspector.noContext'));
    expect(page.on.command).not.toHaveBeenCalled();

    const { mainConversations } = useConversations();
    mainConversations.activate(page.sessionId, 'main');
    mainConversations.handleFrame(page.sessionId, 'main', {
      type: 'turns',
      has_more: false,
      turns: [{
        turn_id: 'turn-1', ordinal: 0, turn_number: 1, kind: 'agent', status: 'ended', outcome: 'completed', started_at: AT, steps: [],
        items: [{ type: 'user_message', item_id: 'item-1', status: 'ended', outcome: 'completed', created_at: AT, placement: 'opener', prompt_ids: ['p1'], origin: { kind: 'user' }, text: 'hello', attachments: [], skills: [] }],
      }],
    });
    await settle();
    expect(compact.disabled).toBe(false);
    mainConversations.forget(page.sessionId);
  });

  it('shows a compaction that waits for the turn and cancels exactly that one', async () => {
    const abortPrompt = vi.fn(async () => ({ aborted: true }));
    const page = await openComposer({
      session: { usage, mainTurnActive: true },
      api: { abortPrompt, getSessionContextSummary: async () => ({ session_id: 's', agent_id: 'main', captured_at: 0, tokens: { used: 0 }, groups: [] }) },
    });
    promptStore().setPendingCompaction(page.sessionId, { promptId: 'compact-7' } as never);
    await settle();
    expect(ring().getAttribute('aria-label')).toMatch(new RegExp(`^${msg('inspector.compactQueued')} · `));
    ring().click();
    await settle();
    screen.getByRole('button', { name: msg('inspector.compactQueued') }).click();
    await eventually(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(abortPrompt.mock.calls).toEqual([[page.sessionId, 'compact-7']]);
    expect(page.on.command).not.toHaveBeenCalled();
    expect(ring().getAttribute('aria-label')).not.toContain(msg('inspector.compactQueued'));
  });
});

describe('the model button', () => {
  it('shows the readable name of a model that the session stores without its provider', async () => {
    await openComposer({ session: { model: 'borea' } });
    expect(screen.getByRole('button', { name: containing('Borea') })).toBeDefined();
  });
});

describe('the model button when no model can be used', () => {
  it('leads a signed-out user without models to sign in', async () => {
    const page = await openComposer({ models: [], session: null });
    screen.getByRole('button', { name: msg('login.action') }).click();
    expect(page.on.login).toHaveBeenCalledTimes(1);
    expect(page.on.configureModel).not.toHaveBeenCalled();
  });

  it('leads a signed-in user without models to model setup', async () => {
    const page = await openComposer({ models: [], session: null });
    authStore().managedProviderStatus = 'authenticated';
    await settle();
    screen.getByRole('button', { name: msg('login.configureModelsAction') }).click();
    expect(page.on.configureModel).toHaveBeenCalledTimes(1);
    expect(page.on.login).not.toHaveBeenCalled();
  });

  it('lets the user choose a model for the new session when none is preset', async () => {
    await openComposer({ session: null, defaultModel: null });
    screen.getByRole('button', { name: msg('login.pickModelAction') }).click();
    await settle();
    getByRole(document.body, 'menuitemradio', { name: containing('Borea') }).click();
    document.body.click();
    await eventually(() => expect(screen.getByRole('button', { name: 'Borea' })).toBeDefined());
    expect(modelsStore().draftModel).toBe('acme/borea');
    expect(screen.queryByRole('button', { name: msg('login.pickModelAction') })).toBeNull();
  });
});

describe('the input size button', () => {
  const useSizeButton = async (key: string): Promise<void> => {
    const button = screen.getByRole('button', { name: msg(key) });
    button.focus();
    button.click();
    await settle();
  };

  it('opens the large input where Enter starts a new line, and sending makes it small again', async () => {
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(120);
    const page = await openComposer();
    page.composer.fillDraft('first line');
    await settle();
    await useSizeButton('composer.expandTitle');
    expect(document.activeElement).toBe(field());

    await pressKey('Enter');
    expect(page.on.submit).not.toHaveBeenCalled();
    page.composer.fillDraft('first line\nsecond line');
    await settle();
    await pressKey('Enter', { ctrlKey: true });
    expect(page.on.submit.mock.calls.map(([payload]) => payload.text)).toEqual(['first line\nsecond line']);
    expect(screen.getByRole('button', { name: msg('composer.expandTitle') })).toBeDefined();
    expect(screen.queryByRole('button', { name: msg('composer.collapseTitle') })).toBeNull();
  });

  it('is gone when only one line is left after the large input was closed', async () => {
    let height = 120;
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(() => height);
    const page = await openComposer();
    page.composer.fillDraft('first line\nsecond line');
    await settle();
    await useSizeButton('composer.expandTitle');
    height = 400;
    page.composer.fillDraft('first line');
    await settle();
    height = 20;
    await useSizeButton('composer.collapseTitle');
    expect(screen.queryByRole('button', { name: msg('composer.expandTitle') })).toBeNull();
    expect(textOf(field())).toBe('first line');
  });

  it('collapses on a second click and then Enter sends again', async () => {
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(120);
    const page = await openComposer();
    page.composer.fillDraft('short');
    await settle();
    await useSizeButton('composer.expandTitle');
    await pressKey('Enter');
    expect(page.on.submit).not.toHaveBeenCalled();
    page.composer.fillDraft('short');
    await settle();
    await useSizeButton('composer.collapseTitle');
    expect(document.activeElement).toBe(field());
    await pressKey('Enter');
    expect(page.on.submit).toHaveBeenCalledTimes(1);
  });
});

describe('the interrupt button', () => {
  it('is there only while the agent works', async () => {
    const page = await openComposer({ session: { mainTurnActive: true } });
    screen.getByRole('button', { name: msg('composer.interrupt') }).click();
    expect(page.on.interrupt).toHaveBeenCalledTimes(1);
    page.unmount();

    await openComposer();
    expect(screen.queryByRole('button', { name: msg('composer.interrupt') })).toBeNull();
  });
});

describe('the composer of a side chat', () => {
  it('offers only files, sends commands as plain text, and ignores Send on an empty field', async () => {
    const page = await openComposer({ props: { variant: 'side-chat' } });
    expect(screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual([
      msg('composer.addFilesDesc'),
      msg('composer.send'),
    ]);
    expect((screen.getByRole('button', { name: msg('composer.send') }) as HTMLButtonElement).disabled).toBe(true);
    await pressKey('Enter');
    expect(page.on.submit).not.toHaveBeenCalled();

    page.composer.fillDraft('  /plan the release  ');
    await settle();
    expect(screen.queryByRole('listbox')).toBeNull();
    await pressKey('Enter');
    expect(page.on.submit.mock.calls.map(([payload]) => payload.text)).toEqual(['/plan the release']);
    expect(page.on.command).not.toHaveBeenCalled();
    expect(textOf(field())).toBe('');
  });
});
