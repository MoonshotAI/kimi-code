// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { codeLanguageFromPath } from '../../../src/renderer/core/lib/codeLanguage';
import {
  ensureCoreHighlighter,
  resetCoreHighlighter,
} from '../../../src/renderer/features/lib/shikiCore';
import {
  compactTokenLine,
  compactTokenLines,
  tokenizeBlocksChunked,
  type HighlightToken,
  type HighlightWorkerRequest,
  type HighlightWorkerResponse,
} from '../../../src/renderer/features/lib/shikiTokens';
import {
  HIGHLIGHT_WORKER_IDLE_MS,
  highlightBlocks,
  isShikiWorkerAlive,
  resetShikiHighlighter,
} from '../../../src/renderer/features/lib/shikiHighlighter';

class FakeShikiWorker {
  static instances: FakeShikiWorker[] = [];
  static throwOnConstruct = false;
  onmessage: ((event: MessageEvent<HighlightWorkerResponse>) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onmessageerror: ((event: Event) => void) | null = null;
  posted: HighlightWorkerRequest[] = [];
  terminated = false;

  constructor() {
    if (FakeShikiWorker.throwOnConstruct) {
      throw new Error('Worker blocked');
    }
    FakeShikiWorker.instances.push(this);
  }

  postMessage(msg: HighlightWorkerRequest): void {
    this.posted.push(msg);
  }

  terminate(): void {
    this.terminated = true;
  }

  emit(data: HighlightWorkerResponse): void {
    this.onmessage?.({ data } as MessageEvent<HighlightWorkerResponse>);
  }

  fail(): void {
    this.onerror?.(new Event('error'));
  }

  messageFail(): void {
    this.onmessageerror?.(new Event('messageerror'));
  }
}

beforeEach(() => {
  resetShikiHighlighter();
  FakeShikiWorker.instances = [];
  FakeShikiWorker.throwOnConstruct = false;
  vi.stubGlobal('Worker', FakeShikiWorker);
});

afterEach(() => {
  resetShikiHighlighter();
  resetCoreHighlighter();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('shikiTokens', () => {
  it('merges adjacent tokens sharing color and fontStyle when enabled, and keeps them separate when disabled', () => {
    const raw = [
      { content: 'const', color: '#ff0000', offset: 0, fontStyle: 0 },
      { content: ' ', color: '#ff0000', offset: 5, fontStyle: 0 },
      { content: 'x', color: '#00ff00', offset: 6, fontStyle: 0 },
      { content: '=', color: '#00ff00', offset: 7, fontStyle: 1 },
      { content: '1', color: '#00ff00', offset: 8, fontStyle: 1 },
    ];
    expect(compactTokenLine(raw, true)).toEqual([
      { content: 'const ', color: '#ff0000' },
      { content: 'x', color: '#00ff00' },
      { content: '=1', color: '#00ff00', fontStyle: 1 },
    ]);
    expect(compactTokenLine(raw, false)).toEqual([
      { content: 'const', color: '#ff0000' },
      { content: ' ', color: '#ff0000' },
      { content: 'x', color: '#00ff00' },
      { content: '=', color: '#00ff00', fontStyle: 1 },
      { content: '1', color: '#00ff00', fontStyle: 1 },
    ]);
  });

  it('absorbs plain whitespace into preceding runs and leaves leading indentation unstyled unless underlined', () => {
    const raw = [
      { content: '  ', color: '#24292e', offset: 0, fontStyle: 0 },
      { content: 'export', color: '#cf222e', offset: 2, fontStyle: 0 },
      { content: ' ', color: '#24292e', offset: 8, fontStyle: 0 },
      { content: 'function', color: '#cf222e', offset: 9, fontStyle: 0 },
      { content: ' ', color: '#24292e', offset: 17, fontStyle: 4 },
      { content: 'foo', color: '#8250df', offset: 18, fontStyle: 0 },
    ];
    expect(compactTokenLine(raw, true)).toEqual([
      { content: '  ' },
      { content: 'export function', color: '#cf222e' },
      { content: ' ', color: '#24292e', fontStyle: 4 },
      { content: 'foo', color: '#8250df' },
    ]);
  });

  it('produces identical tokens across chunk boundaries for multiline comments, template literals, and line comments', async () => {
    const sampleLines = [
      '/* block comment start',
      ' * middle of block comment',
      ' * still inside comment',
      ' */',
      '// single-line comment at boundary',
      'export function greet(name: string): string {',
      '  const tpl = `hello',
      '    multiline ${name.toUpperCase()}',
      '    world`;',
      '  return tpl + "!";',
      '}',
    ];
    const highlighter = (await ensureCoreHighlighter('ts', 'github-dark', []))!;
    const singleShot = compactTokenLines(
      highlighter.codeToTokens(sampleLines.join('\n'), { lang: 'ts', theme: 'github-dark' }).tokens,
      true,
    );

    const streamed: Array<readonly HighlightToken[]> = Array.from({ length: sampleLines.length });
    const chunkStarts: number[] = [];
    const completed = await tokenizeBlocksChunked(highlighter, {
      lang: 'ts',
      theme: 'github-dark',
      blocks: [{ key: 'plain', lines: sampleLines }],
      firstChunkLines: 3,
      chunkLines: 2,
      mergeAdjacent: true,
      isCancelled: () => false,
      yieldTick: async () => {},
      onChunk: (_key, startLine, tokens) => {
        chunkStarts.push(startLine);
        for (let i = 0; i < tokens.length; i++) streamed[startLine + i] = tokens[i]!;
      },
    });

    expect(completed).toBe(true);
    expect(chunkStarts).toEqual([0, 3, 5, 7, 9]);
    expect(streamed).toEqual(singleShot);
  }, 15_000);

  it('loads fine-grained Shiki languages and aliases without pulling the full bundle', async () => {
    for (const [lang, sample] of [
      ['ts', 'export const n: number = 1;'],
      ['kt', 'fun main() = println("hi")'],
      ['kts', 'val x = 42'],
      ['sh', 'echo "$HOME"'],
      ['bash', 'if [ -f a ]; then echo ok; fi'],
      ['cs', 'public class Foo {}'],
      ['ps1', '$x = 1'],
      ['yml', 'key: value'],
      ['md', '# Heading'],
      ['makefile', 'all:\n\techo ok'],
      ['dockerfile', 'FROM node:22'],
      ['proto', 'syntax = "proto3";'],
      ['bat', '@echo off'],
    ] as const) {
      const hl = await ensureCoreHighlighter(lang, 'github-light', []);
      expect(hl).not.toBeNull();
      const res = hl!.codeToTokens(sample, { lang, theme: 'github-light' });
      expect(res.tokens.length).toBeGreaterThan(0);
    }
  }, 30_000);

  it.each([
    ['md', ['```ts', 'const a: number = 1;', '```']],
    ['md', ['~~~python', 'def f(): return 1', '~~~']],
    ['md', ['```bash', 'echo "$HOME" | grep x', '```']],
    ['markdown', ['```json', '{"a": 1}', '```']],
    ['mdx', ['```typescript', 'const a: number = 1;', '```']],
    ['md', ['```clj', '(defn f [x] (+ x 1))', '```']],
    ['vue', ['<style lang="scss">', '$gap: 4px;', '</style>']],
    ['svelte', ['<style lang="scss">', '$gap: 4px;', '</style>']],
  ] as const)('colors the code inside a %s file: %j', async (lang, lines) => {
    const blocks = [{ key: 'plain', lines }];
    const highlighter = (await ensureCoreHighlighter(lang, 'github-light', blocks))!;
    const { tokens } = highlighter.codeToTokens(lines.join('\n'), { lang, theme: 'github-light' });
    const colors = new Set(tokens[1]!.map((token) => token.color));
    expect(colors.size).toBeGreaterThan(1);
  }, 15_000);

  it('keeps highlighting a Markdown file whose code block names an unknown language', async () => {
    const lines = ['# Title', '', '```not-a-language', 'const a = 1;', '```'];
    const highlighter = (await ensureCoreHighlighter('md', 'github-light', [{ key: 'plain', lines }]))!;
    const { tokens } = highlighter.codeToTokens(lines.join('\n'), { lang: 'md', theme: 'github-light' });
    expect(tokens).toHaveLength(5);
    expect(tokens[0]![0]!.color).not.toBe(tokens[3]![0]!.color);
  }, 15_000);

  it('maintains 1:1 exhaustiveness between codeLanguage.ts mappings and shikiCore.ts LANG_LOADERS', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const codeLanguageSource = readFileSync(
      resolve(here, '../../../src/renderer/core/lib/codeLanguage.ts'),
      'utf8',
    );
    const shikiCoreSource = readFileSync(
      resolve(here, '../../../src/renderer/features/lib/shikiCore.ts'),
      'utf8',
    );

    const extBlock = /const EXTENSION_LANGUAGES[^=]*=\s*\{([\s\S]*?)\};/.exec(codeLanguageSource)?.[1] ?? '';
    const specialBlock = /const SPECIAL_FILENAMES[^=]*=\s*\{([\s\S]*?)\};/.exec(codeLanguageSource)?.[1] ?? '';
    const loaderBlock = /const LANG_LOADERS[^=]*=\s*\{([\s\S]*?)\};/.exec(shikiCoreSource)?.[1] ?? '';

    const mappedLangs = new Set<string>();
    for (const match of extBlock.matchAll(/['"]?([\w.-]+)['"]?\s*:\s*'([\w-]+)'/g)) {
      const ext = match[1]!;
      const lang = match[2]!;
      mappedLangs.add(lang);
      expect(codeLanguageFromPath(`sample.${ext}`)).toBe(lang);
    }
    for (const match of specialBlock.matchAll(/['"]?([\w.-]+)['"]?\s*:\s*'([\w-]+)'/g)) {
      const filename = match[1]!;
      const lang = match[2]!;
      mappedLangs.add(lang);
      expect(codeLanguageFromPath(`dir/${filename}`)).toBe(lang);
    }

    const loaderLangs = new Set<string>();
    for (const match of loaderBlock.matchAll(/^\s*['"]?([\w-]+)['"]?\s*:/gm)) {
      loaderLangs.add(match[1]!);
    }

    expect(mappedLangs.size).toBeGreaterThan(40);
    expect([...loaderLangs].toSorted()).toEqual([...mappedLangs].toSorted());
  });
});

describe('shikiHighlighter worker client', () => {
  it('streams chunks, prioritizes high-priority jobs, and ignores cancelled stale responses', () => {
    const events: string[] = [];
    const first = highlightBlocks({
      lang: 'ts',
      theme: 'github-dark',
      blocks: [{ key: 'plain', lines: ['const a = 1;'] }],
      priority: 1,
      onChunk: (key, start, tokens) => events.push(`first:${key}:${start}:${tokens.length}`),
      onDone: () => events.push('first:done'),
    });
    const low = highlightBlocks({
      lang: 'ts',
      theme: 'github-dark',
      blocks: [{ key: 'plain', lines: ['const low = 1;'] }],
      priority: 1,
      onChunk: () => events.push('low:chunk'),
      onDone: () => events.push('low:done'),
    });
    const high = highlightBlocks({
      lang: 'ts',
      theme: 'github-dark',
      blocks: [{ key: 'plain', lines: ['const high = 1;'] }],
      priority: 2,
      onChunk: (key, start) => events.push(`high:${key}:${start}`),
      onDone: () => events.push('high:done'),
    });

    expect(FakeShikiWorker.instances).toHaveLength(1);
    const worker = FakeShikiWorker.instances[0]!;
    expect(worker.posted).toHaveLength(1);
    const firstId = worker.posted[0]!.id;

    worker.emit({ type: 'chunk', id: firstId, key: 'plain', startLine: 0, tokens: [[{ content: 'const', color: '#f00' }]] });
    first.cancel();
    worker.emit({ type: 'chunk', id: firstId, key: 'plain', startLine: 1, tokens: [[{ content: 'stale' }]] });
    worker.emit({ type: 'done', id: firstId });

    expect(worker.posted.map((msg) => msg.type)).toEqual(['highlight', 'cancel', 'highlight']);
    const nextJob = worker.posted[2]!;
    expect(nextJob).toMatchObject({
      type: 'highlight',
      blocks: [{ lines: ['const high = 1;'] }],
    });

    worker.emit({ type: 'chunk', id: nextJob.id, key: 'plain', startLine: 0, tokens: [[{ content: 'const', color: '#0f0' }]] });
    worker.emit({ type: 'done', id: nextJob.id });
    const lowJob = worker.posted[3]!;
    expect(lowJob.type).toBe('highlight');
    worker.emit({ type: 'done', id: lowJob.id });
    low.cancel();
    high.cancel();

    expect(events).toEqual(['first:plain:0:1', 'high:plain:0', 'high:done', 'low:done']);
  });

  it('terminates the idle worker after timeout and restarts it on the next job', () => {
    vi.useFakeTimers();
    highlightBlocks({
      lang: 'ts',
      theme: 'github-light',
      blocks: [{ key: 'plain', lines: ['const a = 1;'] }],
      onChunk: () => {},
    });
    const firstWorker = FakeShikiWorker.instances[0]!;
    expect(isShikiWorkerAlive()).toBe(true);
    vi.advanceTimersByTime(HIGHLIGHT_WORKER_IDLE_MS * 2);
    expect(firstWorker.terminated).toBe(false);

    firstWorker.emit({ type: 'done', id: firstWorker.posted[0]!.id });
    vi.advanceTimersByTime(HIGHLIGHT_WORKER_IDLE_MS - 1);
    expect(firstWorker.terminated).toBe(false);
    vi.advanceTimersByTime(1);
    expect(firstWorker.terminated).toBe(true);
    expect(isShikiWorkerAlive()).toBe(false);

    highlightBlocks({
      lang: 'ts',
      theme: 'github-light',
      blocks: [{ key: 'plain', lines: ['const b = 2;'] }],
      onChunk: () => {},
    });
    expect(FakeShikiWorker.instances).toHaveLength(2);
    expect(isShikiWorkerAlive()).toBe(true);
  });

  it('falls back to main-thread codeToTokens for in-flight and queued jobs when the worker fails', async () => {
    const received: string[] = [];
    let doneCount = 0;
    const onDone = () => { doneCount += 1; };

    highlightBlocks({
      lang: 'ts',
      theme: 'github-dark',
      blocks: [{ key: 'a', lines: ['const active = 1;'] }],
      onChunk: (key, _start, tokens) => received.push(`${key}:${tokens[0]!.some((t) => Boolean(t.color))}`),
      onDone,
    });
    highlightBlocks({
      lang: 'ts',
      theme: 'github-dark',
      blocks: [{ key: 'b', lines: ['const queued = 2;'] }],
      onChunk: (key, _start, tokens) => received.push(`${key}:${tokens[0]!.some((t) => Boolean(t.color))}`),
      onDone,
    });

    const worker = FakeShikiWorker.instances[0]!;
    worker.fail();
    expect(worker.terminated).toBe(true);

    await vi.waitFor(() => expect(doneCount).toBe(2), { timeout: 15_000 });
    expect(received).toEqual(['a:true', 'b:true']);

    let thirdDone = false;
    highlightBlocks({
      lang: 'ts',
      theme: 'github-dark',
      blocks: [{ key: 'c', lines: ['export const c = 3;'] }],
      onChunk: () => {},
      onDone: () => { thirdDone = true; },
    });
    await vi.waitFor(() => expect(thirdDone).toBe(true), { timeout: 15_000 });
    expect(FakeShikiWorker.instances).toHaveLength(1);
  }, 20_000);

  it('continues pumping queued jobs even if an onDone callback throws', () => {
    let secondCompleted = false;
    highlightBlocks({
      lang: 'ts',
      theme: 'github-dark',
      blocks: [{ key: 'first', lines: ['const a = 1;'] }],
      onChunk: () => {},
      onDone: () => {
        throw new Error('consumer bug');
      },
    });
    highlightBlocks({
      lang: 'ts',
      theme: 'github-dark',
      blocks: [{ key: 'second', lines: ['const b = 2;'] }],
      onChunk: () => {},
      onDone: () => {
        secondCompleted = true;
      },
    });

    const worker = FakeShikiWorker.instances[0]!;
    expect(worker.posted).toHaveLength(1);
    const firstId = worker.posted[0]!.id;
    expect(() => worker.emit({ type: 'done', id: firstId })).toThrow('consumer bug');
    expect(worker.posted).toHaveLength(2);
    worker.emit({ type: 'done', id: worker.posted[1]!.id });
    expect(secondCompleted).toBe(true);
  });

  it('falls back to main-thread codeToTokens when Worker is unavailable', async () => {
    vi.stubGlobal('Worker', undefined);
    let hasColor = false;
    let done = false;
    highlightBlocks({
      lang: 'ts',
      theme: 'github-light',
      blocks: [{ key: 'plain', lines: ['export const x = 42;'] }],
      onChunk: (_key, _start, tokens) => {
        hasColor = tokens[0]!.some((token) => Boolean(token.color));
      },
      onDone: () => { done = true; },
    });
    await vi.waitFor(() => expect(done).toBe(true), { timeout: 15_000 });
    expect(hasColor).toBe(true);
  }, 15_000);
});
