import { describe, expect, it } from 'bun:test';

import type { ContextMessage } from '#/agent/contextMemory/types';
import {
  SNIPPED_TOOL_RESULT_MARKER,
  snipLargeToolResults,
} from '#/agent/fullCompaction/compactionUtils';
import { createToolMessage } from '#/llm-adapter/contract/message';

function toolMessage(text: string): ContextMessage {
  return createToolMessage('call_1', text);
}

function bigOutput(lines: number, line = 'line of output content'): string {
  return Array.from({ length: lines }, (_, i) => `${line} ${i}`).join('\n');
}

describe('snipLargeToolResults', () => {
  it('leaves small tool results untouched', () => {
    const small = toolMessage('short output');
    const messages = [small];
    const result = snipLargeToolResults(messages);
    expect(result).toEqual(messages);
  });

  it('leaves non-tool messages untouched', () => {
    const user = { role: 'user' as const, content: [{ type: 'text' as const, text: 'hi' }] };
    const result = snipLargeToolResults([user]);
    expect(result).toEqual([user]);
  });

  it('keeps head and tail of a large tool result and marks it', () => {
    const big = toolMessage(bigOutput(200));
    const [result] = snipLargeToolResults([big], { minBytes: 10, headLines: 5, tailLines: 3 });
    const text = result!.content[0] as { type: 'text'; text: string };
    expect(text.text.startsWith(SNIPPED_TOOL_RESULT_MARKER)).toBe(true);
    expect(text.text).toContain('line of output content 0');
    expect(text.text).toContain('line of output content 199');
    expect(text.text).toContain('192 lines omitted');
  });

  it('is idempotent (already-snipped results are not re-snipped)', () => {
    const big = toolMessage(bigOutput(200));
    const [once] = snipLargeToolResults([big], { minBytes: 10, headLines: 5, tailLines: 3 });
    const twice = snipLargeToolResults([once!]);
    expect(twice[0]).toBe(once);
  });

  it('does not touch results that are long but few-line (single huge line)', () => {
    const singleLine = toolMessage('x'.repeat(10_000));
    const result = snipLargeToolResults([singleLine], {
      minBytes: 100,
      headLines: 40,
      tailLines: 40,
    });
    expect(result).toEqual([singleLine]);
    expect((result[0]!.content[0] as { text: string }).text.length).toBe(10_000);
  });

  it('only rewrites the returned copy, never the input messages', () => {
    const big = toolMessage(bigOutput(200));
    const input = [big];
    snipLargeToolResults(input, { minBytes: 10, headLines: 5, tailLines: 3 });
    expect((input[0]!.content[0] as { text: string }).text).toBe(
      (big.content[0] as { text: string }).text,
    );
  });

  it('keeps the non-text parts of a tool result when it snips the text part', () => {
    const message = {
      role: 'tool' as const,
      content: [
        { type: 'image' as const, url: 'file://shot.png' },
        { type: 'text' as const, text: bigOutput(200) },
      ],
    };

    const [result] = snipLargeToolResults([message], { minBytes: 10, headLines: 5, tailLines: 3 });

    expect(result!.content).toHaveLength(2);
    expect(result!.content[0]).toEqual({ type: 'image', url: 'file://shot.png' });
    const text = result!.content[1] as { type: 'text'; text: string };
    expect(text.text.startsWith(SNIPPED_TOOL_RESULT_MARKER)).toBe(true);
    expect(text.text).toContain('192 lines omitted');
  });
});
