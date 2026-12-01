import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parseLogLine, readLogs } from '../../src/lib/log-reader';

describe('parseLogLine', () => {
  it('parses time, level, message, and trailing key=value fields', () => {
    const line =
      '2026-06-15T05:32:08.722Z INFO  llm config  turnStep=0.1 provider=openai model=coding-model-okapi thinkingEffort=high';
    const parsed = parseLogLine(line, 7);
    expect(parsed.lineNo).toBe(7);
    expect(parsed.time).toBe('2026-06-15T05:32:08.722Z');
    expect(parsed.level).toBe('INFO');
    expect(parsed.message).toBe('llm config');
    expect(parsed.fields).toEqual({
      turnStep: '0.1',
      provider: 'openai',
      model: 'coding-model-okapi',
      thinkingEffort: 'high',
    });
  });

  it('handles a message with no fields', () => {
    const parsed = parseLogLine('2026-06-15T05:32:16.680Z WARN  something happened', 1);
    expect(parsed.level).toBe('WARN');
    expect(parsed.message).toBe('something happened');
    expect(parsed.fields).toEqual({});
  });

  it('keeps unparseable lines verbatim as a message', () => {
    const parsed = parseLogLine('    at someStackFrame (file.ts:1:2)', 3);
    expect(parsed.time).toBeNull();
    expect(parsed.level).toBeNull();
    expect(parsed.message).toBe('    at someStackFrame (file.ts:1:2)');
    expect(parsed.raw).toBe('    at someStackFrame (file.ts:1:2)');
  });
});

describe('readLogs', () => {
  let dir: string | null = null;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = null;
  });

  async function tempDir(): Promise<string> {
    dir = await mkdtemp(join(tmpdir(), 'vis-log-reader-'));
    return dir;
  }

  it('keeps only the tail maxLines and reports truncation', async () => {
    const base = await tempDir();
    const path = join(base, 'a.log');
    await writeFile(path, Array.from({ length: 10 }, (_, i) => `line ${i}`).join('\n') + '\n');

    const result = await readLogs([path], 4);
    expect(result).not.toBeNull();
    expect(result!.truncated).toBe(true);
    expect(result!.lines.map((l) => l.raw)).toEqual(['line 6', 'line 7', 'line 8', 'line 9']);
    // Line numbers stay continuous with what was dropped.
    expect(result!.lines.map((l) => l.lineNo)).toEqual([7, 8, 9, 10]);
  });

  it('streams a log larger than the cap without dropping the tail', async () => {
    const base = await tempDir();
    const path = join(base, 'big.log');
    const count = 50_000;
    await writeFile(
      path,
      Array.from({ length: count }, (_, i) => `2026-06-01T00:00:00.000Z INFO  m${i}`).join('\n') +
        '\n',
    );

    const result = await readLogs([path], 100);
    expect(result!.truncated).toBe(true);
    expect(result!.lines).toHaveLength(100);
    expect(result!.lines.at(-1)!.message).toBe(`m${count - 1}`);
    expect(result!.lines[0]!.lineNo).toBe(count - 99);
  });

  it('concatenates files in order and does not report truncation for a complete read', async () => {
    const base = await tempDir();
    const first = join(base, 'a.log.1');
    const second = join(base, 'a.log');
    await writeFile(first, 'old\n');
    await writeFile(second, 'new\n');

    const result = await readLogs([first, second]);
    expect(result!.truncated).toBe(false);
    expect(result!.lines.map((l) => l.raw)).toEqual(['old', 'new']);
    expect(result!.lines.map((l) => l.lineNo)).toEqual([1, 2]);
  });

  it('marks the result truncated when one of the files cannot be read', async () => {
    const base = await tempDir();
    const good = join(base, 'a.log');
    await writeFile(good, 'kept\n');

    const result = await readLogs([join(base, 'missing.log'), good]);
    expect(result).not.toBeNull();
    expect(result!.truncated).toBe(true);
    expect(result!.lines.map((l) => l.raw)).toEqual(['kept']);
  });

  it('returns null when no file could be read', async () => {
    const base = await tempDir();
    expect(await readLogs([join(base, 'missing.log')])).toBeNull();
  });
});
