import { sliceByColumn, visibleWidth } from '@moonshot-ai/pi-tui';

import {
  TRANSCRIPT_GROUP_TAIL_ELAPSED_MS,
  TRANSCRIPT_TAIL_ENTER_MS,
  TRANSCRIPT_TAIL_MIN_NAME_COLUMNS,
  TRANSCRIPT_TAIL_TIMER_COLUMNS,
  TRUNCATION_ELLIPSIS,
} from '#/tui/constant/rendering';
import { t, type LocalizedText } from '#/tui/i18n';
import { decodeMcpToolName } from '#/tui/utils/mcp-tool-name';
import { isWhitespaceCode } from '#/tui/utils/message-lines';
import {
  formatDuration,
  type ItemStatus,
  type LogicalTranscriptItem,
  type SummaryEvent,
} from '#/tui/utils/transcript-items';
import {
  countedAt,
  phaseAt,
  preparingAt,
  settledAt,
  slowAt,
  slowSince,
  thinkingTextAt,
  turnLiveAt,
  type CallFacts,
  type Instant,
  type TimelineReader,
} from '#/tui/utils/turn-timeline';

type NonEmpty<T> = readonly [T, ...T[]];

export interface GroupViewInput {
  readonly members: NonEmpty<LogicalTranscriptItem>;
  readonly pending: readonly LogicalTranscriptItem[];
  readonly last: boolean;
  readonly timeline: TimelineReader;
}

export type RowStatus =
  | { readonly kind: 'running'; readonly since?: Instant }
  | Exclude<ItemStatus, { readonly kind: 'running' }>;

export type GroupTitleView =
  | {
      readonly kind: 'summary';
      readonly text: string;
      readonly added: number;
      readonly removed: number;
      readonly failed: number;
      readonly interrupted: number;
    }
  | { readonly kind: 'item'; readonly item: LogicalTranscriptItem; readonly status: RowStatus };

export interface RunningKind {
  readonly verb: string;
  readonly names: NonEmpty<string>;
}

export type TailView =
  | { readonly kind: 'blank' }
  | { readonly kind: 'running'; readonly kinds: NonEmpty<RunningKind>; readonly since: Instant }
  | { readonly kind: 'thinking'; readonly text: string }
  | { readonly kind: 'preparing'; readonly tool: string | undefined; readonly since: Instant }
  | { readonly kind: 'waiting'; readonly since: Instant }
  | { readonly kind: 'thought'; readonly text: string };

export interface GroupView {
  readonly title: GroupTitleView;
  readonly tail: TailView | undefined;
  readonly working: boolean;
  readonly live: boolean;
}

interface ToolKind {
  readonly events: readonly SummaryEvent['kind'][];
  readonly present: LocalizedText;
  readonly past: LocalizedText;
  readonly noun?: readonly [singular: LocalizedText, plural: LocalizedText];
  readonly countsPaths?: true;
  readonly category: LocalizedText;
  readonly names: 'subject' | 'row';
}

const OTHER_TOOLS: ToolKind = {
  events: ['query', 'other'],
  present: { en: 'using', zh: '调用' },
  past: { en: 'used', zh: '调用' },
  noun: [
    { en: 'tool', zh: '次工具' },
    { en: 'tools', zh: '次工具' },
  ],
  category: { en: 'using tools', zh: '调用工具' },
  names: 'row',
};

export const TOOL_KINDS: readonly ToolKind[] = [
  {
    events: ['read'],
    present: { en: 'reading', zh: '读取' },
    past: { en: 'read', zh: '读取' },
    noun: [
      { en: 'file', zh: '个文件' },
      { en: 'files', zh: '个文件' },
    ],
    countsPaths: true,
    category: { en: 'reading files', zh: '读取文件' },
    names: 'subject',
  },
  {
    events: ['search'],
    present: { en: 'searching', zh: '搜索' },
    past: { en: 'searched', zh: '搜索' },
    noun: [
      { en: 'pattern', zh: '次' },
      { en: 'patterns', zh: '次' },
    ],
    category: { en: 'searching patterns', zh: '搜索' },
    names: 'subject',
  },
  {
    events: ['fetch'],
    present: { en: 'fetching', zh: '抓取' },
    past: { en: 'fetched', zh: '抓取' },
    noun: [
      { en: 'page', zh: '个页面' },
      { en: 'pages', zh: '个页面' },
    ],
    category: { en: 'fetching pages', zh: '抓取页面' },
    names: 'subject',
  },
  {
    events: ['webSearch'],
    present: { en: 'running', zh: '联网搜索' },
    past: { en: 'ran', zh: '联网搜索' },
    noun: [
      { en: 'web search', zh: '次' },
      { en: 'web searches', zh: '次' },
    ],
    category: { en: 'running web searches', zh: '联网搜索' },
    names: 'subject',
  },
  {
    events: ['skill'],
    present: { en: 'loading', zh: '加载' },
    past: { en: 'loaded', zh: '加载' },
    noun: [
      { en: 'skill', zh: '个 Skill' },
      { en: 'skills', zh: '个 Skill' },
    ],
    category: { en: 'loading skills', zh: '加载 Skill' },
    names: 'subject',
  },
  {
    events: ['todo'],
    present: { en: 'updating todos', zh: '更新待办' },
    past: { en: 'updated todos', zh: '更新待办' },
    category: { en: 'updating todos', zh: '更新待办' },
    names: 'subject',
  },
  {
    events: ['command'],
    present: { en: 'running', zh: '运行' },
    past: { en: 'ran', zh: '运行' },
    noun: [
      { en: 'command', zh: '条命令' },
      { en: 'commands', zh: '条命令' },
    ],
    category: { en: 'running commands', zh: '运行命令' },
    names: 'subject',
  },
  {
    events: ['edit'],
    present: { en: 'editing', zh: '编辑' },
    past: { en: 'edited', zh: '编辑' },
    noun: [
      { en: 'file', zh: '个文件' },
      { en: 'files', zh: '个文件' },
    ],
    countsPaths: true,
    category: { en: 'editing files', zh: '编辑文件' },
    names: 'subject',
  },
  {
    events: ['taskCheck'],
    present: { en: 'checking', zh: '查看' },
    past: { en: 'checked', zh: '查看' },
    noun: [
      { en: 'task', zh: '个任务' },
      { en: 'tasks', zh: '个任务' },
    ],
    category: { en: 'checking tasks', zh: '查看任务' },
    names: 'subject',
  },
  {
    events: ['mcp'],
    present: { en: 'calling', zh: '调用' },
    past: { en: 'called', zh: '调用' },
    noun: [
      { en: 'time', zh: '次' },
      { en: 'times', zh: '次' },
    ],
    category: { en: 'calling', zh: '调用' },
    names: 'subject',
  },
  OTHER_TOOLS,
];

const BLANK: TailView = { kind: 'blank' };
const UNKNOWN_TOOL = 'a tool call';

interface MemberState {
  readonly item: LogicalTranscriptItem;
  readonly facts: CallFacts | undefined;
  readonly status: RowStatus;
}

interface Fragment {
  readonly text: string;
  readonly running: boolean;
}

interface Bucket {
  readonly kind: ToolKind;
  readonly server: string | undefined;
  readonly members: [MemberState, ...MemberState[]];
}

export function deriveGroupView(input: GroupViewInput, now: Instant): GroupView {
  const { timeline } = input;
  const [first, ...rest] = input.members;
  const state = (item: LogicalTranscriptItem): MemberState => memberState(item, timeline, now);
  const members: NonEmpty<MemberState> = [state(first), ...rest.map(state)];
  const title = deriveTitle(members, now);
  const owned = input.last && ownsLiveTurn(input, members, now);
  let tail = input.last ? BLANK : undefined;
  if (owned) tail = deriveTail(input, members, now);
  if (tail !== undefined && tailBody(tail) === titleText(title)) tail = BLANK;
  const working = owned || members.some((member) => phaseAt(member.facts, now).kind === 'executing');
  const calls = [...members.map((member) => member.facts), ...input.pending.map((item) => factsOf(item, timeline))];
  return {
    title,
    tail,
    working,
    live: working || calls.some((facts) => facts !== undefined && !settledAt(facts, now)),
  };
}

export function rowStatusOf(item: LogicalTranscriptItem, timeline: TimelineReader, now: Instant): RowStatus {
  if (item.status.kind !== 'running') return item.status;
  if (item.callId === undefined) {
    const thinking = item.family === 'thinking' ? timeline.latestThinking(now) : undefined;
    return { kind: 'running', since: thinking?.end === undefined ? thinking?.start : undefined };
  }
  const facts = timeline.call(item.callId);
  if (facts === undefined) return { kind: 'done' };
  const { settle } = facts;
  if (settle === undefined || settle.at > now) return { kind: 'running', since: facts.start };
  return settle.kind === 'result' ? { kind: 'done' } : { kind: 'interrupted' };
}

export function titleText(title: GroupTitleView): string {
  return title.kind === 'summary' ? title.text : itemText(title.item);
}

export function tailText(tail: TailView, columns: number, now: Instant): string {
  let text: string;
  switch (tail.kind) {
    case 'blank': return '';
    case 'thinking':
    case 'thought':
      text = clip(tail.text, columns);
      break;
    case 'running':
      text = timed((room) => fitRunningTail(tail.kinds, room), tail.since, columns, now);
      break;
    case 'preparing':
    case 'waiting':
      text = timed((room) => clip(tailBody(tail), room), tail.since, columns, now);
      break;
  }
  return clip(text, columns);
}

export function fitRunningTail(kinds: NonEmpty<RunningKind>, room: number): string {
  const most = Math.max(...kinds.map((kind) => kind.names.length));
  for (let perKind = most; perKind >= 1; perKind--) {
    const text = runningBody(kinds, perKind, Infinity);
    if (visibleWidth(text) <= room) return text;
  }
  const longest = Math.max(...kinds.map((kind) => visibleWidth(kind.names[0])));
  for (let nameWidth = Math.min(longest - 1, room); nameWidth >= TRANSCRIPT_TAIL_MIN_NAME_COLUMNS; nameWidth--) {
    const text = runningBody(kinds, 1, nameWidth);
    if (visibleWidth(text) <= room) return text;
  }
  return clip(runningBody(kinds, 1, TRANSCRIPT_TAIL_MIN_NAME_COLUMNS), room);
}

export function elapsedText(since: Instant, now: Instant): string {
  const elapsed = now - since;
  return elapsed >= TRANSCRIPT_GROUP_TAIL_ELAPSED_MS ? ` · ${formatDuration(elapsed)}` : '';
}

export function itemText(item: LogicalTranscriptItem): string {
  const { verb, subject } = item.label;
  return subject === undefined ? verb : `${verb} ${oneLine(subject)}`;
}

export function oneLine(subject: string): string {
  const newline = subject.indexOf('\n');
  return newline < 0 ? subject : `${subject.slice(0, newline)}${TRUNCATION_ELLIPSIS}`;
}

function memberState(item: LogicalTranscriptItem, timeline: TimelineReader, now: Instant): MemberState {
  return { item, facts: factsOf(item, timeline), status: rowStatusOf(item, timeline, now) };
}

function factsOf(item: LogicalTranscriptItem, timeline: TimelineReader): CallFacts | undefined {
  return item.callId === undefined ? undefined : timeline.call(item.callId);
}

function deriveTitle(members: NonEmpty<MemberState>, now: Instant): GroupTitleView {
  const [first, ...rest] = members;
  if (rest.length === 0 && first.status.kind !== 'running') {
    return { kind: 'item', item: first.item, status: first.status };
  }
  const fragments: Fragment[] = [];
  const thoughts = members.filter((member) => member.item.event.kind === 'thought');
  if (thoughts.length > 0) fragments.push(thoughtFragment(thoughts));
  const counted = members.filter((member) => member.item.event.kind !== 'thought' && countedAt(member.facts, now));
  for (const bucket of bucketsOf(counted)) fragments.push(countFragment(bucket));
  let added = 0;
  let removed = 0;
  for (const { item, status } of counted) {
    if (item.event.kind !== 'edit' || status.kind === 'failed' || status.kind === 'interrupted') continue;
    added += item.event.added;
    removed += item.event.removed;
  }
  return {
    kind: 'summary',
    text: capitalize(joinFragments(fragments.length > 0 ? fragments : [categoryOf(members)])),
    added,
    removed,
    failed: counted.filter((member) => member.status.kind === 'failed').length,
    interrupted: counted.filter((member) => member.status.kind === 'interrupted').length,
  };
}

function joinFragments(fragments: readonly Fragment[]): string {
  return t({
    en: fragments.map(({ text }) => text).join(', '),
    zh: fragments
      .map(({ text, running }, index) =>
        running === fragments[index - 1]?.running ? text : `${running ? '正在' : '已'}${text}`,
      )
      .join('，'),
  });
}

function thoughtFragment(thoughts: readonly MemberState[]): Fragment {
  if (thoughts.some((member) => member.status.kind === 'running')) {
    return { text: t({ en: 'thinking', zh: '思考' }), running: true };
  }
  let totalMs = 0;
  for (const { item } of thoughts) {
    if (item.event.kind !== 'thought' || item.event.durationMs === undefined) {
      return { text: t({ en: 'thought', zh: '思考' }), running: false };
    }
    totalMs += item.event.durationMs;
  }
  const duration = formatDuration(totalMs);
  return { text: t({ en: `thought for ${duration}`, zh: `思考 ${duration}` }), running: false };
}

function countFragment(bucket: Bucket): Fragment {
  const { kind, members } = bucket;
  const present = members.some((member) => member.status.kind === 'running');
  const verb = withServer(t(present ? kind.present : kind.past), bucket.server);
  if (kind.noun === undefined) return { text: verb, running: present };
  const count = kind.countsPaths === true
    ? new Set(members.map((member) => pathOf(member.item.event))).size
    : members.length;
  return {
    text: `${verb} ${String(count)} ${t(count === 1 ? kind.noun[0] : kind.noun[1])}`,
    running: present,
  };
}

function categoryOf(members: NonEmpty<MemberState>): Fragment {
  for (const { item } of members) {
    const kind = kindOf(item.event);
    if (kind !== undefined) {
      return { text: withServer(t(kind.category), serverOf(item.event)), running: true };
    }
  }
  return { text: t(OTHER_TOOLS.category), running: true };
}

function bucketsOf(members: readonly MemberState[]): readonly Bucket[] {
  const buckets: Bucket[] = [];
  for (const member of members) {
    const kind = kindOf(member.item.event);
    if (kind === undefined) continue;
    const server = serverOf(member.item.event);
    const bucket = buckets.find((candidate) => candidate.kind === kind && candidate.server === server);
    if (bucket === undefined) buckets.push({ kind, server, members: [member] });
    else bucket.members.push(member);
  }
  return buckets.toSorted((left, right) => TOOL_KINDS.indexOf(left.kind) - TOOL_KINDS.indexOf(right.kind));
}

function ownsLiveTurn(input: GroupViewInput, members: readonly MemberState[], now: Instant): boolean {
  const { timeline } = input;
  const turn = timeline.turn();
  if (turn === undefined || !turnLiveAt(turn, now)) return false;
  const calls = [...members.map((member) => member.facts), ...input.pending.map((item) => factsOf(item, timeline))];
  if (calls.some((facts) => facts !== undefined && facts.start >= turn.start)) return true;
  return hasThinking(members) && timeline.latestThinking(now) !== undefined;
}

function deriveTail(input: GroupViewInput, members: readonly MemberState[], now: Instant): TailView {
  const { timeline } = input;
  const [firstSlow, ...otherSlow] = bucketsOf(members.filter((member) => slowAt(member.facts, now)));
  if (firstSlow !== undefined) {
    return {
      kind: 'running',
      kinds: [runningKind(firstSlow), ...otherSlow.map(runningKind)],
      since: slowSince(members.map((member) => member.facts), now) ?? now,
    };
  }
  const thinking = hasThinking(members) ? timeline.latestThinking(now) : undefined;
  if (thinking !== undefined && (thinking.end === undefined || thinking.end > now)) {
    return { kind: 'thinking', text: latestParagraph(thinkingTextAt(thinking, now)) };
  }
  const preparing = [...members.map((member) => member.facts), ...input.pending.map((item) => factsOf(item, timeline))]
    .find((facts) => preparingAt(facts, now));
  if (preparing !== undefined) return { kind: 'preparing', tool: shownToolName(preparing.name), since: preparing.start };
  const waiting = timeline.waitingSince(now);
  if (waiting !== undefined && waiting + TRANSCRIPT_TAIL_ENTER_MS <= now) return { kind: 'waiting', since: waiting };
  if (thinking !== undefined) {
    const heldUntil = timeline.thoughtHeldUntil(thinking);
    if (heldUntil !== undefined && now < heldUntil) {
      return { kind: 'thought', text: latestParagraph(thinkingTextAt(thinking, now)) };
    }
  }
  return BLANK;
}

function tailBody(tail: TailView): string {
  switch (tail.kind) {
    case 'blank': return '';
    case 'running': return runningBody(tail.kinds, Infinity, Infinity);
    case 'thinking':
    case 'thought': return tail.text;
    case 'preparing':
      return t({
        en: `Preparing ${tail.tool ?? UNKNOWN_TOOL}`,
        zh: tail.tool === undefined ? '正在准备调用工具' : `正在准备调用 ${tail.tool}`,
      });
    case 'waiting':
      return t({ en: 'Waiting for response', zh: '正在等待模型回复' });
  }
}

function runningKind(bucket: Bucket): RunningKind {
  const [first, ...rest] = bucket.members;
  const name = (member: MemberState): string => nameOf(bucket.kind, member.item);
  const text = withServer(t(bucket.kind.present), bucket.server);
  return {
    verb: joinFragments([{ text, running: true }]),
    names: [name(first), ...rest.map(name)],
  };
}

function runningBody(kinds: NonEmpty<RunningKind>, perKind: number, nameWidth: number): string {
  const parts = kinds.map((kind) => {
    const shown = kind.names.slice(0, perKind).map((name) => clip(name, nameWidth));
    return { verb: kind.verb, shown, hidden: kind.names.length - shown.length };
  });
  return capitalize(
    t({
      en: parts
        .map(
          ({ verb, shown, hidden }) =>
            `${verb} ${shown.join(', ')}${hidden > 0 ? ` +${String(hidden)} more` : ''}`,
        )
        .join('; '),
      zh: parts
        .map(
          ({ verb, shown, hidden }) =>
            `${verb} ${shown.join('、')}${hidden > 0 ? `，还有 ${String(hidden)} 个` : ''}`,
        )
        .join('；'),
    }),
  );
}

function timed(body: (room: number) => string, since: Instant, columns: number, now: Instant): string {
  const timer = elapsedText(since, now);
  return `${body(columns - Math.max(TRANSCRIPT_TAIL_TIMER_COLUMNS, visibleWidth(timer)))}${timer}`;
}

function clip(text: string, columns: number): string {
  if (!Number.isFinite(columns)) return text;
  if (visibleWidth(text) <= columns) return text;
  if (columns <= 0) return '';
  return `${sliceByColumn(text, 0, columns - 1, true).trimEnd()}${TRUNCATION_ELLIPSIS}`;
}

function nameOf(kind: ToolKind, item: LogicalTranscriptItem): string {
  const { rowVerb, subject } = item.label;
  if (subject === undefined) return rowVerb;
  return kind.names === 'row' ? `${rowVerb} ${oneLine(subject)}` : oneLine(subject);
}

function shownToolName(name: string | undefined): string | undefined {
  if (name === undefined || name.length === 0) return undefined;
  return decodeMcpToolName(name)?.toolName ?? name;
}

export { isWhitespaceCode };

const MAX_TAIL_COLUMNS = 1024;
const COLLAPSE_CHUNK_UNITS = 256;
const COLLAPSE_SAFETY_COLUMNS = 8;

function isLeadSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isTrailSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function collapseParagraphPrefix(
  text: string,
  start: number,
  end: number,
  maxColumns: number,
): string {
  const bounded = Number.isFinite(maxColumns);
  const targetWidth = maxColumns + COLLAPSE_SAFETY_COLUMNS;
  let result = '';
  let runStart = start;
  let approxWidth = 0;
  let nextCheckUnits = COLLAPSE_CHUNK_UNITS;
  let unitsSinceCheck = 0;
  let pos = start;

  const reachedBudget = (): boolean => {
    if (!bounded || unitsSinceCheck < nextCheckUnits) return false;
    unitsSinceCheck = 0;
    if (approxWidth < targetWidth) return false;
    const exact = visibleWidth(result);
    if (exact >= targetWidth) return true;
    approxWidth = exact;
    nextCheckUnits = Math.max(COLLAPSE_CHUNK_UNITS, result.length >> 1);
    return false;
  };

  while (pos < end) {
    const code = text.charCodeAt(pos);
    if (isWhitespaceCode(code)) {
      const nextPos = pos + 1;
      if (code === 0x20 && nextPos < end && !isWhitespaceCode(text.charCodeAt(nextPos))) {
        pos = nextPos;
        continue;
      }
      if (pos > runStart) {
        const slice = text.slice(runStart, pos);
        result += slice;
        if (bounded) approxWidth += visibleWidth(slice);
        unitsSinceCheck += pos - runStart;
      }
      result += ' ';
      approxWidth += 1;
      unitsSinceCheck += 1;
      pos = nextPos;
      while (pos < end && isWhitespaceCode(text.charCodeAt(pos))) pos += 1;
      runStart = pos;
      if (reachedBudget()) return result;
      continue;
    }
    pos += 1;
    if (bounded && pos - runStart + unitsSinceCheck >= nextCheckUnits) {
      if (pos < end && isLeadSurrogate(code) && isTrailSurrogate(text.charCodeAt(pos))) {
        pos += 1;
      }
      const slice = text.slice(runStart, pos);
      result += slice;
      approxWidth += visibleWidth(slice);
      unitsSinceCheck += pos - runStart;
      runStart = pos;
      if (reachedBudget()) return result;
    }
  }

  if (runStart === start) return text.slice(start, end);
  if (pos > runStart) result += text.slice(runStart, pos);
  return result;
}

export function latestParagraph(text: string, maxColumns = MAX_TAIL_COLUMNS): string {
  let end = text.length;
  while (end > 0 && isWhitespaceCode(text.charCodeAt(end - 1))) end--;
  if (end === 0) return t({ en: 'Thinking', zh: '正在思考' });

  let start = 0;
  let searchFrom = end - 1;
  while (searchFrom >= 0) {
    const nl = text.lastIndexOf('\n', searchFrom);
    if (nl < 0) break;
    let cursor = nl - 1;
    let secondNewline = false;
    while (cursor >= 0 && isWhitespaceCode(text.charCodeAt(cursor))) {
      if (text.charCodeAt(cursor) === 10) secondNewline = true;
      cursor--;
    }
    if (secondNewline) {
      start = nl + 1;
      while (start < end && isWhitespaceCode(text.charCodeAt(start))) start++;
      break;
    }
    searchFrom = cursor;
  }
  if (start === 0) {
    while (start < end && isWhitespaceCode(text.charCodeAt(start))) start++;
  }
  return collapseParagraphPrefix(text, start, end, maxColumns);
}

function hasThinking(members: readonly MemberState[]): boolean {
  return members.some((member) => member.item.family === 'thinking');
}

function kindOf(event: SummaryEvent): ToolKind | undefined {
  return TOOL_KINDS.find((kind) => kind.events.includes(event.kind));
}

function serverOf(event: SummaryEvent): string | undefined {
  return event.kind === 'mcp' ? event.server : undefined;
}

function pathOf(event: SummaryEvent): string | undefined {
  return event.kind === 'read' || event.kind === 'edit' ? event.path : undefined;
}

function withServer(text: string, server: string | undefined): string {
  return server === undefined ? text : `${text} ${server}`;
}

function capitalize(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}
