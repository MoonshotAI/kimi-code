import { Container, Text } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  ResizeObserver,
  TextBlock,
  themeColor,
  type DomComponent,
} from '@moonshot-ai/pi-tui/dom';

import { HintRow } from '#/tui/components/dialogs/key-hints';
import { SHELL_OUTPUT_PREVIEW_LINES } from '#/tui/constant/rendering';
import { t, type LocalizedText } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import { formatBashOutputForDisplay, sanitizeShellOutput } from '#/tui/utils/shell-output';

import { TruncatedOutputComponent } from './tool-renderers/truncated';
import { POINTER_BACKGROUNDS } from './truncated-header-line';

const RUNNING_TAIL_LINES = 5;
const TIMER_INTERVAL_MS = 1000;
const MAX_COMBINED_CHARS = 256 * 1024;
const KEEP_COMBINED_CHARS = 64 * 1024;

const TRUNCATED_RUNNING_NOTICE: LocalizedText = {
  en: '… (output truncated)',
  zh: '…（输出已截断）',
};
const BACKGROUND_HINT: LocalizedText = {
  en: '(ctrl+b to run in background)',
  zh: '（ctrl+b 转到后台运行）',
};

interface RunningShape {
  readonly output: string | undefined;
  readonly dropped: boolean;
  readonly timing: string;
}

interface ShellRunElements {
  readonly statusRow: Box;
  readonly status: TextBlock;
  readonly notice: HintRow;
  readonly outputRow: Box;
  output: TextBlock;
  readonly timingRow: Box;
  readonly timing: TextBlock;
  readonly hint: HintRow;
  finished: Box | undefined;
}

export class ShellRunComponent extends Box implements DomComponent {
  private readonly lines = new Container();
  private readonly textComponent: Text;
  private finishedOutput: TruncatedOutputComponent | undefined;
  private dom: ShellRunElements | undefined;
  private resizeObserver: ResizeObserver | undefined;
  private observedWidth: number | undefined;
  private finalOutput = '';
  private combined = '';
  private combinedTruncated = false;
  private running = true;
  private backgrounded = false;
  private disposed = false;
  private expanded = false;
  private runningHidesRows = false;
  private readonly startedAt = Date.now();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly requestRender: () => void) {
    super();
    this.textComponent = new Text(this.renderText(), 0, 0);
    this.lines.addChild(this.textComponent);
    this.timer = setInterval(() => this.tick(), TIMER_INTERVAL_MS);
  }

  appendOutput(text: string): void {
    if (this.disposed || !this.running || text.length === 0) return;
    this.combined += text;
    if (this.combined.length > MAX_COMBINED_CHARS) {
      this.combined = this.combined.slice(-KEEP_COMBINED_CHARS);
      this.combinedTruncated = true;
    }
    this.flush();
  }

  finish(stdout: string, stderr: string, isError?: boolean): void {
    if (this.disposed || !this.running) return;
    this.running = false;
    this.clearTimer();
    this.finalOutput = formatBashOutputForDisplay(stdout, stderr, isError);
    this.rebuildResult();
    this.flush();
  }

  isExpanded(): boolean {
    return this.expanded;
  }

  hasHiddenContent(): boolean {
    if (this.disposed || this.backgrounded) return false;
    if (this.running) return this.runningHidesRows;
    if (this.finalOutput.split('\n').length > SHELL_OUTPUT_PREVIEW_LINES + 1) return true;
    if (this.isConnected && this.observedWidth !== undefined && this.finishedOutput !== undefined) {
      return this.finishedOutput.wasTruncatedAt(this.observedWidth);
    }
    return this.finishedOutput?.wasTruncated() ?? false;
  }

  finishBackgrounded(): void {
    if (this.disposed || !this.running) return;
    this.running = false;
    this.backgrounded = true;
    this.clearTimer();
    this.flush();
  }

  dispose(): void {
    this.disposed = true;
    this.resizeObserver?.disconnect();
    this.clearTimer();
  }

  override connectedCallback(): void {
    if (this.dom !== undefined) this.resizeObserver?.observe(this);
    if (!this.disposed && this.running && this.timer === undefined) {
      this.timer = setInterval(() => this.tick(), TIMER_INTERVAL_MS);
    }
  }

  override disconnectedCallback(): void {
    this.resizeObserver?.disconnect();
    this.clearTimer();
  }

  render(width: number): readonly string[] {
    return this.lines.render(width);
  }

  invalidate(): void {
    this.showText();
    this.lines.invalidate();
    this.showElement();
  }

  [DOM_ELEMENT](): Box {
    if (this.dom === undefined) {
      this.dom = this.buildElement();
      this.showElement();
    }
    return this;
  }

  setExpanded(expanded: boolean): void {
    if (this.disposed || this.expanded === expanded) return;
    this.expanded = expanded;
    if (this.running || this.backgrounded) {
      this.flush();
      return;
    }
    this.rebuildResult();
    this.flush();
  }

  private rebuildResult(): void {
    try {
      const next = new TruncatedOutputComponent(this.finalOutput, {
        expanded: this.expanded,
        isError: false,
        maxLines: SHELL_OUTPUT_PREVIEW_LINES,
        expandHint: true,
      });
      if (this.observedWidth !== undefined) next.setLayoutWidth(this.observedWidth);
      this.finishedOutput = next;
      this.lines.clear();
      this.lines.addChild(next);
    } catch {}
  }

  private tick(): void {
    if (!this.running) return;
    this.flush();
  }

  private showText(): void {
    if (this.running || this.backgrounded) {
      this.textComponent.setText(this.renderText());
    }
  }

  private flush(): void {
    if (this.disposed) return;
    try {
      this.showText();
      this.showElement();
      this.requestRender();
    } catch {}
  }

  private buildElement(): ShellRunElements {
    const status = dimBlock();
    const output = dimBlock();
    const timing = dimBlock();
    const dom: ShellRunElements = {
      statusRow: indentedRow(false, status),
      status,
      notice: dimHint(),
      outputRow: indentedRow(true, output),
      output,
      timingRow: indentedRow(false, timing),
      timing,
      hint: dimHint(),
      finished: undefined,
    };
    this.append(dom.statusRow, dom.notice.element, dom.outputRow, dom.timingRow, dom.hint.element);
    this.resizeObserver = new ResizeObserver((entries) => {
      const width = entries.at(-1)?.contentRect.width ?? 0;
      if (width <= 0 || width === this.observedWidth) return;
      this.observedWidth = width;
      this.finishedOutput?.setLayoutWidth(width);
    });
    if (this.isConnected) this.resizeObserver.observe(this);
    return dom;
  }

  private showElement(): void {
    const dom = this.dom;
    if (dom === undefined) return;
    const shape = this.running ? this.runningShape() : undefined;
    dom.statusRow.hidden = !this.backgrounded && (shape === undefined || shape.output !== undefined);
    dom.status.textContent = this.backgrounded
      ? t({ en: 'Moved to background.', zh: '已转到后台。' })
      : t({ en: 'Running…', zh: '正在运行…' });
    dom.notice.text = t(TRUNCATED_RUNNING_NOTICE);
    dom.notice.element.hidden = shape?.dropped !== true;
    dom.outputRow.hidden = shape?.output === undefined;
    this.showOutput(dom, shape?.output ?? '');
    dom.timingRow.hidden = shape === undefined;
    dom.timing.textContent = shape?.timing ?? '';
    dom.hint.text = t(BACKGROUND_HINT);
    dom.hint.element.hidden = shape === undefined;
    this.showFinished(this.running || this.backgrounded ? undefined : this.finishedOutput?.[DOM_ELEMENT]());
    this.showTimingLook();
  }

  private showOutput(dom: ShellRunElements, output: string): void {
    if (!output.startsWith(dom.output.textContent)) {
      dom.output = dimBlock();
      dom.outputRow.replaceChildren(dom.output);
    }
    dom.output.textContent = output;
  }

  private showFinished(element: Box | undefined): void {
    const dom = this.dom;
    if (dom === undefined || dom.finished === element) return;
    dom.finished?.remove();
    if (element !== undefined) this.insertBefore(element, dom.timingRow);
    dom.finished = element;
  }

  private showTimingLook(): void {
    const row = this.dom?.timingRow;
    if (row === undefined) return;
    if (this.running && this.runningHidesRows) {
      row.style['&:hover'] = { backgroundColor: POINTER_BACKGROUNDS.hovered };
      row.style['&:active'] = { backgroundColor: POINTER_BACKGROUNDS.pressed };
    } else {
      row.style['&:hover'] = undefined;
      row.style['&:active'] = undefined;
    }
  }

  private clearTimer(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private runningShape(): RunningShape {
    const elapsed = Math.floor((Date.now() - this.startedAt) / 1000);
    const trimmed = sanitizeShellOutput(this.combined).trimEnd();
    const lineCount = trimmed.length === 0 ? 0 : trimmed.split('\n').length;
    this.runningHidesRows = this.combinedTruncated || lineCount > RUNNING_TAIL_LINES;
    const elapsedText = t({ en: `(${String(elapsed)}s)`, zh: `已运行 ${String(elapsed)}s` });
    if (trimmed.length === 0) return { output: undefined, dropped: false, timing: elapsedText };
    if (this.expanded) {
      return { output: trimmed, dropped: this.combinedTruncated, timing: elapsedText };
    }
    const lines = trimmed.split('\n');
    const extra = Math.max(0, lines.length - RUNNING_TAIL_LINES);
    return {
      output: lines.slice(-RUNNING_TAIL_LINES).join('\n'),
      dropped: false,
      timing:
        extra > 0
          ? t({
              en: `+${String(extra)} lines ${elapsedText}`,
              zh: `还有 ${String(extra)} 行 · ${elapsedText}`,
            })
          : elapsedText,
    };
  }

  private renderText(): string {
    try {
      if (this.backgrounded) {
        return `  ${currentTheme.fg('textDim', t({ en: 'Moved to background.', zh: '已转到后台。' }))}`;
      }
      const dim = (s: string): string => currentTheme.fg('textDim', s);
      const { output, dropped, timing } = this.runningShape();
      const notice = dropped ? `  ${dim(t(TRUNCATED_RUNNING_NOTICE))}\n` : '';
      const body =
        output === undefined
          ? `  ${dim(t({ en: 'Running…', zh: '正在运行…' }))}`
          : notice + output.split('\n').map((line) => `  ${dim(line)}`).join('\n');
      return `${body}\n  ${dim(timing)}\n  ${dim(t(BACKGROUND_HINT))}`;
    } catch {
      return t({ en: '  (output unavailable)', zh: '  （无法显示输出）' });
    }
  }
}

function dimBlock(): TextBlock {
  const block = new TextBlock();
  block.style.color = themeColor('textDim');
  return block;
}

function indentedRow(selectable: boolean, block: TextBlock): Box {
  const row = new Box();
  row.style.paddingLeft = 2;
  if (!selectable) row.style.userSelect = 'none';
  row.append(block);
  return row;
}

function dimHint(): HintRow {
  return new HintRow({ color: themeColor('textDim') }, { paddingLeft: 2 });
}
