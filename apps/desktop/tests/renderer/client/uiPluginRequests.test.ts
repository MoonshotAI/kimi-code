// @vitest-environment jsdom
import { File } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PluginExternalAuthManager } from '../../../../../packages/kap-server/src/services/plugins/pluginExternalAuth';
import {
  configureUiPluginHostDelegates,
  dispatchPluginDeepLink,
  openPluginPage,
  useUiPlugins,
} from '../../../src/renderer/client/plugins';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import {
  closePluginBench,
  connectPlugin,
  diagnosticsOf,
  eventually,
  loadPluginBridge,
  resetPluginBench,
  type PluginContext,
} from './uiPluginBench';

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

describe('sandbox fetch and ctx.net.fetch binary, abort, redirect, and single-dispatch guarantees', () => {
  it('propagates AbortSignal cancellation across MessagePort without DataCloneError and aborts the host request', async () => {
    let hostFetchSignal: AbortSignal | undefined;
    let notifyHostStarted!: () => void;
    const hostStarted = new Promise<void>((resolve) => {
      notifyHostStarted = resolve;
    });
    const pluginNetFetch = vi.fn(
      (_pluginId: string, input: { signal?: AbortSignal }) =>
        new Promise<never>((_resolve, reject) => {
          hostFetchSignal = input.signal;
          notifyHostStarted();
          input.signal?.addEventListener(
            'abort',
            () => {
              reject(new DOMException('The operation was aborted.', 'AbortError'));
            },
            { once: true },
          );
        }),
    );
    resetPluginBench({ pluginNetFetch });

    const { ctx } = await connectPlugin({
      id: 'sample-plugin',
      permissions: { network: ['https://api.example.com'] },
    });

    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      ctx.net.fetch('https://api.example.com/pre-aborted', { signal: preAborted.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(pluginNetFetch).not.toHaveBeenCalled();

    const liveController = new AbortController();
    const pendingFetch = ctx.net.fetch('https://api.example.com/stream', {
      method: 'POST',
      body: 'payload',
      signal: liveController.signal,
    });
    await hostStarted;
    expect(hostFetchSignal?.aborted).toBe(false);

    liveController.abort();
    await expect(pendingFetch).rejects.toMatchObject({ name: 'AbortError' });
    await eventually(() => expect(hostFetchSignal?.aborted).toBe(true));
    expect(diagnosticsOf('sample-plugin')).toEqual([]);
  });

  it('dispatches external http(s) POST requests directly through ctx.net.fetch once without calling origFetch first', async () => {
    const pluginNetFetch = vi.fn(async (_pluginId: string, input: { url: string; method?: string; body?: string }) => ({
      status: 201,
      statusText: 'Created',
      headers: { 'content-type': 'application/json' },
      bodyText: JSON.stringify({ ok: true, method: input.method, body: input.body }),
      bodyBase64: Buffer.from(JSON.stringify({ ok: true, method: input.method, body: input.body }), 'utf8').toString('base64'),
    }));
    resetPluginBench({ pluginNetFetch });

    const { ctx } = await connectPlugin({
      id: 'sample-plugin',
      permissions: { network: ['https://api.example.com'] },
    });
    const { createPluginFetch } = await loadPluginBridge();
    const origFetch = vi.fn(async () => new Response('inline-data', { status: 200 }));
    const sandboxFetch = createPluginFetch(ctx, origFetch);

    const res = await sandboxFetch('https://api.example.com/items', {
      method: 'POST',
      body: 'x',
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ ok: true, method: 'POST', body: 'x' });
    expect(origFetch).not.toHaveBeenCalled();
    expect(pluginNetFetch).toHaveBeenCalledTimes(1);

    const dataRes = await sandboxFetch('data:text/plain;base64,aGk=');
    expect(await dataRes.text()).toBe('inline-data');
    expect(origFetch).toHaveBeenCalledTimes(1);
    expect(pluginNetFetch).toHaveBeenCalledTimes(1);
  });

  it('preserves non-UTF-8 binary bytes byte-for-byte and returns 302 with location on redirect: manual', async () => {
    const binarySignature = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe, 0x00, 0x80, 0xc3, 0x28, 0xfe,
    ]);
    let capturedRequestBase64: string | undefined;
    const pluginNetFetch = vi.fn(
      async (
        _pluginId: string,
        input: { url: string; bodyBase64?: string; redirect?: string },
      ) => {
        if (input.url.endsWith('/redirect-step')) {
          return {
            status: 302,
            statusText: 'Found',
            headers: { location: 'https://sso.example.org/authorize?step=1' },
            bodyText: '',
            bodyBase64: '',
            redirected: false,
          };
        }
        capturedRequestBase64 = input.bodyBase64;
        return {
          status: 200,
          statusText: 'OK',
          headers: { 'content-type': 'image/png' },
          bodyText: Buffer.from(binarySignature).toString('utf8'),
          bodyBase64: Buffer.from(binarySignature).toString('base64'),
          redirected: false,
        };
      },
    );
    resetPluginBench({ pluginNetFetch });

    const { ctx } = await connectPlugin({
      id: 'sample-plugin',
      permissions: { network: ['https://api.example.com'] },
    });

    const binaryRes = await ctx.net.fetch('https://api.example.com/binary.png', {
      method: 'POST',
      body: binarySignature,
    });
    expect(Buffer.from(capturedRequestBase64 ?? '', 'base64').equals(Buffer.from(binarySignature))).toBe(true);
    const receivedBytes = new Uint8Array(await binaryRes.arrayBuffer());
    expect(Buffer.from(receivedBytes).equals(Buffer.from(binarySignature))).toBe(true);

    const redirectRes = await ctx.net.fetch('https://api.example.com/redirect-step', {
      redirect: 'manual',
    });
    expect(redirectRes.status).toBe(302);
    expect(redirectRes.redirected).toBe(false);
    expect(redirectRes.headers.get('location')).toBe('https://sso.example.org/authorize?step=1');
  });
});

describe('symmetric ctx.ui.saveFile, exportPackage({ save: true }), and composer binary image attachments', () => {
  it('returns { saved: true } on user confirmation and { saved: false } on cancellation across desktop and web pickers', async () => {
    const zipBytes = new Uint8Array([0x50, 0x4b, 0x05, 0x06, 0x00, 0x00]);
    resetPluginBench({
      exportPluginPackage: vi.fn(async (pluginId: string) => ({
        pluginId,
        version: '1.0.0',
        fileName: `${pluginId}-1.0.0.zip`,
        zipBase64: Buffer.from(zipBytes).toString('base64'),
        sizeBytes: zipBytes.byteLength,
      })),
    });

    const { ctx } = await connectPlugin({
      id: 'sample-plugin',
      permissions: { scopes: ['plugins:manage'] },
    });

    const rawBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xff, 0x00]);
    const desktopSave = vi
      .fn()
      .mockResolvedValueOnce({ saved: true, fileName: 'renamed-chart.png' })
      .mockResolvedValueOnce({ saved: false });
    vi.stubGlobal('kimiDesktop', { saveFile: desktopSave });

    await expect(
      ctx.ui.saveFile({ fileName: '../chart.png', data: rawBytes, mimeType: 'image/png' }),
    ).resolves.toEqual({ saved: true, fileName: 'renamed-chart.png' });
    expect(desktopSave).toHaveBeenCalledWith({
      defaultName: 'chart.png',
      bytes: expect.any(Uint8Array),
      mimeType: 'image/png',
    });
    expect(
      Buffer.from(desktopSave.mock.calls[0]![0].bytes).equals(Buffer.from(rawBytes)),
    ).toBe(true);

    await expect(
      ctx.ui.saveFile({ fileName: 'chart.png', data: rawBytes, mimeType: 'image/png' }),
    ).resolves.toEqual({ saved: false });

    vi.stubGlobal('kimiDesktop', undefined);
    const writtenChunks: Uint8Array[] = [];
    const showSaveFilePicker = vi
      .fn()
      .mockResolvedValueOnce({
        name: 'saved-notes.md',
        createWritable: async () => ({
          write: async (chunk: Uint8Array) => {
            writtenChunks.push(chunk);
          },
          close: async () => {},
        }),
      })
      .mockRejectedValueOnce(new DOMException('The user aborted a request.', 'AbortError'))
      .mockResolvedValueOnce({
        name: 'sample-plugin-1.0.0.zip',
        createWritable: async () => ({
          write: async (chunk: Uint8Array) => {
            writtenChunks.push(chunk);
          },
          close: async () => {},
        }),
      })
      .mockRejectedValueOnce(new DOMException('The user aborted a request.', 'AbortError'));
    Object.defineProperty(window, 'showSaveFilePicker', {
      configurable: true,
      writable: true,
      value: showSaveFilePicker,
    });

    try {
      await expect(
        ctx.ui.saveFile({ fileName: 'notes.md', data: 'hello world', mimeType: 'text/markdown' }),
      ).resolves.toEqual({ saved: true, fileName: 'saved-notes.md' });
      expect(new TextDecoder().decode(writtenChunks[0])).toBe('hello world');

      await expect(
        ctx.ui.saveFile({ fileName: 'notes.md', data: 'hello world' }),
      ).resolves.toEqual({ saved: false });

      const exportedSaved = await ctx.plugins.exportPackage('sample-plugin', { save: true });
      expect(exportedSaved).toMatchObject({
        pluginId: 'sample-plugin',
        fileName: 'sample-plugin-1.0.0.zip',
        saved: true,
      });

      const exportedCancelled = await ctx.plugins.exportPackage('sample-plugin', { save: true });
      expect(exportedCancelled).toMatchObject({
        pluginId: 'sample-plugin',
        fileName: 'sample-plugin-1.0.0.zip',
        saved: false,
      });
    } finally {
      Reflect.deleteProperty(window, 'showSaveFilePicker');
    }

    await connectPlugin({
      id: 'foreground-other',
      manifest: { pages: [{ id: 'main', title: 'Main' }] },
    });
    openPluginPage('foreground-other:main');
    await expect(
      ctx.ui.saveFile({ fileName: 'blocked.txt', data: 'silent background popup' }),
    ).rejects.toThrow('ctx.ui.saveFile requires the plugin view to be active');
  });

  it('delivers binary image attachments from ctx.composer.insertReference to the composer attachment hook', async () => {
    const receivedCalls: Array<{ files: globalThis.File[]; sessionId?: string }> = [];
    configureUiPluginHostDelegates({
      addComposerAttachments: async (payload) => {
        receivedCalls.push(payload);
      },
    });

    const { ctx } = await connectPlugin({
      id: 'sample-canvas',
      permissions: { scopes: ['session:write'] },
    });

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0x00]);
    const webpBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x57, 0x45, 0x42, 0x50]);
    const dataUrl = `data:image/png;base64,${Buffer.from(pngBytes).toString('base64')}`;

    await ctx.composer.insertReference({
      label: 'Canvas Snapshot',
      content: 'Inspect the layout alignment',
      attachments: [
        { name: 'frame.png', mimeType: 'image/png', data: pngBytes },
        { name: 'thumb.webp', mimeType: 'image/webp', data: new Blob([webpBytes], { type: 'image/webp' }) },
      ],
    });

    expect(receivedCalls).toHaveLength(1);
    expect(receivedCalls[0]?.sessionId).toBe('here');
    expect(receivedCalls[0]?.files.map((f) => [f.name, f.type, f.size])).toEqual([
      ['frame.png', 'image/png', pngBytes.byteLength],
      ['thumb.webp', 'image/webp', webpBytes.byteLength],
    ]);
    expect(
      Buffer.from(await receivedCalls[0]!.files[0]!.arrayBuffer()).equals(Buffer.from(pngBytes)),
    ).toBe(true);
    expect(
      Buffer.from(await receivedCalls[0]!.files[1]!.arrayBuffer()).equals(Buffer.from(webpBytes)),
    ).toBe(true);

    await ctx.composer.insertReference({ image: dataUrl });
    expect(receivedCalls).toHaveLength(2);
    expect(receivedCalls[1]?.files[0]?.type).toBe('image/png');
    expect(
      Buffer.from(await receivedCalls[1]!.files[0]!.arrayBuffer()).equals(Buffer.from(pngBytes)),
    ).toBe(true);
  });
});

describe('ctx.auth.startExternalFlow RFC 8252 loopback and deep-link callback verification', () => {
  let manager: PluginExternalAuthManager;

  beforeEach(() => {
    manager = new PluginExternalAuthManager();
  });

  afterEach(async () => {
    await manager.closeAll();
  });

  function wireRealAuthManager() {
    resetPluginBench({
      beginPluginExternalAuth: async (pluginId, input) =>
        manager.beginFlow({
          pluginId,
          authUrl: input.authUrl,
          callbackPath: input.callbackPath,
          timeoutMs: input.timeoutMs,
          isUrlPermitted: () => true,
        }),
      completePluginExternalAuth: async (pluginId, input) =>
        manager.completeFlow(pluginId, input.flowId, {
          callbackUrl: input.callbackUrl,
          signal: input.signal,
        }),
      cancelPluginExternalAuth: async (pluginId, flowId) => {
        await manager.cancelFlow(pluginId, flowId);
        return { ok: true as const };
      },
    });
  }

  it('completes a local 127.0.0.1 loopback callback with verified state, releases the port, and rejects mismatched state', async () => {
    wireRealAuthManager();

    let capturedRedirectUri = '';
    configureUiPluginHostDelegates({
      openExternal: async (openedUrl) => {
        const parsed = new URL(openedUrl);
        const redirectUri = parsed.searchParams.get('redirect_uri')!;
        const state = parsed.searchParams.get('state')!;
        capturedRedirectUri = redirectUri;
        const callbackRes = await fetch(
          `${redirectUri}?code=oauth_code_abc&state=${encodeURIComponent(state)}`,
        );
        expect(callbackRes.status).toBe(200);
      },
    });

    const { ctx } = await connectPlugin({
      id: 'sample-plugin',
      permissions: { network: ['https://auth.example.com'] },
    });

    const result = await ctx.auth.startExternalFlow({
      authUrl: 'https://auth.example.com/oauth/authorize?client_id=sample',
      callbackPath: '/oauth/cb',
    });
    expect(result.code).toBe('oauth_code_abc');
    expect(result.params).toMatchObject({ code: 'oauth_code_abc', state: result.state });
    expect(capturedRedirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/oauth\/cb$/);
    await expect(fetch(capturedRedirectUri)).rejects.toThrow();

    let badRedirectUri = '';
    configureUiPluginHostDelegates({
      openExternal: async (openedUrl) => {
        const parsed = new URL(openedUrl);
        badRedirectUri = parsed.searchParams.get('redirect_uri')!;
        const badRes = await fetch(`${badRedirectUri}?code=stolen&state=wrong_state_token`);
        expect(badRes.status).toBe(400);
      },
    });

    await expect(
      ctx.auth.startExternalFlow({
        authUrl: 'https://auth.example.com/oauth/authorize?client_id=sample',
      }),
    ).rejects.toThrow(/state verification/);
    await expect(fetch(badRedirectUri)).rejects.toThrow();
  });

  it('supports deep-link auth-callback return and denies unapproved origins without openExternal', async () => {
    wireRealAuthManager();

    let openedRedirectUri = '';
    configureUiPluginHostDelegates({
      openExternal: async (openedUrl) => {
        const parsed = new URL(openedUrl);
        openedRedirectUri = parsed.searchParams.get('redirect_uri')!;
        const state = parsed.searchParams.get('state')!;
        dispatchPluginDeepLink(
          `kimi-code://plugins/sample-plugin/auth-callback?code=deeplink_code_42&state=${encodeURIComponent(state)}`,
        );
      },
    });

    const { ctx } = await connectPlugin({
      id: 'sample-plugin',
      permissions: { sandbox: ['openExternal'] },
    });

    const deepLinkResult = await ctx.auth.startExternalFlow({
      authUrl: 'https://auth.example.com/oauth/authorize',
    });
    expect(deepLinkResult.code).toBe('deeplink_code_42');
    await expect(fetch(openedRedirectUri)).rejects.toThrow();

    const unprivileged = await connectPlugin({ id: 'unprivileged-plugin' });
    await expect(
      unprivileged.ctx.auth.startExternalFlow({
        authUrl: 'https://auth.example.com/oauth/authorize',
      }),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });
});
