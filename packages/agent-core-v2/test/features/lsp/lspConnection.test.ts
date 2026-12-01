import { describe, expect, it } from 'bun:test';
import { PassThrough } from 'node:stream';

import {
  resetUnexpectedErrorHandler,
  setUnexpectedErrorHandler,
} from '#/_base/errors/unexpectedError';
import { MessageDecoder } from '#/features/lsp/framing';
import { LspConnection, LspTransportClosedError } from '#/features/lsp/lspConnection';
import { type LspMessage } from '#/features/lsp/protocol';
import { type IProcess } from '#/session/process/processRunner';

interface FakeProcessHarness {
  readonly process: IProcess;
  readonly requests: LspMessage[];
  readonly decoder: MessageDecoder;
  write(message: LspMessage): void;
  writeRaw(frame: string): void;
  close(): void;
}

function makeFakeProcess(): FakeProcessHarness {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const decoder = new MessageDecoder();
  const requests: LspMessage[] = [];
  stdin.on('data', (chunk: Buffer) => {
    for (const message of decoder.feed(chunk)) {
      requests.push(JSON.parse(message) as LspMessage);
    }
  });
  const process: IProcess = {
    stdin,
    stdout,
    stderr: new PassThrough(),
    pid: 1,
    exitCode: null,
    wait: async () => 0,
    kill: async () => undefined,
    dispose: () => undefined,
  };
  return {
    process,
    requests,
    decoder,
    write: (message) => {
      const body = Buffer.from(JSON.stringify(message), 'utf8');
      stdout.write(
        Buffer.concat([Buffer.from(`Content-Length: ${body.byteLength}\r\n\r\n`, 'utf8'), body]),
      );
    },
    writeRaw: (frame) => {
      stdout.write(Buffer.from(frame, 'utf8'));
    },
    close: () => stdout.end(),
  };
}

function lastRequest(harness: FakeProcessHarness): LspMessage {
  const request = harness.requests.at(-1);
  if (request === undefined) throw new Error('no request received');
  return request;
}

describe('LspConnection', () => {
  it('sends a request and resolves with the response', async () => {
    const harness = makeFakeProcess();
    const connection = new LspConnection(harness.process);
    const promise = connection.request('textDocument/definition', {
      position: { line: 0, character: 0 },
    });
    const request = lastRequest(harness);
    expect(request).toMatchObject({ jsonrpc: '2.0', method: 'textDocument/definition' });
    harness.write({ jsonrpc: '2.0', id: (request as { id: number }).id, result: { ok: true } });
    await expect(promise).resolves.toEqual({ ok: true });
  });

  it('rejects with LspServerError on an error response', async () => {
    const harness = makeFakeProcess();
    const connection = new LspConnection(harness.process);
    const promise = connection.request('textDocument/hover');
    const request = lastRequest(harness);
    harness.write({
      jsonrpc: '2.0',
      id: (request as { id: number }).id,
      error: { code: -32601, message: 'method not found' },
    });
    await expect(promise).rejects.toMatchObject({
      name: 'LspServerError',
      code: -32601,
    });
  });

  it('answers server-initiated requests through the handler', async () => {
    const harness = makeFakeProcess();
    const connection = new LspConnection(harness.process, async (method, params) => {
      if (method === 'workspace/configuration') return [null];
      throw new Error('nope');
    });
    harness.write({
      jsonrpc: '2.0',
      id: 7,
      method: 'workspace/configuration',
      params: { items: [{ section: 'x' }] },
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(lastRequest(harness)).toMatchObject({ id: 7, result: [null] });

    harness.write({ jsonrpc: '2.0', id: 8, method: 'workspace/applyEdit', params: {} });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(lastRequest(harness)).toMatchObject({ id: 8, error: { code: -32603 } });
  });

  it('reports a failing response write instead of letting the rejection escape', async () => {
    const harness = makeFakeProcess();
    const fakeProcess = {
      ...harness.process,
      stdin: {
        write: () => {
          throw new Error('stdin closed');
        },
      },
    } as unknown as IProcess;
    const connection = new LspConnection(fakeProcess, () =>
      Promise.reject(new Error('handler failed')),
    );
    const reported: unknown[] = [];
    setUnexpectedErrorHandler((error) => {
      reported.push(error);
    });
    try {
      harness.write({ jsonrpc: '2.0', id: 9, method: 'workspace/applyEdit', params: {} });
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(reported).toHaveLength(1);
      expect((reported[0] as Error).message).toBe('stdin closed');
    } finally {
      resetUnexpectedErrorHandler();
      connection.dispose();
    }
  });

  it('rejects pending requests when the transport closes', async () => {
    const harness = makeFakeProcess();
    const connection = new LspConnection(harness.process);
    const promise = connection.request('textDocument/hover');
    harness.close();
    await expect(promise).rejects.toBeInstanceOf(LspTransportClosedError);
  });

  it('rejects a request made after the transport closed', async () => {
    const harness = makeFakeProcess();
    const connection = new LspConnection(harness.process);
    harness.close();
    await expect(connection.request('textDocument/hover')).rejects.toBeInstanceOf(
      LspTransportClosedError,
    );
  });

  it('cancels and rejects a request when its signal aborts', async () => {
    const harness = makeFakeProcess();
    const connection = new LspConnection(harness.process);
    const controller = new AbortController();
    const promise = connection.request('textDocument/hover', undefined, controller.signal);
    const request = lastRequest(harness);
    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: 'LspRequestAbortedError' });
    expect(lastRequest(harness)).toMatchObject({
      method: '$/cancelRequest',
      params: { id: (request as { id: number }).id },
    });
  });

  it('ignores notifications', async () => {
    const harness = makeFakeProcess();
    const connection = new LspConnection(harness.process);
    const promise = connection.request('textDocument/hover');
    harness.write({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: {} });
    const request = lastRequest(harness);
    harness.write({ jsonrpc: '2.0', id: (request as { id: number }).id, result: null });
    await expect(promise).resolves.toBeNull();
  });
});

describe('LspConnection malformed frames', () => {
  it('closes the transport instead of throwing on a non-JSON body', async () => {
    const harness = makeFakeProcess();
    const protocolErrors: string[] = [];
    const connection = new LspConnection(
      harness.process,
      async () => null,
      (detail) => protocolErrors.push(detail),
    );
    const promise = connection.request('textDocument/hover');
    harness.writeRaw('Content-Length: 4\r\n\r\nnope');
    await expect(promise).rejects.toBeInstanceOf(LspTransportClosedError);
    expect(protocolErrors).toEqual(['frame is not valid JSON']);
    expect(lastRequest(harness)).toMatchObject({ method: 'textDocument/hover' });
  });

  it('closes the transport instead of throwing on a JSON null body', async () => {
    const harness = makeFakeProcess();
    const protocolErrors: string[] = [];
    const connection = new LspConnection(
      harness.process,
      async () => null,
      (detail) => protocolErrors.push(detail),
    );
    const promise = connection.request('textDocument/hover');
    harness.writeRaw('Content-Length: 4\r\n\r\nnull');
    await expect(promise).rejects.toBeInstanceOf(LspTransportClosedError);
    expect(protocolErrors).toEqual(['frame is not a JSON-RPC object']);
  });

  it('closes the transport instead of throwing on a length that counts characters', async () => {
    const harness = makeFakeProcess();
    const protocolErrors: string[] = [];
    const connection = new LspConnection(
      harness.process,
      async () => null,
      (detail) => protocolErrors.push(detail),
    );
    const promise = connection.request('textDocument/hover');
    const body = '{"jsonrpc":"2.0","method":"зл"}';
    harness.writeRaw(`Content-Length: ${body.length}\r\n\r\n${body}`);
    await expect(promise).rejects.toBeInstanceOf(LspTransportClosedError);
    expect(protocolErrors).toEqual(['frame is not valid JSON']);
  });
});
