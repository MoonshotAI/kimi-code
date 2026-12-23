import type { ContentPart } from '#/llm/message';
import { boundedResult, unboundedResult, type ToolResultBody, type ToolResultLimitContext } from '#/tool/result-limit';
import { beforeEach, describe, expect, it } from 'vitest';

const NEXT_STEP = 'Use Read with output_path to page through the saved output, or Grep to search it.';
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

const bulk = (ch: string, n: number) => `${ch.repeat(99)}\n`.repeat(n);

describe('boundedResult', () => {
  const limiter = boundedResult({ nextStep: NEXT_STEP });
  let saved: Map<string, string>;

  beforeEach(() => {
    saved = new Map();
  });

  function context(overrides: Partial<ToolResultLimitContext> = {}): ToolResultLimitContext {
    return {
      call: { id: 'call_1', name: 'Lookup' },
      preserve: async (text) => {
        const path = `/spill/${String(saved.size)}.log`;
        saved.set(path, text);
        return path;
      },
      ...overrides,
    };
  }

  async function limitText(body: ToolResultBody, overrides: Partial<ToolResultLimitContext> = {}) {
    const result = await limiter.limit(body, context(overrides));
    if (typeof result.body !== 'string') throw new Error('expected string body');
    return { text: result.body, truncated: result.truncated };
  }

  it('persists oversized string output and renders a bounded model preview', async () => {
    const full = `HEAD_MARKER\n${bulk('x', 500)}MIDDLE_MARKER\n${bulk('y', 20)}TAIL_MARKER\n`;

    const { text, truncated } = await limitText(full, { call: { id: 'call:lookup', name: 'Lookup Tool' } });

    expect(truncated).toBe(true);
    expect(text).toContain('Tool output exceeded 50000 characters');
    expect(text).toContain('tool_name: Lookup Tool');
    expect(text).toContain('tool_call_id: call:lookup');
    expect(text).toContain(`output_size_chars: ${String(full.length)}`);
    expect(text).toContain(`next_step: ${NEXT_STEP}`);
    expect(text).toContain('HEAD_MARKER');
    expect(text).toContain('TAIL_MARKER');
    expect(text).not.toContain('MIDDLE_MARKER');
    expect(text).toMatch(/\[elided: chars \[4096, \d+\)\]/);
    expect(saved.get(outputPathOf(text))).toBe(full);
  });

  it('renders the spill suffix after the pointer', async () => {
    const full = `HEAD\n${bulk('x', 600)}TAIL\n`;

    const { text } = await limitText(full, { spill: { suffix: 'Command failed with exit code: 1.' } });

    expect(text).toContain(`output_size_chars: ${String(full.length)}`);
    expect(text.endsWith('\n\nCommand failed with exit code: 1.')).toBe(true);
    expect(saved.get(outputPathOf(text))).toBe(full);
  });

  it('reports when retention preserved only a prefix of the full output', async () => {
    const preserved = bulk('x', 600);

    const { text } = await limitText(preserved, { spill: { totalChars: 25_000_000 } });

    expect(text).toContain('the first 60000 characters (of 25000000) were saved to a file.');
    expect(text).not.toContain('the full output was saved');
    expect(text).toContain('output_size_chars: 25000000 (only the first 60000 characters were preserved)');
    expect(saved.get(outputPathOf(text))).toBe(preserved);
  });

  it('caps the retained spill and reports the true total', async () => {
    const full = bulk('x', 110_000);

    const { text } = await limitText(full);

    expect(text).toContain('the first 10000000 characters (of 11000000) were saved to a file.');
    expect(saved.get(outputPathOf(text))).toBe(full.slice(0, 10_000_000));
  });

  it('reuses a pre-preserved output path instead of preserving again', async () => {
    const { text } = await limitText(bulk('x', 600), {
      spill: { outputPath: '/tasks/bash-1/output.log', totalChars: 120_000, suffix: 'task_id: task-1' },
    });

    expect(text).toContain('output_path: /tasks/bash-1/output.log');
    expect(text).toContain('the full output was saved to a file.');
    expect(text).toContain('output_size_chars: 120000');
    expect(text).not.toContain('output_size_bytes');
    expect(text).toContain('task_id: task-1');
    expect(saved.size).toBe(0);
  });

  it('preserves truncated text while keeping media parts in the body', async () => {
    const image = { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAAA' } } as const;
    const body: ContentPart[] = [{ type: 'text', text: bulk('x', 600) }, image];

    const result = await limiter.limit(body, context());

    expect(result.truncated).toBe(true);
    if (!Array.isArray(result.body)) throw new Error('expected content parts body');
    const [pointer, ...media] = result.body;
    if (pointer?.type !== 'text') throw new Error('expected pointer text first');
    expect(pointer.text).toContain('the full text output was saved to a file');
    expect(media).toEqual([image]);
    expect(saved.get(outputPathOf(pointer.text))).toBe(bulk('x', 600));
  });

  it('appends the pointer instead of replacing the body when per-line shaping suffices', async () => {
    const longLine = 'y'.repeat(30_000);
    const full = `first line\n${longLine}\n${longLine}\nlast line`;

    const { text, truncated } = await limitText(full);

    expect(truncated).toBe(true);
    expect(text).toContain('first line\n');
    expect(text).toContain(`${'y'.repeat(1_984)}[...truncated]\n`);
    expect(text).toContain('last line');
    expect(text).toContain('[Per-line truncation occurred; the complete output was saved to a file.');
    expect(text).toContain(`next_step: ${NEXT_STEP}]`);
    expect(saved.get(outputPathOf(text))).toBe(full);
  });

  it('omits the next step line when none is configured', async () => {
    const result = await boundedResult().limit(`${'y'.repeat(30_000)}\n${'z'.repeat(30_000)}`, context());

    if (typeof result.body !== 'string') throw new Error('expected string body');
    expect(result.body).not.toContain('next_step:');
    expect(result.body).toMatch(/^output_path: \/spill\/0\.log\]$/m);
  });

  it('does not repeat suffix lines already present in the shaped body', async () => {
    const notice = 'notice: binary part dropped';
    const full = `${notice}\n${'y'.repeat(30_000)}\n${'z'.repeat(30_000)}`;

    const { text } = await limitText(full, { spill: { suffix: notice } });

    expect(text).toContain('[Per-line truncation occurred; the complete output was saved to a file.');
    expect(text.split(notice).length - 1).toBe(1);
  });

  it('keeps suffix lines that are not present in the shaped body', async () => {
    const { text } = await limitText(`${'y'.repeat(30_000)}\n${'z'.repeat(30_000)}`, {
      spill: { suffix: 'task_id: task-9' },
    });

    expect(text).toContain('[Per-line truncation occurred; the complete output was saved to a file.');
    expect(text).toContain('task_id: task-9');
  });

  it('says text output when appending a pointer alongside media parts', async () => {
    const image = { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AAAA' } } as const;
    const body: ContentPart[] = [{ type: 'text', text: `${'y'.repeat(30_000)}\n${'z'.repeat(30_000)}` }, image];

    const result = await limiter.limit(body, context());

    if (!Array.isArray(result.body)) throw new Error('expected content parts body');
    const rendered = result.body.map((part) => (part.type === 'text' ? part.text : '')).join('');
    expect(rendered).toContain(
      '[Per-line truncation occurred; the complete text output was saved to a file (media parts stay attached to this result).',
    );
    expect(result.body).toContainEqual(image);
  });

  it('replaces the body when per-line shaping still exceeds the char cap', async () => {
    const full = `${'y'.repeat(3_000)}\n`.repeat(40);

    const { text } = await limitText(full);

    expect(text).toContain('Tool output exceeded 50000 characters');
    expect(text).not.toContain('Per-line truncation occurred');
    expect(saved.get(outputPathOf(text))).toBe(full);
  });

  it('delivers long lines whole while the total fits the budget', async () => {
    const body = `prefix\n${'x'.repeat(30_000)}`;

    await expect(limiter.limit(body, context())).resolves.toEqual({ body, truncated: false });
    expect(saved.size).toBe(0);
  });

  it('honors configured limits', async () => {
    const result = await boundedResult({ maxChars: 100, maxLineChars: 20 }).limit(
      `${'a'.repeat(60)}\n${'b'.repeat(60)}`,
      context(),
    );

    if (typeof result.body !== 'string') throw new Error('expected string body');
    expect(result.truncated).toBe(true);
    expect(result.body.startsWith(`${'a'.repeat(5)}[...truncated]\n${'b'.repeat(6)}[...truncated]\n`)).toBe(true);
  });

  it('persists oversized text content parts as one complete text file', async () => {
    const body: ContentPart[] = [{ type: 'text', text: 'first\n' }, { type: 'text', text: 'y'.repeat(50_001) }];

    const result = await limiter.limit(body, context());

    expect(result.truncated).toBe(true);
    if (!Array.isArray(result.body)) throw new Error('expected content parts body');
    const texts = result.body.map((part) => (part.type === 'text' ? part.text : '')).join('');
    expect(texts).toContain('Per-line truncation occurred');
    expect(saved.get(outputPathOf(texts))).toBe(`first\n${'y'.repeat(50_001)}`);
  });

  it('renders a bounded preview without a pointer when preserving fails', async () => {
    const failing = { preserve: async () => undefined };
    const thrown = {
      preserve: async () => {
        throw new Error('disk full');
      },
    };

    const longLine = await limitText('x'.repeat(60_000), failing);
    expect(longLine.truncated).toBe(true);
    expect(longLine.text).not.toContain('output_path:');
    expect(longLine.text).toContain('could not be saved to a file');
    expect(longLine.text.length).toBeLessThan(10_000);

    const shortLines = await limitText('short line\n'.repeat(6_000), thrown);
    expect(shortLines.truncated).toBe(true);
    expect(shortLines.text).not.toContain('output_path:');
    expect(shortLines.text).toContain('could not be saved to a file');
    expect(shortLines.text.length).toBeLessThan(10_000);
  });

  it('does not split a surrogate pair when shaping a long line', async () => {
    const emojiLine = `${'a'.repeat(1_983)}\u{1F600}${'\u{1F600}'.repeat(20)}`;
    const full = `${'x'.repeat(49_000)}\n${emojiLine}`;

    const { text } = await limitText(full);

    expect(text).toContain('Per-line truncation occurred');
    expect(text).toContain(`${'a'.repeat(1_983)}\u{1F600}[...truncated]`);
    expect(LONE_SURROGATE.test(text)).toBe(false);
    expect(saved.get(outputPathOf(text))).toBe(full);
  });

  it('keeps head and tail previews on code point boundaries', async () => {
    const head = `${'b'.repeat(4_095)}\u{1F600}\n`;
    const filler = `${'m'.repeat(99)}\n`.repeat(520);
    const tail = `\u{1F600}${'t'.repeat(1_023)}`;
    const full = `${head}${filler}${tail}`;

    const { text } = await limitText(full);

    expect(text).toContain(`[preview: chars [0, ${String(4_095)})]`);
    expect(text).toContain(`[elided: chars [${String(4_095)}, ${String(full.length - 1_023)})]`);
    expect(text).toContain(`[preview: chars [${String(full.length - 1_023)}, ${String(full.length)})]`);
    expect(LONE_SURROGATE.test(text)).toBe(false);
  });

  it('keeps the retained spill on a code point boundary', async () => {
    const pad = 'c'.repeat(9_999_999);
    const full = `${pad}\u{1F600}${'d'.repeat(100)}`;

    const { text } = await limitText(full);

    expect(text).toContain('the first 9999999 characters (of 10000101) were saved');
    const preserved = saved.get(outputPathOf(text));
    expect(preserved).toBe(pad);
    expect(LONE_SURROGATE.test(preserved ?? '')).toBe(false);
  });
});

describe('unboundedResult', () => {
  it('passes any body through untouched', async () => {
    const body = 'x'.repeat(200_000);
    const preserve = async () => {
      throw new Error('must not preserve');
    };

    expect(await unboundedResult.limit(body, { call: { id: 'c', name: 'Read' }, preserve })).toEqual({
      body,
      truncated: false,
    });
  });
});

function outputPathOf(text: string): string {
  const match = /^output_path: (.+?)\]?$/m.exec(text);
  if (match === null) throw new Error('expected rendered output to include output_path');
  return match[1]!;
}
