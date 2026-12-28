import {
  matchesKey,
  Key,
  truncateToWidth,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import {
  Box,
  eventMap,
  Span,
  TextBlock,
  themeColor,
  TuiCustomEvent,
  type ElementEventMap,
} from '@moonshot-ai/pi-tui/dom';
import chalk from 'chalk';

import { DialogTitleRow } from '#/tui/components/dialogs/choice-picker';
import {
  choiceLine,
  DECORATION,
  ElementDialog,
  PointerPressTracker,
  showChoice,
  showSpinner,
  showText,
  spinnerLine,
  type ChoiceLine,
  type SpinnerLine,
} from '#/tui/components/dialogs/dialog-elements';
import type { ColorPalette } from '#/tui/theme/colors';
import { currentTheme, type ColorToken } from '#/tui/theme';
import { focusOnUnfocusedMouse } from '#/tui/utils/mouse-hit-test';
import { SpinnerTicker } from '#/tui/utils/spinner-ticker';
import {
  resolveMigrationScope,
  runMigration as realRunMigration,
  type AnyChoice,
  type MigrationPlan,
  type MigrationPromptResult,
  type MigrationReport,
  type MigrationScope,
  type Prompt1Choice,
  type Prompt2Choice,
  type RunMigrationInput,
} from '@moonshot-ai/migration-legacy';

type Phase = 'ask1' | 'ask2' | 'progress' | 'result';

const CONTINUE_HINT = ' ⏎ continue to kimi-code';

const STEP_LABELS: ReadonlyArray<readonly [string, string]> = [
  ['config', 'Config'],
  ['mcp', 'MCP'],
  ['user-history', 'REPL history'],
  ['sessions', 'Sessions'],
];

export interface MigrationScreenOptions {
  readonly plan: MigrationPlan;
  readonly sourceHome: string;
  readonly targetHome: string;
  readonly colors?: ColorPalette;
  readonly onComplete: (result: MigrationScreenResult) => void;
  readonly requestRender?: () => void;
  readonly runMigration?: (input: RunMigrationInput) => Promise<MigrationReport>;
  readonly skipDecisionStep?: boolean;
}

export interface MigrationScreenResult {
  readonly decision: 'now' | 'later' | 'never';
  readonly scope?: MigrationScope;
  readonly migrated?: boolean;
}

interface StepDef {
  readonly title: string;
  readonly options: ReadonlyArray<{ readonly label: string; readonly value: AnyChoice }>;
}

type ScreenRow = { readonly text: string; readonly tone: ColorToken; readonly bold?: boolean } | undefined;

interface AskElements {
  readonly kind: 'ask';
  readonly options: readonly ChoiceLine[];
}

interface ProgressElements {
  readonly kind: 'progress';
  readonly counterRows: Box;
  readonly counter: SpinnerLine;
  readonly marks: ReadonlyMap<string, Span>;
}

interface ScreenElements {
  readonly root: MigrationScreenView;
}

export interface MigrationScreenViewState {
  readonly phase: Phase;
  readonly planSummary: string;
  readonly stepTitle: string;
  readonly stepOptions: readonly string[];
  readonly askHint: string;
  readonly selectedIndex: number;
  readonly progressDone: number;
  readonly progressTotal: number;
  readonly stepStatus: ReadonlyMap<string, 'pending' | 'done'>;
  readonly resultRows: readonly ScreenRow[];
  readonly spinning: boolean;
}

export interface MigrationScreenViewOptions {
  state?: MigrationScreenViewState;
  focused?: boolean;
  shownAt?: number;
}

export interface MigrationScreenViewEventMap extends ElementEventMap {
  optionselect: TuiCustomEvent<{ readonly index: number }>;
  optionactivate: TuiCustomEvent<{ readonly index: number }>;
  spinnertick: TuiCustomEvent<null>;
}

const DEFAULT_MIGRATION_STATE: MigrationScreenViewState = {
  phase: 'ask1',
  planSummary: '',
  stepTitle: '',
  stepOptions: [],
  askHint: '',
  selectedIndex: 0,
  progressDone: 0,
  progressTotal: 0,
  stepStatus: new Map(),
  resultRows: [],
  spinning: false,
};

export class MigrationScreenView extends Box {
  declare readonly [eventMap]: MigrationScreenViewEventMap;

  readonly #press = new PointerPressTracker();
  readonly #ticker: SpinnerTicker;
  #state: MigrationScreenViewState = DEFAULT_MIGRATION_STATE;
  #builtPhase: Phase | undefined;
  #body: AskElements | ProgressElements | undefined;
  #focused = false;
  #shownAt = 0;

  constructor(options: MigrationScreenViewOptions = {}) {
    super();

    this.style.borderTopStyle = 'solid';
    this.style.borderBottomStyle = 'solid';
    this.style.borderColor = themeColor('primary');
    this.style.flexShrink = 0;
    this.#press.watch(this);
    this.#ticker = new SpinnerTicker(() => {
      if (this.#body?.kind === 'progress') this.#paintSpinner(this.#body);
      this.dispatchEvent(new TuiCustomEvent('spinnertick', { detail: null }));
    });

    this.#shownAt = options.shownAt ?? Date.now();
    this.#focused = options.focused ?? false;
    this.#state = options.state ?? DEFAULT_MIGRATION_STATE;
  }

  override connectedCallback(): void {
    if (this.#state.spinning) this.#ticker.start();
  }

  override disconnectedCallback(): void {
    this.#ticker.stop();
  }

  get state(): MigrationScreenViewState {
    return this.#state;
  }

  set state(next: MigrationScreenViewState) {
    const wasSpinning = this.#state.spinning;
    this.#state = next;
    if (next.spinning !== wasSpinning) {
      if (next.spinning && this.isConnected) this.#ticker.start();
      else this.#ticker.stop();
    }
    if (this.#builtPhase !== next.phase) {
      this.#builtPhase = next.phase;
      this.#body = this.#buildPhase(next);
    }
    const body = this.#body;
    if (body?.kind === 'ask') {
      body.options.forEach(({ pointer, label }, index) => {
        showChoice(pointer, label, index === next.selectedIndex);
      });
    } else if (body?.kind === 'progress') {
      body.counterRows.hidden = next.progressTotal <= 0;
      this.#paintSpinner(body);
      for (const [key, mark] of body.marks) {
        const done = next.stepStatus.get(key) === 'done';
        showText(mark, done ? '✓ ' : '◐ ');
        mark.style.color = themeColor(done ? 'success' : 'textDim');
      }
    }
  }

  get focused(): boolean {
    return this.#focused;
  }

  set focused(value: boolean) {
    this.#focused = value;
  }

  invalidatePhase(): void {
    this.#builtPhase = undefined;
  }

  #paintSpinner(body: ProgressElements): void {
    showSpinner(
      body.counter,
      this.#ticker.current,
      `Translating sessions…  ${this.#state.progressDone} / ${this.#state.progressTotal}`,
    );
  }

  #buildPhase(next: MigrationScreenViewState): AskElements | ProgressElements | undefined {
    const spacer = (): Box => {
      const box = new Box();
      box.style.height = 1;
      return box;
    };
    const lineRow = (indent: number, text: string, tone: ColorToken, bold = false): Box => {
      const block = new TextBlock(text);
      block.style.textWrap = 'nowrap';
      block.style.textOverflow = 'ellipsis';
      block.style.color = themeColor(tone);
      if (bold) block.style.bold = true;
      const row = new Box();
      row.style.paddingLeft = indent;
      row.append(block);
      return row;
    };

    if (next.phase === 'ask1' || next.phase === 'ask2') {
      const options = next.stepOptions.map((label, index) => {
        const row = choiceLine(label);
        this.#press.bind(row.line, {
          active: () => this.#focused && (this.#state.phase === 'ask1' || this.#state.phase === 'ask2'),
          shownAt: this.#shownAt,
          select: () => this.dispatchEvent(new TuiCustomEvent('optionselect', { detail: { index } })),
          activate: () => this.dispatchEvent(new TuiCustomEvent('optionactivate', { detail: { index } })),
        });
        return row;
      });
      this.replaceChildren(
        new DialogTitleRow({ title: 'Migrate from kimi-cli' }),
        spacer(),
        ...(next.phase === 'ask1'
          ? [
              lineRow(1, 'Found an existing kimi-cli installation:', 'text'),
              lineRow(3, next.planSummary, 'textMuted'),
              spacer(),
            ]
          : []),
        lineRow(1, next.stepTitle, 'text'),
        spacer(),
        ...options.map((option) => option.line),
        spacer(),
        lineRow(1, next.askHint, 'textMuted'),
      );
      return { kind: 'ask', options };
    }
    if (next.phase === 'progress') {
      const counter = spinnerLine();
      const counterRows = new Box();
      counterRows.append(counter.line, spacer());
      const marks = new Map<string, Span>();
      const steps = STEP_LABELS.map(([key, label]) => {
        const mark = new Span('');
        mark.style.userSelect = DECORATION.userSelect;
        mark.style.pointerEvents = DECORATION.pointerEvents;
        marks.set(key, mark);
        const labelSpan = new Span(label);
        labelSpan.style.color = themeColor('text');
        const line = new TextBlock('');
        line.style.textWrap = 'nowrap';
        line.style.textOverflow = 'ellipsis';
        line.append(mark, labelSpan);
        const row = new Box();
        row.style.paddingLeft = 2;
        row.append(line);
        return row;
      });
      this.replaceChildren(
        new DialogTitleRow({ title: 'Migrating from kimi-cli' }),
        spacer(),
        counterRows,
        ...steps,
        spacer(),
      );
      return { kind: 'progress', counterRows, counter, marks };
    }
    this.replaceChildren(
      ...next.resultRows.map((row) => {
        if (row === undefined) return spacer();
        const shown = row.text.trimStart();
        return lineRow(row.text.length - shown.length, shown, row.tone, row.bold === true);
      }),
    );
    return undefined;
  }
}

export class MigrationScreenComponent extends ElementDialog<ScreenElements> {
  private readonly opts: MigrationScreenOptions;
  private phase: Phase = 'ask1';
  private selectedIndex = 0;
  private readonly choices: AnyChoice[] = [];
  private progressDone = 0;
  private progressTotal = 0;
  private readonly stepStatus = new Map<string, 'pending' | 'done'>([
    ['config', 'pending'],
    ['mcp', 'pending'],
    ['user-history', 'pending'],
    ['sessions', 'pending'],
  ]);
  private spinnerRunning = false;
  private readonly legacySpinner: SpinnerTicker;
  private report: MigrationReport | undefined;
  private migrationFailed = false;
  private migrationFailureReason: string | undefined;
  private readonly shownAt = Date.now();

  constructor(opts: MigrationScreenOptions) {
    super();
    this.opts = opts;
    this.legacySpinner = new SpinnerTicker(() => {
      this.opts.requestRender?.();
    });
    if (opts.skipDecisionStep === true) {
      this.phase = 'ask2';
      this.choices.push('now');
    }
  }

  showResult(report: MigrationReport): void {
    this.report = report;
    this.phase = 'result';
    this.setSpinnerRunning(false);
    this.rebuildElements();
  }

  showFailure(error?: unknown): void {
    this.migrationFailed = true;
    this.migrationFailureReason = formatMigrationFailureReason(error);
    this.phase = 'result';
    this.setSpinnerRunning(false);
    this.rebuildElements();
  }

  enterProgress(): void {
    this.phase = 'progress';
    this.updateElements();
  }

  reportStep(msg: string): void {
    const key = msg.replace(/ done$/, '');
    if (this.stepStatus.has(key)) this.stepStatus.set(key, 'done');
    this.updateElements();
  }

  reportSessionProgress(done: number, total: number): void {
    this.progressDone = done;
    this.progressTotal = total;
    this.updateElements();
  }

  private setSpinnerRunning(running: boolean): void {
    this.spinnerRunning = running;
    if (running && this.elements === undefined) this.legacySpinner.start();
    else this.legacySpinner.stop();
    this.updateElements();
  }

  _testEnterProgress(): void {
    this.enterProgress();
  }
  _testUpdateStep(msg: string): void {
    this.reportStep(msg);
  }
  _testUpdateSessionProgress(done: number, total: number): void {
    this.reportSessionProgress(done, total);
  }
  _testShowResult(report: MigrationReport): void {
    this.showResult(report);
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (this.elements?.root.isConnected === true && !this.focused) {
      return focusOnUnfocusedMouse(event);
    }
    return undefined;
  }

  protected applyInput(data: string): void {
    if (this.phase === 'ask1' || this.phase === 'ask2') {
      this.handleAskInput(data);
      return;
    }
    if (this.phase === 'result') {
      if (matchesKey(data, Key.enter)) {
        this.opts.onComplete({ decision: 'now', migrated: !this.migrationFailed });
      }
      return;
    }
  }

  private currentStep(): StepDef {
    return stepFor(this.phase, this.opts.plan);
  }

  private handleAskInput(data: string): void {
    const step = this.currentStep();
    if (matchesKey(data, Key.up)) {
      this.selectedIndex = Math.max(0, this.selectedIndex - 1);
      return;
    }
    if (matchesKey(data, Key.down)) {
      this.selectedIndex = Math.min(step.options.length - 1, this.selectedIndex + 1);
      return;
    }
    if (matchesKey(data, Key.escape)) {
      this.opts.onComplete({ decision: 'later' });
      return;
    }
    if (matchesKey(data, Key.enter)) {
      const chosen = step.options[this.selectedIndex];
      if (chosen === undefined) return;
      this.advance(chosen.value);
      return;
    }
  }

  private advance(value: AnyChoice): void {
    this.choices.push(value);
    this.selectedIndex = 0;

    const result: MigrationPromptResult = resolveMigrationScope(this.choices);
    if (this.phase === 'ask1') {
      if (value === 'now') {
        this.phase = 'ask2';
        return;
      }
      this.opts.onComplete({ decision: value as 'later' | 'never' });
      return;
    }
    this.beginMigration(result);
  }

  private beginMigration(result: MigrationPromptResult): void {
    if (result.decision !== 'now' || result.scope === undefined) {
      this.opts.onComplete({ decision: 'later' });
      return;
    }
    this.enterProgress();
    this.setSpinnerRunning(true);
    this.opts.requestRender?.();
    const run = this.opts.runMigration ?? realRunMigration;
    void run({
      plan: this.opts.plan,
      scope: result.scope,
      source: this.opts.sourceHome,
      target: this.opts.targetHome,
      onProgress: (msg) => {
        this.reportStep(msg);
        this.opts.requestRender?.();
      },
      onSessionProgress: (done, total) => {
        this.reportSessionProgress(done, total);
        this.opts.requestRender?.();
      },
    }).then(
      (report) => {
        this.showResult(report);
        this.opts.requestRender?.();
      },
      (error) => {
        this.showFailure(error);
        this.opts.requestRender?.();
      },
    );
  }

  render(width: number): string[] {
    if (this.phase === 'ask1' || this.phase === 'ask2') {
      return this.renderAsk(width);
    }
    if (this.phase === 'progress') return this.renderProgress(width);
    return this.renderResult(width);
  }

  private renderResult(width: number): string[] {
    const colors = this.opts.colors ?? currentTheme.palette;
    const rule = chalk.hex(colors.primary)('─'.repeat(width));
    return [rule, ...this.resultRows().map((row) => paintRow(row, colors)), rule].map((l) =>
      truncateToWidth(l, width),
    );
  }

  private resultRows(): ScreenRow[] {
    if (this.migrationFailed) {
      return [
        { text: ' Migration failed', tone: 'error', bold: true },
        ...(this.migrationFailureReason === undefined
          ? []
          : [undefined, { text: ` Reason: ${this.migrationFailureReason}`, tone: 'text' } as const]),
        undefined,
        { text: ' You can retry later by running "kimi migrate".', tone: 'text' },
        undefined,
        { text: CONTINUE_HINT, tone: 'textMuted' },
      ];
    }
    const r = this.report;
    const lines: ScreenRow[] = [{ text: ' Migration complete', tone: 'primary', bold: true }, undefined];
    if (r !== undefined) {
      const sum = r.summary;
      if (sum.sessions.sessionsMigrated > 0) {
        lines.push({ text: `  ✓ ${sum.sessions.sessionsMigrated} sessions migrated`, tone: 'success' });
      }
      if (sum.plans.copied > 0) {
        lines.push({ text: `  ✓ ${sum.plans.copied} plan files copied`, tone: 'success' });
      }
      const migratedKinds: string[] = [];
      if (sum.config.migrated) migratedKinds.push('config');
      if (sum.config.migratedHooks > 0) migratedKinds.push('hooks');
      if (sum.mcp.mergedServers.length > 0) migratedKinds.push('MCP');
      if (sum.userHistory.copied > 0) migratedKinds.push('REPL history');
      if (sum.skills.copied > 0) migratedKinds.push('skills');
      if (migratedKinds.length > 0) {
        lines.push({ text: `  ✓ ${migratedKinds.join(' · ')}`, tone: 'success' });
      }
      if (
        sum.sessions.sessionsMigrated === 0 &&
        sum.plans.copied === 0 &&
        migratedKinds.length === 0
      ) {
        lines.push({ text: '  Nothing needed migrating.', tone: 'textMuted' });
      }
      if (r.notices.detectedPlugins.length > 0) {
        lines.push({
          text: `  ⚠ ${r.notices.detectedPlugins.length} kimi-cli plugins — not yet supported for migration`,
          tone: 'warning',
        });
      }
      if (r.notices.plansCopiedNotice !== null) {
        lines.push({ text: `  ⓘ ${r.notices.plansCopiedNotice}`, tone: 'textMuted' });
      }
      if (sum.config.droppedHooks > 0) {
        lines.push({ text: `  ⚠ ${sum.config.droppedHooks} hooks dropped (incompatible)`, tone: 'warning' });
      }
      if (sum.config.configConflicts.length > 0) {
        lines.push({
          text: `  ⚠ ${sum.config.configConflicts.length} config conflicts kept yours: ${sum.config.configConflicts.join(' · ')}`,
          tone: 'warning',
        });
      }
      if (sum.config.wroteSiblingDueToConflict) {
        lines.push({
          text: '  ⚠ config.toml could not be parsed — review config.migrated-from-kimi-cli.toml',
          tone: 'warning',
        });
        const sc = sum.config.siblingContents;
        const items: string[] = [];
        if (sc.providers.length > 0) {
          items.push(`${sc.providers.length} provider${sc.providers.length === 1 ? '' : 's'}`);
        }
        if (sc.models.length > 0) {
          items.push(`${sc.models.length} model${sc.models.length === 1 ? '' : 's'}`);
        }
        if (sc.hooks > 0) {
          items.push(`${sc.hooks} hook${sc.hooks === 1 ? '' : 's'}`);
        }
        if (items.length > 0) {
          lines.push({ text: `     contains: ${items.join(', ')}`, tone: 'warning' });
        }
      }
      if (sum.config.wroteTuiSibling) {
        lines.push({ text: '  ⚠ tui.toml conflicted — review tui.migrated-from-kimi-cli.toml', tone: 'warning' });
      }
      if (sum.mcp.wroteSiblingDueToConflict) {
        lines.push({ text: '  ⚠ mcp.json unreadable — review mcp.migrated-from-kimi-cli.json', tone: 'warning' });
      }
      if (r.notices.mcpOauthServersRequiringReauth.length > 0) {
        lines.push({
          text: `  ⚠ ${r.notices.mcpOauthServersRequiringReauth.length} MCP servers need re-authentication`,
          tone: 'warning',
        });
      }
      if (sum.sessions.sessionsFailed.length > 0) {
        lines.push({ text: `  ⚠ ${sum.sessions.sessionsFailed.length} sessions failed to migrate`, tone: 'warning' });
      }
      if (sum.sessions.sessionsConflicts.length > 0) {
        lines.push({
          text: `  ⚠ ${sum.sessions.sessionsConflicts.length} sessions skipped (target already occupied)`,
          tone: 'warning',
        });
      }
      if (sum.sessions.sessionsSkippedEmpty > 0) {
        lines.push({ text: `  ${sum.sessions.sessionsSkippedEmpty} empty sessions skipped`, tone: 'textMuted' });
      }
      lines.push(undefined, {
        text: ` Old data kept at ${this.opts.sourceHome} — kimi-cli still works.`,
        tone: 'textMuted',
      });
    }
    lines.push(undefined, { text: CONTINUE_HINT, tone: 'textMuted' });
    return lines;
  }

  private renderProgress(width: number): string[] {
    const colors = this.opts.colors ?? currentTheme.palette;
    const spinner = this.legacySpinner.current;
    const lines: string[] = [
      chalk.hex(colors.primary)('─'.repeat(width)),
      chalk.hex(colors.primary).bold(' Migrating from kimi-cli'),
      '',
    ];
    if (this.progressTotal > 0) {
      lines.push(
        chalk.hex(colors.accent)(`  ${spinner}  `) +
          chalk.hex(colors.text)(
            `Translating sessions…  ${this.progressDone} / ${this.progressTotal}`,
          ),
      );
      lines.push('');
    }
    for (const [key, label] of STEP_LABELS) {
      const status = this.stepStatus.get(key) ?? 'pending';
      const mark =
        status === 'done'
          ? chalk.hex(colors.success)('✓')
          : chalk.hex(colors.textDim)('◐');
      lines.push(`  ${mark} ${chalk.hex(colors.text)(label)}`);
    }
    lines.push('');
    lines.push(chalk.hex(colors.primary)('─'.repeat(width)));
    return lines.map((l) => truncateToWidth(l, width));
  }

  private renderAsk(width: number): string[] {
    const colors = this.opts.colors ?? currentTheme.palette;
    const step = this.currentStep();
    const lines: string[] = [
      chalk.hex(colors.primary)('─'.repeat(width)),
      chalk.hex(colors.primary).bold(' Migrate from kimi-cli'),
      '',
    ];
    if (this.phase === 'ask1') {
      lines.push(chalk.hex(colors.text)(' Found an existing kimi-cli installation:'));
      lines.push(chalk.hex(colors.textMuted)(`   ${summarizePlan(this.opts.plan)}`));
      lines.push('');
    }
    lines.push(chalk.hex(colors.text)(` ${step.title}`));
    lines.push('');
    for (let i = 0; i < step.options.length; i++) {
      const opt = step.options[i]!;
      const isSel = i === this.selectedIndex;
      const pointer = isSel ? '❯' : ' ';
      const labelStyle = isSel ? chalk.hex(colors.primary).bold : chalk.hex(colors.text);
      lines.push(
        chalk.hex(isSel ? colors.primary : colors.textDim)(`  ${pointer} `) +
          labelStyle(opt.label),
      );
    }
    lines.push('');
    lines.push(chalk.hex(colors.textMuted)(` ${this.askHint()}`));
    lines.push(chalk.hex(colors.primary)('─'.repeat(width)));
    return lines.map((l) => truncateToWidth(l, width));
  }

  private askHint(): string {
    return `↑/↓ move · ⏎ select · esc ${this.opts.skipDecisionStep === true ? 'cancel' : 'later'}`;
  }

  protected createElements(): ScreenElements {
    this.legacySpinner.stop();
    const root = new MigrationScreenView({ shownAt: this.shownAt });
    root.addEventListener('optionselect', ({ detail }) => {
      if (this.selectedIndex !== detail.index) {
        this.selectedIndex = detail.index;
        this.updateElements();
        this.opts.requestRender?.();
      }
    });
    root.addEventListener('optionactivate', ({ detail }) => {
      const chosen = this.currentStep().options[detail.index];
      if (chosen !== undefined) {
        this.advance(chosen.value);
        this.updateElements();
        this.opts.requestRender?.();
      }
    });
    root.addEventListener('spinnertick', () => {
      this.opts.requestRender?.();
    });
    return { root };
  }

  private rebuildElements(): void {
    this.elements?.root.invalidatePhase();
    this.updateElements();
  }

  protected syncElements({ root }: ScreenElements): void {
    const step = this.currentStep();
    root.focused = this.focused;
    root.state = {
      phase: this.phase,
      planSummary: summarizePlan(this.opts.plan),
      stepTitle: step.title,
      stepOptions: step.options.map((option) => option.label),
      askHint: this.askHint(),
      selectedIndex: this.selectedIndex,
      progressDone: this.progressDone,
      progressTotal: this.progressTotal,
      stepStatus: this.stepStatus,
      resultRows: this.phase === 'result' ? this.resultRows() : [],
      spinning: this.spinnerRunning,
    };
  }
}

function paintRow(row: ScreenRow, colors: ColorPalette): string {
  if (row === undefined) return '';
  const style = chalk.hex(colors[row.tone]);
  return row.bold === true ? style.bold(row.text) : style(row.text);
}

function formatMigrationFailureReason(error: unknown): string | undefined {
  let reason: string | undefined;
  if (error instanceof Error) {
    reason = error.message !== '' ? error.message : error.name;
  } else if (typeof error === 'string') {
    reason = error;
  } else if (typeof error === 'object' && error !== null) {
    const maybeMessage = (error as { readonly message?: unknown }).message;
    if (typeof maybeMessage === 'string' && maybeMessage !== '') {
      reason = maybeMessage;
    }
  }
  if (reason === undefined) {
    switch (typeof error) {
      case 'number':
      case 'boolean':
      case 'bigint':
        reason = `${error}`;
        break;
      case 'symbol':
        reason =
          error.description !== undefined ? `Symbol(${error.description})` : 'Symbol rejection';
        break;
      case 'function':
        reason = error.name !== '' ? `Function ${error.name}` : 'Function rejection';
        break;
      case 'object':
        if (error !== null) reason = 'Object rejection';
        break;
      case 'undefined':
        break;
      case 'string':
        break;
    }
  }
  const trimmed = reason?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed;
}

function summarizePlan(plan: MigrationPlan): string {
  const parts: string[] = [];
  if (plan.totalSessions > 0) parts.push(`${plan.totalSessions} sessions`);
  if (plan.hasConfig) parts.push('config');
  if (plan.hasMcp) parts.push('mcp.json');
  if (plan.hasUserHistory) parts.push('REPL history');
  if (plan.hasSkills) parts.push('skills');
  const scanFailures = plan.sessionScanFailures?.length ?? 0;
  if (scanFailures > 0) parts.push(`${scanFailures} unreadable`);
  return parts.join(' · ');
}

function stepFor(phase: Phase, plan: MigrationPlan): StepDef {
  if (phase === 'ask1') {
    return {
      title: 'Migrate this data to kimi-code?',
      options: [
        { label: 'Migrate now', value: 'now' satisfies Prompt1Choice },
        { label: 'Ask me later', value: 'later' satisfies Prompt1Choice },
        { label: 'Never ask again', value: 'never' satisfies Prompt1Choice },
      ],
    };
  }
  const sessionsLabel =
    plan.totalSessions > 0
      ? `Config + ${plan.totalSessions} sessions`
      : 'Config + all sessions';
  return {
    title: 'Migrate chat sessions too? (they are bulky and slower)',
    options: [
      { label: 'Config only', value: 'config-only' satisfies Prompt2Choice },
      { label: sessionsLabel, value: 'all-sessions' satisfies Prompt2Choice },
    ],
  };
}
