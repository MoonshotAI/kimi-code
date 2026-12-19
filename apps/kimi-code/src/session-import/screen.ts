import { basename } from 'node:path';

import {
  matchesKey,
  Key,
  truncateToWidth,
  type Focusable,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, Span, themeColor, type DomComponent, type TextBlock } from '@moonshot-ai/pi-tui/dom';
import chalk from 'chalk';

import {
  blankRow,
  indented,
  pointerSpan,
  rowRegions,
  ruledFrame,
  showPointer,
  showText,
  singleLine,
  span,
} from '#/tui/components/dialogs/dialog-elements';
import { currentTheme, type ColorToken } from '#/tui/theme';
import type { ColorPalette } from '#/tui/theme/colors';
import { handleSelectableListMouse } from '#/tui/utils/mouse-hit-test';

import {
  candidatesWithin,
  IMPORT_BATCH_LIMIT,
  IMPORT_WINDOW_DAYS,
  type ImportCandidate,
  type ImportProgress,
  type ImportReport,
  type ImportScan,
} from './run-import';

type Phase = 'scanning' | 'choose' | 'importing' | 'done' | 'failed';

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] as const;
const SPINNER_INTERVAL_MS = 80;
const SOURCE_LABELS = { 'claude-code': 'Claude Code', codex: 'Codex' } as const;
const MAX_LISTED_FAILURES = 3;
const LONGEST_WINDOW_DAYS = Math.max(...IMPORT_WINDOW_DAYS);
const CHOICE_LABEL_WIDTH = 14;

export interface ImportSessionsScreenOptions {
  readonly now: number;
  readonly scan: () => Promise<ImportScan>;
  readonly run: (
    candidates: readonly ImportCandidate[],
    hooks: { readonly onProgress: (progress: ImportProgress) => void; readonly shouldStop: () => boolean },
  ) => Promise<ImportReport>;
  readonly onClose: (report: ImportReport | undefined) => void;
  readonly requestRender?: () => void;
  readonly colors?: ColorPalette;
}

interface Choice {
  readonly label: string;
  readonly days?: number;
}

type ScreenRow = { readonly text: string; readonly tone: ColorToken } | undefined;

interface BusyElements {
  readonly kind: 'busy';
  readonly spinner: Span;
  readonly text: Span;
  readonly note: TextBlock;
}

interface ChooseElements {
  readonly kind: 'choose';
  readonly choices: ReadonlyArray<{ readonly row: Box; readonly pointer: Span; readonly label: Span }>;
}

interface ScreenElements {
  readonly root: Box;
  readonly title: TextBlock;
  readonly body: Box;
  phase: Phase | undefined;
  shown: BusyElements | ChooseElements | undefined;
}

function sessions(count: number): string {
  return `${String(count)} session${count === 1 ? '' : 's'}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class ImportSessionsScreenComponent implements DomComponent, Focusable {
  focused = false;
  private readonly options: ImportSessionsScreenOptions;
  private phase: Phase = 'scanning';
  private scan: ImportScan | undefined;
  private selectedIndex = 0;
  private progress: ImportProgress | undefined;
  private stopRequested = false;
  private report: ImportReport | undefined;
  private failure: string | undefined;
  private spinnerFrame = 0;
  private spinnerTimer: ReturnType<typeof setInterval> | undefined;
  private closed = false;
  private readonly shownAt = Date.now();
  private elements: ScreenElements | undefined;

  constructor(options: ImportSessionsScreenOptions) {
    this.options = options;
    this.startSpinner();
    void options.scan().then(
      (scan) => {
        this.scan = scan;
        this.phase = 'choose';
        this.selectedIndex = this.count(IMPORT_WINDOW_DAYS[0]) === 0 && this.count(IMPORT_WINDOW_DAYS[1]) > 0 ? 1 : 0;
        this.settle();
      },
      (error: unknown) => {
        this.failure = errorMessage(error);
        this.phase = 'failed';
        this.settle();
      },
    );
  }

  invalidate(): void {}

  handleInput(data: string): void {
    const cancel = matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl('c'));
    if (this.phase === 'scanning') {
      if (cancel) this.close();
      return;
    }
    if (this.phase === 'importing') {
      if (cancel && !this.stopRequested) {
        this.stopRequested = true;
        this.requestRender();
      }
      return;
    }
    if (this.phase === 'done' || this.phase === 'failed') {
      if (cancel || matchesKey(data, Key.enter)) this.close();
      return;
    }
    const choices = this.choices();
    if (cancel) {
      this.close();
    } else if (matchesKey(data, Key.up)) {
      this.selectedIndex = (this.selectedIndex - 1 + choices.length) % choices.length;
      this.requestRender();
    } else if (matchesKey(data, Key.down)) {
      this.selectedIndex = (this.selectedIndex + 1) % choices.length;
      this.requestRender();
    } else if (matchesKey(data, Key.enter)) {
      this.pick(this.selectedIndex);
    }
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const shown = this.elements?.shown;
    if (this.elements?.root.isConnected !== true || shown?.kind !== 'choose') return undefined;
    if (event.type === 'drag' || event.type === 'release') return undefined;
    return handleSelectableListMouse({
      event,
      focused: this.focused,
      shownAt: this.shownAt,
      regions: rowRegions(
        shown.choices.map((choice) => choice.row),
        this.elements.root,
        0,
      ),
      select: (index) => {
        const changed = this.selectedIndex !== index;
        this.selectedIndex = index;
        this.updateElements();
        return changed;
      },
      activate: (index) => this.pick(index),
    });
  }

  render(width: number): string[] {
    const colors = this.options.colors ?? currentTheme.palette;
    const lines = [
      chalk.hex(colors.primary)('─'.repeat(width)),
      chalk.hex(colors.primary).bold(` ${this.title()}`),
      '',
      ...this.body(colors),
      chalk.hex(colors.primary)('─'.repeat(width)),
    ];
    return lines.map((line) => truncateToWidth(line, width));
  }

  [DOM_ELEMENT](): Box {
    this.elements ??= this.createElements();
    return this.elements.root;
  }

  private title(): string {
    return this.phase === 'importing'
      ? 'Importing sessions'
      : this.phase === 'done' || this.phase === 'failed'
        ? 'Session import'
        : 'Import sessions from Claude Code and Codex';
  }

  private body(colors: ColorPalette): string[] {
    const text = chalk.hex(colors.text);
    const muted = chalk.hex(colors.textMuted);
    const spinner = chalk.hex(colors.accent)(SPINNER_FRAMES[this.spinnerFrame] ?? SPINNER_FRAMES[0]);
    switch (this.phase) {
      case 'scanning':
      case 'importing':
        return [`  ${spinner}  ${text(this.busyText())}`, '', muted(` ${this.busyNote()}`)];
      case 'choose':
        return this.chooseBody(colors);
      case 'done':
      case 'failed':
        return this.resultRows().map((row) => paintRow(row, colors));
    }
  }

  private busyText(): string {
    if (this.phase === 'scanning') return 'Scanning Claude Code and Codex sessions…';
    const progress = this.progress;
    return progress === undefined
      ? 'Preparing…'
      : `${String(progress.index + 1)}/${String(progress.total)} · ${basename(progress.candidate.cwd)} (${SOURCE_LABELS[progress.candidate.source]})`;
  }

  private busyNote(): string {
    if (this.phase === 'scanning') return 'esc cancel';
    return this.stopRequested
      ? 'Stopping after the current session…'
      : 'esc stops after the current session; imported sessions are kept';
  }

  private chooseBody(colors: ColorPalette): string[] {
    const text = chalk.hex(colors.text);
    const muted = chalk.hex(colors.textMuted);
    const lines = this.choices().map((choice, index) => {
      const selected = index === this.selectedIndex;
      const pointer = chalk.hex(selected ? colors.primary : colors.textDim)(`  ${selected ? '❯' : ' '} `);
      const label = (selected ? chalk.hex(colors.primary).bold : text)(choice.label.padEnd(CHOICE_LABEL_WIDTH));
      const count = this.choiceCount(choice);
      return count === undefined ? pointer + label : pointer + label + muted(count);
    });
    return [text(` ${this.chooseIntro()}`), '', ...lines, '', ...this.chooseFooter().map((line) => muted(` ${line}`))];
  }

  private notCounted(): string[] {
    const alreadyImported = this.scan?.alreadyImported ?? 0;
    const missingFolder = this.scan?.missingFolder ?? 0;
    return [
      ...(alreadyImported > 0 ? [`${String(alreadyImported)} already imported`] : []),
      ...(missingFolder > 0 ? [`${String(missingFolder)} with a missing project folder`] : []),
    ];
  }

  private chooseIntro(): string {
    if (this.count(LONGEST_WINDOW_DAYS) > 0) return 'Sessions are converted locally; source files are not changed.';
    const notCounted = this.notCounted();
    const reasons = notCounted.length > 0 ? ` ${notCounted.join(', ')}.` : '';
    return `No sessions from the last ${String(LONGEST_WINDOW_DAYS)} days to import.${reasons}`;
  }

  private chooseFooter(): string[] {
    if (this.count(LONGEST_WINDOW_DAYS) === 0) return ['enter close'];
    const recent = candidatesWithin(this.scan!, LONGEST_WINDOW_DAYS, this.options.now);
    const bySource = (['claude-code', 'codex'] as const)
      .map((source) => [SOURCE_LABELS[source], recent.filter((candidate) => candidate.source === source).length] as const)
      .filter(([, count]) => count > 0)
      .map(([label, count]) => `${label} ${String(count)}`);
    const notCounted = this.notCounted();
    const summary = [...bySource, ...(notCounted.length > 0 ? [`not counted: ${notCounted.join(', ')}`] : [])];
    return [summary.join(' · '), '↑/↓ move · enter select · esc cancel'];
  }

  private choiceCount(choice: Choice): string | undefined {
    if (choice.days === undefined) return undefined;
    const count = this.count(choice.days);
    const limit = count > IMPORT_BATCH_LIMIT ? ` · newest ${String(IMPORT_BATCH_LIMIT)} this run` : '';
    return `${sessions(count)}${limit}`;
  }

  private resultRows(): ScreenRow[] {
    if (this.phase === 'failed') {
      return [
        { text: ` Import failed: ${this.failure ?? 'unknown error'}`, tone: 'error' },
        undefined,
        { text: ' enter close', tone: 'textMuted' },
      ];
    }
    const report = this.report!;
    const headline = report.stopped
      ? `Import stopped. Imported ${sessions(report.imported.length)}.`
      : report.imported.length > 0
        ? `Imported ${sessions(report.imported.length)}.`
        : 'No sessions were imported.';
    const skipped = [
      [report.missingFolder, 'with a missing project folder'],
      [report.inUse, 'still in use (run the import again later)'],
      [report.unsupported, 'forked or restarted in Codex (not supported yet)'],
      [report.empty, 'without a prompt'],
      [report.alreadyImported, 'already imported'],
    ] as const;
    const skippedTotal = skipped.reduce((total, [count]) => total + count, 0);
    const lines: ScreenRow[] = [{ text: ` ${headline}`, tone: report.imported.length > 0 ? 'success' : 'text' }];
    if (skippedTotal > 0) {
      lines.push({ text: ` Skipped ${String(skippedTotal)}:`, tone: 'text' });
      for (const [count, reason] of skipped) {
        if (count > 0) lines.push({ text: `   ${String(count)} ${reason}`, tone: 'textMuted' });
      }
    }
    if (report.failed.length > 0) {
      lines.push({ text: ` Failed ${String(report.failed.length)}:`, tone: 'warning' });
      for (const failure of report.failed.slice(0, MAX_LISTED_FAILURES)) {
        lines.push({ text: `   ${basename(failure.path)}: ${failure.message}`, tone: 'textMuted' });
      }
      if (report.failed.length > MAX_LISTED_FAILURES) {
        lines.push({ text: `   and ${String(report.failed.length - MAX_LISTED_FAILURES)} more`, tone: 'textMuted' });
      }
    }
    if (report.imported.length > 0) {
      lines.push(undefined, { text: ' Find them with /sessions; ctrl+a shows all projects.', tone: 'textMuted' });
    }
    return [...lines, undefined, { text: ' enter close', tone: 'textMuted' }];
  }

  private createElements(): ScreenElements {
    const title = singleLine('', { color: themeColor('primary'), bold: true });
    const body = new Box();
    const root = ruledFrame();
    root.append(indented(1, title), blankRow(), body);
    const elements: ScreenElements = { root, title, body, phase: undefined, shown: undefined };
    this.elements = elements;
    this.updateElements();
    return elements;
  }

  private updateElements(): void {
    const elements = this.elements;
    if (elements === undefined) return;
    showText(elements.title, this.title());
    if (elements.phase !== this.phase) {
      elements.phase = this.phase;
      elements.shown = this.buildPhase(elements.body);
    }
    const shown = elements.shown;
    if (shown?.kind === 'busy') {
      showText(shown.spinner, `  ${SPINNER_FRAMES[this.spinnerFrame] ?? SPINNER_FRAMES[0]}  `);
      showText(shown.text, this.busyText());
      showText(shown.note, this.busyNote());
    } else if (shown?.kind === 'choose') {
      shown.choices.forEach(({ pointer, label }, index) => {
        const selected = index === this.selectedIndex;
        showPointer(pointer, selected);
        Object.assign(label.style, { color: themeColor(selected ? 'primary' : 'text'), bold: selected });
      });
    }
  }

  private buildPhase(body: Box): BusyElements | ChooseElements | undefined {
    if (this.phase === 'scanning' || this.phase === 'importing') {
      const spinner = span('', { color: themeColor('accent'), userSelect: 'none' });
      const text = span('', { color: themeColor('text') });
      const line = singleLine('');
      line.append(spinner, text);
      const note = singleLine('', { color: themeColor('textMuted') });
      body.replaceChildren(line, blankRow(), indented(1, note));
      return { kind: 'busy', spinner, text, note };
    }
    if (this.phase === 'choose') {
      const choices = this.choices().map((choice) => {
        const pointer = pointerSpan();
        const label = new Span(choice.label);
        const labelCell = singleLine('');
        labelCell.append(pointer, label);
        Object.assign(labelCell.style, { width: 4 + CHOICE_LABEL_WIDTH, flexShrink: 0 });
        const row = new Box();
        row.style.flexDirection = 'row';
        row.append(labelCell);
        const count = this.choiceCount(choice);
        if (count !== undefined) row.append(singleLine(count, { color: themeColor('textMuted') }));
        return { row, pointer, label };
      });
      body.replaceChildren(
        indented(1, singleLine(this.chooseIntro(), { color: themeColor('text') })),
        blankRow(),
        ...choices.map((choice) => choice.row),
        blankRow(),
        ...this.chooseFooter().map((line) => indented(1, singleLine(line, { color: themeColor('textMuted') }))),
      );
      return { kind: 'choose', choices };
    }
    body.replaceChildren(
      ...this.resultRows().map((row) =>
        row === undefined
          ? blankRow()
          : indented(row.text.length - row.text.trimStart().length, singleLine(row.text.trimStart(), { color: themeColor(row.tone) })),
      ),
    );
    return undefined;
  }

  private choices(): Choice[] {
    if (this.count(LONGEST_WINDOW_DAYS) === 0) return [{ label: 'Close' }];
    return [...IMPORT_WINDOW_DAYS.map((days) => ({ label: `Last ${String(days)} days`, days })), { label: 'Cancel' }];
  }

  private count(days: number): number {
    return this.scan === undefined ? 0 : candidatesWithin(this.scan, days, this.options.now).length;
  }

  private pick(index: number): void {
    const days = this.choices()[index]?.days;
    if (days === undefined) this.close();
    else this.start(days);
  }

  private start(days: number): void {
    const candidates = candidatesWithin(this.scan!, days, this.options.now);
    this.phase = 'importing';
    this.startSpinner();
    this.requestRender();
    void this.options
      .run(candidates, {
        onProgress: (progress) => {
          this.progress = progress;
          this.requestRender();
        },
        shouldStop: () => this.stopRequested,
      })
      .then(
        (report) => {
          this.report = report;
          this.phase = 'done';
        },
        (error: unknown) => {
          this.failure = errorMessage(error);
          this.phase = 'failed';
        },
      )
      .finally(() => {
        this.settle();
      });
  }

  private settle(): void {
    this.stopSpinner();
    this.requestRender();
  }

  private close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stopSpinner();
    this.options.onClose(this.report);
  }

  private startSpinner(): void {
    if (this.spinnerTimer !== undefined) return;
    this.spinnerTimer = setInterval(() => {
      this.spinnerFrame = (this.spinnerFrame + 1) % SPINNER_FRAMES.length;
      this.requestRender();
    }, SPINNER_INTERVAL_MS);
    this.spinnerTimer.unref();
  }

  private stopSpinner(): void {
    if (this.spinnerTimer === undefined) return;
    clearInterval(this.spinnerTimer);
    this.spinnerTimer = undefined;
  }

  private requestRender(): void {
    this.updateElements();
    this.options.requestRender?.();
  }
}

function paintRow(row: ScreenRow, colors: ColorPalette): string {
  return row === undefined ? '' : chalk.hex(colors[row.tone])(row.text);
}
