import { basename } from 'node:path';

import {
  matchesKey,
  Key,
  truncateToWidth,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import { Box, Span, themeColor, type TextBlock } from '@moonshot-ai/pi-tui/dom';
import chalk from 'chalk';

import {
  blankRow,
  choiceLine,
  ElementDialog,
  indented,
  indentedLine,
  PointerPressTracker,
  ruledFrame,
  showChoice,
  showSpinner,
  showText,
  singleLine,
  spinnerLine,
  type SpinnerLine,
} from '#/tui/components/dialogs/dialog-elements';
import { t } from '#/tui/i18n';
import { currentTheme, type ColorToken } from '#/tui/theme';
import type { ColorPalette } from '#/tui/theme/colors';
import { focusOnUnfocusedMouse } from '#/tui/utils/mouse-hit-test';
import { padEndToWidth } from '#/tui/utils/text-width';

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
  readonly busy: SpinnerLine;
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
  return t({
    en: `${String(count)} session${count === 1 ? '' : 's'}`,
    zh: `${String(count)} 个会话`,
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class ImportSessionsScreenComponent extends ElementDialog<ScreenElements> {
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
  private readonly press = new PointerPressTracker();

  constructor(options: ImportSessionsScreenOptions) {
    super();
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

  protected applyInput(data: string): void {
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
    if (this.elements?.root.isConnected === true && !this.focused) {
      return focusOnUnfocusedMouse(event);
    }
    return undefined;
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

  private title(): string {
    return this.phase === 'importing'
      ? t({ en: 'Importing sessions', zh: '正在导入会话' })
      : this.phase === 'done' || this.phase === 'failed'
        ? t({ en: 'Session import', zh: '导入会话' })
        : t({
            en: 'Import sessions from Claude Code and Codex',
            zh: '从 Claude Code 和 Codex 导入会话',
          });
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
    if (this.phase === 'scanning')
      return t({
        en: 'Scanning Claude Code and Codex sessions…',
        zh: '正在扫描 Claude Code 和 Codex 的会话…',
      });
    const progress = this.progress;
    return progress === undefined
      ? t({ en: 'Preparing…', zh: '正在准备…' })
      : `${String(progress.index + 1)}/${String(progress.total)} · ${basename(progress.candidate.cwd)} (${SOURCE_LABELS[progress.candidate.source]})`;
  }

  private busyNote(): string {
    if (this.phase === 'scanning') return t({ en: 'esc cancel', zh: 'esc 取消' });
    return this.stopRequested
      ? t({ en: 'Stopping after the current session…', zh: '当前会话导入完就停止…' })
      : t({
          en: 'esc stops after the current session; imported sessions are kept',
          zh: 'esc 会在当前会话导入完后停止，已导入的会话会保留',
        });
  }

  private chooseBody(colors: ColorPalette): string[] {
    const text = chalk.hex(colors.text);
    const muted = chalk.hex(colors.textMuted);
    const lines = this.choices().map((choice, index) => {
      const selected = index === this.selectedIndex;
      const pointer = chalk.hex(selected ? colors.primary : colors.textDim)(`  ${selected ? '❯' : ' '} `);
      const label = (selected ? chalk.hex(colors.primary).bold : text)(padEndToWidth(choice.label, CHOICE_LABEL_WIDTH));
      const count = this.choiceCount(choice);
      return count === undefined ? pointer + label : pointer + label + muted(count);
    });
    return [text(` ${this.chooseIntro()}`), '', ...lines, '', ...this.chooseFooter().map((line) => muted(` ${line}`))];
  }

  private notCounted(): string[] {
    const alreadyImported = this.scan?.alreadyImported ?? 0;
    const missingFolder = this.scan?.missingFolder ?? 0;
    return [
      ...(alreadyImported > 0
        ? [
            t({
              en: `${String(alreadyImported)} already imported`,
              zh: `${String(alreadyImported)} 个已导入`,
            }),
          ]
        : []),
      ...(missingFolder > 0
        ? [
            t({
              en: `${String(missingFolder)} with a missing project folder`,
              zh: `${String(missingFolder)} 个找不到项目目录`,
            }),
          ]
        : []),
    ];
  }

  private chooseIntro(): string {
    if (this.count(LONGEST_WINDOW_DAYS) > 0)
      return t({
        en: 'Sessions are converted locally; source files are not changed.',
        zh: '会话在本地转换，不会修改源文件。',
      });
    const notCounted = this.notCounted();
    if (notCounted.length === 0) {
      return t({
        en: `No sessions from the last ${String(LONGEST_WINDOW_DAYS)} days to import.`,
        zh: `最近 ${String(LONGEST_WINDOW_DAYS)} 天没有可导入的会话。`,
      });
    }
    return t({
      en: `No sessions from the last ${String(LONGEST_WINDOW_DAYS)} days to import. ${notCounted.join(', ')}.`,
      zh: `最近 ${String(LONGEST_WINDOW_DAYS)} 天没有可导入的会话（${notCounted.join('，')}）。`,
    });
  }

  private chooseFooter(): string[] {
    if (this.count(LONGEST_WINDOW_DAYS) === 0) return [t({ en: 'enter close', zh: 'enter 关闭' })];
    const recent = candidatesWithin(this.scan!, LONGEST_WINDOW_DAYS, this.options.now);
    const bySource = (['claude-code', 'codex'] as const)
      .map((source) => [SOURCE_LABELS[source], recent.filter((candidate) => candidate.source === source).length] as const)
      .filter(([, count]) => count > 0)
      .map(([label, count]) => `${label} ${String(count)}`);
    const notCounted = this.notCounted();
    const summary = [
      ...bySource,
      ...(notCounted.length > 0
        ? [
            t({
              en: `not counted: ${notCounted.join(', ')}`,
              zh: `未计入：${notCounted.join('，')}`,
            }),
          ]
        : []),
    ];
    return [
      summary.join(' · '),
      t({ en: '↑/↓ move · enter select · esc cancel', zh: '↑/↓ 移动 · enter 确认 · esc 取消' }),
    ];
  }

  private choiceCount(choice: Choice): string | undefined {
    if (choice.days === undefined) return undefined;
    const count = this.count(choice.days);
    const limit =
      count > IMPORT_BATCH_LIMIT
        ? t({
            en: ` · newest ${String(IMPORT_BATCH_LIMIT)} this run`,
            zh: ` · 本次导入最新的 ${String(IMPORT_BATCH_LIMIT)} 个`,
          })
        : '';
    return `${sessions(count)}${limit}`;
  }

  private resultRows(): ScreenRow[] {
    if (this.phase === 'failed') {
      const reason = this.failure ?? t({ en: 'unknown error', zh: '未知错误' });
      return [
        { text: t({ en: ` Import failed: ${reason}`, zh: ` 导入失败：${reason}` }), tone: 'error' },
        undefined,
        { text: t({ en: ' enter close', zh: ' enter 关闭' }), tone: 'textMuted' },
      ];
    }
    const report = this.report!;
    const headline = report.stopped
      ? t({
          en: `Import stopped. Imported ${sessions(report.imported.length)}.`,
          zh: `已停止导入，导入了 ${sessions(report.imported.length)}。`,
        })
      : report.imported.length > 0
        ? t({
            en: `Imported ${sessions(report.imported.length)}.`,
            zh: `已导入 ${sessions(report.imported.length)}。`,
          })
        : t({ en: 'No sessions were imported.', zh: '没有导入任何会话。' });
    const skipped = [
      [report.missingFolder, t({ en: 'with a missing project folder', zh: '个找不到项目目录' })],
      [
        report.inUse,
        t({
          en: 'still in use (run the import again later)',
          zh: '个仍在使用中（稍后再导入一次）',
        }),
      ],
      [
        report.unsupported,
        t({
          en: 'forked or restarted in Codex (not supported yet)',
          zh: '个在 Codex 中 fork 或重新开始过（暂不支持）',
        }),
      ],
      [report.empty, t({ en: 'without a prompt', zh: '个没有提示词' })],
      [report.alreadyImported, t({ en: 'already imported', zh: '个已导入过' })],
    ] as const;
    const skippedTotal = skipped.reduce((total, [count]) => total + count, 0);
    const lines: ScreenRow[] = [{ text: ` ${headline}`, tone: report.imported.length > 0 ? 'success' : 'text' }];
    if (skippedTotal > 0) {
      lines.push({
        text: t({
          en: ` Skipped ${String(skippedTotal)}:`,
          zh: ` 已跳过 ${String(skippedTotal)} 个：`,
        }),
        tone: 'text',
      });
      for (const [count, reason] of skipped) {
        if (count > 0) lines.push({ text: `   ${String(count)} ${reason}`, tone: 'textMuted' });
      }
    }
    if (report.failed.length > 0) {
      lines.push({
        text: t({
          en: ` Failed ${String(report.failed.length)}:`,
          zh: ` 失败 ${String(report.failed.length)} 个：`,
        }),
        tone: 'warning',
      });
      for (const failure of report.failed.slice(0, MAX_LISTED_FAILURES)) {
        lines.push({ text: `   ${basename(failure.path)}: ${failure.message}`, tone: 'textMuted' });
      }
      if (report.failed.length > MAX_LISTED_FAILURES) {
        lines.push({
          text: t({
            en: `   and ${String(report.failed.length - MAX_LISTED_FAILURES)} more`,
            zh: `   还有 ${String(report.failed.length - MAX_LISTED_FAILURES)} 个`,
          }),
          tone: 'textMuted',
        });
      }
    }
    if (report.imported.length > 0) {
      lines.push(undefined, {
        text: t({
          en: ' Find them with /sessions; ctrl+a shows all projects.',
          zh: ' 用 /sessions 查看，按 ctrl+a 显示所有工作区的会话。',
        }),
        tone: 'textMuted',
      });
    }
    return [
      ...lines,
      undefined,
      { text: t({ en: ' enter close', zh: ' enter 关闭' }), tone: 'textMuted' },
    ];
  }

  protected createElements(): ScreenElements {
    const title = singleLine('', { color: themeColor('primary'), bold: true });
    const body = new Box();
    const root = ruledFrame();
    this.press.watch(root);
    root.append(indented(1, title), blankRow(), body);
    return { root, title, body, phase: undefined, shown: undefined };
  }

  protected syncElements(elements: ScreenElements): void {
    showText(elements.title, this.title());
    if (elements.phase !== this.phase) {
      elements.phase = this.phase;
      elements.shown = this.buildPhase(elements.body);
    }
    const shown = elements.shown;
    if (shown?.kind === 'busy') {
      showSpinner(
        shown.busy,
        SPINNER_FRAMES[this.spinnerFrame] ?? SPINNER_FRAMES[0],
        this.busyText(),
      );
      showText(shown.note, this.busyNote());
    } else if (shown?.kind === 'choose') {
      shown.choices.forEach(({ pointer, label }, index) => {
        showChoice(pointer, label, index === this.selectedIndex);
      });
    }
  }

  private buildPhase(body: Box): BusyElements | ChooseElements | undefined {
    if (this.phase === 'scanning' || this.phase === 'importing') {
      const busy = spinnerLine();
      const note = singleLine('', { color: themeColor('textMuted') });
      body.replaceChildren(busy.line, blankRow(), indented(1, note));
      return { kind: 'busy', busy, note };
    }
    if (this.phase === 'choose') {
      const choices = this.choices().map((choice, index) => {
        const { line: labelCell, pointer, label } = choiceLine(choice.label);
        Object.assign(labelCell.style, { width: 4 + CHOICE_LABEL_WIDTH, flexShrink: 0 });
        const row = new Box();
        row.style.flexDirection = 'row';
        row.append(labelCell);
        const count = this.choiceCount(choice);
        if (count !== undefined) row.append(singleLine(count, { color: themeColor('textMuted') }));
        this.press.bind(row, {
          active: () => this.focused && this.phase === 'choose',
          shownAt: this.shownAt,
          select: () => {
            if (this.selectedIndex !== index) {
              this.selectedIndex = index;
              this.requestRender();
            }
          },
          activate: () => this.pick(index),
        });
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
        row === undefined ? blankRow() : indentedLine(row.text, { color: themeColor(row.tone) }),
      ),
    );
    return undefined;
  }

  private choices(): Choice[] {
    if (this.count(LONGEST_WINDOW_DAYS) === 0) return [{ label: t({ en: 'Close', zh: '关闭' }) }];
    return [
      ...IMPORT_WINDOW_DAYS.map((days) => ({
        label: t({ en: `Last ${String(days)} days`, zh: `最近 ${String(days)} 天` }),
        days,
      })),
      { label: t({ en: 'Cancel', zh: '取消' }) },
    ];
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
