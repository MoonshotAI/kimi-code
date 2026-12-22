import type { PageSample, SampledRow } from './page-sampler';

export type PictureRule = 'blank' | 'message-gone' | 'message-nowhere' | 'jump' | 'flicker' | 'restless';

export interface Withdrawal {
  readonly withdrawn: true;
}

export type PictureEvent = PageSample | Withdrawal;

export interface PictureProblem {
  readonly rule: PictureRule;
  readonly at: number;
  readonly path: string;
  readonly detail: string;
  readonly frames: readonly string[];
}

const AT_BOTTOM = 2;
const SAME = 1;
const JUMP = 4;
const FRAMES_BEFORE = 6;
const FRAMES_AFTER = 4;

interface Conversation {
  readonly document: number;
  readonly path: string;
  shown: boolean;
  blank: boolean;
  restless: boolean;
  user: SampledRow | undefined;
  typed: { readonly text: string; readonly size: number; readonly queued: number } | undefined;
  following: boolean;
  last: PageSample | undefined;
  readonly resting: Map<string, { readonly height: number; left: number | undefined }>;
}

function begin(sample: PageSample): Conversation {
  return { document: sample.document, path: sample.path, shown: false, blank: false, restless: false, user: undefined, typed: undefined, following: false, last: undefined, resting: new Map() };
}

const heightOf = (row: SampledRow): number => row.bottom - row.top;

function sameArea(before: PageSample, after: PageSample): boolean {
  return before.width === after.width && before.height === after.height && before.composerTop === after.composerTop;
}

function sameText(left: string, right: string): boolean {
  return left !== '' && right !== '' && (left.startsWith(right) || right.startsWith(left));
}

function jumped(before: PageSample, after: PageSample): string | undefined {
  if (!sameArea(before, after) || after.size < before.size || after.queued.length !== before.queued.length) return undefined;
  const kept = after.rows.flatMap((row) => {
    const old = before.rows.find((candidate) => candidate.key === row.key);
    return old === undefined ? [] : [{ row, old }];
  });
  if (kept.length === 0) {
    if (after.rows.length === 0 || before.rows.length === 0) return undefined;
    const oldest = Math.min(...before.rows.map((row) => row.position));
    const newest = Math.max(...after.rows.map((row) => row.position));
    return newest < oldest ? `message ${oldest} was on screen, then only older messages up to ${newest} were` : undefined;
  }
  if (kept.some(({ row, old }) => Math.abs(heightOf(row) - heightOf(old)) > SAME)) return undefined;
  const down = Math.min(...kept.map(({ row, old }) => row.top - old.top));
  return down > JUMP ? `message ${kept[0]!.row.position} moved down by ${down} px although no message on screen changed its size` : undefined;
}

function flickered(state: Conversation, sample: PageSample): string | undefined {
  let found: string | undefined;
  const finished = sample.working === '' && sample.waiting === '';
  for (const row of sample.rows) {
    if (row.kind === 'user') continue;
    const height = heightOf(row);
    const rest = state.resting.get(row.key);
    if (rest !== undefined) {
      if (Math.abs(height - rest.height) > SAME) {
        if (rest.left === undefined || Math.abs(height - rest.height) > Math.abs(rest.left - rest.height)) rest.left = height;
        if (!finished) continue;
      } else if (rest.left !== undefined) {
        found ??= `finished message ${row.position} went from ${rest.height} px to ${rest.left} px high and back`;
        rest.left = undefined;
      }
    }
    if (rest?.height !== height && finished) state.resting.set(row.key, { height, left: undefined });
  }
  return found;
}

export function describeFrame(sample: PageSample): string {
  const rows = sample.rows.map((row) => `${row.position}:${row.kind}[${row.top}..${row.bottom}]${row.content ? '' : ' without content'}${row.kind === 'user' ? ` ${JSON.stringify(row.text)}` : ''}`);
  const facts = [
    `${sample.size} messages`,
    `scrolled ${sample.scrollTop}/${sample.scrollRange}`,
    ...(sample.composer === undefined || sample.composer === '' ? [] : [`input ${JSON.stringify(sample.composer)}`]),
    ...(sample.working === '' ? [] : [`says ${JSON.stringify(sample.working)}`]),
    ...(sample.waiting === '' ? [] : [`says ${JSON.stringify(sample.waiting)}`]),
    ...(sample.queued.length === 0 ? [] : [`queued ${JSON.stringify(sample.queued)}`]),
    ...(sample.covered ? ['covered'] : []),
    ...(sample.settled ? [] : ['changed again before it was read']),
  ];
  return `${sample.at} ms ${facts.join(', ')}; on screen: ${rows.length === 0 ? 'nothing' : rows.join(', ')}`;
}

export function pictureProblems(events: readonly PictureEvent[]): readonly PictureProblem[] {
  const problems: PictureProblem[] = [];
  const recent: string[] = [];
  const open: { readonly frames: string[]; left: number }[] = [];
  let withdrawals = 0;
  let state: Conversation | undefined;
  for (const event of events) {
    if ('withdrawn' in event) {
      withdrawals += 1;
      continue;
    }
    const sample = event;
    recent.push(describeFrame(sample));
    if (recent.length > FRAMES_BEFORE + 1) recent.shift();
    for (const problem of open) {
      if (problem.left > 0) problem.frames.push(`then ${recent.at(-1)!}`);
      problem.left -= 1;
    }
    if (state === undefined || state.document !== sample.document || state.path !== sample.path) state = begin(sample);
    if (withdrawals > 0 && state.user !== undefined && sample.size < state.user.position) {
      withdrawals -= 1;
      state = begin(sample);
    }
    const waited = state.user;
    if (waited !== undefined && sample.settled && !sample.covered && sample.size < waited.position) {
      const moved = sample.rows.find((row) => row.kind === 'user' && row.text === waited.text);
      if (moved !== undefined) state.user = moved;
      else if (sameText(sample.composer ?? '', waited.text) || sample.queued.some((text) => sameText(text, waited.text))) state = begin(sample);
    }
    const current: Conversation = state;
    const report = (rule: PictureRule, detail: string | undefined): void => {
      if (detail === undefined) return;
      const frames = [...recent];
      problems.push({ rule, at: sample.at, path: sample.path, detail, frames });
      open.push({ frames, left: FRAMES_AFTER });
    };

    const user = sample.rows.findLast((row) => row.kind === 'user' && row.content);
    if (user !== undefined && user.position >= (current.user?.position ?? 0)) {
      if (user.position !== current.user?.position) withdrawals = 0;
      current.user = user;
    }
    if (sample.restless && !current.restless) report('restless', 'the page kept changing its layout again after every frame, for dozens of frames in a row');
    current.restless = sample.restless;
    if (!sample.settled || sample.covered) continue;

    const shown = sample.rows.some((row) => row.content);
    if (current.shown && !shown && !current.blank) report('blank', `the conversation showed messages, then none${sample.waiting === '' ? '' : ` but ${JSON.stringify(sample.waiting)}`}`);
    current.blank = current.shown && !shown;
    current.shown ||= shown;

    if (current.user !== undefined && sample.size < current.user.position) {
      report('message-gone', `the user's message ${JSON.stringify(current.user.text)} was in the conversation, then left it`);
      current.user = undefined;
    }

    if (sample.composer !== undefined && sample.composer !== '') {
      current.typed = sample.working === '' && !sample.composer.startsWith('/') ? { text: sample.composer, size: sample.size, queued: sample.queued.length } : undefined;
    } else if (sample.working !== '' && current.typed !== undefined) {
      const { text, size, queued } = current.typed;
      if (size > 0 && sample.size <= size && sample.queued.length <= queued) {
        report('message-nowhere', `${JSON.stringify(text)} left the input and the page says ${JSON.stringify(sample.working)}, but the message is neither in the conversation nor in the queue`);
      }
      current.typed = undefined;
    }

    if (current.last !== undefined && current.last.inputs !== sample.inputs) current.following = false;
    if (sample.scrollRange - sample.scrollTop <= AT_BOTTOM) current.following = true;
    if (current.last !== undefined && current.following && current.last.inputs === sample.inputs) report('jump', jumped(current.last, sample));

    if (current.last !== undefined && (current.last.inputs !== sample.inputs || current.last.width !== sample.width || current.last.height !== sample.height)) current.resting.clear();
    report('flicker', flickered(current, sample));
    current.last = sample;
  }
  return problems;
}
