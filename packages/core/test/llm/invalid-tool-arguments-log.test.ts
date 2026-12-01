import { describe, expect, it } from 'bun:test';

import type { ToolCall } from '@moonshot-ai/core/llm/message';
import { createUserMessage } from '@moonshot-ai/core/llm/message';
import type { DecodeSink, LlmModule, Protocol } from '#/llm/protocol/protocol';
import type { LlmRemoteErrorMessage } from '@moonshot-ai/core/llm/response';
import type { FinishInfo } from '@moonshot-ai/core/llm/message';
import { setLog, type LogArgs, type LogImpl } from '#/utils/log';

import { asyncChunks, failedOutcome, runGenerate, testModule } from './harness';

const SECRET = 'RAW-ARGUMENT-SECRET';

interface LogEntry {
  readonly level: 'debug' | 'info' | 'warn' | 'error';
  readonly args: LogArgs;
}

function captureLogs(): LogEntry[] {
  const entries: LogEntry[] = [];
  const record = (level: LogEntry['level']) => (...args: LogArgs): void => {
    entries.push({ level, args });
  };
  const impl: LogImpl = {
    debug: record('debug'),
    info: record('info'),
    warn: record('warn'),
    error: record('error'),
  };
  setLog(impl);
  return entries;
}

function fakeProtocol(chunks: readonly unknown[]): Protocol {
  return {
    media: { kinds: {} },
    encode: (module: LlmModule) => module.content.messages,
    client: () => null,
    send: async () => ({ body: chunks, headers: {} }),
    sendStream: async () => ({ body: asyncChunks(chunks), headers: {} }),
    decoder: (_module: LlmModule, sink: DecodeSink) => ({
      push: (chunk: unknown) => {
        const value = chunk as {
          tool?: ToolCall;
          finish?: FinishInfo;
        };
        if (value.tool !== undefined) {
          sink.onDelta(value.tool);
          sink.onToolCallEnd(value.tool._streamIndex);
        }
        if (value.finish !== undefined) sink.onFinish(value.finish);
      },
      end: () => {},
    }),
    replay: (response: unknown) => response,
    requestId: () => undefined,
    decodeError: (error: unknown): LlmRemoteErrorMessage => ({
      kind: 'provider',
      message: error instanceof Error ? error.message : String(error),
      retryable: false,
    }),
  } as unknown as Protocol;
}

describe('invalid tool argument logging', () => {
  it('keeps the raw arguments out of info and error logs while the model still sees them', async () => {
    const entries = captureLogs();
    const tool: ToolCall = {
      type: 'function',
      id: 'call_bad',
      name: 'weather',
      arguments: `{"city": "${SECRET}"`,
      _streamIndex: 0,
    };
    const protocol = fakeProtocol([
      { tool },
      { finish: { finishReason: 'tool_calls', rawFinishReason: 'stop' } },
    ]);

    const { outcome } = await runGenerate(protocol, {
      module: testModule({ messages: [createUserMessage('hi')] }),
    });

    const failed = failedOutcome(outcome);
    expect(failed.error.kind).toBe('invalid_tool_arguments');
    expect(failed.error.message).toContain(SECRET);

    const visible = entries.filter((entry) => entry.level !== 'debug');
    expect(visible.length).toBeGreaterThan(0);
    for (const entry of visible) {
      expect(JSON.stringify(entry.args)).not.toContain(SECRET);
    }
    const sanitized = visible.some((entry) =>
      JSON.stringify(entry.args).includes('invalid_json') &&
      JSON.stringify(entry.args).includes('argumentsLength'),
    );
    expect(sanitized).toBe(true);
  });
});
