// @vitest-environment jsdom
import { MessageChannel, type MessagePort } from 'node:worker_threads';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PLUGIN_BRIDGE_JS } from '../../../../../packages/kap-server/src/services/plugins/pluginBridgeRuntime';
import {
  __resetUiPluginHostForTests,
  attachUiPluginPort,
  teardownUiPlugin,
  useUiPlugins,
  type PluginMessagePortLike,
} from '../../../src/renderer/client/plugins';
import { warningsStore } from '../../../src/renderer/client/stores';
import { closeComposer, dropFiles, eventually, field, installComposerBrowser, openComposer, pressKey } from './helpers/composerPage';
import { msg, queryAllByRole, screen, settle, textOf } from './helpers/dom';

interface PluginContext {
  commands: { register(command: { name: string; description: string; run(args: string): Promise<void> }): void };
  composer: {
    registerMention(source: {
      id: string;
      title: string;
      search(query: string): Promise<Array<{ id: string; label: string; meta?: string }>>;
      resolve(id: string): Promise<string>;
    }): void;
  };
}
interface Bridge {
  createKimiBridge(port: unknown, env: Record<string, unknown>): PluginContext;
}

const channels: MessageChannel[] = [];

function browserPort(port: MessagePort) {
  const wrapped = new Map<unknown, (data: unknown) => void>();
  return {
    postMessage: (message: unknown) => { port.postMessage(message); },
    addEventListener: (_type: string, listener: (event: { data: unknown }) => void) => {
      const forward = (data: unknown) => { listener({ data }); };
      wrapped.set(listener, forward);
      port.on('message', forward);
    },
    removeEventListener: (_type: string, listener: (event: { data: unknown }) => void) => {
      const forward = wrapped.get(listener);
      if (forward !== undefined) port.off('message', forward);
    },
    start: () => { port.start(); },
    close: () => { port.close(); },
  };
}

async function connectPlugin(pluginId: string, displayName: string): Promise<PluginContext> {
  const bridge = await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(PLUGIN_BRIDGE_JS, 'utf8').toString('base64')}`) as Bridge;
  const channel = new MessageChannel();
  channels.push(channel);
  const permissions = { scopes: ['commands:register' as const, 'mentions:register' as const] };
  attachUiPluginPort(
    { pluginId, displayName, version: '1.0.0', declaredPermissions: permissions, effectivePermissions: permissions },
    browserPort(channel.port1) as unknown as PluginMessagePortLike,
  );
  return bridge.createKimiBridge(browserPort(channel.port2), { pluginId, version: '1.0.0' });
}

beforeEach(() => {
  installComposerBrowser();
  __resetUiPluginHostForTests();
});
afterEach(async () => {
  for (const channel of channels.splice(0)) {
    channel.port1.close();
    channel.port2.close();
  }
  closeComposer();
  __resetUiPluginHostForTests();
  await settle();
  warningsStore().warnings = [];
});

const suggestFiles = async () => ({ truncated: false, items: [{ path: 'src/board.ts', name: 'board.ts', kind: 'file' as const, score: 1, matchPositions: [] }] });
const nameOf = (option: Element | undefined) => option?.querySelector('.slash-name, .mention-name')?.textContent;
const optionNames = () => queryAllByRole(document.body, 'option').map(nameOf);
const highlighted = () => queryAllByRole(document.body, 'option').filter((option) => option.getAttribute('aria-selected') === 'true').map(nameOf);
const backToMentions = async (): Promise<void> => {
  screen.getByRole('button', { name: msg('mention.backToMentions') }).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  await settle();
};
const pick = async (name: string): Promise<void> => {
  const found = queryAllByRole(document.body, 'option').find((option) => nameOf(option) === name);
  if (found === undefined) throw new Error(`No entry ${name} in ${optionNames().join(', ')}`);
  found.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  await settle();
};

describe('commands of a UI plugin in the composer', () => {
  const connectBoard = async (run: (args: string) => Promise<void>): Promise<void> => {
    const plugin = await connectPlugin('acme-board', 'Acme Board');
    plugin.commands.register({ name: 'board-sync', description: 'Sync the board', run });
    await eventually(() => expect(useUiPlugins().slashCommands.value).toHaveLength(1));
  };

  it('run from the / menu and from a typed line, even while the agent works, and are never sent to the agent', async () => {
    const run = vi.fn(async (_args: string) => {});
    const page = await openComposer({ session: { mainTurnActive: true } });
    await connectBoard(run);
    await page.type('/board');
    await eventually(() => expect(optionNames()).toContain('board-sync'));
    await pick('board-sync');
    await eventually(() => expect(run.mock.calls).toEqual([['']]));
    expect(textOf(field())).toBe('');

    page.composer.fillDraft('/board-sync sprint 12');
    await settle();
    await pressKey('Escape');
    await pressKey('Enter');
    await eventually(() => expect(run.mock.lastCall).toEqual(['sprint 12']));
    expect(textOf(field())).toBe('');
    page.composer.fillDraft('/board-sync again');
    await settle();
    await pressKey('Escape');
    await pressKey('Enter', { ctrlKey: true });
    await eventually(() => expect(run.mock.lastCall).toEqual(['again']));

    await pressKey('ArrowUp');
    expect(textOf(field())).toBe('/board-sync again');
    for (const sent of [page.on.submit, page.on.steer, page.on.command]) expect(sent).not.toHaveBeenCalled();
  });

  it('come back with ArrowUp together with the document they were given', async () => {
    const page = await openComposer({ api: { uploadFile: async ({ file, name = '' }) => ({ id: `id-${name}`, name, mediaType: file.type, size: file.size }) } });
    const run = vi.fn(async (_args: string) => {});
    await connectBoard(run);
    await page.type('/board-sync ');
    await dropFiles([new File(['x'], 'notes.txt', { type: 'text/plain' })]);
    await pressKey('Escape');
    await pressKey('Enter');
    await eventually(() => expect(run).toHaveBeenCalledTimes(1));
    expect(textOf(field())).toBe('notes.txt');
    await page.erase(0, page.text().length);
    await pressKey('ArrowUp');
    expect(textOf(field())).toBe('/board-sync notes.txt');
    await page.erase(0, '/board-sync'.length);
    await pressKey('Enter');
    expect(page.on.submit.mock.lastCall?.[0].attachments?.map((attachment) => attachment.fileId)).toEqual(['id-notes.txt']);
  });

  it('tell the user why they failed, from the menu and from a typed line', async () => {
    const page = await openComposer();
    await connectBoard(async (args) => { throw new Error(`The board is offline ${args}`.trim()); });
    await page.type('/board-sync');
    await eventually(() => expect(optionNames()).toContain('board-sync'));
    await pick('board-sync');
    const titles = () => warningsStore().warnings.map((warning) => warning.title);
    await eventually(() => expect(titles()).toEqual([expect.stringContaining('The board is offline')]));

    page.composer.fillDraft('/board-sync now');
    await settle();
    screen.getByRole('button', { name: (text) => text.startsWith(msg('composer.send')) }).click();
    await eventually(() => expect(titles()).toEqual([expect.anything(), expect.stringContaining('The board is offline now')]));
    expect(page.on.submit).not.toHaveBeenCalled();
  });
});

describe('mentions of a UI plugin in the composer', () => {
  const connectBoards = async (search: (query: string) => Promise<Array<{ id: string; label: string; meta?: string }>>) => {
    const plugin = await connectPlugin('acme-board', 'Acme Board');
    plugin.composer.registerMention({ id: 'tasks', title: 'Board tasks', search, resolve: async (id) => id });
    return plugin;
  };

  it('are searched in their own list, and the picked item goes into the message', async () => {
    const search = vi.fn(async (query: string) => [
      { id: 'task-1', label: 'Write tests', meta: 'Sprint 12' },
      { id: 'task-2', label: 'Fix login' },
    ].filter((task) => task.label.toLowerCase().includes(query)));
    const page = await openComposer({ api: { suggestFiles } });
    await connectBoards(search);
    await page.type('do @');
    await eventually(() => expect(optionNames()).toEqual(['Board tasks', 'board.ts']));
    await pressKey('Enter');
    await eventually(() => expect(optionNames()).toEqual(['Write tests', 'Fix login']));
    expect(textOf(queryAllByRole(document.body, 'option')[0])).toBe('Write tests Sprint 12');
    expect(screen.getByRole('button', { name: msg('mention.backToMentions') }).textContent).toContain('Board tasks');

    await page.type('login');
    await eventually(() => expect(optionNames()).toEqual(['Fix login']));
    expect(search.mock.calls).toEqual([[''], ['login']]);
    await pressKey('Tab');
    expect(textOf(field())).toBe('do Fix login');
    await pressKey('Enter');
    expect(page.on.submit.mock.lastCall?.[0].text).toMatch(/^do \[Fix login\]\(\S*plugins\/acme-board\/task-2\)$/);
  });

  it('show the matches of the latest words, whichever search answers first', async () => {
    const answers = new Map<string, (tasks: Array<{ id: string; label: string }>) => void>();
    const page = await openComposer({ api: { suggestFiles } });
    const plugin = await connectBoards((query) => new Promise((resolve) => { answers.set(query, resolve); }));
    await page.type('@');
    await eventually(() => expect(optionNames()).toEqual(['Board tasks', 'board.ts']));
    await pick('Board tasks');
    expect(screen.getByText(msg('mention.searching'))).toBeDefined();
    await page.type('log');
    await eventually(() => expect(answers.size).toBe(2));
    answers.get('log')!([{ id: 'task-2', label: 'Fix login' }, { id: 'task-3', label: 'Read the log' }]);
    await eventually(() => expect(optionNames()).toEqual(['Fix login', 'Read the log']));
    answers.get('')!([{ id: 'task-1', label: 'Write tests' }]);
    plugin.commands.register({ name: 'board-sync', description: 'Sync the board', run: async () => {} });
    await eventually(() => expect(useUiPlugins().slashCommands.value).toHaveLength(1));
    await settle();
    expect(optionNames()).toEqual(['Fix login', 'Read the log']);
    expect(screen.queryByText(msg('mention.searching'))).toBeNull();
  });

  it('keep the item reached with the arrow keys highlighted when the matches of new words arrive in another order', async () => {
    const answers = new Map<string, (tasks: Array<{ id: string; label: string }>) => void>();
    const page = await openComposer({ api: { suggestFiles } });
    await connectBoards((query) => new Promise((resolve) => { answers.set(query, resolve); }));
    await page.type('@');
    await eventually(() => expect(optionNames()).toEqual(['Board tasks', 'board.ts']));
    await pick('Board tasks');
    await eventually(() => expect(answers.size).toBe(1));
    const [tests, login, log] = ['Write tests', 'Fix login', 'Read the log'].map((label, index) => ({ id: `task-${index + 1}`, label }));
    answers.get('')!([tests!, login!, log!]);
    await eventually(() => expect(optionNames()).toEqual(['Write tests', 'Fix login', 'Read the log']));
    expect(highlighted()).toEqual(['Write tests']);
    await pressKey('ArrowDown');
    expect(highlighted()).toEqual(['Fix login']);
    await page.type('t');
    expect(highlighted()).toEqual(['Write tests']);
    await pressKey('ArrowDown');
    await pressKey('ArrowDown');
    expect(highlighted()).toEqual(['Read the log']);
    await eventually(() => expect(answers.size).toBe(2));
    answers.get('t')!([{ id: 'task-4', label: 'Test the board' }, log!, tests!]);
    await eventually(() => expect(optionNames()).toEqual(['Test the board', 'Read the log', 'Write tests']));
    expect(highlighted()).toEqual(['Read the log']);
    await pressKey('Tab');
    expect(textOf(field())).toBe('Read the log');
  });

  it('look the typed words up among the files only after the user goes back to them', async () => {
    const asked: string[] = [];
    const page = await openComposer({ api: { suggestFiles: async (_workspace, { query }) => {
      asked.push(query);
      return suggestFiles();
    } } });
    await connectBoards(async () => [{ id: 'task-1', label: 'Write tests' }]);
    await page.type('@');
    await eventually(() => expect(optionNames()).toEqual(['Board tasks', 'board.ts']));
    await pick('Board tasks');
    await eventually(() => expect(optionNames()).toEqual(['Write tests']));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await page.type('boa');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(asked).toEqual(['']);
    await backToMentions();
    await vi.advanceTimersByTimeAsync(1_000);
    vi.useRealTimers();
    expect(asked).toEqual(['', 'boa']);
    await eventually(() => expect(optionNames()).toEqual(['board.ts', 'Board tasks']));
    expect(textOf(field())).toBe('@boa');
  });

  it('never show the items of one list in another one that is still searching', async () => {
    const page = await openComposer({ api: { suggestFiles } });
    await connectBoards(async () => [{ id: 'task-1', label: 'Write tests' }]);
    const crew = await connectPlugin('acme-crew', 'Acme Crew');
    crew.composer.registerMention({ id: 'people', title: 'Crew', search: () => new Promise(() => {}), resolve: async (id) => id });
    await page.type('@');
    await eventually(() => expect(optionNames()).toEqual(['Board tasks', 'Crew', 'board.ts']));
    const openTasksThenLeave = async (leave: () => Promise<void> | void): Promise<void> => {
      await pick('Board tasks');
      await eventually(() => expect(optionNames()).toEqual(['Write tests']));
      await leave();
      await eventually(() => expect(optionNames()).toContain('Crew'));
      await pick('Crew');
      expect(optionNames()).toEqual([]);
      expect(screen.getByText(msg('mention.searching'))).toBeDefined();
    };
    await openTasksThenLeave(backToMentions);
    await backToMentions();
    await openTasksThenLeave(() => teardownUiPlugin('acme-board'));
  });

  it('go back to files with Backspace, show no match when the search fails, and leave when the plugin stops', async () => {
    const search = vi.fn(async (query: string) => {
      if (query !== '') throw new Error('offline');
      return [{ id: 'task-1', label: 'Write tests' }];
    });
    const page = await openComposer({ api: { suggestFiles } });
    await connectBoards(search);
    await page.type('@');
    await eventually(() => expect(optionNames()).toEqual(['Board tasks', 'board.ts']));
    await pick('Board tasks');
    await eventually(() => expect(optionNames()).toEqual(['Write tests']));
    await pressKey('Backspace');
    await eventually(() => expect(optionNames()).toEqual(['Board tasks', 'board.ts']));
    expect(textOf(field())).toBe('@');

    await pick('Board tasks');
    await eventually(() => expect(optionNames()).toEqual(['Write tests']));
    await page.type('x');
    await eventually(() => expect(screen.getByText(msg('mention.noMatch'))).toBeDefined());

    teardownUiPlugin('acme-board');
    await eventually(() => expect(screen.queryByRole('button', { name: msg('mention.backToMentions') })).toBeNull());
    expect(textOf(field())).toBe('@x');
  });
});
