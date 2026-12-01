// apps/vis/server/src/lib/log-reader.ts
//
// Parse a kimi-code diagnostic log into structured lines for the Logs view.
//
// Lines look like:
//   2026-06-15T05:32:08.722Z INFO  llm config  turnStep=0.1 provider=openai …
// i.e. `<ISO time> <LEVEL> <message>  <key=value …>`. Anything that does not
// match (continuation lines, stack traces) is kept verbatim as a level-less,
// time-less message so nothing is dropped.

import { createReadStream } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';

import type { LogLine } from './agent-record-types';

/** Cap served lines so a multi-hundred-MB log cannot blow up the response.
 *  When exceeded we keep the TAIL (most recent), where failures usually are. */
const MAX_LINES = 20_000;

const LINE_RE = /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z)\s+([A-Za-z]+)\s+(.*)$/;
const FIELD_START_RE = /(^|\s)[A-Za-z_][\w.-]*=/;
const FIELD_RE = /([A-Za-z_][\w.-]*)=(\S+)/g;

export interface LogReadResult {
  lines: LogLine[];
  truncated: boolean;
}

/**
 * Discover a base log file plus its rotated siblings (`<base>`, `<base>.1`,
 * `<base>.2`, …) in chronological order, oldest first.
 *
 * The engine rotates by renaming the active file to `.1` and bumping older
 * archives to higher numbers (`_base/log/fileLog.ts` rotate()), so the
 * un-suffixed file is newest and `.N` is oldest. A bundle whose active log
 * has already rotated away may contain only `<base>.1`, etc. — which the
 * Logs tab must still find.
 */
export async function discoverLogFiles(baseLogPath: string): Promise<string[]> {
  const dir = dirname(baseLogPath);
  const base = basename(baseLogPath);
  let names: string[];
  try {
    names = (await readdir(dir, { withFileTypes: true }))
      .filter((e) => e.isFile())
      .map((e) => e.name);
  } catch {
    return [];
  }
  let hasActive = false;
  const rotated: { n: number; name: string }[] = [];
  const prefix = `${base}.`;
  for (const name of names) {
    if (name === base) {
      hasActive = true;
      continue;
    }
    if (name.startsWith(prefix)) {
      const suffix = name.slice(prefix.length);
      if (/^\d+$/.test(suffix)) rotated.push({ n: Number(suffix), name });
    }
  }
  rotated.sort((a, b) => b.n - a.n); // highest index == oldest → first
  const ordered = rotated.map((r) => join(dir, r.name));
  if (hasActive) ordered.push(join(dir, base)); // active is newest → last
  return ordered;
}

/**
 * Read and parse the given log files in order, concatenated into one structured
 * stream with continuous line numbers. Returns null when none could be read.
 * The MAX_LINES tail cap applies across the combined set.
 *
 * Each file is streamed line by line and the buffer is trimmed back to
 * `maxLines` whenever it grows past twice that, so a multi-hundred-MB log —
 * even one spread over many rotated files — never holds more than about
 * `2 * maxLines` lines in memory. A file that cannot be read (or that fails
 * mid-stream) contributes nothing and marks the result `truncated`, so the UI
 * never presents a silently partial log as complete.
 */
export async function readLogs(
  paths: readonly string[],
  maxLines = MAX_LINES,
): Promise<LogReadResult | null> {
  const buffer: string[] = [];
  let totalLines = 0;
  let read = 0;
  let failed = 0;

  for (const path of paths) {
    const stream = createReadStream(path, { encoding: 'utf8' });
    const rl = createInterface({ input: stream, crlfDelay: Infinity });
    let streamError: unknown = null;
    // readline does not forward input errors on its own; without this listener
    // an unreadable file would be an uncaught 'error' event, and the iterator
    // could wait forever for an 'end' that never comes.
    stream.on('error', (error: unknown) => {
      streamError = error;
      rl.close();
    });

    let aborted = false;
    try {
      for await (const line of rl) {
        buffer.push(line);
        totalLines += 1;
        // Trim in batches: an O(n) shift per line would dominate a large log.
        if (buffer.length > maxLines * 2) buffer.splice(0, buffer.length - maxLines);
      }
    } catch {
      aborted = true;
    }
    if (aborted || streamError !== null) failed += 1;
    else read += 1;
  }
  if (read === 0) return null;

  if (buffer.length > maxLines) buffer.splice(0, buffer.length - maxLines);

  const truncated = totalLines > buffer.length || failed > 0;
  const startLineNo = totalLines > buffer.length ? totalLines - buffer.length : 0;

  const lines: LogLine[] = buffer.map((text, i) => parseLogLine(text, startLineNo + i + 1));
  return { lines, truncated };
}

export function parseLogLine(raw: string, lineNo: number): LogLine {
  const m = LINE_RE.exec(raw);
  if (m === null) {
    return { lineNo, time: null, level: null, message: raw, fields: {}, raw };
  }
  const time = m[1]!;
  const level = m[2]!.toUpperCase();
  const rest = m[3]!;

  const fields: Record<string, string> = {};
  let message = rest;
  const fieldStart = rest.search(FIELD_START_RE);
  if (fieldStart >= 0) {
    message = rest.slice(0, fieldStart).trim();
    const fieldsPart = rest.slice(fieldStart);
    for (const fm of fieldsPart.matchAll(FIELD_RE)) {
      fields[fm[1]!] = fm[2]!;
    }
  }
  return { lineNo, time, level, message: message.trim(), fields, raw };
}
