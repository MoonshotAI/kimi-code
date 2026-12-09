import {
  Container,
  Key,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  type Focusable,
} from '@moonshot-ai/pi-tui';

import { t } from '#/i18n';
import { SELECT_POINTER } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';
import { printableChar } from '#/tui/utils/printable-key';
import { renderTabStrip } from '#/tui/utils/tab-strip';

const ELLIPSIS = '…';
const MIN_WIDTH = 40;
const MIN_HEIGHT = 10;
const CHROME_ROWS = 6;
const PAGE_SIZE = 5;
const ANSWER_CURSOR = '▌';

export type SuperAgentTab =
  | 'overview'
  | 'tickets'
  | 'spaces'
  | 'sources'
  | 'policy'
  | 'health';

const TABS: readonly SuperAgentTab[] = [
  'overview',
  'tickets',
  'spaces',
  'sources',
  'policy',
  'health',
];
const ACCEPT_MODES = ['off', 'observe', 'auto'] as const;

export interface SuperAgentTicketRow {
  readonly id: string;
  readonly title: string;
  readonly stage: string;
  readonly action?: string;
  readonly attention?: {
    readonly question: string;
    readonly status?: string;
    readonly expiresAt?: number;
  };
  readonly assignment?: { readonly workerSessionId: string };
  readonly scope?: string;
  readonly mandate?: {
    readonly strength: string;
    readonly via: string;
    readonly rules: readonly string[];
    readonly actor: { readonly source: string; readonly id: string; readonly name?: string };
  };
  readonly latestReport?: {
    readonly state: string;
    readonly summary: string;
    readonly at: number;
    readonly question?: string;
  };
  readonly pullRequest?: { readonly repo: string; readonly number: number };
  readonly deliveryError?: string;
  readonly ended?: { readonly at: number; readonly outcome: string; readonly reason: string };
}

export interface SuperAgentSpaceRow {
  readonly id: string;
  readonly name: string;
  readonly goal?: string;
  readonly projects?: readonly string[];
  readonly context?: string;
  readonly contextRevision?: string;
  readonly open: number;
  readonly ended: number;
}

export interface SuperAgentSourceRow {
  readonly id: string;
  readonly kind: string;
  readonly enabled: boolean;
  readonly failures: number;
  readonly lastError?: string;
}

export interface SuperAgentSetupProblemRow {
  readonly code: string;
  readonly detail: string;
  readonly setting: string;
}

export interface SuperAgentStatusRow {
  readonly workspaceId: string;
  readonly paused: boolean;
  readonly acceptMode: string;
  readonly policyVersion: string;
  readonly setupProblems: readonly SuperAgentSetupProblemRow[];
  readonly counts: {
    readonly open: number;
    readonly ended: number;
    readonly attention: number;
    readonly review: number;
    readonly working: number;
    readonly idle: number;
  };
  readonly health: { readonly ok: boolean; readonly errors: number };
}

export interface SuperAgentHealthRow {
  readonly key: string;
  readonly state: 'ready' | 'error';
  readonly detail: string;
}

export interface SuperAgentPolicyRuleRow {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly instruction: string;
}

export interface SuperAgentPolicyActorRow {
  readonly source: string;
  readonly id: string;
  readonly name?: string;
}

export type SuperAgentAdmissionCellName =
  | 'listedUnaddressed'
  | 'unlistedAddressed'
  | 'unlistedUnaddressed';

const ADMISSION_CELLS: readonly SuperAgentAdmissionCellName[] = [
  'listedUnaddressed',
  'unlistedAddressed',
  'unlistedUnaddressed',
];

export interface SuperAgentPolicyAdmissionRow {
  readonly row: string;
  readonly listedUnaddressed?: string;
  readonly unlistedAddressed?: string;
  readonly unlistedUnaddressed?: string;
}

export interface SuperAgentPolicySourceRow {
  readonly id: string;
  readonly allowed: readonly SuperAgentPolicyActorRow[];
  readonly bots: readonly SuperAgentPolicyActorRow[];
  readonly admission: readonly SuperAgentPolicyAdmissionRow[];
}

export interface SuperAgentPolicyRow {
  readonly version: string;
  readonly acceptMode: string;
  readonly rules: readonly SuperAgentPolicyRuleRow[];
  readonly sources: readonly SuperAgentPolicySourceRow[];
}

export interface SuperAgentWouldAcceptRow {
  readonly id: string;
  readonly threadKey: string;
  readonly reason: string;
}

export interface SuperAgentPanelProps {
  readonly tab: SuperAgentTab;
  readonly height: number;
  readonly status: SuperAgentStatusRow | undefined;
  readonly tickets: readonly SuperAgentTicketRow[];
  readonly spaces?: readonly SuperAgentSpaceRow[];
  readonly sources: readonly SuperAgentSourceRow[];
  readonly health: readonly SuperAgentHealthRow[];
  readonly policy: SuperAgentPolicyRow | undefined;
  readonly wouldAccept: readonly SuperAgentWouldAcceptRow[];
  readonly flashMessage: string | undefined;
  readonly onTabChange: (tab: SuperAgentTab) => void;
  readonly onStop: (ticketId: string) => void;
  readonly onRetry: (ticketId: string) => void;
  readonly onAnswer: (ticketId: string, answer: string) => void;
  readonly onOpen: (ticketId: string) => void;
  readonly onSetAcceptMode: (mode: string) => void;
  readonly onToggleRule: (ruleId: string, enabled: boolean) => void;
  readonly onEditRule: (ruleId: string, instruction: string) => void;
  readonly onAddRule: (rule: SuperAgentPolicyRuleRow) => void;
  readonly onUpdateSources: (sources: readonly SuperAgentPolicySourceRow[]) => void;
  readonly onPollSource: (sourceId: string) => void;
  readonly onResetPolicy: () => void;
  readonly onPause: () => void;
  readonly onResume: () => void;
  readonly onRefresh: () => void;
  readonly onCancel: () => void;
}

interface AnswerDraft {
  readonly kind: 'answer';
  readonly ticketId: string;
  readonly buffer: string;
}

interface RuleDraft {
  readonly kind: 'rule';
  readonly ruleId: string;
  readonly buffer: string;
}

interface NewRuleDraft {
  readonly kind: 'new-entry';
  readonly buffer: string;
}

type EditDraft = AnswerDraft | RuleDraft | NewRuleDraft;

const RULE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

const CELL_VALUES: Readonly<Record<SuperAgentAdmissionCellName, readonly (string | undefined)[]>> =
  {
    listedUnaddressed: [undefined, 'ignore', 'inferred'],
    unlistedAddressed: [undefined, 'ignore', 'inferred', 'explicit'],
    unlistedUnaddressed: [undefined, 'ignore', 'inferred'],
  };

type PolicyEntry =
  | { readonly kind: 'rule'; readonly rule: SuperAgentPolicyRuleRow }
  | {
      readonly kind: 'actor';
      readonly list: 'allowed' | 'bots';
      readonly source: string;
      readonly actor: SuperAgentPolicyActorRow;
    }
  | {
      readonly kind: 'cell';
      readonly source: string;
      readonly row: string;
      readonly cell: SuperAgentAdmissionCellName;
      readonly value: string | undefined;
    };

type ParsedNewRule =
  | { readonly rule: SuperAgentPolicyRuleRow }
  | { readonly error: string };

type ParsedNewEntry =
  | { readonly kind: 'rule'; readonly rule: SuperAgentPolicyRuleRow }
  | {
      readonly kind: 'actor';
      readonly list: 'allowed' | 'bots';
      readonly source: string;
      readonly actor: SuperAgentPolicyActorRow;
    }
  | { readonly kind: 'row'; readonly source: string; readonly row: string }
  | { readonly error: string };

function parseNewRule(
  buffer: string,
  rules: readonly SuperAgentPolicyRuleRow[],
): ParsedNewRule {
  const parts = buffer.split('|').map((part) => part.trim());
  if (parts.length !== 3) return { error: t('tui.superagent.panel.newRuleFormat') };
  const id = parts[0] ?? '';
  const name = parts[1] ?? '';
  const instruction = parts[2] ?? '';
  if (id.length === 0 || name.length === 0 || instruction.length === 0) {
    return { error: t('tui.superagent.panel.newRuleEmpty') };
  }
  if (!RULE_ID_RE.test(id)) return { error: t('tui.superagent.panel.newRuleIdInvalid') };
  if (rules.some((rule) => rule.id === id)) {
    return { error: t('tui.superagent.panel.newRuleDuplicate', { id }) };
  }
  return { rule: { id, name, enabled: true, instruction } };
}

function parseNewEntry(buffer: string, policy: SuperAgentPolicyRow | undefined): ParsedNewEntry {
  const trimmed = buffer.trim();
  const match = /^(rule|allow|bot|row)\s+(.+)$/i.exec(trimmed);
  const keyword = match?.[1]?.toLowerCase();
  const rest = match?.[2] ?? trimmed;
  const parts = rest.split('|').map((part) => part.trim());
  const keywordPath = keyword !== undefined && (parts[0] ?? '').length > 0;

  if (keywordPath && (keyword === 'allow' || keyword === 'bot')) {
    if (parts.length < 2 || parts.length > 3) {
      return { error: t('tui.superagent.panel.newEntryFormat') };
    }
    const source = parts[0] ?? '';
    const id = parts[1] ?? '';
    const name = parts[2];
    if (source.length === 0 || id.length === 0) {
      return { error: t('tui.superagent.panel.newEntryFormat') };
    }
    const list = keyword === 'allow' ? 'allowed' : 'bots';
    const listed = policy?.sources.find((entry) => entry.id === source)?.[list] ?? [];
    if (listed.some((actor) => actor.id.toLowerCase() === id.toLowerCase())) {
      return { error: t('tui.superagent.panel.actorDuplicate', { id, source }) };
    }
    return {
      kind: 'actor',
      list,
      source,
      actor: {
        source,
        id,
        ...(name === undefined || name.length === 0 ? {} : { name }),
      },
    };
  }

  if (keywordPath && keyword === 'row') {
    if (parts.length !== 2) return { error: t('tui.superagent.panel.newEntryFormat') };
    const source = parts[0] ?? '';
    const row = parts[1] ?? '';
    if (source.length === 0 || row.length === 0) {
      return { error: t('tui.superagent.panel.newEntryFormat') };
    }
    const rows = policy?.sources.find((entry) => entry.id === source)?.admission ?? [];
    if (rows.some((entry) => entry.row === row)) {
      return { error: t('tui.superagent.panel.rowDuplicate', { row, source }) };
    }
    return { kind: 'row', source, row };
  }

  const parsed = parseNewRule(keywordPath ? rest : trimmed, policy?.rules ?? []);
  return 'error' in parsed ? parsed : { kind: 'rule', rule: parsed.rule };
}

function nextCellValue(
  cell: SuperAgentAdmissionCellName,
  value: string | undefined,
): string | undefined {
  const values = CELL_VALUES[cell];
  const index = values.indexOf(value);
  return values[(index + 1) % values.length];
}

function sourceWith(
  sources: readonly SuperAgentPolicySourceRow[],
  sourceId: string,
  update: (source: SuperAgentPolicySourceRow) => SuperAgentPolicySourceRow,
): SuperAgentPolicySourceRow[] {
  const existing = sources.find((entry) => entry.id === sourceId);
  const base: SuperAgentPolicySourceRow = existing ?? {
    id: sourceId,
    allowed: [],
    bots: [],
    admission: [],
  };
  const next = update(base);
  return existing === undefined
    ? [...sources, next]
    : sources.map((entry) => (entry.id === sourceId ? next : entry));
}

function sourceWithActor(
  source: SuperAgentPolicySourceRow,
  list: 'allowed' | 'bots',
  actors: readonly SuperAgentPolicyActorRow[],
): SuperAgentPolicySourceRow {
  return list === 'allowed' ? { ...source, allowed: actors } : { ...source, bots: actors };
}

function cellRowWith(
  row: SuperAgentPolicyAdmissionRow,
  cell: SuperAgentAdmissionCellName,
  value: string | undefined,
): SuperAgentPolicyAdmissionRow {
  const rest: SuperAgentPolicyAdmissionRow = {
    row: row.row,
    ...(cell === 'listedUnaddressed' || row.listedUnaddressed === undefined
      ? {}
      : { listedUnaddressed: row.listedUnaddressed }),
    ...(cell === 'unlistedAddressed' || row.unlistedAddressed === undefined
      ? {}
      : { unlistedAddressed: row.unlistedAddressed }),
    ...(cell === 'unlistedUnaddressed' || row.unlistedUnaddressed === undefined
      ? {}
      : { unlistedUnaddressed: row.unlistedUnaddressed }),
  };
  if (value === undefined) return rest;
  if (cell === 'listedUnaddressed') return { ...rest, listedUnaddressed: value };
  if (cell === 'unlistedAddressed') return { ...rest, unlistedAddressed: value };
  return { ...rest, unlistedUnaddressed: value };
}

export class SuperAgentPanelComponent extends Container implements Focusable {
  focused = false;
  readonly ownsViewportKeys = true;

  private props: SuperAgentPanelProps;
  private selectedIndex = 0;
  private selectedTicketId: string | undefined;
  private editing: EditDraft | undefined;
  private notice: string | undefined;

  constructor(props: SuperAgentPanelProps) {
    super();
    this.props = props;
  }

  setProps(next: SuperAgentPanelProps): void {
    this.props = next;
    const size = this.rowCount();
    if (this.props.tab === 'tickets' && this.selectedTicketId !== undefined) {
      const index = this.props.tickets.findIndex((ticket) => ticket.id === this.selectedTicketId);
      if (index >= 0) this.selectedIndex = index;
    }
    this.selectedIndex = Math.max(0, Math.min(this.selectedIndex, Math.max(0, size - 1)));
    this.invalidate();
  }

  handleInput(data: string): void {
    if (this.editing !== undefined) {
      this.handleEditingInput(data);
      return;
    }

    if (matchesKey(data, Key.escape)) {
      this.props.onCancel();
      return;
    }
    if (matchesKey(data, Key.tab)) {
      this.cycleTab(1);
      return;
    }
    if (matchesKey(data, Key.shift('tab'))) {
      this.cycleTab(-1);
      return;
    }
    if (matchesKey(data, Key.ctrl('r'))) {
      this.notice = undefined;
      this.props.onRefresh();
      return;
    }
    if (matchesKey(data, Key.up) || printableChar(data) === 'k') {
      this.moveSelection(-1);
      return;
    }
    if (matchesKey(data, Key.down) || printableChar(data) === 'j') {
      this.moveSelection(1);
      return;
    }
    if (matchesKey(data, Key.pageUp)) {
      this.moveSelection(-PAGE_SIZE);
      return;
    }
    if (matchesKey(data, Key.pageDown)) {
      this.moveSelection(PAGE_SIZE);
      return;
    }

    const char = printableChar(data);
    if (char === 'q') {
      this.props.onCancel();
      return;
    }
    if (char === 'p') {
      this.togglePause();
      return;
    }
    if (char === 's') {
      const ticket = this.selectedTicket();
      if (ticket !== undefined) this.props.onStop(ticket.id);
      return;
    }
    if (char === 'r') {
      const ticket = this.selectedTicket();
      if (ticket !== undefined) this.props.onRetry(ticket.id);
      return;
    }
    if (char === 'o') {
      const ticket = this.selectedTicket();
      if (ticket !== undefined) this.props.onOpen(ticket.id);
      return;
    }
    if (char === 'a') {
      const ticket = this.selectedTicket();
      if (ticket === undefined) return;
      if (ticket.attention?.status !== 'pending') {
        this.notice = t('tui.superagent.panel.noAttention');
        this.invalidate();
        return;
      }
      this.editing = { kind: 'answer', ticketId: ticket.id, buffer: '' };
      this.notice = undefined;
      this.invalidate();
      return;
    }
    if (matchesKey(data, Key.space)) {
      this.toggleSelectedEntry();
      return;
    }
    if (char === 'm') {
      this.cycleAcceptMode();
      return;
    }
    if (char === 'e') {
      this.editSelectedRule();
      return;
    }
    if (char === 'x') {
      this.removeSelectedEntry();
      return;
    }
    if (char === 'f') {
      this.pollSelectedSource();
      return;
    }
    if (char === 'c') {
      this.resetPolicy();
      return;
    }
    if (char === 'n') {
      this.newEntry();
    }
  }

  private handleEditingInput(data: string): void {
    const draft = this.editing;
    if (draft === undefined) return;
    if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl('c'))) {
      this.editing = undefined;
      this.invalidate();
      return;
    }
    if (matchesKey(data, Key.enter)) {
      const text = draft.buffer.trim();
      if (text.length === 0) return;
      if (draft.kind === 'answer') {
        this.editing = undefined;
        this.props.onAnswer(draft.ticketId, text);
        return;
      }
      if (draft.kind === 'rule') {
        this.editing = undefined;
        this.props.onEditRule(draft.ruleId, text);
        return;
      }
      const parsed = parseNewEntry(text, this.props.policy);
      if ('error' in parsed) {
        this.notice = parsed.error;
        this.invalidate();
        return;
      }
      this.editing = undefined;
      this.notice = undefined;
      this.invalidate();
      if (parsed.kind === 'rule') {
        this.props.onAddRule(parsed.rule);
        return;
      }
      if (parsed.kind === 'actor') {
        this.props.onUpdateSources(
          sourceWith(this.policySources(), parsed.source, (source) =>
            sourceWithActor(
              source,
              parsed.list,
              parsed.list === 'allowed'
                ? [...source.allowed, parsed.actor]
                : [...source.bots, parsed.actor],
            ),
          ),
        );
        return;
      }
      this.props.onUpdateSources(
        sourceWith(this.policySources(), parsed.source, (source) => ({
          ...source,
          admission: [...source.admission, { row: parsed.row }],
        })),
      );
      return;
    }
    if (matchesKey(data, Key.backspace)) {
      this.editing = { ...draft, buffer: draft.buffer.slice(0, -1) };
      this.invalidate();
      return;
    }
    const char = printableChar(data);
    if (char.length === 0) return;
    this.editing = { ...draft, buffer: draft.buffer + char };
    this.invalidate();
  }

  private togglePause(): void {
    const status = this.props.status;
    if (status === undefined) {
      this.notice = t('tui.superagent.panel.noStatus');
      this.invalidate();
      return;
    }
    this.notice = undefined;
    if (status.paused) this.props.onResume();
    else this.props.onPause();
  }

  private cycleAcceptMode(): void {
    const policy = this.props.policy;
    if (policy === undefined) {
      this.notice = t('tui.superagent.panel.noStatus');
      this.invalidate();
      return;
    }
    const index = ACCEPT_MODES.indexOf(policy.acceptMode as (typeof ACCEPT_MODES)[number]);
    const next = ACCEPT_MODES[(index + 1 + ACCEPT_MODES.length) % ACCEPT_MODES.length];
    if (next === undefined) return;
    this.notice = undefined;
    this.props.onSetAcceptMode(next);
  }

  private policySources(): readonly SuperAgentPolicySourceRow[] {
    return this.props.policy?.sources ?? [];
  }

  private policyEntries(): readonly PolicyEntry[] {
    const policy = this.props.policy;
    if (policy === undefined) return [];
    const entries: PolicyEntry[] = policy.rules.map((rule) => ({ kind: 'rule', rule }));
    for (const source of policy.sources) {
      for (const actor of source.allowed) {
        entries.push({ kind: 'actor', list: 'allowed', source: source.id, actor });
      }
      for (const actor of source.bots) {
        entries.push({ kind: 'actor', list: 'bots', source: source.id, actor });
      }
      for (const admission of source.admission) {
        for (const cell of ADMISSION_CELLS) {
          entries.push({
            kind: 'cell',
            source: source.id,
            row: admission.row,
            cell,
            value: admission[cell],
          });
        }
      }
    }
    return entries;
  }

  private selectedEntry(): PolicyEntry | undefined {
    if (this.props.tab !== 'policy') return undefined;
    return this.policyEntries()[this.selectedIndex];
  }

  private selectedRule(): SuperAgentPolicyRuleRow | undefined {
    const entry = this.selectedEntry();
    return entry?.kind === 'rule' ? entry.rule : undefined;
  }

  private toggleSelectedEntry(): void {
    const entry = this.selectedEntry();
    if (entry === undefined) return;
    this.notice = undefined;
    if (entry.kind === 'rule') {
      this.props.onToggleRule(entry.rule.id, !entry.rule.enabled);
      return;
    }
    if (entry.kind !== 'cell') return;
    const value = nextCellValue(entry.cell, entry.value);
    this.props.onUpdateSources(
      sourceWith(this.policySources(), entry.source, (source) => ({
        ...source,
        admission: source.admission.map((row) =>
          row.row === entry.row ? cellRowWith(row, entry.cell, value) : row,
        ),
      })),
    );
  }

  private removeSelectedEntry(): void {
    const entry = this.selectedEntry();
    if (entry === undefined || entry.kind === 'rule') return;
    this.notice = undefined;
    if (entry.kind === 'actor') {
      this.props.onUpdateSources(
        sourceWith(this.policySources(), entry.source, (source) =>
          sourceWithActor(
            source,
            entry.list,
            (entry.list === 'allowed' ? source.allowed : source.bots).filter(
              (actor) => actor.id.toLowerCase() !== entry.actor.id.toLowerCase(),
            ),
          ),
        ),
      );
      return;
    }
    this.props.onUpdateSources(
      sourceWith(this.policySources(), entry.source, (source) => ({
        ...source,
        admission: source.admission.filter((row) => row.row !== entry.row),
      })),
    );
  }

  private editSelectedRule(): void {
    const rule = this.selectedRule();
    if (rule === undefined) return;
    this.notice = undefined;
    this.editing = { kind: 'rule', ruleId: rule.id, buffer: rule.instruction };
    this.invalidate();
  }

  private newEntry(): void {
    if (this.props.tab !== 'policy') {
      this.notice = t('tui.superagent.panel.policyOnly');
      this.invalidate();
      return;
    }
    if (this.props.policy === undefined) {
      this.notice = t('tui.superagent.panel.noStatus');
      this.invalidate();
      return;
    }
    this.notice = undefined;
    this.editing = { kind: 'new-entry', buffer: '' };
    this.invalidate();
  }

  private pollSelectedSource(): void {
    if (this.props.tab !== 'sources') {
      this.notice = t('tui.superagent.panel.sourcesOnly');
      this.invalidate();
      return;
    }
    const source = this.props.sources[this.selectedIndex];
    if (source === undefined) return;
    this.notice = undefined;
    this.props.onPollSource(source.id);
  }

  private resetPolicy(): void {
    if (this.props.tab !== 'policy') {
      this.notice = t('tui.superagent.panel.policyOnly');
      this.invalidate();
      return;
    }
    this.notice = undefined;
    this.props.onResetPolicy();
  }

  private cycleTab(delta: number): void {
    this.notice = undefined;
    this.editing = undefined;
    const index = TABS.indexOf(this.props.tab);
    const next = TABS[(index + delta + TABS.length) % TABS.length];
    if (next === undefined) return;
    this.selectedIndex = 0;
    this.props.onTabChange(next);
  }

  private moveSelection(delta: number): void {
    const size = this.rowCount();
    if (size === 0) return;
    this.selectedIndex = Math.max(0, Math.min(this.selectedIndex + delta, size - 1));
    if (this.props.tab === 'tickets') {
      this.selectedTicketId = this.props.tickets[this.selectedIndex]?.id;
    }
    this.invalidate();
  }

  private rowCount(): number {
    if (this.props.tab === 'tickets') return this.props.tickets.length;
    if (this.props.tab === 'spaces') return this.props.spaces?.length ?? 0;
    if (this.props.tab === 'sources') return this.props.sources.length;
    if (this.props.tab === 'policy') return this.policyEntries().length;
    if (this.props.tab === 'health') return this.props.health.length;
    return 0;
  }

  private selectedTicket(): SuperAgentTicketRow | undefined {
    if (this.props.tab !== 'tickets') {
      this.notice = t('tui.superagent.panel.ticketsOnly');
      this.invalidate();
      return undefined;
    }
    const ticket = this.props.tickets[this.selectedIndex];
    if (ticket !== undefined) this.selectedTicketId = ticket.id;
    return ticket;
  }

  override render(width: number): string[] {
    const height = Math.max(1, this.props.height);
    if (width < MIN_WIDTH || height < MIN_HEIGHT) {
      return this.renderTooSmall(width, height);
    }
    const bodyHeight = Math.max(1, height - CHROME_ROWS - 1);
    const body = this.renderBody(width, bodyHeight);
    const out = [
      currentTheme.fg('primary', '─'.repeat(width)),
      ...this.renderChrome(width),
      ...body,
      currentTheme.fg('primary', '─'.repeat(width)),
    ];
    while (out.length < height) out.push('');
    return out.slice(0, height);
  }

  private renderChrome(width: number): string[] {
    const title = currentTheme.boldFg('primary', t('tui.superagent.panel.title'));
    const segments = [
      `Tab ${t('tui.superagent.panel.hintSwitch')}`,
      `↑↓ ${t('tui.superagent.panel.hintNavigate')}`,
      `S ${t('tui.superagent.panel.hintStop')}`,
      `R ${t('tui.superagent.panel.hintRetry')}`,
      `A ${t('tui.superagent.panel.hintAnswer')}`,
      `N ${t('tui.superagent.panel.hintAddRule')}`,
      `P ${t('tui.superagent.panel.hintPause')}`,
      `O ${t('tui.superagent.panel.hintOpen')}`,
      `F ${t('tui.superagent.panel.hintPoll')}`,
      `C ${t('tui.superagent.panel.hintReset')}`,
      `Ctrl+R ${t('tui.superagent.panel.hintRefresh')}`,
      `Esc ${t('tui.superagent.panel.hintCancel')}`,
    ];
    const kept = [...segments];
    while (kept.length > 2 && visibleWidth(kept.join(' · ')) + 1 > width) {
      kept.splice(kept.length - 2, 1);
    }
    const hint = currentTheme.fg('textMuted', ` ${kept.join(' · ')}`);
    const tabs = renderTabStrip({
      labels: [
        t('tui.superagent.panel.tabOverview'),
        t('tui.superagent.panel.tabTickets'),
        t('tui.superagent.panel.tabSpaces'),
        t('tui.superagent.panel.tabSources'),
        t('tui.superagent.panel.tabPolicy'),
        t('tui.superagent.panel.tabHealth'),
      ],
      activeIndex: Math.max(0, TABS.indexOf(this.props.tab)),
      width,
      colors: currentTheme.palette,
    });
    return [title, fitExactly(hint, width), '', tabs, ''];
  }

  private renderBody(width: number, height: number): string[] {
    const head: string[] = [];
    const flash = this.props.flashMessage;
    if (flash !== undefined && flash.length > 0) {
      head.push(currentTheme.fg('warning', ` ${flash}`));
    }
    const notice = this.notice;
    if (notice !== undefined && notice.length > 0) {
      head.push(currentTheme.fg('textMuted', ` ${notice}`));
    }
    const lines: string[] = [];
    switch (this.props.tab) {
      case 'overview':
        lines.push(...this.renderOverview());
        break;
      case 'tickets':
        lines.push(...this.renderTickets());
        break;
      case 'spaces':
        lines.push(...this.renderSpaces());
        break;
      case 'sources':
        lines.push(...this.renderSources());
        break;
      case 'policy':
        lines.push(...this.renderPolicy());
        break;
      case 'health':
        lines.push(...this.renderHealth());
        break;
    }
    if (this.editing !== undefined) {
      const label =
        this.editing.kind === 'answer'
          ? t('tui.superagent.panel.answerLabel')
          : this.editing.kind === 'new-entry'
            ? t('tui.superagent.panel.newEntryLabel')
            : t('tui.superagent.panel.editInstruction');
      lines.push(
        currentTheme.fg(
          'textStrong',
          ` ${label} ${this.editing.buffer}${ANSWER_CURSOR}`,
        ),
      );
    }
    const bodyHeight = Math.max(1, height - head.length);
    const anchor =
      this.editing === undefined
        ? lines.findIndex((line) => line.startsWith(` ${SELECT_POINTER}`))
        : lines.length - 1;
    // Editing keeps the input line at the bottom edge; browsing centers the
    // selected row in the body instead of pinning it to the bottom edge.
    let start = 0;
    if (this.editing !== undefined) {
      start = Math.max(0, lines.length - bodyHeight);
    } else if (anchor >= 0) {
      start = Math.min(
        Math.max(0, anchor - Math.floor(bodyHeight / 2)),
        Math.max(0, lines.length - bodyHeight),
      );
    }
    const windowed = lines.slice(start, start + bodyHeight);
    while (windowed.length < bodyHeight) windowed.push('');
    return [...head, ...windowed].map((line) =>
      visibleWidth(line) > width ? truncateToWidth(line, width, ELLIPSIS) : line,
    );
  }

  private renderOverview(): string[] {
    const status = this.props.status;
    if (status === undefined) {
      return [currentTheme.fg('textMuted', ` ${t('tui.superagent.panel.noStatus')}`)];
    }
    const lines = [
      this.overviewRow(t('tui.superagent.panel.labelWorkspace'), status.workspaceId),
      this.overviewRow(
        t('tui.superagent.panel.labelState'),
        status.paused ? t('tui.superagent.statePaused') : t('tui.superagent.stateRunning'),
      ),
      this.overviewRow(t('tui.superagent.panel.labelAcceptMode'), status.acceptMode),
      this.overviewRow(t('tui.superagent.panel.labelPolicyVersion'), status.policyVersion),
      this.overviewRow(
        t('tui.superagent.panel.labelTickets'),
        t('tui.superagent.panel.ticketCounts', {
          open: status.counts.open,
          review: status.counts.review,
          attention: status.counts.attention,
          working: status.counts.working,
        }),
      ),
      this.overviewRow(
        t('tui.superagent.panel.labelHealth'),
        status.health.ok
          ? t('tui.superagent.panel.healthOk')
          : t('tui.superagent.panel.healthErrors', { count: status.health.errors }),
      ),
    ];
    if (status.setupProblems.length > 0) {
      lines.push(
        ` ${currentTheme.fg(
          'textMuted',
          t('tui.superagent.statusSetupWaiting', { count: status.setupProblems.length }),
        )}`,
      );
      for (const problem of status.setupProblems) {
        lines.push(
          ` ${currentTheme.fg(
            'warning',
            t('tui.superagent.statusSetupProblem', {
              code: problem.code,
              detail: problem.detail,
              setting: problem.setting,
            }),
          )}`,
        );
      }
    }
    return lines;
  }

  private overviewRow(label: string, value: string): string {
    return ` ${currentTheme.fg('textMuted', `${label}:`.padEnd(16))}${currentTheme.fg('text', value)}`;
  }

  private renderTickets(): string[] {
    if (this.props.tickets.length === 0) {
      return [currentTheme.fg('textMuted', ` ${t('tui.superagent.noTickets')}`)];
    }
    const selected = this.props.tickets[this.selectedIndex];
    const worker = selected?.assignment?.workerSessionId;
    const workerValue = worker ?? t('tui.superagent.panel.workerUnassigned');
    const workerLine = ` ${currentTheme.fg(
      'textMuted',
      `${t('tui.superagent.panel.labelWorker')}:`,
    )} ${currentTheme.fg(
      worker === undefined ? 'textDim' : 'text',
      workerValue,
    )} ${currentTheme.fg('textDim', `· ${t('tui.superagent.panel.hintOpen')}`)}`;
    const detail = selected === undefined ? [] : this.ticketDetailLines(selected);
    return [
      workerLine,
      ...detail,
      '',
      ...this.props.tickets.map((ticket, index) => {
        const isSelected = index === this.selectedIndex;
        const pointer = isSelected ? `${SELECT_POINTER} ` : '  ';
        const stage =
          ticket.action === undefined ? ticket.stage : `${ticket.stage}/${ticket.action}`;
        const stageStyled = currentTheme.fg(isSelected ? 'primary' : 'textMuted', `[${stage}]`);
        const title = isSelected
          ? currentTheme.boldFg('primary', ticket.title)
          : currentTheme.fg('text', ticket.title);
        const id = currentTheme.fg('textDim', ticket.id);
        const attention =
          ticket.attention?.status === 'pending'
            ? ` ${currentTheme.fg('warning', t('tui.superagent.panel.attentionMark'))}`
            : '';
        return ` ${pointer}${stageStyled} ${title}  ${id}${attention}`;
      }),
    ];
  }

  private renderSpaces(): string[] {
    const spaces = this.props.spaces ?? [];
    if (spaces.length === 0) {
      return [currentTheme.fg('textMuted', ` ${t('tui.superagent.noSpaces')}`)];
    }
    const selected = spaces[this.selectedIndex];
    const detail: string[] = [];
    if (selected !== undefined) {
      const muted = (text: string): string => ` ${currentTheme.fg('textMuted', text)}`;
      if (selected.goal !== undefined) {
        detail.push(muted(`${t('tui.superagent.panel.labelGoal')}: ${selected.goal}`));
      }
      if (selected.projects !== undefined && selected.projects.length > 0) {
        detail.push(
          muted(`${t('tui.superagent.panel.labelProjects')}: ${selected.projects.join(', ')}`),
        );
      }
      if (selected.contextRevision !== undefined) {
        detail.push(
          muted(
            `${t('tui.superagent.panel.labelContext')} (${selected.contextRevision}): ${
              selected.context ?? '—'
            }`,
          ),
        );
      }
      detail.push('');
    }
    return [
      ...detail,
      ...spaces.map((space, index) => {
        const isSelected = index === this.selectedIndex;
        const pointer = isSelected ? `${SELECT_POINTER} ` : '  ';
        const name = isSelected
          ? currentTheme.boldFg('primary', space.name)
          : currentTheme.fg('text', space.name);
        const id = currentTheme.fg('textDim', space.id);
        const counts = currentTheme.fg(
          isSelected ? 'primary' : 'textMuted',
          t('tui.superagent.panel.spaceCounts', {
            open: space.open,
            ended: space.ended,
          }),
        );
        return ` ${pointer}${name}  ${id}  ${counts}`;
      }),
    ];
  }

  private ticketDetailLines(ticket: SuperAgentTicketRow): string[] {
    const lines: string[] = [];
    const muted = (text: string): string => ` ${currentTheme.fg('textMuted', text)}`;
    if (ticket.mandate !== undefined) {
      lines.push(
        muted(
          t('tui.superagent.ticketDetailMandate', {
            strength: ticket.mandate.strength,
            actor: ticket.mandate.actor.name ?? ticket.mandate.actor.id,
            rules: ticket.mandate.rules.length === 0 ? '-' : ticket.mandate.rules.join(', '),
          }),
        ),
      );
    }
    if (ticket.latestReport !== undefined) {
      lines.push(
        muted(
          t('tui.superagent.ticketDetailReport', {
            state: ticket.latestReport.state,
            summary: ticket.latestReport.summary,
          }),
        ),
      );
    }
    if (ticket.pullRequest !== undefined) {
      lines.push(
        muted(
          t('tui.superagent.ticketDetailPullRequest', {
            repo: ticket.pullRequest.repo,
            number: ticket.pullRequest.number,
          }),
        ),
      );
    }
    if (ticket.ended !== undefined) {
      lines.push(
        muted(
          t('tui.superagent.ticketDetailEnded', {
            outcome: ticket.ended.outcome,
            reason: ticket.ended.reason,
          }),
        ),
      );
    }
    return lines;
  }

  private renderPolicy(): string[] {
    const policy = this.props.policy;
    if (policy === undefined) {
      return [currentTheme.fg('textMuted', ` ${t('tui.superagent.panel.noStatus')}`)];
    }
    const lines: string[] = [
      ` ${currentTheme.fg('textMuted', `${t('tui.superagent.panel.labelAcceptMode')}:`)} ${currentTheme.boldFg('primary', policy.acceptMode)}  ${currentTheme.fg('textDim', t('tui.superagent.panel.ruleHint'))}`,
      ` ${currentTheme.fg('textMuted', `${t('tui.superagent.panel.labelPolicyVersion')}:`)} ${policy.version}`,
      '',
      ` ${currentTheme.fg('textMuted', `${t('tui.superagent.panel.labelRules')}:`)}`,
    ];
    let index = 0;
    if (policy.rules.length === 0) {
      lines.push(currentTheme.fg('textMuted', ` ${t('tui.superagent.panel.noRules')}`));
    }
    for (const rule of policy.rules) {
      const isSelected = index === this.selectedIndex;
      const pointer = isSelected ? `${SELECT_POINTER} ` : '  ';
      const check = rule.enabled
        ? currentTheme.fg('success', '[x]')
        : currentTheme.fg('textDim', '[ ]');
      const name = isSelected
        ? currentTheme.boldFg('primary', rule.name)
        : currentTheme.fg('text', rule.name);
      lines.push(
        ` ${pointer}${check} ${name}  ${currentTheme.fg('textDim', rule.id)}`,
        `      ${currentTheme.fg('textMuted', rule.instruction)}`,
      );
      index += 1;
    }
    for (const source of policy.sources) {
      lines.push('', ` ${currentTheme.boldFg('textMuted', source.id)}`);
      let rendered = 0;
      for (const actor of source.allowed) {
        lines.push(this.actorLine('allowed', source.id, actor, index === this.selectedIndex));
        index += 1;
        rendered += 1;
      }
      for (const actor of source.bots) {
        lines.push(this.actorLine('bots', source.id, actor, index === this.selectedIndex));
        index += 1;
        rendered += 1;
      }
      for (const admission of source.admission) {
        for (const cell of ADMISSION_CELLS) {
          const isSelected = index === this.selectedIndex;
          const pointer = isSelected ? `${SELECT_POINTER} ` : '  ';
          const value = admission[cell] ?? t('tui.superagent.panel.valueDefault');
          const text = t('tui.superagent.panel.admissionCell', {
            row: admission.row,
            cell,
            value,
          });
          lines.push(
            ` ${pointer}${currentTheme.fg(isSelected ? 'primary' : 'text', text)}`,
          );
          index += 1;
          rendered += 1;
        }
      }
      if (rendered === 0) lines.push(currentTheme.fg('textDim', ' —'));
    }
    lines.push(
      '',
      ` ${currentTheme.fg('textMuted', `${t('tui.superagent.panel.labelWouldAccept')}:`)}`,
    );
    if (this.props.wouldAccept.length === 0) {
      lines.push(currentTheme.fg('textMuted', ` ${t('tui.superagent.panel.noWouldAccept')}`));
    } else {
      for (const entry of this.props.wouldAccept) {
        lines.push(
          ` ${currentTheme.fg(
            'text',
            t('tui.superagent.panel.wouldAcceptLine', {
              thread: entry.threadKey,
              reason: entry.reason,
            }),
          )}`,
        );
      }
    }
    return lines;
  }

  private actorLine(
    list: 'allowed' | 'bots',
    source: string,
    actor: SuperAgentPolicyActorRow,
    isSelected: boolean,
  ): string {
    const pointer = isSelected ? `${SELECT_POINTER} ` : '  ';
    const label =
      list === 'allowed'
        ? t('tui.superagent.panel.labelAllowed')
        : t('tui.superagent.panel.labelBots');
    const text = `${source}/${actor.id}${actor.name === undefined ? '' : ` (${actor.name})`}`;
    return ` ${pointer}${currentTheme.fg('textMuted', label)}  ${
      isSelected ? currentTheme.boldFg('primary', text) : currentTheme.fg('text', text)
    }`;
  }

  private renderSources(): string[] {
    if (this.props.sources.length === 0) {
      return [currentTheme.fg('textMuted', ` ${t('tui.superagent.noSources')}`)];
    }
    return this.props.sources.map((source, index) => {
      const selected = index === this.selectedIndex;
      const pointer = selected ? `${SELECT_POINTER} ` : '  ';
      const name = selected
        ? currentTheme.boldFg('primary', source.id)
        : currentTheme.fg('text', source.id);
      const state = source.enabled
        ? currentTheme.fg('success', t('tui.superagent.sourceEnabled'))
        : currentTheme.fg('textDim', t('tui.superagent.sourceDisabled'));
      const meta = currentTheme.fg(
        'textMuted',
        `${source.kind} · ${t('tui.superagent.panel.sourceFailures', { count: source.failures })}${
          source.lastError === undefined ? '' : ` · ${source.lastError}`
        }`,
      );
      return ` ${pointer}${name}  ${state}  ${meta}`;
    });
  }

  private renderHealth(): string[] {
    if (this.props.health.length === 0) {
      return [currentTheme.fg('success', ` ${t('tui.superagent.panel.healthOk')}`)];
    }
    return this.props.health.map((entry) => {
      const state = entry.state === 'error' ? 'error' : 'success';
      return ` ${currentTheme.fg(state, entry.key)}  ${currentTheme.fg('textMuted', entry.detail)}`;
    });
  }

  private renderTooSmall(width: number, height: number): string[] {
    const message = currentTheme.fg(
      'error',
      t('tui.superagent.panel.tooSmall', { minWidth: MIN_WIDTH, minHeight: MIN_HEIGHT }),
    );
    const out = [fitExactly(message, width)];
    while (out.length < height) out.push(''.padEnd(width));
    return out;
  }
}

function fitExactly(line: string, width: number): string {
  const clipped = visibleWidth(line) > width ? truncateToWidth(line, width, ELLIPSIS) : line;
  return clipped + ' '.repeat(Math.max(0, width - visibleWidth(clipped)));
}
