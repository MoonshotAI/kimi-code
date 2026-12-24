// @vitest-environment jsdom
import { File } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureUiPluginHostDelegates, useUiPlugins } from '../../../src/renderer/client/plugins';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { eventually, closePluginBench, connectPlugin, diagnosticsOf, resetPluginBench, type PluginContext } from './uiPluginBench';

beforeEach(() => {
  resetPluginBench();
});

afterEach(() => {
  closePluginBench();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('a plugin asks the user for one file', () => {
  function openPicker(ctx: PluginContext, options?: unknown) {
    const click = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
    const picked: Promise<unknown> = ctx['ui'].pickFile(options);
    const input = async () => {
      await eventually(() => expect(click).toHaveBeenCalledOnce());
      return document.querySelector<HTMLInputElement>('input[type=file]')!;
    };
    return { picked, input };
  }

  function choose(input: HTMLInputElement, files: unknown[]) {
    Object.defineProperty(input, 'files', { value: files });
    input.dispatchEvent(new Event('change'));
  }

  it.each([
    { accept: ['.json', ' .md '], shown: '.json,.md' },
    { accept: ' .csv ', shown: '.csv' },
    { accept: '   ', shown: '' },
    { accept: undefined, shown: '' },
  ])('hands over the chosen file with accept $accept', async ({ accept, shown }) => {
    const { ctx } = await connectPlugin({ id: 'board' });
    const { picked, input } = openPicker(ctx, { accept });
    const field = await input();

    expect(field.accept).toBe(shown);
    expect(field.multiple).toBe(false);
    choose(field, [
      new File(['{"name":"café"}'], 'board.json', { type: 'application/json' }),
      new File(['second'], 'second.txt', { type: 'text/plain' }),
    ]);

    const file = (await picked) as { name: string; size: number; type: string; text: string; bytes: Uint8Array };
    expect(file).toMatchObject({ name: 'board.json', size: 16, type: 'application/json', text: '{"name":"café"}' });
    expect(new TextDecoder().decode(file.bytes)).toBe('{"name":"café"}');
    expect(document.querySelector('input[type=file]')).toBeNull();
  });

  it('gets null when the user closes the picker or chooses nothing', async () => {
    const { ctx } = await connectPlugin({ id: 'board' });
    const cancelled = openPicker(ctx);
    (await cancelled.input()).dispatchEvent(new Event('cancel'));
    await expect(cancelled.picked).resolves.toBeNull();
    expect(document.querySelector('input[type=file]')).toBeNull();

    vi.restoreAllMocks();
    const empty = openPicker(ctx);
    choose(await empty.input(), []);
    await expect(empty.picked).resolves.toBeNull();
  });

  it('is told when the file is too large or cannot be read', async () => {
    const { ctx } = await connectPlugin({ id: 'board' });
    const read = vi.fn(async () => new ArrayBuffer(0));
    const large = openPicker(ctx);
    choose(await large.input(), [{ name: 'dump.bin', size: 20 * 1024 * 1024 + 1, type: '', arrayBuffer: read }]);
    await expect(large.picked).rejects.toThrow('Selected file exceeds 20 MB limit');
    expect(read).not.toHaveBeenCalled();
    expect(document.querySelector('input[type=file]')).toBeNull();

    vi.restoreAllMocks();
    const gone = openPicker(ctx);
    choose(await gone.input(), [
      { name: 'gone.txt', size: 4, type: '', arrayBuffer: () => Promise.reject(new Error('The file was removed')) },
    ]);
    await expect(gone.picked).rejects.toThrow('The file was removed');
  });

  it('gets a file without a known type as binary data', async () => {
    const { ctx } = await connectPlugin({ id: 'board' });
    const { picked, input } = openPicker(ctx);
    const content = Uint8Array.from({ length: 70_000 }, (_, index) => index % 251);
    choose(await input(), [new File([content], 'blob')]);
    const file = (await picked) as { type: string; bytes: Uint8Array };
    expect(file.type).toBe('application/octet-stream');
    expect(Buffer.from(file.bytes).equals(Buffer.from(content))).toBe(true);
  });
});

describe('a plugin uses the clipboard and the browser', () => {
  function stubClipboard() {
    const clipboard = { readText: vi.fn(async () => 'copied text'), writeText: vi.fn(async () => {}) };
    vi.stubGlobal('navigator', { userAgent: navigator.userAgent, platform: navigator.platform, clipboard });
    return clipboard;
  }

  it('reads and writes the clipboard with the matching approval only', async () => {
    const clipboard = stubClipboard();
    const reader = await connectPlugin({ id: 'reader', permissions: { sandbox: ['clipboardRead'] } });
    const writer = await connectPlugin({ id: 'writer', permissions: { sandbox: ['clipboardWrite'] } });

    await expect(reader.ctx.clipboard.readText()).resolves.toBe('copied text');
    await expect(writer.ctx.clipboard.writeText('from plugin')).resolves.toBeUndefined();
    expect(clipboard.writeText.mock.calls).toEqual([['from plugin']]);

    await expect(writer.ctx.clipboard.readText()).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
      message: 'Plugin "writer" lacks sandbox permission "clipboardRead"',
    });
    await expect(reader.ctx.clipboard.writeText('stolen')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(clipboard.readText).toHaveBeenCalledOnce();
    expect(clipboard.writeText).toHaveBeenCalledOnce();
    expect(diagnosticsOf('writer')).toEqual([
      {
        kind: 'permission-denied',
        method: 'clipboard.readText',
        message: 'Sandbox permission "clipboardRead" is missing from kimi.plugin.json permissions.sandbox',
      },
    ]);
    expect(diagnosticsOf('reader').map(({ method }) => method)).toEqual(['clipboard.writeText']);
  });

  it('opens web links in a new tab on the Web page and through the app on the desktop', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const { ctx } = await connectPlugin({ id: 'board', permissions: { sandbox: ['openExternal'] } });

    await ctx.openExternal(' https://docs.example.com/a ');
    expect(open.mock.calls).toEqual([['https://docs.example.com/a', '_blank', 'noopener,noreferrer']]);

    const openExternal = vi.fn(async () => {});
    vi.stubGlobal('kimiDesktop', { openExternal });
    await ctx.openExternal('http://docs.example.com/b');
    expect(openExternal.mock.calls).toEqual([['http://docs.example.com/b']]);

    const routed = vi.fn(async () => {});
    configureUiPluginHostDelegates({ openExternal: routed });
    await ctx.openExternal('https://docs.example.com/c');
    expect(routed.mock.calls).toEqual([['https://docs.example.com/c']]);
    expect(openExternal).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledOnce();
  });

  it.each([
    ['not a link', 'Invalid external URL'],
    ['file:///etc/hosts', 'openExternal only permits http(s) URLs'],
    ['javascript:alert(1)', 'openExternal only permits http(s) URLs'],
  ])('refuses to open %s', async (url, message) => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const { ctx } = await connectPlugin({ id: 'board', permissions: { sandbox: ['openExternal'] } });
    await expect(ctx.openExternal(url)).rejects.toThrow(message);
    expect(open).not.toHaveBeenCalled();
    expect(diagnosticsOf('board')).toEqual([{ kind: 'runtime-error', method: 'runtime.openExternal', message }]);
  });

  it.each([
    ['http://', 'net.fetch requires a valid http(s) URL'],
    ['ftp://api.example.com/list', 'net.fetch only permits http(s) URLs'],
    ['https://other.example.com/list', 'URL "https://other.example.com/list" is not permitted by plugin "board" network permissions'],
  ])('sends no request for %s', async (url, message) => {
    const { ctx } = await connectPlugin({ id: 'board', permissions: { network: ['https://api.example.com'] } });
    await expect(ctx.net.fetch(url)).rejects.toThrow(message);
    expect(diagnosticsOf('board')[0]).toMatchObject({ method: 'net.fetch', message });
  });
});

describe('a plugin asks about its own approvals', () => {
  it('holds only what was approved, for each kind of permission', async () => {
    const { ctx } = await connectPlugin({
      id: 'board',
      permissions: { network: ['https://api.example.com'], sandbox: ['downloads'], scopes: ['session:read'] },
    });
    const held = (query: unknown) => ctx.permissions.contains(query);

    await expect(held({ sandbox: ['downloads'] })).resolves.toBe(true);
    await expect(held({ sandbox: ['downloads', 'media'] })).resolves.toBe(false);
    await expect(held({ network: ['https://api.example.com/*'] })).resolves.toBe(true);
    await expect(held({ network: ['https://other.example.com'] })).resolves.toBe(false);
    await expect(held({ scopes: ['session:read'], sandbox: ['media'] })).resolves.toBe(false);
  });
});

it('rejects a request the host does not know and records it for the author', async () => {
  const { request } = await connectPlugin({ id: 'board' });
  await expect(request('host.readToken')).rejects.toThrow('Unsupported plugin RPC method: host.readToken');
  expect(diagnosticsOf('board')).toEqual([
    { kind: 'runtime-error', method: 'host.readToken', message: 'Unsupported plugin RPC method: host.readToken' },
  ]);
  expect(useUiPlugins().pluginCrashErrors['board']).toBeUndefined();
  expect(sessionsStore().activeSessionId).toBe('here');
});
