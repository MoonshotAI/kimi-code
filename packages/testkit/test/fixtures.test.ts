import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { existsSync, realpathSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { join, resolve } from 'node:path';
import type { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { inflateSync } from 'node:zlib';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it } from 'bun:test';

import { WaitTimeoutError } from '#/errors';
import { kimiConfigToml, mergeKimiConfig } from '#/fixtures/config';
import { isolateProcessEnv, TEST_ENV_DEFAULTS, testEnv, UNIT_TEST_SWITCHES } from '#/fixtures/env';
import { createTestHome } from '#/fixtures/home';
import { fakeMcpServer, readMcpCalls, readMcpStarts, writeMcpConfig, type McpServerEntry } from '#/fixtures/mcp';
import { startFakeMcpHttpServer } from '#/fixtures/mcp-http';
import { BROKEN_DATA_URLS, dataUrl, mp4Header, ONE_PIXEL_PNG_BASE64, solidPng } from '#/fixtures/media';
import { installNetworkGuard, isLoopback, tcpTargetOf } from '#/fixtures/network';
import { createNormalizer, normalize } from '#/fixtures/normalize';
import { deferred, gate, until, waitForEvent } from '#/fixtures/wait';

async function expectRejection(promise: Promise<unknown>, predicate: (error: unknown) => boolean): Promise<void> {
  const settled = await promise.then(
    () => {
      throw new Error('expected the promise to reject');
    },
    (error: unknown) => error,
  );
  expect(predicate(settled)).toBe(true);
}

function stderrText(stream: Readable | null): Promise<string> {
  if (stream === null) return Promise.resolve('');
  return text(stream);
}

function bump(counts: number[], index: number): void {
  counts[index] = (counts[index] ?? 0) + 1;
}

function failFirst(failures: number): () => { status: number; text: string } | undefined {
  let remaining = failures;
  return () => {
    remaining -= 1;
    return remaining >= 0 ? { status: 503, text: 'Temporarily unavailable' } : undefined;
  };
}

describe('testEnv', () => {
  it('drops KIMI_ variables, vendor keys and proxies, then applies the test defaults', () => {
    const env = testEnv({
      base: {
        PATH: '/usr/bin',
        KIMI_CODE_EXPERIMENTAL_FLAG: '1',
        KIMI_MODEL_NAME: 'real',
        OPENAI_API_KEY: 'sk-real',
        HTTPS_PROXY: 'http://proxy.example.test',
      },
    });
    expect(env).toEqual({ PATH: '/usr/bin', ...TEST_ENV_DEFAULTS });
  });

  it('keeps listed variables and applies overrides, including removals', () => {
    const env = testEnv({
      base: { KIMI_CODE_HOME: '/data', KIMI_SHELL_PATH: '/bin/zsh' },
      keep: ['KIMI_SHELL_PATH'],
      set: { KIMI_CODE_HOME: '/tmp/home', KIMI_DISABLE_TELEMETRY: undefined },
    });
    expect(env['KIMI_SHELL_PATH']).toBe('/bin/zsh');
    expect(env['KIMI_CODE_HOME']).toBe('/tmp/home');
    expect(env).not.toHaveProperty('KIMI_DISABLE_TELEMETRY');
  });

  it('applies the unit-test switches by default and drops them when each is set to undefined', () => {
    const switches = Object.keys(UNIT_TEST_SWITCHES);
    expect(switches.length).toBeGreaterThan(0);
    expect(testEnv({ base: {} })).toMatchObject(UNIT_TEST_SWITCHES);
    const productDefaults = testEnv({
      base: {},
      set: Object.fromEntries(switches.map((name) => [name, undefined])),
    });
    for (const name of switches) expect(productDefaults).not.toHaveProperty(name);
    expect(productDefaults['KIMI_DISABLE_TELEMETRY']).toBe('1');
  });

  it('isolates process.env and restores it exactly', () => {
    process.env['KIMI_TESTKIT_PROBE'] = 'outer';
    const before = { ...process.env };
    const restore = isolateProcessEnv({ set: { TESTKIT_ADDED: 'yes' } });
    try {
      expect(process.env['KIMI_TESTKIT_PROBE']).toBeUndefined();
      expect(process.env['TESTKIT_ADDED']).toBe('yes');
      expect(process.env['KIMI_DISABLE_TELEMETRY']).toBe('1');
    } finally {
      restore();
    }
    expect({ ...process.env }).toEqual(before);
    delete process.env['KIMI_TESTKIT_PROBE'];
  });
});

describe('kimiConfigToml', () => {
  it('writes the product config keys in snake case and quotes keys that need it', () => {
    const toml = kimiConfigToml({
      defaultModel: 'e2e/stub',
      defaultPermissionMode: 'yolo',
      providers: { e2e: { type: 'kimi', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'sk-test', customHeaders: { 'X-Test': '1' } } },
      models: { 'e2e/stub': { provider: 'e2e', model: 'stub', maxContextSize: 128_000, capabilities: ['image_in'], extra: { default_effort: 'high' } } },
      loopControl: { max_attempts_per_step: 1 },
      hooks: [{ event: 'Stop', command: 'echo stopped' }],
    });
    expect(toml).toBe(
      [
        'default_model = "e2e/stub"',
        'default_permission_mode = "yolo"',
        '',
        '[providers.e2e]',
        'type = "kimi"',
        'base_url = "http://127.0.0.1:1/v1"',
        'api_key = "sk-test"',
        '',
        '[providers.e2e.custom_headers]',
        'X-Test = "1"',
        '',
        '[models."e2e/stub"]',
        'provider = "e2e"',
        'model = "stub"',
        'max_context_size = 128000',
        'capabilities = [ "image_in" ]',
        'default_effort = "high"',
        '',
        '[loop_control]',
        'max_attempts_per_step = 1',
        '',
        '[[hooks]]',
        'event = "Stop"',
        'command = "echo stopped"',
        '',
      ].join('\n'),
    );
  });

  it('appends raw text so tests can write a broken config on purpose', () => {
    const toml = kimiConfigToml({ defaultModel: 'm', raw: '[providers.broken\ntype = ' });
    expect(toml).toBe('default_model = "m"\n\n[providers.broken\ntype = \n');
  });

  it('merges configs so a test can extend a base config', () => {
    const merged = mergeKimiConfig(
      { defaultModel: 'a', providers: { one: { type: 'openai' } }, hooks: [{ event: 'Stop', command: 'x' }] },
      { providers: { two: { type: 'kimi' } }, hooks: [{ event: 'Notification', command: 'y' }], raw: '# trailing' },
    );
    expect(merged.defaultModel).toBe('a');
    expect(Object.keys(merged.providers ?? {})).toEqual(['one', 'two']);
    expect(merged.hooks?.map((hook) => hook['event'])).toEqual(['Stop', 'Notification']);
    expect(merged.raw).toBe('# trailing');
  });
});

describe('createTestHome', () => {
  it('creates separate home, data and workspace directories and removes them', async () => {
    const home = await createTestHome('testkit-self-test');
    expect(new Set([home.home, home.dataDir, home.workspace]).size).toBe(3);
    for (const path of [home.home, home.dataDir, home.workspace]) {
      expect(path.startsWith(home.root)).toBe(true);
      expect(existsSync(path)).toBe(true);
    }
    await home.remove();
    expect(existsSync(home.root)).toBe(false);
  });
});

describe('media fixtures', () => {
  it('builds a valid solid PNG of the requested size', () => {
    const png = solidPng(3, 2, [0, 128, 255, 255]);
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(png.readUInt32BE(16)).toBe(3);
    expect(png.readUInt32BE(20)).toBe(2);
    const idatLength = png.readUInt32BE(33);
    const pixels = inflateSync(png.subarray(41, 41 + idatLength));
    expect(pixels.length).toBe(2 * (1 + 3 * 4));
    expect([...pixels.subarray(1, 5)]).toEqual([0, 128, 255, 255]);
  });

  it('ships a decodable one pixel PNG and an MP4 file type box', () => {
    const png = Buffer.from(ONE_PIXEL_PNG_BASE64, 'base64');
    expect(png.subarray(1, 4).toString('ascii')).toBe('PNG');
    expect(png.readUInt32BE(16)).toBe(1);
    expect(png.readUInt32BE(20)).toBe(1);
    const mp4 = mp4Header();
    expect(mp4.readUInt32BE(0)).toBe(mp4.length);
    expect(mp4.subarray(4, 8).toString('ascii')).toBe('ftyp');
  });

  it('builds data URLs and keeps the broken variants broken', () => {
    expect(dataUrl('image/png', Buffer.from('ab'))).toBe('data:image/png;base64,YWI=');
    expect(BROKEN_DATA_URLS.missingComma.includes(',')).toBe(false);
  });
});

describe('normalize', () => {
  it('numbers each distinct id by first appearance and keeps relations', () => {
    const value = normalize({
      first: '0f8fad5b-d9cb-469f-a165-70867728950e',
      again: 'see 0F8FAD5B-D9CB-469F-A165-70867728950E',
      second: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
      at: '2026-11-18T07:40:32.123Z',
    });
    expect(value).toEqual({ first: '<uuid:1>', again: 'see <uuid:1>', second: '<uuid:2>', at: '<time>' });
  });

  it('replaces paths with tokens, including macOS private and Windows forms, and CRLF', () => {
    const value = normalize(
      ['/private/var/folders/x/home/a.txt', '/var/folders/x/home/b.txt', 'C:\\var\\folders\\x\\home', 'one\r\ntwo'],
      { paths: { '<home>': '/var/folders/x/home' } },
    );
    expect(value).toEqual(['<home>/a.txt', '<home>/b.txt', 'C:<home>', 'one\ntwo']);
  });

  it('tokenizes chosen keys and keeps numbering across calls of one normalizer', () => {
    const normalizer = createNormalizer({ idKeys: ['session_id'], timeKeys: ['created_at'] });
    expect(normalizer({ session_id: 'a', created_at: 17 }) as unknown).toEqual({ session_id: '<session_id:1>', created_at: '<time>' });
    expect(normalizer([{ session_id: 'b' }, { session_id: 'a' }])).toEqual([{ session_id: '<session_id:2>' }, { session_id: '<session_id:1>' }]);
  });
});

describe('wait helpers', () => {
  it('until resolves with the first ready value and times out with the last value', async () => {
    let calls = 0;
    await expect(until('third call', () => (++calls >= 3 ? calls : false), { intervalMs: 1 })).resolves.toBe(3);
    await expect(until('never', () => false, { timeoutMs: 20, intervalMs: 5 })).rejects.toThrow(
      /Timed out after 20 ms waiting for never \(last value: false\)/,
    );
  });

  it('waitForEvent settles once, unsubscribes, and reports what it waited for', async () => {
    let unsubscribed = 0;
    const settled = waitForEvent<number>(
      (settle) => {
        queueMicrotask(() => {
          settle(1);
          settle(2);
        });
        return () => {
          unsubscribed += 1;
        };
      },
      { timeoutMs: 1000, describe: () => 'a number' },
    );
    await expect(settled).resolves.toBe(1);
    expect(unsubscribed).toBe(1);
    const timedOut = waitForEvent<number>(() => () => undefined, { timeoutMs: 10, describe: () => 'nothing' });
    await expect(timedOut).rejects.toBeInstanceOf(WaitTimeoutError);
  });

  it('deferred and gate settle exactly once', async () => {
    const value = deferred<number>();
    value.resolve(1);
    value.resolve(2);
    await expect(value.promise).resolves.toBe(1);
    expect(value.settled).toBe(true);
    const door = gate();
    expect(door.isOpen).toBe(false);
    door.open();
    await door.wait();
    expect(door.isOpen).toBe(true);
  });
});

describe('network guard', () => {
  it('resolves numeric port strings to the same TCP host as numeric ports', () => {
    for (const port of [443, '443', '00443', '0x1bb', '4e2', ' +443 ', '0', '65535']) {
      expect(tcpTargetOf([port, '127.0.0.1'])).toEqual({ host: '127.0.0.1', port });
    }
    expect(tcpTargetOf(['443'])).toEqual({ host: 'localhost', port: '443' });
    expect(tcpTargetOf(['443', ''])).toEqual({ host: 'localhost', port: '443' });
  });

  it('leaves IPC paths and invalid positional port strings to Node', () => {
    for (const path of ['./443', '-1', 'example.sock', String.raw`\\.\pipe\example`]) {
      expect(tcpTargetOf([path])).toBeUndefined();
    }
    expect(tcpTargetOf([{ path: '443' }])).toBeUndefined();
    for (const port of ['', '  ', '65536', '0.5', 'Infinity']) {
      expect(tcpTargetOf([port, '127.0.0.1'])).toBeUndefined();
    }
  });

  it('uses a TCP port when the options contain an empty IPC path', () => {
    const options = { host: '127.0.0.1', port: '443', path: '' };
    expect(tcpTargetOf([options])).toEqual({ host: '127.0.0.1', port: '443' });
    expect(tcpTargetOf([[options, null]])).toEqual({ host: '127.0.0.1', port: '443' });
  });

  it('recognizes the IPv4 loopback range only for valid IPv4 literals', () => {
    const loopback = [
      '127.0.0.1', '127.255.255.255', 'localhost', 'app.localhost', '::1', '[::1]', '0:0:0:0:0:0:0:1', '::ffff:127.0.0.1',
    ];
    const other = ['192.0.2.1', '127.example.test', '127.0.0.256', '[127.0.0.1]'];
    expect(loopback.filter(isLoopback)).toEqual(loopback);
    expect(other.filter(isLoopback)).toEqual([]);
  });

  it('fails a test that handled a blocked connection and clears the violation for the next test', async () => {
    const args = ['test', 'test-fixtures/test/network-guard.test.ts', '--timeout', '10000'];
    const probe = spawn(process.execPath, args, { cwd: resolve(import.meta.dirname, '..') });
    const [stdout, stderr, [code]] = await Promise.all([text(probe.stdout), text(probe.stderr), once(probe, 'close')]);
    const output = `${stdout}\n${stderr}`.replace(/\x1b\[[0-9;]*m/g, '');
    expect(code).toBe(1);
    expect(output).toContain(
      'The test tried to reach 1 non-loopback address(es); tests must stay offline:\n- blocked.example.test:443',
    );
    expect(output).toContain('(fail) handles the connection error in the test body');
    expect(output).toContain('(fail) uninstalls a nested guard after inspecting the violation');
    expect(output).toContain('1 pass');
    expect(output).toContain('2 fail');
  });

  it('lets loopback connections through', async () => {
    const sockets = new Set<Socket>();
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.end('ok');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('no port');
    const guard = installNetworkGuard();
    try {
      await expect(get(`http://127.0.0.1:${address.port}/`)).resolves.toBe('connected');
      expect(guard.violations()).toEqual([]);
    } finally {
      guard.uninstall();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('fake MCP server', () => {
  it('answers the official MCP client over stdio and logs every call', async () => {
    const home = await createTestHome('fake-mcp');
    try {
      const callLog = join(home.root, 'mcp-calls.jsonl');
      const entry = fakeMcpServer('docs', {
        callLog,
        tools: [
          { name: 'search', description: 'Search the docs.', inputSchema: { properties: { query: { type: 'string' } }, required: ['query'] }, reply: 'found 2 pages' },
          { name: 'ping' },
        ],
      });
      const client = new Client({ name: 'testkit-test', version: '0.0.0' });
      await client.connect(new StdioClientTransport({ command: entry.command, args: [...entry.args] }));
      try {
        expect((await client.listTools()).tools).toEqual([
          { name: 'search', description: 'Search the docs.', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
          { name: 'ping', inputSchema: { type: 'object', properties: {} } },
        ]);
        expect(await client.callTool({ name: 'search', arguments: { query: 'cache' } })).toMatchObject({ content: [{ type: 'text', text: 'found 2 pages' }] });
        expect(await client.callTool({ name: 'ping', arguments: {} })).toMatchObject({ content: [{ type: 'text', text: 'ping done' }] });
        expect(await client.callTool({ name: 'missing', arguments: {} })).toMatchObject({ isError: true });
      } finally {
        await client.close();
      }
      expect(await readMcpCalls(callLog)).toEqual([
        { server: 'docs', tool: 'search', arguments: { query: 'cache' } },
        { server: 'docs', tool: 'ping', arguments: {} },
        { server: 'docs', tool: 'missing', arguments: {} },
      ]);
    } finally {
      await home.remove();
    }
  });

  it('writes the mcp.json that the product reads, and reads no calls before the first one', async () => {
    const home = await createTestHome('fake-mcp-config');
    try {
      const entry = fakeMcpServer('docs', { tools: [{ name: 'ping' }] });
      const path = await writeMcpConfig(join(home.dataDir, 'mcp.json'), { docs: entry });
      expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ mcpServers: { docs: { command: process.execPath, args: [...entry.args] } } });
      expect(await readMcpCalls(join(home.root, 'never-written.jsonl'))).toEqual([]);
    } finally {
      await home.remove();
    }
  });

  it('renders replies from the call arguments, its environment, its cwd and the client name', async () => {
    const home = await createTestHome('fake-mcp-replies');
    try {
      const structured = { rows: [{ id: 1 }], total: 1 };
      const entry = fakeMcpServer('replies', {
        tools: [
          { name: 'echo', reply: { text: { argument: 'text' } } },
          { name: 'read_env', reply: { text: { envNamedBy: 'name' } } },
          { name: 'get_cwd', reply: { text: { cwd: true } } },
          { name: 'whoami', reply: { text: { clientName: true } } },
          { name: 'boom', reply: { text: 'boom!', isError: true } },
          { name: 'structured', reply: { structuredContent: structured, meta: { 'example.com/trace': 'abc123' } } },
        ],
      });
      const client = await connectStdio(entry, { cwd: home.workspace, env: { ...testEnv(), EXAMPLE_VALUE: 'from-env' } });
      try {
        const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
        expect(await call('echo', { text: 'hello' })).toEqual({ content: [{ type: 'text', text: 'hello' }] });
        expect(await call('read_env', { name: 'EXAMPLE_VALUE' })).toEqual({ content: [{ type: 'text', text: 'from-env' }] });
        expect(await call('read_env', { name: 'EXAMPLE_MISSING' })).toEqual({ content: [{ type: 'text', text: '' }] });
        expect(await call('whoami')).toEqual({ content: [{ type: 'text', text: 'testkit-test' }] });
        expect(await call('boom')).toEqual({ content: [{ type: 'text', text: 'boom!' }], isError: true });
        expect(await call('structured')).toEqual({ content: [], structuredContent: structured, _meta: { 'example.com/trace': 'abc123' } });
        const cwd = await call('get_cwd');
        expect(cwd.content).toEqual([{ type: 'text', text: expect.any(String) }]);
        expect(realpathSync((cwd.content as Array<{ text: string }>)[0]!.text)).toBe(realpathSync(home.workspace));
      } finally {
        await client.close();
      }
    } finally {
      await home.remove();
    }
  });

  it('logs where it started, then fails or exits on cue', async () => {
    const home = await createTestHome('fake-mcp-lifecycle');
    try {
      const startLog = join(home.root, 'mcp-starts.jsonl');
      const failing = new StdioClientTransport({ ...stdioParams(fakeMcpServer('broken', { tools: [], startLog, exitBeforeConnect: { code: 2, stderr: 'fatal: missing API token' } })), stderr: 'pipe' });
      const stderr = stderrText(failing.stderr as Readable | null);
      await expectRejection(new Client({ name: 'testkit-test', version: '0.0.0' }).connect(failing), () => true);
      expect(await stderr).toContain('fatal: missing API token');

      const replying = await connectStdio(fakeMcpServer('replying', { tools: [{ name: 'exit_after_reply', reply: 'bye', exitAfterReply: { code: 0 } }] }));
      const repliedThenClosed = closed(replying);
      expect(await replying.callTool({ name: 'exit_after_reply', arguments: {} })).toEqual({ content: [{ type: 'text', text: 'bye' }] });
      await repliedThenClosed;

      const exitSignal = join(home.root, 'exit');
      const crashing = await connectStdio(fakeMcpServer('crashing', { tools: [{ name: 'ping' }], exitAfterConnect: { whenFile: exitSignal } }));
      const crashed = closed(crashing);
      expect(await crashing.callTool({ name: 'ping', arguments: {} })).toEqual({ content: [{ type: 'text', text: 'ping done' }] });
      await writeFile(exitSignal, '');
      await crashed;

      expect((await readMcpStarts(startLog)).map((start) => start.server)).toEqual(['broken']);
      expect(realpathSync((await readMcpStarts(startLog))[0]!.cwd)).toBe(realpathSync(process.cwd()));
    } finally {
      await home.remove();
    }
  });

  it('can leave tools/list unanswered so the client times out', async () => {
    const client = await connectStdio(fakeMcpServer('hanging', { tools: [{ name: 'ping' }], hangListTools: true }));
    try {
      await expectRejection(client.listTools(undefined, { timeout: 200 }), (error: unknown) => {
        expect(String(error)).toMatch(/timed out/i);
        return true;
      });
      expect(await client.callTool({ name: 'ping', arguments: {} })).toEqual({ content: [{ type: 'text', text: 'ping done' }] });
    } finally {
      await client.close();
    }
  });

  it('serves every streamable HTTP client its own session and announces tool changes to each', async () => {
    const server = await startFakeMcpHttpServer({ tools: [{ name: 'echo', reply: { text: { argument: 'text' } } }] });
    const clients = [await connectHttp(server.url), await connectHttp(server.url)];
    try {
      const announced = clients.map(() => 0);
      clients.forEach((client, index) => {
        client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
          bump(announced, index);
        });
      });
      expect(await clients[1]!.callTool({ name: 'echo', arguments: { text: 'second session' } })).toEqual({ content: [{ type: 'text', text: 'second session' }] });

      server.addTool({ name: 'added', description: 'Initial description' });
      await until('both clients hear about the added tool', () => announced.every((count) => count === 1));
      expect((await clients[0]!.listTools()).tools.map((tool) => tool.name)).toEqual(['echo', 'added']);
      server.updateTool('added', { description: 'Updated description' });
      await until('both clients hear about the updated tool', () => announced.every((count) => count === 2));
      expect((await clients[0]!.listTools()).tools.find((tool) => tool.name === 'added')?.description).toBe('Updated description');
      server.removeTool('added');
      await until('both clients hear about the removed tool', () => announced.every((count) => count === 3));
      expect((await clients[1]!.listTools()).tools.map((tool) => tool.name)).toEqual(['echo']);
      expect(server.requests.filter((request) => request.rpcMethods.includes('initialize'))).toHaveLength(2);
    } finally {
      await Promise.all(clients.map((client) => client.close()));
      await server.close();
    }
  });

  it('turns away requests without the bearer token and lets the test answer a request itself', async () => {
    const server = await startFakeMcpHttpServer({
      tools: [{ name: 'ping' }],
      bearerToken: 'good-token',
      intercept: failFirst(1),
    });
    try {
      await expectRejection(connectHttp(server.url, 'good-token'), (error: unknown) => {
        expect(error).toMatchObject({ code: 503 });
        return true;
      });
      await expectRejection(connectHttp(server.url), (error: unknown) => {
        expect(error).toMatchObject({ code: 401 });
        return true;
      });
      const client = await connectHttp(server.url, 'good-token');
      try {
        expect(await client.callTool({ name: 'ping', arguments: {} })).toEqual({ content: [{ type: 'text', text: 'ping done' }] });
      } finally {
        await client.close();
      }
      expect(server.requests[0]).toMatchObject({ method: 'POST', path: '/mcp', rpcMethods: ['initialize'] });
    } finally {
      await server.close();
    }
  });
});

function stdioParams(entry: McpServerEntry): { command: string; args: string[] } {
  return { command: entry.command, args: [...entry.args] };
}

async function connectStdio(entry: McpServerEntry, options: { cwd?: string; env?: Record<string, string> } = {}): Promise<Client> {
  const client = new Client({ name: 'testkit-test', version: '0.0.0' });
  await client.connect(new StdioClientTransport({ ...stdioParams(entry), ...options }));
  return client;
}

async function connectHttp(url: string, bearerToken?: string): Promise<Client> {
  const client = new Client({ name: 'testkit-test', version: '0.0.0' });
  const headers = bearerToken === undefined ? undefined : { authorization: `Bearer ${bearerToken}` };
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
  return client;
}

function closed(client: Client): Promise<void> {
  return new Promise((resolve) => {
    client.onclose = resolve;
  });
}

function get(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(url, (response) => {
      response.resume();
      resolve('connected');
    });
    request.on('error', (error) => {
      if ((error as NodeJS.ErrnoException).code === 'HPE_INVALID_CONSTANT') resolve('connected');
      else reject(error);
    });
    request.end();
  });
}
