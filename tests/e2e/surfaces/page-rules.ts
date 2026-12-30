import type { PageSample, SampledArea, SampledRow, SampledText } from './page-sampler';

export type PictureRule = 'blank' | 'message-gone' | 'reply-gone' | 'message-nowhere' | 'jump' | 'flicker' | 'flash' | 'dim' | 'lost' | 'wrong-conversation' | 'restless' | 'covered' | 'resized';

export interface Withdrawal {
  readonly withdrawn: 'undo' | 'stop';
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
const HALF_LINE = 12;
const NOTICED_MS = 500;
const PASSING = /^(?:[\d\s:.,+−-]+(?:ms|s|m|h)?|Loading…?)$/u;
const UNTITLED = 'New session';
const OVERSCROLL = 16;
const LATE_MS = 1000;
const STILL_MS = 150;
const STILL_FRAMES = 3;
const SETTLED_MS = 5000;
const ACTION_MS = 1000;
const SEARCH_MS = 3000;
const QUIET_FRAMES = 12;
const GAP = 48;
const STEPS = 3;
const DIMMER = 0.2;
const FRAMES_BEFORE = 6;
const FRAMES_AFTER = 4;
const CHANGES = 'changes';
const CHANGES_STATE = 'changes-state';
const CHANGES_FILES = 'changes-files';
const REGIONS = new Set(['sidebar', 'header', 'input', 'info', 'panel']);
const SHARED_ACTS = new Set(['popup', 'toast', 'panel', 'info']);

interface Member {
  readonly row: SampledRow;
  readonly finished: boolean;
}

interface Departure {
  readonly at: number;
  readonly counts: boolean;
  readonly answered: boolean;
  readonly keys: readonly string[];
}

interface Seen {
  element: number;
  slot: string;
  height: number;
  gone: Departure | undefined;
}

interface Watched {
  readonly since: string;
  readonly texts: Map<string, Seen>;
  readonly opacities: Map<number, { best: number; dimmed: number | undefined }>;
}

interface LiveRow {
  readonly since: string;
  readonly position: number;
  readonly texts: ReadonlySet<string>;
  readonly height: number;
  hidden: { readonly at: number; readonly texts: readonly string[] } | undefined;
}

interface Conversation {
  readonly document: number;
  readonly path: string;
  shown: boolean;
  blank: boolean;
  empty: { readonly at: number; readonly sends: number } | undefined;
  members: Map<number, Member>;
  following: boolean;
  reading: boolean;
  acts: string;
  movedAt: number;
  movedFrame: number;
  wheel: { readonly from: PageSample; at: number } | undefined;
  actedAt: number;
  arriving: boolean;
  scrolledFrame: number;
  top: number;
  searchedAt: number;
  last: PageSample | undefined;
  unanswered: { readonly position: number; readonly at: number; readonly acted: number; readonly until: number } | undefined;
  readonly resting: Map<string, { readonly height: number; left: number | undefined }>;
  readonly workedAt: Map<number, number>;
}

function begin(sample: PageSample): Conversation {
  return { document: sample.document, path: sample.path, shown: false, blank: false, empty: undefined, members: new Map(), following: sample.following, reading: false, acts: '', movedAt: 0, movedFrame: 0, wheel: undefined, actedAt: -ACTION_MS, arriving: false, scrolledFrame: 0, top: 0, searchedAt: -SEARCH_MS, last: undefined, unanswered: undefined, resting: new Map(), workedAt: new Map() };
}

const heightOf = (row: SampledRow): number => row.bottom - row.top;
const ownHeightOf = (row: SampledRow): number => (row.kind === 'user' ? row.own : heightOf(row));
const idle = (sample: PageSample): boolean => sample.working === '' && sample.waiting === '';
const actsOf = (sample: PageSample, area: string): number => sample.areas.find(({ name }) => name === area)?.acts ?? 0;
const allActs = (sample: PageSample): string => sample.areas.map(({ name, acts }) => `${name} ${acts}`).join();
const listed = (texts: readonly string[]): string => texts.slice(0, 3).map((text) => JSON.stringify(text)).join(', ') + (texts.length > 3 ? ` and ${texts.length - 3} more` : '');

function sameArea(before: PageSample, after: PageSample): boolean {
  return before.width === after.width && before.height === after.height && before.composerTop === after.composerTop;
}

function keptRows(before: readonly SampledRow[], after: readonly SampledRow[]): { readonly row: SampledRow; readonly old: SampledRow }[] {
  return after.flatMap((row) => {
    const old = before.find((candidate) => candidate.key === row.key);
    return old === undefined ? [] : [{ row, old }];
  });
}

/**
 * How far a page of earlier messages moved the position of every message. Such a page loads only after the user scrolled
 * up, puts all its messages above the ones on screen, and holds none that the conversation showed before.
 */
function loadedAbove({ last, members }: Conversation, after: PageSample): number {
  if (last === undefined || after.following) return 0;
  const by = after.size - last.size;
  const kept = keptRows(last.rows, after.rows);
  if (by < 2 || kept.length === 0 || kept.some(({ row, old }) => row.position !== old.position + by)) return 0;
  const seen = [...members.values()].map(({ row }) => row);
  const again = after.rows.some((row) => row.position <= by && seen.some(({ key, kind, text }) => key === row.key || (kind === 'user' && row.kind === 'user' && text === row.text)));
  return again ? 0 : by;
}

function moveKeys<Value>(map: Map<number, Value>, by: number): void {
  const moved = [...map].map(([position, value]) => [position + by, value] as const);
  map.clear();
  for (const [position, value] of moved) map.set(position, value);
}

function moveNames<Value>(map: Map<string, Value>, kind: 'row' | 'user', by: number): void {
  const moved = [...map].map(([name, value]) => [name.replace(new RegExp(`^${kind} (\\d+)$`), (_, position) => `${kind} ${Number(position) + by}`), value] as const);
  map.clear();
  for (const [name, value] of moved) map.set(name, value);
}

function pushedDown({ row, old }: { readonly row: SampledRow; readonly old: SampledRow }, before: readonly SampledRow[], after: readonly SampledRow[]): boolean {
  if (row.position <= old.position) return false;
  const above = before.find(({ position }) => position === old.position - 1);
  const now = after.find(({ position }) => position === row.position - 1);
  if (above === undefined || now === undefined) return false;
  return above.key !== now.key || pushedDown({ row: now, old: above }, before, after);
}

function pushedTooFar(pushed: readonly { readonly row: SampledRow; readonly old: SampledRow }[], before: PageSample, after: PageSample): string | undefined {
  if (after.scrollRange - after.scrollTop > HALF_LINE) return `a reply was put above message ${pushed[0]!.row.position}, and the conversation no longer showed its end`;
  const added = after.rows.filter(({ key }) => !before.rows.some((old) => old.key === key)).reduce((sum, row) => sum + heightOf(row) + GAP, 0);
  const room = before.scrollRange > 0 ? HALF_LINE : added;
  const down = Math.min(...pushed.map(({ row, old }) => row.top - old.top));
  return down > room ? `a reply was put above message ${pushed[0]!.row.position}, which moved down by ${down} px although it only had to make room for ${Math.max(0, added)} px` : undefined;
}

const dockTop = (sample: PageSample): number => sample.areas.find(({ name }) => name === 'dock')?.top ?? 0;

function jumped(before: PageSample, after: PageSample): string | undefined {
  if (!sameArea(before, after) || after.size < before.size || after.queued.length !== before.queued.length) return undefined;
  const kept = keptRows(before.rows, after.rows);
  if (kept.length === 0) {
    if (after.rows.length === 0 || before.rows.length === 0) return undefined;
    const oldest = Math.min(...before.rows.map((row) => row.position));
    const newest = Math.max(...after.rows.map((row) => row.position));
    return newest < oldest ? `message ${oldest} was on screen, then only older messages up to ${newest} were` : undefined;
  }
  const shrunk = kept.reduce((sum, { row, old }) => sum + Math.max(0, heightOf(old) - heightOf(row)), 0);
  if (shrunk > SAME) return undefined;
  const still = kept.filter((pair) => !pushedDown(pair, before.rows, after.rows));
  if (still.length === 0) return pushedTooFar(kept, before, after);
  const down = Math.min(...still.map(({ row, old }) => row.top - old.top));
  const lowered = Math.max(0, Math.min(before.room - after.room, dockTop(after) - dockTop(before)));
  return down - lowered > HALF_LINE ? `message ${still[0]!.row.position} moved down by ${down} px although no message on screen got shorter` : undefined;
}

function movedByItself(before: PageSample, after: PageSample): string | undefined {
  if (!sameArea(before, after)) return undefined;
  const moves = keptRows(before.rows, after.rows).map(({ row, old }) => (Math.abs(row.top - old.top) <= Math.abs(row.bottom - old.bottom) ? row.top - old.top : row.bottom - old.bottom));
  if (moves.length === 0) return before.rows.length === 0 || after.rows.length === 0 ? undefined : 'the user was reading earlier messages, then other ones were on screen';
  const least = moves.reduce((left, right) => (Math.abs(right) < Math.abs(left) ? right : left));
  return Math.abs(least) > JUMP ? `the user was reading earlier messages, and they moved by ${least} px by themselves` : undefined;
}

function wheelsLater(events: readonly PictureEvent[], index: number, sample: PageSample, direction: number): boolean {
  return events.slice(index + 1).some((later) => !('withdrawn' in later) && later.document === sample.document && later.at - sample.at < LATE_MS && (later.wheeled - sample.wheeled) * direction > 0);
}

function overscrolled(from: PageSample, sample: PageSample): string | undefined {
  const wheeled = sample.wheeled - from.wheeled;
  if (wheeled === 0 || sample.size !== from.size) return undefined;
  if (wheeled > 0 && sample.scrollRange > from.scrollRange && sample.scrollRange - sample.scrollTop <= AT_BOTTOM) return undefined;
  const moves = keptRows(from.rows, sample.rows).filter(({ row, old }) => Math.abs(heightOf(row) - heightOf(old)) <= SAME).map(({ row, old }) => old.top - row.top);
  if (moves.length === 0 && sample.scrollRange === from.scrollRange) moves.push(sample.scrollTop - from.scrollTop);
  const least = Math.min(...moves.map((move) => move * Math.sign(wheeled)));
  return Number.isFinite(least) && least > Math.abs(wheeled) + OVERSCROLL ? `the user scrolled by ${Math.abs(wheeled)} px, but the conversation moved by ${least} px` : undefined;
}

function flickered(state: Conversation, sample: PageSample, finished: boolean): string | undefined {
  let found: string | undefined;
  for (const row of sample.rows) {
    const height = ownHeightOf(row);
    const id = row.kind === 'user' ? `user ${row.position}` : row.key;
    const rest = state.resting.get(id);
    if (rest === undefined) {
      if (finished || row.kind === 'user') state.resting.set(id, { height, left: undefined });
    } else if (Math.abs(height - rest.height) > SAME) {
      if (rest.left === undefined || Math.abs(height - rest.height) > Math.abs(rest.left - rest.height)) rest.left = height;
    } else if (rest.left !== undefined) {
      found ??= `${row.kind === 'user' ? "the user's" : 'finished'} message ${row.position} went from ${rest.height} px to ${rest.left} px high and back`;
      rest.left = undefined;
    }
  }
  return found;
}

const keyOf = ({ slot, text }: SampledText): string => `${slot.startsWith('activity:') ? 'activity' : slot}\n${text}`;
const textOf = (key: string): string => key.slice(key.indexOf('\n') + 1);

function compactLabelChanged(key: string, element: number, now: ReadonlyMap<string, number>): boolean {
  if (key === 'compact\nCompact context') return now.get('compact\nCompacting…') === element || now.get('compact\nQueued') === element;
  return key === 'compact\nCompacting…' && now.get('compact\nCompact context') === element;
}

function watch(watched: Watched, texts: readonly SampledText[], at: number, height: number, finished: boolean, acted: boolean, answer: { readonly before: boolean; readonly now: boolean }): { readonly flash: string | undefined; readonly dim: string | undefined } {
  const now = new Map(texts.map((item) => [keyOf(item), item.element]));
  const back = new Set<Departure>();
  const dimmed: string[] = [];
  let lowest = 1;
  for (const { element, text, opacity } of texts) {
    const seen = watched.opacities.get(element) ?? { best: opacity, dimmed: undefined };
    watched.opacities.set(element, seen);
    if (opacity < seen.best - DIMMER) {
      seen.dimmed = Math.min(seen.dimmed ?? 1, opacity);
      continue;
    }
    if (seen.dimmed !== undefined) {
      dimmed.push(text);
      lowest = Math.min(lowest, seen.dimmed);
    }
    seen.dimmed = undefined;
    seen.best = Math.max(seen.best, opacity);
  }
  const slots = new Map(texts.map((item) => [keyOf(item), item.slot]));
  for (const [key, element] of now) {
    const seen = watched.texts.get(key);
    if (seen?.gone?.counts === true && (!seen.gone.answered || answer.now || seen.element === element) && seen.gone.keys.every((other) => now.has(other))) back.add(seen.gone);
    watched.texts.set(key, { element, slot: slots.get(key)!, height, gone: undefined });
  }
  const leaving = [...watched.texts].filter(([key, seen]) => seen.gone === undefined && !now.has(key));
  const changed = texts.some(({ slot }) => slot === CHANGES);
  const filled = texts.some(({ slot }) => slot === CHANGES_FILES);
  const readings = new Set<string>();
  for (const [key, seen] of leaving) {
    if (!key.startsWith('context-') || !/\d/.test(textOf(key))) continue;
    if (texts.some(item => item.element === seen.element && key.startsWith(`${item.slot}\n`) && /\d/.test(item.text))) readings.add(key);
  }
  const rolesUpdated = [...readings].some(key => key.startsWith('context-role:'));
  const keys = leaving.filter(([key, seen]) => {
    if (PASSING.test(textOf(key)) || compactLabelChanged(key, seen.element, now)) return false;
    if (changed && key.startsWith(`${CHANGES}\n`)) return false;
    if (filled && key.startsWith(`${CHANGES_STATE}\n`)) return false;
    if (readings.has(key)) return false;
    if (!finished && seen.slot.startsWith('activity:') && texts.some(({ slot }) => slot === seen.slot)) return false;
    if (rolesUpdated && key.startsWith('context-role:') && !texts.some(({ slot }) => key.startsWith(`${slot}\n`))) return false;
    return true;
  }).map(([key]) => key);
  const loading = leaving.some(([key]) => textOf(key).startsWith('Loading'));
  for (const [, seen] of leaving) seen.gone = { at, counts: keys.length > 0 && !acted && !loading && (finished || height < seen.height - JUMP), answered: answer.before && !answer.now, keys };
  const returnedTexts = [...back].flatMap(({ keys: returned }) => returned.map(textOf));
  const away = Math.max(0, ...[...back].map((departure) => at - departure.at));
  return {
    flash: back.size === 0 ? undefined : `${listed([...new Set(returnedTexts)])} was shown, then not for ${away} ms, then again, and nobody had acted there`,
    dim: dimmed.length === 0 ? undefined : `${listed(dimmed)} faded to ${Math.round(lowest * 100)}% and came back, and nobody had acted there`,
  };
}

export function describeFrame(sample: PageSample): string {
  const rows = sample.rows.map((row) => `${row.position}:${row.kind}[${row.top}..${row.bottom}]${row.content ? '' : ' without content'}${row.kind === 'user' ? ` ${JSON.stringify(row.text)}` : ''}`);
  const facts = [
    `${sample.size} messages`,
    `scrolled ${sample.scrollTop}/${sample.scrollRange}`,
    ...(sample.composer === undefined || sample.composer === '' ? [] : [`input ${JSON.stringify(sample.composer)}`]),
    ...(sample.working === '' ? [] : [`says ${JSON.stringify(sample.working)}`]),
    ...(sample.waiting === '' ? [] : [`says ${JSON.stringify(sample.waiting)}`]),
    ...(sample.answering ? ['sending the answer'] : []),
    ...(sample.queued.length === 0 ? [] : [`queued ${JSON.stringify(sample.queued)}`]),
    ...(sample.covered ? ['covered'] : []),
    ...(sample.settled ? [] : ['changed again before it was read']),
  ];
  return `${sample.at} ms ${facts.join(', ')}; on screen: ${rows.length === 0 ? 'nothing' : rows.join(', ')}`;
}

function asksUser(sample: PageSample): boolean {
  return sample.composer === undefined && sample.areas.some(({ name, texts }) => name === 'dock' && texts.length > 0);
}

function liveRow(known: LiveRow | undefined, sample: PageSample): LiveRow | undefined {
  const row = sample.rows.at(-1);
  if (row === undefined || row.kind === 'user' || row.position !== sample.size || sample.working === '' || sample.waiting !== '') return undefined;
  const since = `${sample.path} ${actsOf(sample, 'conversation')} ${sample.width} ${sample.height}`;
  const texts = new Set(row.texts.map(({ text }) => text));
  const now: LiveRow = { since, position: row.position, texts, height: heightOf(row), hidden: undefined };
  if (known === undefined || known.since !== since || known.position !== row.position) return now;
  const hidden = [...known.texts].filter((text) => !texts.has(text));
  if (hidden.length >= STEPS && asksUser(sample) && now.height < known.height - JUMP) return { ...known, hidden: known.hidden ?? { at: sample.at, texts: hidden } };
  return texts.size >= known.texts.size ? now : { ...known, hidden: undefined };
}

interface Titles {
  readonly sessions: Map<string, SampledText>;
  readonly headers: Map<string, readonly SampledText[]>;
}

function keepTitles(titles: Titles, sample: PageSample, { name, texts }: SampledArea): readonly SampledText[] {
  if (name === 'sidebar') {
    return texts.flatMap((entry) => {
      if (entry.slot === '') return [entry];
      if (entry.text !== UNTITLED) {
        titles.sessions.set(entry.slot, entry);
        return [entry];
      }
      const title = titles.sessions.get(entry.slot);
      return title === undefined ? [] : [title];
    });
  }
  if (name !== 'header') return texts;
  const session = sample.path.split('/').at(-1);
  const untitled = sample.areas.some((area) => area.name === 'sidebar' && area.texts.some(({ slot, text }) => slot === session && text === UNTITLED));
  if (!untitled) titles.headers.set(sample.path, texts);
  return titles.headers.get(sample.path) ?? texts;
}

const situationOf = (sample: PageSample): string => `${sample.document} ${sample.path} ${sample.window} ${sample.acted}`;

interface Region {
  readonly situation: string;
  readonly texts: readonly string[];
  readonly size: number;
  gone: number | undefined;
}

function regionsBack(regions: Map<string, Region>, sample: PageSample): string | undefined {
  let found: string | undefined;
  const situation = situationOf(sample);
  for (const [name, region] of regions) {
    if (region.situation !== situation || (name === 'input' && asksUser(sample))) regions.delete(name);
    else if (!sample.areas.some((area) => area.name === name)) region.gone ??= sample.at;
  }
  for (const { name, texts } of sample.areas) {
    if (!REGIONS.has(name) || texts.length === 0) continue;
    const region = regions.get(name);
    const begun = (name === 'header' || name === 'info') && region?.size === 0 && sample.size > 0;
    if (region?.gone !== undefined && !begun) found ??= `the ${name} (${listed(region.texts)}) was on the page, then not for ${sample.at - region.gone} ms, then again, and nobody had acted`;
    regions.set(name, { situation, texts: texts.map(({ text }) => text), size: sample.size, gone: undefined });
  }
  return found;
}

interface Room {
  readonly situation: string;
  readonly around: string;
  readonly box: readonly number[];
  left: { readonly at: number; box: readonly number[] } | undefined;
}

const sizeOf = ([width, height, input]: readonly number[]): string => `${width}×${height} px with the input at ${input} px`;
const furthest = (box: readonly number[], other: readonly number[]): number => Math.max(...box.map((side, at) => Math.abs(side - other[at]!)));

function resized(room: Room | undefined, sample: PageSample): { readonly room: Room; readonly found: string | undefined } {
  const situation = situationOf(sample);
  const around = JSON.stringify([sample.working, sample.waiting, sample.composer, sample.queued, sample.areas.filter(({ name }) => name !== 'popup' && name !== 'toast').map(({ name, texts }) => [name, name === 'dock' || name === 'input' ? texts.map(({ text }) => text.replaceAll(/\d+/g, '0')) : ''])]);
  const box = [sample.outer, sample.height, sample.composerTop];
  if (room === undefined || room.situation !== situation || room.around !== around) return { room: { situation, around, box, left: undefined }, found: undefined };
  const away = furthest(room.box, box);
  if (away > HALF_LINE) {
    if (room.left === undefined) room.left = { at: sample.at, box };
    else if (away > furthest(room.box, room.left.box)) room.left.box = box;
    return { room, found: undefined };
  }
  const found = room.left === undefined ? undefined : `the conversation went from ${sizeOf(room.box)} to ${sizeOf(room.left.box)} for ${sample.at - room.left.at} ms and back, and nothing around it had changed`;
  room.left = undefined;
  return { room, found };
}

interface Running {
  readonly since: string;
  readonly row: SampledRow;
  gone: number | undefined;
}

function runningReply(known: Running | undefined, sample: PageSample): { readonly running: Running | undefined; readonly found: string | undefined } {
  const since = `${sample.document} ${sample.path} ${actsOf(sample, 'conversation')}`;
  const row = sample.rows.at(-1);
  const live = row !== undefined && row.kind !== 'user' && row.position === sample.size && row.texts.length > 0 && row.content ? row : undefined;
  if (known !== undefined && (known.since !== since || sample.size > known.row.position)) known = undefined;
  if (live !== undefined) {
    const back = known?.gone !== undefined && live.position === known.row.position && known.row.texts.some(({ text }) => live.texts.some((entry) => entry.text.startsWith(text))) && heightOf(live) >= heightOf(known.row) - JUMP;
    return {
      running: sample.working === '' ? undefined : { since, row: live, gone: undefined },
      found: back ? `the running reply (${listed(known!.row.texts.map(({ text }) => text))}) was in the conversation, then not for ${sample.at - known!.gone!} ms, then again` : undefined,
    };
  }
  if (known === undefined) return { running: undefined, found: undefined };
  const atEnd = row !== undefined && sample.scrollRange - sample.scrollTop <= AT_BOTTOM;
  if (sample.size < known.row.position || (atEnd && (row.position < sample.size || !row.content))) known.gone ??= sample.at;
  return { running: known, found: undefined };
}

interface Late {
  readonly acts: number;
  readonly at: number;
  readonly texts: readonly string[];
}

function lateTexts(before: PageSample, after: PageSample): Map<string, Late> {
  const late = new Map<string, Late>();
  for (const { row, old } of keptRows(before.rows, after.rows)) {
    if (row.kind !== 'user' && ((old.position === before.size && !idle(before)) || (row.position === after.size && !idle(after)))) continue;
    const now = new Set(row.texts.map(({ text }) => text));
    const texts = old.texts.map(({ text }) => text).filter((text) => !now.has(text) && !PASSING.test(text));
    if (texts.length > 0) late.set(row.key, { acts: actsOf(after, 'conversation'), at: after.at, texts });
  }
  return late;
}

function lateArrival(late: Map<string, Late>, sample: PageSample): string | undefined {
  let found: string | undefined;
  for (const [key, { acts, at, texts }] of late) {
    const row = sample.rows.find((candidate) => candidate.key === key);
    if (acts !== actsOf(sample, 'conversation')) late.delete(key);
    else if (row !== undefined && texts.every((text) => row.texts.some((entry) => entry.text === text))) {
      late.delete(key);
      found ??= `${listed(texts)} was in the conversation before the panel covered it, but came back ${sample.at - at} ms after the rest`;
    }
  }
  return found;
}

function lostSessions(before: SampledArea | undefined, after: SampledArea | undefined, archived?: string): string | undefined {
  if (before === undefined || after === undefined || after.texts.length === 0) return undefined;
  const sessions = (area: SampledArea): Map<string, string> => new Map(area.texts.filter(({ slot }) => slot !== '').map(({ slot, text }) => [slot, text]));
  const old = sessions(before);
  const now = sessions(after);
  const gone = [...old].filter(([slot]) => !now.has(slot) && slot !== archived).map(([, text]) => text);
  return gone.length > 0 && now.size < old.size ? `the sidebar no longer lists ${listed(gone)}, and nobody had acted there` : undefined;
}

function arrivedIn(sample: PageSample, { text, size, queued }: { readonly text: string; readonly size: number; readonly queued: number }): boolean {
  return sample.rows.some((row) => row.kind === 'user' && row.content && row.text === text) || sample.size > size || sample.queued.length > queued;
}

export function pictureProblems(events: readonly PictureEvent[], peerArchives?: WeakMap<PageSample, string>): readonly PictureProblem[] {
  const problems: PictureProblem[] = [];
  const recent: string[] = [];
  const open: { readonly frames: string[]; left: number }[] = [];
  const areas = new Map<string, Watched>();
  let titles: Titles = { sessions: new Map(), headers: new Map() };
  const answeredAt = { acts: -1, at: -ACTION_MS };
  let live: LiveRow | undefined;
  let undone = 0;
  let stopped = 0;
  let state: Conversation | undefined;
  let previous: PageSample | undefined;
  let elsewhere: { readonly path: string; readonly acts: string; readonly keys: ReadonlySet<string> } | undefined;
  let strays: { readonly from: string; readonly keys: ReadonlySet<string>; readonly texts: readonly string[] } | undefined;
  let sidebarActs = -1;
  let sidebarActedAt = 0;
  let restless = false;
  let regions = new Map<string, Region>();
  let room: Room | undefined;
  let running: Running | undefined;
  let late = new Map<string, Late>();
  let hiddenBehind: PageSample | undefined;
  let uncovered: { readonly situation: string; readonly shown: boolean } | undefined;
  let cover: { readonly at: number; readonly by: string } | undefined;
  let busyAt = -NOTICED_MS - 1;
  let typed: { readonly text: string; readonly size: number; readonly queued: number; readonly sends: number; readonly patience: number } | undefined;
  let sent: { readonly text: string; readonly size: number; readonly queued: number; readonly patience: number; since: number | undefined; working: string } | undefined;
  let glimpsed: string | undefined;
  for (const [index, event] of events.entries()) {
    if ('withdrawn' in event) {
      if (event.withdrawn === 'undo') undone += 1;
      else stopped += 1;
      if (strays?.from === '/') strays = undefined;
      continue;
    }
    const sample = event;
    recent.push(describeFrame(sample));
    if (recent.length > FRAMES_BEFORE + 1) recent.shift();
    for (const problem of open) {
      if (problem.left > 0) problem.frames.push(`then ${recent.at(-1)!}`);
      problem.left -= 1;
    }
    const report = (rule: PictureRule, detail: string | undefined): void => {
      if (detail === undefined) return;
      const frames = [...recent];
      problems.push({ rule, at: sample.at, path: sample.path, detail, frames });
      open.push({ frames, left: FRAMES_AFTER });
    };
    if (state === undefined || state.document !== sample.document || state.path !== sample.path) {
      strays = undefined;
      if (state !== undefined && state.document === sample.document && state.last !== undefined && state.last.rows.length > 0) elsewhere = { path: state.path, acts: allActs(state.last), keys: new Set(state.last.rows.map(({ key }) => key)) };
      live = undefined;
      late = new Map();
      hiddenBehind = undefined;
      if (state !== undefined && state.path !== '/' && glimpsed === state.path) {
        typed = undefined;
        sent = undefined;
      }
      glimpsed = undefined;
      if (state?.document !== sample.document) {
        areas.clear();
        busyAt = -NOTICED_MS - 1;
        titles = { sessions: new Map(), headers: new Map() };
        previous = undefined;
        elsewhere = undefined;
        typed = undefined;
        sent = undefined;
      }
      for (const name of areas.keys()) if (name.startsWith('row ') || name.startsWith('user ')) areas.delete(name);
      state = begin(sample);
    }

    if (sample.restless && !restless) report('restless', 'the page kept changing its layout again after every frame, for dozens of frames in a row');
    restless = sample.restless;
    if (live?.hidden !== undefined && sample.at - live.hidden.at >= NOTICED_MS) {
      report('lost', `${listed(live.hidden.texts)} left the running reply for ${sample.at - live.hidden.at} ms while the page was asking the user something, and nobody had acted there`);
      live = undefined;
    }
    if (sample.covered) state.empty = undefined;
    if (sample.covered && !sample.conversation) {
      for (const name of areas.keys()) if (!sample.areas.some((area) => area.name === name)) areas.delete(name);
    }
    if (!sample.settled && !sample.covered) {
      const listing = areas.get('sidebar');
      for (const entry of sample.areas.find(({ name }) => name === 'sidebar')?.texts ?? []) {
        if (entry.slot === '' || entry.text === UNTITLED) continue;
        titles.sessions.set(entry.slot, entry);
        if (listing?.texts.has(keyOf(entry)) === false) listing.texts.set(keyOf(entry), { element: entry.element, slot: entry.slot, height: 0, gone: undefined });
      }
    }
    const before = state.last;
    if (!sample.settled && sample.scrollTop !== state.top) {
      state.scrolledFrame = sample.frames;
      state.top = sample.scrollTop;
    }
    if (!sample.settled && sample.placed && !sample.covered && state.following && state.wheel === undefined && before !== undefined && before.inputs === sample.inputs && before.wheeled === sample.wheeled && allActs(before) === allActs(sample) && !wheelsLater(events, index, sample, sample.scrollTop - before.scrollTop)) report('jump', jumped(before, sample));
    if (sample.settled && sample.covered) {
      if (sample.cover === '' || sample.areas.some(({ name }) => name === 'popup')) uncovered = undefined;
      else if (uncovered?.shown === true && uncovered.situation === situationOf(sample)) cover ??= { at: sample.at, by: sample.cover };
      if (!sample.conversation && state.last !== undefined) hiddenBehind = state.last;
      regions = new Map();
      room = undefined;
      running = undefined;
    }
    if (!sample.settled || sample.covered) {
      const awaited = sent ?? (typed !== undefined && sample.sends > typed.sends ? typed : undefined);
      if (awaited !== undefined && arrivedIn(sample, awaited)) {
        glimpsed = sample.path;
        if (sent !== undefined) sent.since = undefined;
      }
      continue;
    }

    const shown = sample.rows.some((row) => row.content);
    if (cover !== undefined && uncovered?.situation === situationOf(sample)) report('covered', `the conversation was covered by ${cover.by} for ${sample.at - cover.at} ms, no dialog was open, and nobody had acted`);
    cover = undefined;
    uncovered = { situation: situationOf(sample), shown };
    report('flash', regionsBack(regions, sample));
    const measured = resized(room, sample);
    room = measured.room;
    report('resized', measured.found);
    const retrying = sample.working.startsWith('Retrying');
    if (retrying && running !== undefined && sample.size < running.row.position) areas.delete(`row ${running.row.position}`);
    if (undone > 0 || stopped > 0 || retrying) running = undefined;
    const reply = runningReply(running, sample);
    running = reply.running;
    report('reply-gone', reply.found);
    report('flash', lateArrival(late, sample));
    if (hiddenBehind !== undefined && shown) {
      late = lateTexts(hiddenBehind, sample);
      hiddenBehind = undefined;
    }
    const userTexts = new Set(sample.rows.filter(({ kind, content }) => kind === 'user' && content).map(({ text }) => text));
    const opener = sample.rows.find(({ position, content }) => position === 1 && content);
    if (strays?.from === '/' && opener !== undefined && !strays.keys.has(opener.key) && strays.texts.includes(opener.text)) strays = undefined;
    if (strays !== undefined && shown && (strays.from !== '/' || opener !== undefined) && !sample.rows.some(({ key }) => strays!.keys.has(key))) {
      report('wrong-conversation', `${sample.path} first showed messages of ${strays.from}: ${listed(strays.texts)}`);
      strays = undefined;
      state = begin(sample);
    }
    const current: Conversation = state;
    const above = loadedAbove(current, sample);
    if (above > 0) {
      current.members = new Map([...current.members].map(([position, { row, finished }]) => [position + above, { row: { ...row, position: position + above }, finished }]));
      moveKeys(current.workedAt, above);
      moveNames(current.resting, 'user', above);
      moveNames(areas, 'row', above);
      if (current.unanswered !== undefined) current.unanswered = { ...current.unanswered, position: current.unanswered.position + above };
    }
    const first = sample.rows[0]?.position ?? 0;
    const end = sample.rows.at(-1)?.position ?? 0;
    const missing = [...current.members.values()].filter(({ row }) => {
      if (sample.size < row.position) return true;
      if (row.position < first || row.position > end) return false;
      const there = sample.rows.find(({ position }) => position === row.position);
      return there === undefined || there.kind !== row.kind || (row.texts.length > 0 && there.texts.length === 0);
    }).filter(({ row }) => row.kind !== 'user' || !userTexts.has(row.text));
    if (missing.length > 0) {
      const latest = Math.max(0, ...[...current.members.values()].filter(({ row }) => row.kind === 'user').map(({ row }) => row.position));
      const answered = [...current.members.values()].some(({ row }) => row.kind !== 'user' && row.position > latest);
      const from = Math.min(...missing.map(({ row }) => row.position));
      const user = missing.find(({ row }) => row.kind === 'user')?.row;
      const returned = user !== undefined && (sample.composer === user.text || sample.queued.filter((text) => text === user.text).length > (current.last?.queued.filter((text) => text === user.text).length ?? 0));
      const takenBack = undone > 0 || (stopped > 0 && from === latest && !answered) || (returned && from === latest);
      if (takenBack) {
        if (undone > 0) undone -= 1;
        else if (!returned) stopped -= 1;
        for (const position of current.members.keys()) if (position >= from) current.members.delete(position);
        current.shown = current.members.size > 0;
      } else {
        const lostReply = missing.find(({ row, finished }) => row.kind !== 'user' && (finished || (idle(sample) && sample.size < row.position)))?.row;
        if (shown && user !== undefined) report('message-gone', `the user's message ${JSON.stringify(user.text)} was in the conversation, then left it`);
        else if (shown && lostReply !== undefined) report('reply-gone', `finished message ${lostReply.position} (${listed(lostReply.texts.map(({ text }) => text))}) was in the conversation, then left it`);
        for (const { row } of missing) current.members.delete(row.position);
      }
      current.last = undefined;
      current.wheel = undefined;
      current.unanswered = undefined;
      current.resting.clear();
    }

    if (current.shown && !shown && !current.blank) report('blank', `the conversation showed messages, then none${sample.waiting === '' ? '' : ` but ${JSON.stringify(sample.waiting)}`}`);
    current.blank = current.shown && !shown;
    if (shown && !current.shown && current.empty !== undefined && current.empty.sends === sample.sends && sample.at - current.empty.at > LATE_MS) {
      report('blank', `the page showed an empty conversation for ${sample.at - current.empty.at} ms and did not say it was loading, then showed its messages`);
    }
    if (shown || !idle(sample) || !sample.path.startsWith('/sessions/')) current.empty = undefined;
    else current.empty ??= { at: sample.at, sends: sample.sends };
    current.shown ||= shown;
    if (!shown && elsewhere?.path === '/' && elsewhere.acts === allActs(sample)) {
      report('message-gone', `the first message of the new conversation left the screen when ${sample.path} opened`);
      elsewhere = undefined;
    }
    if (shown && elsewhere !== undefined && elsewhere.path !== sample.path) {
      const shared = sample.rows.filter(({ key, content }) => content && elsewhere!.keys.has(key));
      strays = shared.length > 0 ? { from: elsewhere.path, keys: new Set(shared.map(({ key }) => key)), texts: shared.map(({ text }) => text) } : undefined;
      elsewhere = undefined;
    }

    const tail = sample.rows.at(-1);
    const waited = current.unanswered === undefined ? 0 : current.unanswered.acted === sample.acted ? sample.at - current.unanswered.at : current.unanswered.until - current.unanswered.at;
    if (current.unanswered !== undefined && tail !== undefined && tail.kind !== 'user' && tail.content && tail.position === current.unanswered.position + 1 && idle(sample) && waited > NOTICED_MS) {
      report('reply-gone', `the page looked idle for ${waited} ms without the answer to message ${current.unanswered.position}, then showed it`);
    }
    const unanswered = current.unanswered;
    if (missing.length > 0 || tail?.kind !== 'user' || !tail.content || tail.position !== sample.size || !idle(sample) || sample.failed) current.unanswered = undefined;
    else if (unanswered?.position !== tail.position) current.unanswered = { position: tail.position, at: sample.at, acted: sample.acted, until: sample.at };
    else if (unanswered.acted !== sample.acted && unanswered.until - unanswered.at <= NOTICED_MS) current.unanswered = { position: tail.position, at: sample.at, acted: sample.acted, until: sample.at };
    else current.unanswered = { ...unanswered, acted: sample.acted, until: sample.at };

    const newest = Math.max(0, ...current.members.keys());
    for (const row of sample.rows) {
      if (!row.content || (row.kind !== 'user' && row.texts.length === 0)) continue;
      if (row.kind === 'user' && row.position > newest) {
        undone = 0;
        stopped = 0;
      }
      current.members.set(row.position, { row, finished: idle(sample) || (current.members.get(row.position)?.finished ?? false) });
    }

    if (sample.composer !== undefined && sample.composer !== '') {
      typed = sample.composer.startsWith('/') ? undefined : { text: sample.composer, size: sample.size, queued: sample.queued.length, sends: sample.sends, patience: sample.size === 0 ? LATE_MS : idle(sample) ? 0 : SETTLED_MS };
      sent = undefined;
      glimpsed = undefined;
    } else if (typed !== undefined && sample.composer === '' || typed !== undefined && sample.waiting !== '') {
      if (sample.sends > typed.sends) sent = { ...typed, since: undefined, working: '' };
      typed = undefined;
    }
    if (sent !== undefined) {
      const arrived = arrivedIn(sample, sent);
      if (!arrived) glimpsed = undefined;
      if (!arrived && sample.waiting === '') {
        sent.since ??= sample.at;
        sent.working = sample.working;
      }
      const away = sent.since === undefined ? -1 : sample.at - sent.since;
      if (away >= sent.patience) report('message-nowhere', `${JSON.stringify(sent.text)} left the input and the page ${sent.working === '' ? 'looked idle' : `said ${JSON.stringify(sent.working)}`}, but the message was neither in the conversation nor in the queue${away === 0 ? '' : `, still so ${away} ms later`}`);
      if (arrived || away >= sent.patience) sent = undefined;
      else if (sample.waiting !== '') sent.since = undefined;
    }

    const last = current.last;
    const acts = allActs(sample);
    const inputs = last !== undefined && last.inputs !== sample.inputs;
    if (last !== undefined && acts !== current.acts && last.wheeled === sample.wheeled) current.wheel = undefined;
    if (last !== undefined && last.wheeled !== sample.wheeled) current.wheel = { from: current.wheel?.from ?? last, at: sample.at };
    let wasFollowing = current.following;
    current.following = sample.following;
    if (current.following) current.reading = false;
    if (last !== undefined && sample.rows.some(({ kind, position }) => kind === 'user' && position > last.size)) {
      current.arriving = true;
      current.scrolledFrame = sample.frames;
    } else if (inputs || sample.frames - current.scrolledFrame > QUIET_FRAMES) current.arriving = false;
    if (last !== undefined && (last.at - current.movedAt > STILL_MS || (sample.at - current.movedAt > STILL_MS && sample.frames - current.movedFrame > STILL_FRAMES))) {
      if (current.wheel !== undefined && sample.at - current.wheel.at > LATE_MS) current.wheel = undefined;
      current.reading = current.wheel === undefined && !current.following && !current.arriving && last.scrollRange > 0;
    }
    if (last !== undefined && acts !== current.acts) {
      current.reading = false;
      current.movedAt = sample.at;
      current.movedFrame = sample.frames;
    }
    if (last !== undefined && last.searches !== sample.searches) current.searchedAt = sample.at;
    if (sample.at - current.searchedAt < SEARCH_MS) {
      wasFollowing = false;
      current.following = false;
      current.reading = false;
    }
    if (last !== undefined && acts !== current.acts) strays = undefined;
    if (last !== undefined && !inputs && current.wheel === undefined) {
      const jump = wasFollowing || current.following ? jumped(last, sample) : current.reading ? movedByItself(last, sample) : undefined;
      const next = events[index + 1];
      const wheeled = next !== undefined && !('withdrawn' in next) && next.document === sample.document ? next.wheeled - sample.wheeled : 0;
      if (jump !== undefined && wheeled !== 0 && Math.sign(wheeled) === Math.sign(sample.scrollTop - last.scrollTop)) current.wheel ??= { from: last, at: sample.at };
      else report('jump', jump);
      if (jump !== undefined) current.reading = false;
    }
    if (current.wheel !== undefined && last !== undefined) {
      const beyond = sameArea(last, sample) ? overscrolled(current.wheel.from, sample) : undefined;
      const more = beyond !== undefined && wheelsLater(events, index, sample, sample.wheeled - current.wheel.from.wheeled);
      if (!more) report('jump', beyond);
      if ((beyond !== undefined && !more) || !sameArea(last, sample)) current.wheel = undefined;
    }
    if (last === undefined || last.scrollTop !== sample.scrollTop) {
      current.movedAt = sample.at;
      current.movedFrame = sample.frames;
      current.scrolledFrame = sample.frames;
    }
    current.top = sample.scrollTop;
    current.acts = acts;

    if (last !== undefined && (inputs || last.width !== sample.width || last.height !== sample.height)) current.resting.clear();
    if (!idle(sample) || (last !== undefined && !idle(last))) {
      busyAt = sample.at;
      current.workedAt.set(sample.size, sample.at);
    }
    report('flicker', flickered(current, sample, idle(sample) && sample.at - busyAt > NOTICED_MS));

    if (last !== undefined && actsOf(last, 'conversation') !== actsOf(sample, 'conversation')) current.actedAt = sample.at;
    live = sample.at - current.actedAt > ACTION_MS ? liveRow(live, sample) : undefined;
    if (actsOf(sample, 'dock') !== answeredAt.acts) Object.assign(answeredAt, { acts: actsOf(sample, 'dock'), at: answeredAt.acts === -1 ? -ACTION_MS : sample.at });
    const views = [
      ...sample.areas.filter(({ name }) => name !== 'conversation').map((area) => ({ ...area, texts: keepTitles(titles, sample, area) })).map(({ name, texts, acts: own }) => ({ name, texts, height: 0, since: [SHARED_ACTS.has(name) ? acts : own, name === 'sidebar' ? '' : sample.path, name === 'input' && sample.size === 0 ? 'empty' : '', name === 'dock' ? sample.sends : ''].join(' '), finished: true })),
      ...sample.rows.filter((row, at) => row.kind !== 'user' || sample.rows.findIndex(({ kind, text }) => kind === 'user' && text === row.text) === at).map((row) => ({
        name: row.kind === 'user' ? `user ${row.text}` : `row ${row.position}`,
        texts: row.kind === 'user' ? sample.rows.filter(({ kind, text }) => kind === 'user' && text === row.text).flatMap(({ texts }) => texts) : row.texts,
        height: heightOf(row),
        since: `${actsOf(sample, 'conversation')} ${sample.path} ${row.kind === 'user' ? sample.sends : ''}`,
        finished: sample.at - (current.workedAt.get(row.position) ?? Number.NEGATIVE_INFINITY) > NOTICED_MS,
      })),
    ];
    for (const { name, texts, height, since, finished } of views) {
      const known = areas.get(name);
      const place = `${since} ${sample.width} ${sample.height}`;
      const watched = known?.since === place ? known : { since: place, texts: new Map<string, Seen>(), opacities: new Map() };
      areas.set(name, watched);
      const { flash, dim } = watch(watched, texts, sample.at, height, finished, name === 'dock' ? sample.at - answeredAt.at < ACTION_MS : name.startsWith('row ') && sample.at - current.actedAt < ACTION_MS, { before: name === 'dock' && previous?.answering === true, now: name === 'dock' && sample.answering });
      report('flash', flash);
      report('dim', dim);
    }
    if (actsOf(sample, 'sidebar') !== sidebarActs) {
      sidebarActs = actsOf(sample, 'sidebar');
      sidebarActedAt = sample.at;
    }
    if (previous !== undefined && sample.at - sidebarActedAt > SETTLED_MS) {
      const before = previous.areas.find(({ name }) => name === 'sidebar');
      const after = sample.areas.find(({ name }) => name === 'sidebar');
      report('lost', lostSessions(before, after, peerArchives?.get(sample)));
    }
    previous = sample;
    current.last = sample;
  }
  return problems;
}
