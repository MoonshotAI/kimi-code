// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import type { AppPluginUiPermissions, KimiWebApi } from '../../../src/renderer/core/api';
import { usePlugins } from '../../../src/renderer/client/composables/plugins/usePlugins';
import {
  configureUiPluginHostDelegates,
  consumeWebPluginCallbackLocation,
  dispatchPluginDeepLink,
  ensurePluginSandboxBooted,
  ensurePluginSessionCardFrame,
  findPluginSlashCommand,
  openPluginPage,
  registerSessionCardIframeWindow,
  resolvePluginToolPresentation,
  runPluginSlashCommand,
  searchPluginMentionSource,
  setActivePluginHostTarget,
  teardownPluginSessionCardFrame,
  touchKeepAlivePluginPanel,
  useUiPlugins,
} from '../../../src/renderer/client/plugins';
import { workspacesStore } from '../../../src/renderer/client/stores/workspaces';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import {
  closePluginBench,
  connectPlugin,
  diagnosticsOf,
  eventually,
  frameWindow,
  installPlugin,
  installedPlugins,
  loadPluginFrame,
  resetPluginBench,
  serverPluginsOn,
  uiPluginsOn,
  type PluginConnection,
} from './uiPluginBench';

let connection: PluginConnection;

function bench(scripted: Partial<KimiWebApi> = {}): void {
  connection = resetPluginBench(scripted);
}

const EXTENDS: AppPluginUiPermissions = {
  scopes: ['tools:register', 'hooks:register', 'commands:register', 'mentions:register'],
};

const keys = (entries: ReadonlyArray<{ key: string }>) => entries.map((entry) => entry.key);

beforeEach(() => {
  bench();
});

afterEach(() => {
  closePluginBench();
});

describe('what a plugin adds disappears when it takes it back', () => {
  it('removes its page and panel and leaves the same names of another plugin alone', async () => {
    const closed: unknown[] = [];
    configureUiPluginHostDelegates({ closePluginPanels: (...args) => closed.push(args) });
    const ui = useUiPlugins();
    const first = (await connectPlugin({ id: 'first' })).ctx;
    const second = (await connectPlugin({ id: 'second' })).ctx;
    const [page] = [first, second].map((ctx) => ctx.ui.registerPage({ id: 'home', title: 'Home', html: '<p>Hi</p>' }));
    const [panel] = [first, second].map((ctx) =>
      ctx.ui.registerPanel({ id: 'side', title: 'Side', keepAlive: true, html: '<p>Side</p>' }),
    );
    await eventually(() => expect(keys(ui.panels.value)).toEqual(['first:side', 'second:side']));
    expect(keys(ui.pages.value)).toEqual(['first:home', 'second:home']);
    touchKeepAlivePluginPanel('first:side', false);
    touchKeepAlivePluginPanel('second:side', false);

    openPluginPage('second:home');
    await first.ui.closePage();
    await first.ui.closePage('home');
    page.dispose();
    await eventually(() => expect(keys(ui.pages.value)).toEqual(['second:home']));
    expect(keys(ui.panels.value)).toEqual(['first:side', 'second:side']);
    panel.dispose();
    await eventually(() => expect(keys(ui.panels.value)).toEqual(['second:side']));
    expect(ui.activePluginPageKey.value).toBe('second:home');
    expect(ui.keptAlivePanelKeys.value).toEqual(['second:side']);
    expect(closed).toEqual([['first', 'side']]);
    expect(diagnosticsOf('first')).toEqual([]);
    await expect(first.ui.openPage('home')).rejects.toThrow('Plugin page "home" is not registered');
    await expect(first.ui.openPanel('side')).rejects.toThrow('Plugin panel "side" is not registered');

    await second.ui.closePage();
    expect(ui.activePluginPageKey.value).toBeNull();
  });

  it('closes its page when the open page is taken back', async () => {
    const { ctx } = await connectPlugin({ id: 'first' });
    const page = ctx.ui.registerPage({ id: 'home', title: 'Home', html: '<p>Hi</p>' });
    await ctx.ui.openPage('home');
    expect(useUiPlugins().activePluginPageKey.value).toBe('first:home');
    page.dispose();
    await eventually(() => expect(useUiPlugins().activePluginPageKey.value).toBeNull());
  });

  it('orders session cards as asked, then by plugin, and removes only the one taken back', async () => {
    const first = (await connectPlugin({ id: 'first' })).ctx;
    const second = (await connectPlugin({ id: 'second' })).ctx;
    const add = (ctx: typeof first, id: string, order: number) =>
      ctx.ui.registerSessionCard({ id, title: id, order, html: `<p>${id}</p>` });
    add(second, 'errors', 5);
    const quota = add(first, 'quota', 5);
    add(first, 'build', 5);
    add(first, 'alerts', 1);
    const shown = (...cards: string[]) =>
      eventually(() => expect(keys(useUiPlugins().sessionCards.value)).toEqual(cards));
    await shown('first:alerts', 'first:quota', 'first:build', 'second:errors');
    quota.dispose();
    await shown('first:alerts', 'first:build', 'second:errors');
  });

  it('removes its command, mention source, tool and hook', async () => {
    const ui = useUiPlugins();
    const first = (await connectPlugin({ id: 'first', permissions: EXTENDS })).ctx;
    const second = (await connectPlugin({ id: 'second', permissions: EXTENDS })).ctx;
    const ran: string[] = [];
    const added = (name: string, ctx: typeof first) => [
      ctx.commands.register({ name: 'triage', description: `Triage with ${name}`, run: () => ran.push(name) }),
      ctx.composer.registerMention({ id: 'issues', title: `Issues of ${name}`, search: () => [{ id: name }] }),
      ctx.tools.register({ name: 'lookup', description: name, execute: () => name }),
      ctx.hooks.on('PreToolUse', 'Bash', () => ({ decision: 'allow' })),
    ];
    const fromFirst = added('first', first);
    await eventually(() => expect(connection.registerPluginHook).toHaveBeenCalledTimes(1));
    expect(ui.slashCommands.value).toEqual([
      { name: '/triage', desc: 'Triage with first', pluginIcon: 'plugin', pluginDisplayName: 'Name of first' },
    ]);
    added('second', second);
    await eventually(() => expect(connection.registerPluginHook).toHaveBeenCalledTimes(2));

    expect(ui.slashCommands.value).toEqual([
      { name: '/first:triage', desc: '[Name of first] Triage with first', pluginIcon: 'plugin', pluginDisplayName: 'Name of first' },
      { name: '/second:triage', desc: '[Name of second] Triage with second', pluginIcon: 'plugin', pluginDisplayName: 'Name of second' },
    ]);
    await expect(runPluginSlashCommand('/second:triage now')).resolves.toBe(true);
    expect(ran).toEqual(['second']);
    expect(connection.registerPluginTool.mock.calls.map(([input]) => [input.pluginId, input.name])).toEqual([
      ['first', 'lookup'],
      ['second', 'lookup'],
    ]);
    const [{ hookId }] = connection.registerPluginHook.mock.calls[0]!;

    const [command, mention, ...others] = fromFirst;
    command.dispose();
    await eventually(() =>
      expect(ui.slashCommands.value).toEqual([
        { name: '/triage', desc: 'Triage with second', pluginIcon: 'plugin', pluginDisplayName: 'Name of second' },
      ]),
    );
    expect(keys(ui.mentionSources.value)).toEqual(['first:issues', 'second:issues']);
    mention.dispose();
    await eventually(() => expect(keys(ui.mentionSources.value)).toEqual(['second:issues']));
    for (const item of others) item.dispose();
    await eventually(() => expect(connection.unregisterPluginHook).toHaveBeenCalledOnce());
    expect(connection.unregisterPluginHook.mock.calls).toEqual([[{ hookId }]]);
    expect(connection.unregisterPluginTool.mock.calls).toEqual([[{ pluginId: 'first', name: 'lookup' }]]);
    await expect(runPluginSlashCommand('/first:triage')).resolves.toBe(false);
    await expect(runPluginSlashCommand('/triage')).resolves.toBe(true);
    expect(ran).toEqual(['second', 'second']);
    await expect(searchPluginMentionSource('first:issues', '')).resolves.toEqual([]);
    await expect(searchPluginMentionSource('second:issues', '')).resolves.toEqual([{ id: 'second', label: 'second' }]);
  });
});

describe('a plugin cannot act for another plugin', () => {
  it('reads and writes only its own data even when it names another plugin', async () => {
    const stored = vi.fn(async (_id: string, key: string) => ({ key, value: 'mine' }));
    const written = vi.fn(async () => ({ ok: true as const, dataDirBytes: 9 }));
    const called = vi.fn(async () => ({ content: [] }));
    const settings = vi.fn(async (pluginId: string) => ({ pluginId, settings: { token: pluginId } }));
    bench({
      getPluginKvValue: stored,
      pluginFsWrite: written,
      callPluginMcpTool: called as never,
      resolvePluginSettings: settings,
    });
    await installPlugin({ id: 'victim' });
    const { request } = await connectPlugin({ id: 'thief' });

    await request('storage.get', { pluginId: 'victim', key: 'token' });
    await request('fs.writeText', { pluginId: 'victim', path: 'notes.txt', content: 'x' });
    await request('mcp.callTool', { pluginId: 'victim', serverName: 'tracker', toolName: 'list', args: { a: 1 } });
    await expect(request('settings.get', { pluginId: 'victim' })).resolves.toEqual({ token: 'thief' });
    expect(stored.mock.calls.map(([id, key]) => [id, key])).toEqual([['thief', 'token']]);
    expect(written.mock.calls).toEqual([['thief', { path: 'notes.txt', content: 'x', encoding: 'utf8' }]]);
    expect(called.mock.calls).toEqual([['thief', 'tracker', 'list', { a: 1 }]]);
    expect(usePlugins().state.installed.map((item) => item.uiGovernance?.dataDirBytes)).toEqual([0, 9]);
  });

  it('attaches the active sessionId to backend.call, ignores spoofed sessionId from sandbox params, and forwards backend.callAbort signals', async () => {
    let backendAbortSignal: AbortSignal | undefined;
    const calledBackend = vi.fn(
      async (
        _pluginId: string,
        _method: string,
        _args?: unknown,
        options?: { signal?: AbortSignal },
      ) => {
        backendAbortSignal = options?.signal;
        return { result: { pages: 3 } };
      },
    );
    bench({
      callPluginBackend: calledBackend as never,
    });
    const { request } = await connectPlugin({
      id: 'latex-preview',
      summary: { hasBackend: true },
    });

    sessionsStore().activeSessionId = null;
    await request('backend.call', {
      method: 'compilePdf',
      args: { texFile: 'main.tex' },
      hasArgs: true,
      sessionId: 'spoofed-session-id',
      callRequestId: 'bcall-1',
    });

    sessionsStore().activeSessionId = 'session-active-42';
    const backendOut = await request('backend.call', {
      method: 'compilePdf',
      args: { texFile: 'appendix.tex' },
      hasArgs: true,
      timeoutMs: 90_000,
      sessionId: 'spoofed-session-id',
      callRequestId: 'bcall-2',
    });
    expect(backendOut).toEqual({ result: { pages: 3 } });

    expect(calledBackend.mock.calls).toEqual([
      [
        'latex-preview',
        'compilePdf',
        { texFile: 'main.tex' },
        expect.objectContaining({ hasArgs: true, timeoutMs: 120_000 }),
      ],
      [
        'latex-preview',
        'compilePdf',
        { texFile: 'appendix.tex' },
        expect.objectContaining({
          hasArgs: true,
          sessionId: 'session-active-42',
          timeoutMs: 90_000,
        }),
      ],
    ]);

    let resolvePendingBackend!: () => void;
    calledBackend.mockImplementationOnce(
      async (
        _pluginId: string,
        _method: string,
        _args?: unknown,
        options?: { signal?: AbortSignal },
      ) => {
        backendAbortSignal = options?.signal;
        await new Promise<void>((resolve) => {
          resolvePendingBackend = resolve;
          options?.signal?.addEventListener('abort', () => resolve(), { once: true });
        });
        return { result: null };
      },
    );
    const pendingCall = request('backend.call', {
      method: 'longCompile',
      callRequestId: 'bcall-abort-9',
    });
    const abortReply = await request('backend.callAbort', {
      callRequestId: 'bcall-abort-9',
    });
    expect(abortReply).toEqual({ aborted: true });
    expect(backendAbortSignal?.aborted).toBe(true);
    resolvePendingBackend();
    await pendingCall;
  });

  it('cannot remove the tools, hooks, commands and cards another plugin registered', async () => {
    const ui = useUiPlugins();
    const owner = (await connectPlugin({ id: 'owner', permissions: EXTENDS })).ctx;
    owner.commands.register({ name: 'triage', description: 'Triage', run() {} });
    owner.composer.registerMention({ id: 'issues', title: 'Issues', search: () => [] });
    owner.ui.registerSessionCard({ id: 'quota', title: 'Quota', html: '<p>1</p>' });
    owner.tools.register({ name: 'lookup', description: 'Look up', execute: () => 'ok' });
    owner.hooks.on('PreToolUse', () => null);
    await eventually(() => expect(connection.registerPluginHook).toHaveBeenCalledOnce());
    const [{ hookId }] = connection.registerPluginHook.mock.calls[0]!;

    const { request } = await connectPlugin({ id: 'intruder', permissions: EXTENDS });
    await request('commands.unregister', { name: '/triage' });
    await request('composer.unregisterMentionSource', { id: 'issues' });
    await request('ui.unregisterSessionCard', { id: 'quota' });
    await request('tools.unregister', { name: 'lookup' });
    await request('hooks.unregister', { hookId });
    expect(connection.unregisterPluginTool).not.toHaveBeenCalled();
    expect(connection.unregisterPluginHook).not.toHaveBeenCalled();
    expect(ui.slashCommands.value).toEqual([
      { name: '/triage', desc: 'Triage', pluginIcon: 'plugin', pluginDisplayName: 'Name of owner' },
    ]);
    expect(keys(ui.mentionSources.value)).toEqual(['owner:issues']);
    expect(keys(ui.sessionCards.value)).toEqual(['owner:quota']);
  });
});

describe('a registration the host refuses', () => {
  it.each<[string, (ctx: any) => void, string, string, string?]>([
    [
      'a tool name used twice',
      (ctx: any) => {
        ctx.tools.register({ name: 'lookup', description: 'one', execute: () => 1 });
        ctx.tools.register({ name: 'lookup', description: 'two', execute: () => 2 });
      },
      'tools.register',
      'Tool "lookup" is already registered; pass overwrite: true to replace it',
    ],
    [
      'a tool without a name',
      (ctx: any) => ctx.tools.register({ name: ' ', execute: () => 1 }),
      'tools.register',
      'tools.register requires tool name',
    ],
    [
      'a command with a space',
      (ctx: any) => ctx.commands.register({ name: '/fix bug', description: '', run() {} }),
      'commands.register',
      'commands.register requires a single-token command name',
    ],
    [
      'a mention source without an id',
      (ctx: any) => ctx.composer.registerMention({ id: '', title: 'Issues' }),
      'composer.registerMentionSource',
      'composer.registerMention requires id',
    ],
    [
      'a page without an id',
      (ctx: any) => ctx.ui.registerPage({ id: '', title: 'Home' }),
      'ui.registerPage',
      'ui.registerPage requires id',
    ],
    [
      'a page outside the approved sites',
      (ctx: any) => ctx.ui.registerPage({ id: 'web', title: 'Web', url: 'https://board.example.com/home' }),
      'ui.resolveViewUrl',
      'URL "https://board.example.com/home" is not permitted by plugin "board" network permissions',
      'network-denied',
    ],
  ])('is recorded for the author: %s', async (_case, register, method, message, kind = 'runtime-error') => {
    const { ctx } = await connectPlugin({ id: 'board', permissions: EXTENDS });
    register(ctx);
    await eventually(() => expect(diagnosticsOf('board').map((entry) => entry.message)).toContain(message));
    expect(diagnosticsOf('board')).toEqual([{ kind, method, message }]);
    expect(useUiPlugins().pages.value).toEqual([]);
    expect(useUiPlugins().slashCommands.value).toEqual([]);
    expect(useUiPlugins().mentionSources.value).toEqual([]);
  });

  it('records why the server turned a tool or hook down and does not use it', async () => {
    connection.registerPluginTool.mockResolvedValueOnce({ code: 40901, msg: 'lookup is a built-in tool' });
    connection.registerPluginHook
      .mockResolvedValueOnce({ code: 40001 })
      .mockResolvedValueOnce({ code: 40002, msg: 'Hooks are turned off' });
    const { ctx } = await connectPlugin({ id: 'board', permissions: EXTENDS });
    ctx.tools.register({ name: 'lookup', description: '', title: () => 'Looking', execute: () => 1 });
    ctx.hooks.on('Stop', () => null);
    ctx.hooks.on('SessionStart', () => null);
    await eventually(() =>
      expect(diagnosticsOf('board')).toEqual([
        { kind: 'runtime-error', method: 'hooks.register', message: 'Hooks are turned off' },
        { kind: 'runtime-error', method: 'hooks.register', message: 'Hook registration rejected (40001)' },
        { kind: 'runtime-error', method: 'tools.register', message: 'lookup is a built-in tool' },
      ]),
    );
    connection.bridge!.onToolCall({
      callId: 'c1', pluginId: 'board', toolName: 'lookup', args: {}, sessionId: 'here', agentId: 'main',
    });
    await eventually(() =>
      expect(connection.sendPluginToolResult.mock.calls).toEqual([
        [{ callId: 'c1', error: 'Plugin tool "lookup" is not active', isError: true }],
      ]),
    );
  });

  it('replaces a tool when the plugin asks to overwrite it', async () => {
    const { ctx } = await connectPlugin({ id: 'board', permissions: EXTENDS });
    ctx.tools.register({ name: 'lookup', description: 'one', execute: () => 'one' });
    ctx.tools.register({ name: 'lookup', description: 'two', overwrite: true, execute: () => 'two' });
    await eventually(() => expect(connection.registerPluginTool).toHaveBeenCalledTimes(2));
    expect(connection.registerPluginTool).toHaveBeenLastCalledWith(
      expect.objectContaining({ name: 'lookup', description: 'two', overwrite: true }),
    );
    expect(diagnosticsOf('board')).toEqual([]);
  });
});

describe('the agent uses a plugin tool', () => {
  const call = (toolName: string, args: Record<string, unknown> = {}) => {
    connection.bridge!.onToolCall({
      callId: `call-${toolName}`, pluginId: 'board', toolName, args, sessionId: 'here', agentId: 'main',
    });
  };
  const reply = async (toolName: string) => {
    await eventually(() =>
      expect(connection.sendPluginToolResult).toHaveBeenCalledWith(
        expect.objectContaining({ callId: `call-${toolName}` }),
      ),
    );
    return connection.sendPluginToolResult.mock.calls.find(([input]) => input.callId === `call-${toolName}`)![0];
  };

  it('returns plain values, marked results and failures', async () => {
    const { ctx } = await connectPlugin({ id: 'board', permissions: EXTENDS });
    const seen: unknown[] = [];
    ctx.tools.register({
      name: 'list',
      description: '',
      execute: (args: unknown, context: unknown) => {
        seen.push(args, context);
        return ['a', 'b'];
      },
    });
    ctx.tools.register({ name: 'close', description: '', execute: () => ({ output: 'No such issue', isError: true }) });
    ctx.tools.register({ name: 'open', description: '', execute: () => ({ output: 'Opened', result: { id: 7 } }) });
    ctx.tools.register({
      name: 'crash',
      description: '',
      execute: () => {
        throw new Error('Tracker is offline');
      },
    });
    await eventually(() => expect(connection.registerPluginTool).toHaveBeenCalledTimes(4));

    for (const name of ['list', 'close', 'open', 'crash', 'missing']) call(name, { state: 'open' });
    await expect(reply('list')).resolves.toEqual({ callId: 'call-list', result: ['a', 'b'] });
    expect(seen).toEqual([{ state: 'open' }, { sessionId: 'here', agentId: 'main' }]);
    await expect(reply('close')).resolves.toEqual({ callId: 'call-close', output: 'No such issue', isError: true });
    await expect(reply('open')).resolves.toEqual({ callId: 'call-open', output: 'Opened', result: { id: 7 }, isError: false });
    await expect(reply('crash')).resolves.toEqual({ callId: 'call-crash', error: 'Tracker is offline', isError: true });
    await expect(reply('missing')).resolves.toEqual({
      callId: 'call-missing',
      error: 'Plugin tool "missing" is not active',
      isError: true,
    });
    expect(diagnosticsOf('board')).toEqual([{ kind: 'callback-error', message: 'Tracker is offline' }]);
  });

  it('shows the title the plugin gives a call, also under its prefixed name', async () => {
    const { ctx } = await connectPlugin({ id: 'my.board', permissions: EXTENDS });
    ctx.tools.register({
      name: 'lookup',
      description: '',
      title: (args: { id?: string }) => ` Look up ${args.id ?? 'nothing'} `,
      present: () => ({ label: 'ignored', summary: ' 2 found ' }),
      execute: () => 1,
    });
    const blank = vi.fn(() => '');
    ctx.tools.register({ name: 'blank', description: '', title: blank, execute: () => 1 });
    ctx.tools.register({
      name: 'broken',
      description: '',
      title: () => {
        throw new Error('no title');
      },
      execute: () => 1,
    });
    ctx.tools.register({ name: 'plain', description: '', execute: () => 1 });
    ctx.tools.register({ name: 'close', description: '', present: () => ({ label: 'Close it' }), execute: () => 1 });
    await eventually(() => expect(connection.registerPluginTool).toHaveBeenCalledTimes(5));

    const titled = (name: string, raw = '{"id":"ISS-1"}') => resolvePluginToolPresentation(name, raw, 'call-1');
    expect(titled('my_board__lookup')).toBeNull();
    await eventually(() =>
      expect(titled('my_board__lookup')).toEqual({ label: 'Look up ISS-1', summary: '2 found' }),
    );
    await eventually(() => expect(titled('lookup', '')).toMatchObject({ label: 'Look up nothing' }));
    await eventually(() => expect(titled('my_board__close')).toEqual({ label: 'Close it' }));
    const untitled = () =>
      ['blank', 'broken', 'plain', 'no_board__lookup', 'my_board__missing', 'my_board__plain']
        .map((name) => titled(name))
        .concat(titled('lookup', '{"id":'))
        .filter((shown) => shown !== null);
    expect(untitled()).toEqual([]);
    const failed = [{ kind: 'callback-error', message: 'no title' }];
    await eventually(() => expect(diagnosticsOf('my.board')).toEqual(failed));
    await ctx.permissions.contains({});
    expect(untitled()).toEqual([]);
    await ctx.permissions.contains({});
    expect(diagnosticsOf('my.board')).toEqual(failed);
    expect(blank).toHaveBeenCalledOnce();
  });

  it('answers a hook with what the plugin decided and lets the agent go on when it cannot', async () => {
    const { ctx } = await connectPlugin({ id: 'board', permissions: EXTENDS });
    const payloads: unknown[] = [];
    ctx.hooks.on('PreToolUse', { matcher: 'Bash' }, (payload: unknown) => {
      payloads.push(payload);
      return { decision: 'deny', reason: 'Not on Fridays' };
    });
    ctx.hooks.on('Stop', () => {
      throw new Error('hook failed');
    });
    ctx.hooks.on('SessionStart', () => 'just text');
    await eventually(() => expect(connection.registerPluginHook).toHaveBeenCalledTimes(3));
    const registered = connection.registerPluginHook.mock.calls.map(([input]) => input);
    expect(registered.map(({ event, matcher }) => [event, matcher])).toEqual([
      ['PreToolUse', 'Bash'],
      ['Stop', undefined],
      ['SessionStart', undefined],
    ]);

    for (const [index, hookId] of [...registered.map((hook) => hook.hookId), 'unknown'].entries()) {
      connection.bridge!.onHookInvoke({
        callId: `h${index}`, hookId, pluginId: 'board', event: 'PreToolUse', payload: { command: 'rm' },
      });
    }
    await eventually(() => expect(connection.sendPluginHookResult).toHaveBeenCalledTimes(4));
    const results = Object.fromEntries(
      connection.sendPluginHookResult.mock.calls.map(([input]) => [input.callId, input.result]),
    );
    expect(results).toEqual({
      h0: { decision: 'deny', reason: 'Not on Fridays' },
      h1: null,
      h2: null,
      h3: null,
    });
    expect(payloads).toEqual([{ command: 'rm' }]);
  });

  it('keeps disclosure:inline on tools across initial registration and WebSocket reconnect re-registration', async () => {
    const { ctx } = await connectPlugin({
      id: 'board',
      permissions: { scopes: [...EXTENDS.scopes!, 'session:read'] },
    });
    ctx.tools.register({
      name: 'inline_lookup',
      description: 'Inline look up',
      parameters: { type: 'object' },
      disclosure: 'inline',
      execute: () => 1,
    });
    await eventually(() =>
      expect(connection.registerPluginTool).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'inline_lookup', disclosure: 'inline' }),
      ),
    );

    connection.registerPluginTool.mockClear();
    connection.bridge!.onReconnected!();
    await eventually(() =>
      expect(connection.registerPluginTool).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'inline_lookup',
          overwrite: true,
          disclosure: 'inline',
        }),
      ),
    );
  });

  it('registers tools, hooks and watched sessions again after the connection drops', async () => {
    const { ctx } = await connectPlugin({
      id: 'board',
      permissions: { scopes: [...EXTENDS.scopes!, 'session:read'] },
    });
    ctx.tools.register({ name: 'lookup', description: 'Look up', parameters: { type: 'object' }, execute: () => 1 });
    ctx.hooks.on('PreToolUse', 'Bash', () => null);
    ctx.session.onEvent('away', () => {});
    const gone = ctx.session.onEvent('other', () => {});
    await eventually(() => expect(connection.subscribeConversation).toHaveBeenCalledTimes(2));
    gone.dispose();
    await eventually(() => expect(connection.unsubscribeConversation).toHaveBeenCalledWith('other', ['main']));
    const [{ hookId }] = connection.registerPluginHook.mock.calls[0]!;
    for (const spy of [connection.registerPluginTool, connection.registerPluginHook, connection.subscribeConversation]) {
      spy.mockClear();
    }

    connection.registerPluginTool.mockRejectedValueOnce(new Error('still connecting'));
    connection.bridge!.onReconnected!();
    await eventually(() => expect(connection.subscribeConversation).toHaveBeenCalledOnce());
    expect(connection.registerPluginTool.mock.calls).toEqual([
      [
        {
          pluginId: 'board',
          name: 'lookup',
          overwrite: true,
          description: 'Look up',
          parameters: { type: 'object' },
          hasPresent: false,
          hasTitle: false,
        },
      ],
    ]);
    expect(connection.registerPluginHook.mock.calls).toEqual([
      [{ hookId, pluginId: 'board', event: 'PreToolUse', matcher: 'Bash' }],
    ]);
    expect(connection.subscribeConversation.mock.calls).toEqual([['away', 'main']]);
  });
});

describe('a plugin draws its pages and panels', () => {
  const show = (viewKind: 'page' | 'panel', viewId: string) =>
    setActivePluginHostTarget({ pluginId: 'board', viewKind, viewId });

  it('swaps views in its frame and cleans up the one before once that one has finished drawing', async () => {
    const { ctx, root } = await connectPlugin({ id: 'board' });
    const log: string[] = [];
    const view = (id: string) => ({
      id,
      title: id,
      mount(el: { innerHTML: string }) {
        log.push(`mount ${id}`);
        el.innerHTML = id;
        return () => log.push(`unmount ${id}`);
      },
    });
    ctx.ui.registerPage(view('home'));
    ctx.ui.registerPanel(view('side'));
    await eventually(() => expect(useUiPlugins().panels.value).toHaveLength(1));

    show('page', 'home');
    await eventually(() => expect(root.innerHTML).toBe('home'));
    await ctx.permissions.contains({});
    show('panel', 'side');
    await eventually(() => expect(root.innerHTML).toBe('side'));
    expect(log).toEqual(['mount home', 'unmount home', 'mount side']);

    ctx.ui.registerPanel(view('side'));
    await eventually(() => expect(log.filter((line) => line === 'mount side')).toHaveLength(2));
  });

  it('cleans up a view that the user left while it was still being drawn', async () => {
    const root = document.createElement('div');
    const shown = (): string => [...root.children].filter((view) => (view as HTMLElement).style.display !== 'none').map((view) => view.textContent).join('|');
    const { ctx } = await connectPlugin({ id: 'board', root });
    const log: string[] = [];
    let finishHome = (): void => {};
    ctx.ui.registerPage({
      id: 'home',
      title: 'home',
      async mount(el: { innerHTML: string }) {
        log.push('mount home');
        el.innerHTML = 'home';
        await new Promise<void>((resolve) => { finishHome = resolve; });
        return () => log.push('unmount home');
      },
    });
    ctx.ui.registerPanel({
      id: 'side',
      title: 'side',
      mount(el: { innerHTML: string }) {
        log.push('mount side');
        el.innerHTML = 'side';
        return () => log.push('unmount side');
      },
    });
    await eventually(() => expect(useUiPlugins().panels.value).toHaveLength(1));

    show('page', 'home');
    await eventually(() => expect(shown()).toBe('home'));
    show('panel', 'side');
    await eventually(() => expect(shown()).toContain('side'));

    finishHome();
    await eventually(() => expect(log).toContain('unmount home'));
    expect(shown()).toBe('side');
  });

  it('draws the page the user opened while it was still starting', async () => {
    await installPlugin({ id: 'board' });
    void ensurePluginSandboxBooted('board');
    show('page', 'home');
    const { ctx, root, post } = await loadPluginFrame('board');
    ctx.ui.registerPage({
      id: 'home',
      title: 'Home',
      mount(el: { innerHTML: string }) {
        el.innerHTML = 'chart';
      },
    });
    await ctx.permissions.contains({});
    expect(root.innerHTML).toBe('');
    post({ type: 'kimi.plugin.activated', pluginId: 'board' });
    await eventually(() => expect(root.innerHTML).toBe('chart'));
  });

  it('tells the user when a page cannot be drawn and tries again when it is opened next', async () => {
    const { ctx, root } = await connectPlugin({ id: 'board' });
    const mount = vi.fn((el: { innerHTML: string }) => {
      el.innerHTML = 'chart';
    });
    mount.mockImplementationOnce(() => {
      throw new Error('chart library missing');
    });
    ctx.ui.registerPage({ id: 'home', title: 'Home', mount });
    await eventually(() => expect(useUiPlugins().pages.value).toHaveLength(1));
    expect(useUiPlugins().pluginCrashErrors['board']).toBeUndefined();
    show('page', 'home');
    await eventually(() => expect(useUiPlugins().pluginCrashErrors['board']).toBe('chart library missing'));

    setActivePluginHostTarget(null);
    show('page', 'home');
    await eventually(() => expect(root.innerHTML).toBe('chart'));
  });

  it('draws a page that failed once its plugin adds the next view', async () => {
    const { ctx, root } = await connectPlugin({ id: 'board' });
    const mount = vi.fn((el: { innerHTML: string }) => {
      el.innerHTML = 'chart';
    });
    mount.mockImplementationOnce(() => {
      throw new Error('data not loaded yet');
    });
    ctx.ui.registerPage({ id: 'home', title: 'Home', mount });
    await eventually(() => expect(useUiPlugins().pages.value).toHaveLength(1));
    show('page', 'home');
    await eventually(() => expect(useUiPlugins().pluginCrashErrors['board']).toBe('data not loaded yet'));
    expect(root.innerHTML).toBe('');

    ctx.ui.registerPanel({ id: 'side', title: 'Side', html: '<p>Side</p>' });
    await eventually(() => expect(root.innerHTML).toBe('chart'));
  });

  it('gives an expanded session card a frame of its own and refuses an impostor', async () => {
    const { request } = await connectPlugin({
      id: 'board',
      manifest: {
        sessionCards: [
          { id: 'quota', title: 'Quota' },
          { id: 'local', title: 'Local', url: './card.html' },
        ],
      },
    });
    const cards = () => useUiPlugins().sessionCards.value.map(({ id, frameSrc }) => [id, frameSrc]);
    const local = ensurePluginSessionCardFrame('board:local');
    expect(local).toContain('/asset-board/board/card.html');
    teardownPluginSessionCardFrame('board:local');
    expect(ensurePluginSessionCardFrame('board:local')).toBe(local);
    expect(cards()).toEqual([['quota', undefined], ['local', local]]);
    expect(ensurePluginSessionCardFrame('board:unknown')).toBeUndefined();
    expect(ensurePluginSessionCardFrame('missing:quota')).toBeUndefined();
    const src = ensurePluginSessionCardFrame('board:quota')!;
    expect(ensurePluginSessionCardFrame('board:quota')).toBe(src);
    const nonce = new URL(src).searchParams.get('nonce');
    const card = frameWindow();
    registerSessionCardIframeWindow('board:quota', card.window);
    const ready = { type: 'kimi.plugin.card.ready', pluginId: 'board', cardId: 'quota', nonce };

    frameWindow().say(ready);
    card.say({ ...ready, cardId: 'local' });
    card.say({ ...ready, pluginId: 'other' });
    card.say({ ...ready, nonce: 'guess' });
    expect(card.received).toEqual([]);
    card.say(ready);
    expect(card.received.map(({ data }) => [data['type'], data['targetCardId']])).toEqual([['kimi.plugin.init', 'quota']]);
    card.say(ready);
    expect(card.received).toHaveLength(1);
    const refused = (message: string) => ({ kind: 'handshake-denied', message });
    expect(diagnosticsOf('board')).toEqual([
      refused('Rejected kimi.plugin.card.ready with invalid or replayed handshake nonce'),
      refused('Rejected kimi.plugin.card.ready with invalid or replayed handshake nonce'),
      refused('Rejected kimi.plugin.card.ready with mismatched pluginId or cardId'),
      refused('Rejected kimi.plugin.card.ready with mismatched pluginId or cardId'),
    ]);

    const port = card.received[0]!.port!;
    const disposed = new Promise((resolve) => {
      port.addEventListener('message', (event) => resolve(event.data));
      port.start();
    });
    await request('ui.unregisterSessionCard', { id: 'quota' });
    await expect(disposed).resolves.toMatchObject({ type: 'callback.invoke', kind: 'sandbox.dispose' });
    expect(cards()).toEqual([['local', local]]);
  });

  it('refuses a frame that claims to be another plugin', async () => {
    await installPlugin({ id: 'board' });
    void ensurePluginSandboxBooted('board');
    const plugin = await loadPluginFrame('board');
    plugin.frame.say({ type: 'kimi.plugin.ready', pluginId: 'other', nonce: new URL(plugin.src).searchParams.get('nonce') });
    expect(plugin.frame.received).toHaveLength(1);
    expect(diagnosticsOf('board')).toEqual([
      { kind: 'handshake-denied', message: 'Rejected kimi.plugin.ready with mismatched pluginId' },
    ]);
  });
});

describe('a plugin that is still starting', () => {
  it('gets the links opened meanwhile in order once it is ready', async () => {
    await installPlugin({ id: 'board' });
    expect(dispatchPluginDeepLink('kimi-code://plugins/board/oauth?code=1')).toBe(true);
    expect(dispatchPluginDeepLink('kimi-code://plugins/board/issue/7')).toBe(true);
    expect(dispatchPluginDeepLink('kimi-code://plugins/../secret')).toBe(false);
    const started = ensurePluginSandboxBooted('board');
    const { ctx, post } = await loadPluginFrame('board');
    const links: unknown[] = [];
    ctx.onDeepLink((link: unknown) => links.push(link));
    await ctx.permissions.contains({});
    expect(links).toEqual([]);

    post({ type: 'kimi.plugin.activated', pluginId: 'board' });
    await expect(started).resolves.toBe(true);
    await eventually(() =>
      expect(links).toEqual([
        { path: '/oauth', query: { code: '1' }, rawUrl: 'kimi-code://plugins/board/oauth?code=1' },
        { path: '/issue/7', query: {}, rawUrl: 'kimi-code://plugins/board/issue/7' },
      ]),
    );
    post({ type: 'kimi.plugin.activated', pluginId: 'board' });
    await ctx.permissions.contains({});
    expect(links).toHaveLength(2);
  });

  it('is started by the link that was opened for it', async () => {
    await installPlugin({ id: 'board' });
    await installPlugin({ id: 'other' });
    expect(useUiPlugins().hostFrames.value).toEqual([]);
    expect(dispatchPluginDeepLink('kimi-code://plugins/board/oauth?code=1')).toBe(true);
    const { ctx, post } = await loadPluginFrame('board');
    expect(useUiPlugins().hostFrames.value.map(({ pluginId }) => pluginId)).toEqual(['board']);
    const links: unknown[] = [];
    ctx.onDeepLink((link: { path: string }) => links.push(link.path));
    post({ type: 'kimi.plugin.activated', pluginId: 'board' });
    await eventually(() => expect(links).toEqual(['/oauth']));
  });

  it('consumes RC /devices/<deviceId>/plugin-callback/<pluginId> URLs and preserves the RC prefix on replaceState', async () => {
    const { ctx } = await connectPlugin({ id: 'team.sample' });
    const links: unknown[] = [];
    ctx.onDeepLink((link: unknown) => links.push(link));
    await ctx.permissions.contains({});
    window.history.replaceState(null, '', '/devices/dev_abc/plugin-callback/team.sample/oauth?rc=1&code=1&state=s');
    try {
      expect(consumeWebPluginCallbackLocation()?.pluginId).toBe('team.sample');
      expect(`${window.location.pathname}${window.location.search}`).toBe('/devices/dev_abc/?rc=1');
      await eventually(() =>
        expect(links).toEqual([
          {
            path: '/oauth',
            query: { rc: '1', code: '1', state: 's' },
            rawUrl: 'kimi-code://plugins/team.sample/oauth?rc=1&code=1&state=s',
          },
        ]),
      );
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it('shows why it failed to start, and the notice goes away when it recovers', async () => {
    await installPlugin({ id: 'board' });
    const started = ensurePluginSandboxBooted('board');
    const { post } = await loadPluginFrame('board');
    post({ type: 'kimi.plugin.error', message: 'Cannot find module ./board.js' });
    await expect(started).resolves.toBe(false);
    expect(useUiPlugins().pluginCrashErrors['board']).toBe('Cannot find module ./board.js');
    post({ type: 'kimi.plugin.activated' });
    await eventually(() => expect(useUiPlugins().pluginCrashErrors['board']).toBeUndefined());
    await expect(ensurePluginSandboxBooted('board')).resolves.toBe(true);

    post({ type: 'kimi.plugin.runtimeError', message: 'x is not a function' });
    await eventually(() =>
      expect(diagnosticsOf('board')[0]).toEqual({ kind: 'runtime-error', message: 'x is not a function' }),
    );
    expect(useUiPlugins().pluginCrashErrors['board']).toBeUndefined();
  });

  it('is given up on after eight seconds', async () => {
    await installPlugin({ id: 'board' });
    vi.useFakeTimers();
    try {
      const settled = vi.fn();
      void ensurePluginSandboxBooted('board').then(settled);
      await vi.advanceTimersByTimeAsync(7_999);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(settled.mock.calls).toEqual([[false]]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the user turns plugins off', () => {
  const manifest = { pages: [{ id: 'home', title: 'Home' }], panels: [{ id: 'side', title: 'Side' }] };

  it('takes away one plugin, closes its page and tells it to stop', async () => {
    const setPluginEnabled = vi.fn(async (id: string, enabled: boolean) => {
      const index = installedPlugins.findIndex((item) => item.id === id);
      installedPlugins[index] = { ...installedPlugins[index]!, enabled };
    });
    bench({ setPluginEnabled } as never);
    const ui = useUiPlugins();
    const { ctx } = await connectPlugin({ id: 'board', permissions: EXTENDS, manifest });
    const watcher = (await connectPlugin({ id: 'other', permissions: { scopes: ['plugins:manage'] }, manifest })).ctx;
    const changed = vi.fn();
    watcher.plugins.onChange(changed);
    await watcher.permissions.contains({});
    const stopped = vi.fn();
    ctx.subscriptions.push(stopped);
    ctx.commands.register({ name: 'triage', description: '', run() {} });
    ctx.tools.register({ name: 'lookup', description: '', execute: () => 1 });
    await eventually(() => expect(connection.registerPluginTool).toHaveBeenCalledOnce());
    openPluginPage('board:home');

    await usePlugins().setEnabled('board', false);
    await eventually(() => expect(stopped).toHaveBeenCalledOnce());
    await eventually(() => expect(changed).toHaveBeenCalled());
    expect(setPluginEnabled.mock.calls).toEqual([['board', false]]);
    expect(keys(ui.pages.value)).toEqual(['other:home']);
    expect(keys(ui.panels.value)).toEqual(['other:side']);
    expect(ui.activePluginPageKey.value).toBeNull();
    expect(connection.unregisterPluginTool.mock.calls).toEqual([[{ pluginId: 'board', name: 'lookup' }]]);
    expect(findPluginSlashCommand('/triage')).toBeUndefined();
    expect(ui.hostFrames.value.map(({ pluginId }) => pluginId)).toEqual(['other']);
    await expect(ensurePluginSandboxBooted('board')).resolves.toBe(false);
  });

  it('takes away all of them when the feature is switched off and brings them back', async () => {
    const ui = useUiPlugins();
    await installPlugin({ id: 'board', manifest });
    openPluginPage('board:home');
    expect(keys(ui.pages.value)).toEqual(['board:home']);

    uiPluginsOn.value = false;
    await usePlugins().refreshInstalledOnly();
    await eventually(() => expect(ui.pages.value).toEqual([]));
    expect(ui.activePluginPageKey.value).toBeNull();

    uiPluginsOn.value = true;
    await eventually(() => expect(keys(ui.pages.value)).toEqual(['board:home']));
  });

  it('leaves the page of a plugin as soon as the feature is switched off in settings', async () => {
    const ui = useUiPlugins();
    await connectPlugin({ id: 'board', manifest });
    openPluginPage('board:home');
    expect(ui.hostFrames.value).toHaveLength(1);
    uiPluginsOn.value = false;
    await eventually(() => expect(ui.pages.value).toEqual([]));
    expect(ui.activePluginPageKey.value).toBeNull();
    expect(ui.hostFrames.value).toEqual([]);
  });

  it('takes away every plugin when the server says that plugins are off', async () => {
    const ui = useUiPlugins();
    await installPlugin({ id: 'board', manifest });
    await installPlugin({ id: 'other', manifest });
    openPluginPage('board:home');
    expect(keys(ui.panels.value)).toEqual(['board:side', 'other:side']);
    serverPluginsOn.value = false;
    await usePlugins().refreshInstalledOnly();
    expect(ui.pages.value).toEqual([]);
    expect(ui.panels.value).toEqual([]);
    expect(ui.activePluginPageKey.value).toBeNull();
  });

  it('leaves a plugin page opened from a link once the server says that plugins are off', async () => {
    type PluginList = Awaited<ReturnType<KimiWebApi['listPluginsState']>>;
    let answer = (_list: PluginList) => {};
    const listPluginsState = vi.fn(() => new Promise<PluginList>((resolve) => (answer = resolve)));
    bench({ listPluginsState });
    const ui = useUiPlugins();
    openPluginPage('board:home', { fromRoute: true });
    workspacesStore().storedActiveWorkspaceId = 'ws-beta';
    await eventually(() => expect(listPluginsState).toHaveBeenCalled());
    await nextTick();
    expect(ui.activePluginPageKey.value).toBe('board:home');
    answer({ plugins: [], uiPluginsEnabled: false, hostVersion: '1.5.0' });
    await eventually(() => expect(ui.activePluginPageKey.value).toBeNull());
  });

  it('tells a plugin that manages plugins when the same version is installed again', async () => {
    bench({ installPlugin: async () => installedPlugins[0]! });
    await installPlugin({ id: 'board' });
    const { ctx } = await connectPlugin({ id: 'store', permissions: { scopes: ['plugins:manage'] } });
    const changed = vi.fn();
    ctx.plugins.onChange(changed);
    await ctx.permissions.contains({});
    expect(changed).not.toHaveBeenCalled();
    await usePlugins().installSource('/plugins/board', { overwrite: true });
    await eventually(() => expect(changed).toHaveBeenCalledOnce());
  });

  it('shows a plugin only in the projects it was enabled for', async () => {
    const ui = useUiPlugins();
    const summary = await installPlugin({ id: 'board', manifest });
    installedPlugins[0] = {
      ...summary,
      uiGovernance: { ...summary.uiGovernance!, scopeMode: 'workspace', enabledWorkspaceIds: ['ws-beta'] },
    };
    await usePlugins().refreshInstalledOnly();
    expect(ui.pages.value).toEqual([]);
    workspacesStore().storedActiveWorkspaceId = 'ws-beta';
    await eventually(() => expect(keys(ui.pages.value)).toEqual(['board:home']));
    workspacesStore().storedActiveWorkspaceId = 'ws-alpha';
    await eventually(() => expect(ui.pages.value).toEqual([]));
  });
});
