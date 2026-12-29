import { approvalScreenReader } from '../surfaces/tui';
import { REPLAY_TYPES, SECOND_TERMINAL_CAST, TRUNCATED_MARKER } from './replay';
import type { RecordStep, ReplayText, RunRecord } from './run-record';
import { VERB_NAMES } from './verbs';

const begin = '\x1b[?2026h';
const end = '\x1b[?2026l';
const verbs = new Set<string>(VERB_NAMES);

const cursorOnly = /^(?:\x1b\[(?:[0-9]*[A-G]|\?25[lh]))*$/;
const maxFrames = 256;

function windowOf(record: RunRecord, step: RecordStep, replays: readonly ReplayText[]) {
  const actions = record.steps.filter(s => verbs.has(s.action));
  let index = 0;
  let window: { columns: number; rows: number; before: string; after: string } | undefined;
  for (const replay of replays) {
    if (replay.contentType !== REPLAY_TYPES.cast || replay.name === SECOND_TERMINAL_CAST) continue;
    const media = record.media.filter(m => m.name === replay.name);
    const start = media[0]?.startMs;
    if (media.length !== 1 || start === undefined || !Number.isFinite(start)) return undefined;
    const [header, ...events] = replay.text.trimEnd().split('\n');
    const { version, term } = JSON.parse(header ?? '');
    if (version !== 3) return undefined;
    let ms = start;
    let selected = false;
    let output = '';
    for (const line of events) {
      const event: unknown = JSON.parse(line);
      if (!Array.isArray(event) || event.length !== 3) return undefined;
      const [delta, type, value] = event;
      if (!Number.isFinite(delta) || delta < 0 || typeof value !== 'string') return undefined;
      ms += Math.round(delta * 1000);
      if (type === 'm') {
        const action = actions[index++];
        if (value === TRUNCATED_MARKER || action?.title !== value) return undefined;
        selected = action === step;
      } else if (type === 'i') {
        if (!selected) continue;
        if (value !== '1' || window || ms < step.startMs || ms >= step.endMs) return undefined;
        window = { columns: term.cols, rows: term.rows, before: output, after: '' };
      } else if (type === 'o') {
        if (!window) output += value;
        else if (selected && ms < step.endMs) window.after += value;
      } else if (type === 'x') break;
      else return undefined;
    }
  }
  return index === actions.length ? window : undefined;
}

export async function approvalReplay(record: RunRecord, stepIndex: number, replays: readonly ReplayText[]): Promise<RunRecord['tuiApproval']> {
  const step = record.steps[stepIndex - 1];
  if (!step || step.action !== 'approve' || record.problems.length || step.wallDurationMs !== undefined) return undefined;
  const args = step.params?.['args'];
  if (!Array.isArray(args) || args.length !== 0) return undefined;
  if (record.calls) {
    const calls = record.calls.filter(call => call.step === step.callId);
    const call = calls[0];
    if (calls.length !== 1 || !call || call.action !== 'approve' || call.client !== 0 || call.phase !== 'driver' || call.outcome !== 'threw') return undefined;
  }
  const window = windowOf(record, step, replays);
  if (!window || window.before.lastIndexOf(begin) > window.before.lastIndexOf(end)) return undefined;
  const read = approvalScreenReader(window.columns, window.rows);
  if (!read) return undefined;
  const before = await read(window.before);
  if (!before?.approval || !before.command) return undefined;
  const wanted = `Approved: Running: ${before.command}`;
  if (before.notices.includes(wanted)) return undefined;
  let offset = 0;
  let frame = 0;
  let firstFrame: number | undefined;
  let inLastFrame = false;
  while (offset < window.after.length) {
    const open = window.after.indexOf(begin, offset);
    if (open < 0) break;
    const close = window.after.indexOf(end, open + begin.length);
    const nested = window.after.indexOf(begin, open + begin.length);
    frame++;
    if (frame > maxFrames || !cursorOnly.test(window.after.slice(offset, open)) || close < 0 || (nested >= 0 && nested < close)) return undefined;
    const screen = await read(window.after.slice(offset, close + end.length));
    if (!screen) return undefined;
    const fresh = screen.notices.filter(line => !before.notices.includes(line));
    if (fresh.length > 1 || fresh.some(line => line !== wanted)) return undefined;
    inLastFrame = fresh.includes(wanted);
    const replaced = screen.command && screen.command !== before.command;
    if (inLastFrame && (!screen.approval || replaced)) firstFrame ??= frame;
    offset = close + end.length;
  }
  if (!firstFrame || !cursorOnly.test(window.after.slice(offset))) return undefined;
  return { step: stepIndex, firstFrame, inLastFrame };
}
