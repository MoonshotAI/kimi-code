// @vitest-environment jsdom
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { h, ref } from 'vue';

import { useAppDialogs, useRunningSendMode } from '../../../src/renderer/client/composables';
import { hostsStore } from '../../../src/renderer/client/stores';
import { appWorkspace, createFakeKimiWebApi, sessionWorktree } from '../../../src/renderer/client/testing';
import { DaemonApiError } from '../../../src/renderer/core/api';
import { liveComposerEditorFor } from '../../../src/renderer/editor/runtime';
import Composer, {
  type ComposerCommandPayload,
  type ComposerSteerPayload,
  type ComposerSubmitPayload,
} from '../../../src/renderer/features/composer/Composer.vue';
import { settle, useLiveUi } from '../support/liveUi';
import { within } from './helpers/dom';

const local = appWorkspace('local', { root: '/workspace' });
const remote = { ...appWorkspace('remote', { root: '/srv/project' }), hostId: 'devbox' };
const hostApi = createFakeKimiWebApi();
const search = deferred();
const sessionIds = [
  'default', 'shortcut', 'queued', 'mac', 'windows', 'commands', 'worktree', 'interrupt',
  'compact', 'compact-queue', 'menu', 'draft', 'mention',
] as const;
const ui = useLiveUi({
  workspaces: [local, remote],
  sessions: sessionIds.map(id => ({ id })),
  server: {
    getUiPreferences: async () => {
      throw new DaemonApiError({ code: 404, msg: 'Preferences are local', requestId: 'prefs' });
    },
    deviceApi: () => hostApi,
    suggestFiles: async () => {
      await search.promise;
      return { items: [], truncated: false };
    },
  },
});

afterEach(() => {
  const { runningSendTipVisible, dismissRunningSendTip } = useRunningSendMode();
  if (runningSendTipVisible.value) dismissRunningSendTip();
});

type Delivery =
  | ['steer', string]
  | ['submit', string, boolean | undefined]
  | ['command', string, ComposerCommandPayload['delivery']];

async function loadLocalPreference(queue: boolean) {
  if (queue) localStorage.setItem('kimi-web.running-send-mode', 'queue');
  else localStorage.removeItem('kimi-web.running-send-mode');
  ui.server.onConnectionChange(true);
  await settle();
}

async function openComposer(id: typeof sessionIds[number] | 'remote', options: {
  queue?: boolean;
  locale?: 'en' | 'zh';
  deferSubmitReset?: boolean;
} = {}) {
  const sent: Delivery[] = [];
  const interruptArmed = ref(false);
  ui.useLocale(options.locale ?? 'en');
  localStorage.removeItem('kimi-web.running-send-steer-tip-seen');
  await loadLocalPreference(options.queue ?? false);
  if (id === 'remote') {
    ui.server.onEvent({ type: 'hostsChanged', hosts: [{ id: remote.hostId, host: 'dev.example.test', status: 'ready' }] }, { sessionId: '' });
    await ui.openNewChat(remote.id);
  } else {
    await ui.openSession(id);
    if (id !== 'worktree') {
      ui.server.onAgentState?.(id, 'main', { status: 'running', compacting: false, planMode: false, swarmMode: false, towerMode: false });
    }
  }
  const { host } = await ui.mount(() => h(Composer, {
    interruptArmed: interruptArmed.value,
    deferSubmitReset: options.deferSubmitReset,
    onSubmit: ({ text, forceQueue }: ComposerSubmitPayload) => sent.push(['submit', text, forceQueue]),
    onSteer: ({ text }: ComposerSteerPayload) => sent.push(['steer', text]),
    onCommand: ({ cmd, delivery }: ComposerCommandPayload) => sent.push(['command', cmd, delivery]),
  }));
  const screen = within(host);
  const field = screen.getByRole('combobox', { name: /Message input|消息输入框/ });
  const tip = () => screen.queryAllByRole('status').find(el =>
    /运行中发送|Messages sent while running/.test(el.textContent ?? '') ||
    within(el).queryByRole('button', { name: /^(设置|Settings)$/ }),
  ) ?? null;
  async function type(text: string) {
    field.focus();
    const line = field.querySelector('p') ?? field;
    line.textContent = text;
    document.getSelection()?.collapse(line, line.childNodes.length);
    await settle();
    expect(field.textContent).toContain(text);
  }
  async function press(modifiers: KeyboardEventInit = {}) {
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...modifiers }));
    await settle();
  }
  async function send(text: string, modifiers: KeyboardEventInit = {}) {
    await type(text);
    await press(modifiers);
  }
  return { screen, field, tip, send, sent, press, type, interruptArmed };
}

it('steers by default while running, shows the tip once, and deep-links Settings to agent tab', async () => {
  const warning = vi.spyOn(console, 'warn');
  onTestFinished(() => { warning.mockRestore(); });
  const { field, tip, send, sent } = await openComposer('default', { locale: 'zh' });
  const { showSettings, settingsInitialTab, settingsHighlightKey } = useAppDialogs();
  expect(showSettings.value).toBe(false);
  expect(field.getAttribute('aria-placeholder')).toContain('输入会立即插入运行中的回合');
  expect(tip()).toBeNull();
  await send('改成用 TypeScript');
  expect(sent).toEqual([['steer', '改成用 TypeScript']]);
  expect(tip()?.textContent).toContain('运行中发送现默认立即插入当前回合');
  expect(localStorage.getItem('kimi-web.running-send-steer-tip-seen')).toBe('1');
  const settings = within(tip()!).getByRole('button', { name: '设置' });
  expect(settings.textContent).toBe('设置');
  settings.click();
  await settle();
  expect(tip()).toBeNull();
  expect(showSettings.value).toBe(true);
  expect(settingsInitialTab.value).toBe('agent');
  expect(settingsHighlightKey.value).toBe('running-send-mode');
  expect(warning).not.toHaveBeenCalled();
  showSettings.value = false;
  await settle();
  expect(settingsHighlightKey.value).toBeUndefined();
  await send('第二条引导');
  expect(sent).toEqual([['steer', '改成用 TypeScript'], ['steer', '第二条引导']]);
  expect(tip()).toBeNull();
});

it('queues with Mod+Enter while running in steer mode without triggering the tip', async () => {
  const { field, send, sent, tip } = await openComposer('shortcut');
  expect(field.getAttribute('aria-placeholder')).toContain('Enter to inject');
  await send('Queue this for the next turn', { metaKey: true });
  expect(sent).toEqual([['submit', 'Queue this for the next turn', true]]);
  expect(tip()).toBeNull();
});

it('queues on Enter and steers on Mod+Enter when set to queue mode', async () => {
  const { field, send, sent, tip } = await openComposer('queued', { queue: true });
  expect(field.getAttribute('aria-placeholder')).toContain('Press Enter to queue');
  await send('First queued item');
  expect(sent).toEqual([['submit', 'First queued item', true]]);
  expect(tip()).toBeNull();
  await send('Immediate steer item', { ctrlKey: true });
  expect(sent).toEqual([['submit', 'First queued item', true], ['steer', 'Immediate steer item']]);
});

it('formats the running steer placeholder Mod key as ⌘ on macOS and Ctrl on other platforms', async () => {
  const platform = vi.spyOn(navigator, 'platform', 'get');
  onTestFinished(() => { platform.mockRestore(); });
  platform.mockReturnValue('MacIntel');
  const mac = await openComposer('mac');
  expect(mac.field.getAttribute('aria-placeholder')).toContain('⌘+Enter to queue');
  platform.mockReturnValue('Win32');
  const win = await openComposer('windows');
  expect(win.field.getAttribute('aria-placeholder')).toContain('Ctrl+Enter to queue');
});

it('routes main-session prompt commands through running steer/queue modes while keeping /btw side-scoped', async () => {
  const { send, press, tip, sent } = await openComposer('commands');
  await send('/swarm inspect parallel');
  expect(sent).toEqual([['command', '/swarm inspect parallel', 'steer']]);
  expect(tip()).not.toBeNull();

  await send('/goal ship release', { metaKey: true });
  expect(sent.at(-1)).toEqual(['command', '/goal ship release', 'queue']);
  expect(sent).toHaveLength(2);
  await send('/btw check logs', { metaKey: true });
  expect(sent).toHaveLength(2);
  await press();
  expect(sent).toHaveLength(3);

  useRunningSendMode().setRunningSendMode('queue');
  await settle();
  expect(tip()).toBeNull();
  await send('/swarm queued swarm');
  expect(sent).toHaveLength(4);
  await send('/goal steered goal', { ctrlKey: true });
  expect(sent).toEqual([
    ['command', '/swarm inspect parallel', 'steer'],
    ['command', '/goal ship release', 'queue'],
    ['command', '/btw check logs', undefined],
    ['command', '/swarm queued swarm', 'queue'],
    ['command', '/goal steered goal', 'steer'],
  ]);
});

it('offers stop while the session worktree is being set up and still submits new messages', async () => {
  const { screen, send, sent } = await openComposer('worktree');
  const interrupt = () => screen.queryByRole('button', { name: 'Interrupt' });
  expect(interrupt()).toBeNull();
  await ui.changeSession('worktree', { worktree: sessionWorktree('running') });
  expect(interrupt()?.getAttribute('aria-label')).toBe('Interrupt');
  await send('one more thing');
  expect(sent).toEqual([['submit', 'one more thing', undefined]]);
  await ui.changeSession('worktree', { worktree: undefined });
  expect(interrupt()).toBeNull();
});

it('shows the host model setup pill and gates submit when the ready SSH host has no models', async () => {
  const { screen, send, sent } = await openComposer('remote');
  screen.getByRole('button', { name: 'Configure host models' });
  const dialogs = useAppDialogs();
  expect(dialogs.showSettings.value).toBe(false);
  await send('hello remote');
  expect(sent).toEqual([]);
  expect(dialogs.showSettings.value).toBe(true);
  expect(dialogs.settingsInitialTab.value).toBe('hosts');
  expect(hostsStore().focusHostId).toBe('devbox');
  dialogs.showSettings.value = false;
  await settle();
});

it('shows the ESC shortcut on the stop button when a second press would interrupt', async () => {
  const { screen, interruptArmed } = await openComposer('interrupt', { locale: 'zh' });
  expect(screen.getByRole('button', { name: '中断' }).textContent).not.toContain('ESC');
  interruptArmed.value = true;
  await settle();
  expect(screen.getByRole('button', { name: '再按一次 Esc 中断' }).textContent?.trim()).toBe('ESC');
});

it('submits /compact via Mod+Enter and Mod+S while running without steering or leaving commands', async () => {
  const { send, sent } = await openComposer('compact');
  await send('/compact keep decisions', { metaKey: true });
  expect(sent).toEqual([['command', '/compact keep decisions', undefined]]);
  await send('/compact', { key: 's', metaKey: true });
  expect(sent).toHaveLength(2);
  await send('/new', { metaKey: true });
  expect(sent).toEqual([
    ['command', '/compact keep decisions', undefined],
    ['command', '/compact', undefined],
  ]);
});

it('submits /compact via Mod+Enter while running in queue mode', async () => {
  const { send, sent, field } = await openComposer('compact-queue', { queue: true });
  expect(field.getAttribute('aria-placeholder')).toContain('Press Enter to queue');
  await send('/compact', { metaKey: true });
  expect(sent).toEqual([['command', '/compact', undefined]]);
});

it('submits /compact on the first Mod+Enter even while the slash menu is open', async () => {
  const { screen, type, press, sent } = await openComposer('menu');
  expect(liveComposerEditorFor('menu')).toBeDefined();
  await type('/compact');
  const menu = screen.getByRole('listbox');
  expect(within(menu).getByRole('option', { name: /compact/i }).getAttribute('aria-selected')).toBe('true');
  await press({ metaKey: true });
  expect(sent).toEqual([['command', '/compact', undefined]]);
  expect(screen.queryByRole('listbox')).toBeNull();
});

it('clears the /compact draft even when ordinary submissions defer clearing', async () => {
  const { send, sent, field } = await openComposer('draft', { deferSubmitReset: true });
  await send('/compact', { metaKey: true });
  expect(sent).toEqual([['command', '/compact', undefined]]);
  expect(field.textContent).toBe('');
  expect(liveComposerEditorFor('draft')?.getText()).toBe('');
});

it('keeps Enter from sending the unfinished token until results arrive', async () => {
  const { screen, type, press, sent } = await openComposer('mention');
  const searching = () => screen.queryAllByRole('status').some(el => el.textContent?.includes('Searching for “read”'));
  await type('@read');
  expect(searching()).toBe(true);
  expect(screen.queryAllByRole('option')).toHaveLength(0);
  await press();
  expect(sent).toEqual([]);
  await vi.waitFor(() => {
    expect(ui.sent('suggestFiles').map(([workspace, input]) => [workspace, input]))
      .toContainEqual(['local', expect.objectContaining({ query: 'read' })]);
  });
  await press();
  expect(sent).toEqual([]);
  search.resolve();
  await vi.waitFor(() => expect(searching()).toBe(false));
  await press();
  expect(sent).toEqual([['steer', '@read']]);
});
