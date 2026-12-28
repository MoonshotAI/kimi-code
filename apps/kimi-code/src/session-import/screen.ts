import { basename } from 'node:path';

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
  ElementDialog,
  PointerPressTracker,
  showChoice,
  showSpinner,
  showText,
  spinnerLine,
  type SpinnerLine,
} from '#/tui/components/dialogs/dialog-elements';
import { t } from '#/tui/i18n';
import { currentTheme, type ColorToken } from '#/tui/theme';
import type { ColorPalette } from '#/tui/theme/colors';
import { focusOnUnfocusedMouse } from '#/tui/utils/mouse-hit-test';
import { SpinnerTicker } from '#/tui/utils/spinner-ticker';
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

interface ChoiceItemViewData {
  readonly label: string;
  readonly count: string | undefined;
}

export interface ImportSessionsViewState {
  readonly title: string;
  readonly phase: Phase;
  readonly busyText: string;
  readonly busyNote: string;
  readonly chooseIntro: string;
  readonly choices: readonly ChoiceItemViewData[];
  readonly chooseFooter: readonly string[];
  readonly selectedIndex: number;
  readonly resultRows: readonly ScreenRow[];
  readonly spinning: boolean;
}

export interface ImportSessionsScreenViewOptions {
  state?: ImportSessionsViewState;
  focused?: boolean;
  shownAt?: number;
}

export interface ImportSessionsScreenViewEventMap extends ElementEventMap {
  choiceselect: TuiCustomEvent<{ readonly index: number }>;
  choiceactivate: TuiCustomEvent<{ readonly index: number }>;
  spinnertick: TuiCustomEvent<null>;
}

const DEFAULT_IMPORT_STATE: ImportSessionsViewState = {
  title: '',
  phase: 'scanning',
  busyText: '',
  busyNote: '',
  chooseIntro: '',
  choices: [],
  chooseFooter: [],
  selectedIndex: 0,
  resultRows: [],
  spinning: false,
};

export class ImportSessionsScreenView extends Box {
  declare readonly [eventMap]: ImportSessionsScreenViewEventMap;

  readonly #titleRow = new DialogTitleRow();
  readonly #body = new Box();
  readonly #press = new PointerPressTracker();
  readonly #ticker: SpinnerTicker;
  #state: ImportSessionsViewState = DEFAULT_IMPORT_STATE;
  #builtPhase: Phase | undefined;
  #shown: BusyElements | ChooseElements | undefined;
  #focused = false;
  #shownAt = 0;

  constructor(options: ImportSessionsScreenViewOptions = {}) {
    super();

    this.style.borderTopStyle = 'solid';
    this.style.borderBottomStyle = 'solid';
    this.style.borderColor = themeColor('primary');
    this.style.flexShrink = 0;

    const spacer = new Box();
    spacer.style.height = 1;
    this.#press.watch(this);
    this.append(this.#titleRow, spacer, this.#body);

    this.#ticker = new SpinnerTicker(() => {
      if (this.#shown?.kind === 'busy') {
        showSpinner(this.#shown.busy, this.#ticker.current, this.#state.busyText);
      }
      this.dispatchEvent(new TuiCustomEvent('spinnertick', { detail: null }));
    });

    this.#shownAt = options.shownAt ?? Date.now();
    this.#focused = options.focused ?? false;
    this.#state = options.state ?? DEFAULT_IMPORT_STATE;
  }

  override connectedCallback(): void {
    if (this.#state.spinning) this.#ticker.start();
  }

  override disconnectedCallback(): void {
    this.#ticker.stop();
  }

  get state(): ImportSessionsViewState {
    return this.#state;
  }

  set state(next: ImportSessionsViewState) {
    const wasSpinning = this.#state.spinning;
    this.#state = next;
    if (next.spinning !== wasSpinning) {
      if (next.spinning && this.isConnected) this.#ticker.start();
      else this.#ticker.stop();
    }
    this.#titleRow.title = next.title;
    if (this.#builtPhase !== next.phase) {
      this.#builtPhase = next.phase;
      this.#shown = this.#buildPhase(next);
    }
    const shown = this.#shown;
    if (shown?.kind === 'busy') {
      showSpinner(shown.busy, this.#ticker.current, next.busyText);
      showText(shown.note, next.busyNote);
    } else if (shown?.kind === 'choose') {
      shown.choices.forEach(({ pointer, label }, index) => {
        showChoice(pointer, label, index === next.selectedIndex);
      });
    }
  }

  get focused(): boolean {
    return this.#focused;
  }

  set focused(value: boolean) {
    this.#focused = value;
  }

  #buildPhase(next: ImportSessionsViewState): BusyElements | ChooseElements | undefined {
    const spacer = (): Box => {
      const box = new Box();
      box.style.height = 1;
      return box;
    };
    const lineRow = (indent: number, text: string, tone: ColorToken): Box => {
      const block = new TextBlock(text);
      block.style.textWrap = 'nowrap';
      block.style.textOverflow = 'ellipsis';
      block.style.color = themeColor(tone);
      const row = new Box();
      row.style.paddingLeft = indent;
      row.append(block);
      return row;
    };

    if (next.phase === 'scanning' || next.phase === 'importing') {
      const busy = spinnerLine();
      const note = new TextBlock('');
      note.style.textWrap = 'nowrap';
      note.style.textOverflow = 'ellipsis';
      note.style.color = themeColor('textMuted');
      const noteRow = new Box();
      noteRow.style.paddingLeft = 1;
      noteRow.append(note);
      this.#body.replaceChildren(busy.line, spacer(), noteRow);
      return { kind: 'busy', busy, note };
    }
    if (next.phase === 'choose') {
      const choices = next.choices.map((choice, index) => {
        const { line: labelCell, pointer, label } = choiceLine(choice.label);
        labelCell.style.width = 4 + CHOICE_LABEL_WIDTH;
        labelCell.style.flexShrink = 0;
        const row = new Box();
        row.style.flexDirection = 'row';
        row.append(labelCell);
        if (choice.count !== undefined) {
          const countBlock = new TextBlock(choice.count);
          countBlock.style.textWrap = 'nowrap';
          countBlock.style.textOverflow = 'ellipsis';
          countBlock.style.color = themeColor('textMuted');
          row.append(countBlock);
        }
        this.#press.bind(row, {
          active: () => this.#focused && this.#state.phase === 'choose',
          shownAt: this.#shownAt,
          select: () => this.dispatchEvent(new TuiCustomEvent('choiceselect', { detail: { index } })),
          activate: () => this.dispatchEvent(new TuiCustomEvent('choiceactivate', { detail: { index } })),
        });
        return { row, pointer, label };
      });
      this.#body.replaceChildren(
        lineRow(1, next.chooseIntro, 'text'),
        spacer(),
        ...choices.map((choice) => choice.row),
        spacer(),
        ...next.chooseFooter.map((line) => lineRow(1, line, 'textMuted')),
      );
      return { kind: 'choose', choices };
    }
    this.#body.replaceChildren(
      ...next.resultRows.map((row) => {
        if (row === undefined) return spacer();
        const shown = row.text.trimStart();
        return lineRow(row.text.length - shown.length, shown, row.tone);
      }),
    );
    return undefined;
  }
}

interface ScreenElements {
  readonly root: ImportSessionsScreenView;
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
  private spinnerRunning = false;
  private readonly legacySpinner: SpinnerTicker;
  private closed = false;
  private readonly shownAt = Date.now();

  constructor(options: ImportSessionsScreenOptions) {
    super();
    this.options = options;
    this.legacySpinner = new SpinnerTicker(() => {
      this.requestRender();
    });
    this.setSpinnerRunning(true);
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
    const spinner = chalk.hex(colors.accent)(this.legacySpinner.current);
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
    this.legacySpinner.stop();
    const root = new ImportSessionsScreenView({ shownAt: this.shownAt });
    root.addEventListener('choiceselect', ({ detail }) => {
      if (this.selectedIndex !== detail.index) {
        this.selectedIndex = detail.index;
        this.requestRender();
      }
    });
    root.addEventListener('choiceactivate', ({ detail }) => {
      this.pick(detail.index);
    });
    root.addEventListener('spinnertick', () => {
      this.options.requestRender?.();
    });
    return { root };
  }

  protected syncElements({ root }: ScreenElements): void {
    root.focused = this.focused;
    root.state = {
      title: this.title(),
      phase: this.phase,
      busyText: this.phase === 'scanning' || this.phase === 'importing' ? this.busyText() : '',
      busyNote: this.phase === 'scanning' || this.phase === 'importing' ? this.busyNote() : '',
      chooseIntro: this.phase === 'choose' ? this.chooseIntro() : '',
      choices:
        this.phase === 'choose'
          ? this.choices().map((choice) => ({
              label: choice.label,
              count: this.choiceCount(choice),
            }))
          : [],
      chooseFooter: this.phase === 'choose' ? this.chooseFooter() : [],
      selectedIndex: this.selectedIndex,
      resultRows: this.phase === 'done' || this.phase === 'failed' ? this.resultRows() : [],
      spinning: this.spinnerRunning,
    };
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
    this.setSpinnerRunning(true);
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
    this.setSpinnerRunning(false);
    this.requestRender();
  }

  private close(): void {
    if (this.closed) return;
    this.closed = true;
    this.setSpinnerRunning(false);
    this.options.onClose(this.report);
  }

  private setSpinnerRunning(running: boolean): void {
    this.spinnerRunning = running;
    if (running && this.elements === undefined) this.legacySpinner.start();
    else this.legacySpinner.stop();
    this.updateElements();
  }

  private requestRender(): void {
    this.updateElements();
    this.options.requestRender?.();
  }
}

function paintRow(row: ScreenRow, colors: ColorPalette): string {
  return row === undefined ? '' : chalk.hex(colors[row.tone])(row.text);
}
