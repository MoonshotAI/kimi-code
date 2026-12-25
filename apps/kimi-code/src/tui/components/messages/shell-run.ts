import { Container, Text } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  TextBlock,
  themeColor,
  type DomComponent,
  type Element,
} from '@moonshot-ai/pi-tui/dom';

import { HintRow } from '#/tui/components/dialogs/key-hints';
import { SHELL_OUTPUT_PREVIEW_LINES } from '#/tui/constant/rendering';
import { currentTheme } from '#/tui/theme';
import { formatBashOutputForDisplay, sanitizeShellOutput } from '#/tui/utils/shell-output';

import { TruncatedOutputComponent } from './tool-renderers/truncated';
import { bindPointerLook, POINTER_BACKGROUNDS } from './truncated-header-line';

const RUNNING_TAIL_LINES = 5;
const TIMER_INTERVAL_MS = 1000;
const MAX_COMBINED_CHARS = 256 * 1024;
const KEEP_COMBINED_CHARS = 64 * 1024;

const TRUNCATED_RUNNING_NOTICE = '… (output truncated)';

function indentedDimLine(text: string, selectable: boolean): Box {
  const box = new Box();
  box.style.paddingLeft = 2;
  if (!selectable) box.style.userSelect = 'none';
  const block = new TextBlock(text);
  block.style.color = themeColor('textDim');
  box.append(block);
  return box;
}

export class ShellRunComponent extends Container implements DomComponent {
  private readonly textComponent: Text;
  private finishedOutput: TruncatedOutputComponent | undefined;
  private domElement: Box | undefined;
  private finalOutput = '';
  private combined = '';
  private combinedTruncated = false;
  private running = true;
  private backgrounded = false;
  private disposed = false;
  private expanded = false;
  private runningHidesRows = false;
  private layoutWidth = 76;
  private readonly startedAt = Date.now();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly requestRender: () => void) {
    super();
    this.textComponent = new Text(this.renderText(), 0, 0);
    this.addChild(this.textComponent);
    this.timer = setInterval(() => this.tick(), TIMER_INTERVAL_MS);
  }

  append(text: string): void {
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
    if (this.domElement?.isConnected === true && this.finishedOutput !== undefined) {
      const width = this.domElement.getBoundingClientRect().width || this.layoutWidth;
      if (width > 0) return this.finishedOutput.wasTruncatedAt(width);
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
    this.clearTimer();
  }

  override invalidate(): void {
    super.invalidate();
    this.syncDomElement();
  }

  [DOM_ELEMENT](): Box {
    if (this.domElement === undefined) {
      this.domElement = new Box();
      this.syncDomElement();
    }
    return this.domElement;
  }

  setLayoutWidth(width: number): void {
    const next = Math.max(1, width);
    if (next === this.layoutWidth) return;
    this.layoutWidth = next;
    this.finishedOutput?.setLayoutWidth(next);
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
      next.setLayoutWidth(this.layoutWidth);
      this.finishedOutput = next;
      this.clear();
      this.addChild(next);
    } catch {}
  }

  private tick(): void {
    if (!this.running) return;
    this.flush();
  }

  private flush(): void {
    if (this.disposed) return;
    try {
      if (this.running || this.backgrounded) {
        this.textComponent.setText(this.renderText());
      }
      this.syncDomElement();
      this.requestRender();
    } catch {}
  }

  private syncDomElement(): void {
    const box = this.domElement;
    if (box === undefined) return;
    if (this.backgrounded) {
      box.replaceChildren(indentedDimLine('Moved to background.', false));
      return;
    }
    if (!this.running) {
      box.replaceChildren(
        ...(this.finishedOutput === undefined ? [] : [this.finishedOutput[DOM_ELEMENT]()]),
      );
      return;
    }

    const elapsed = Math.floor((Date.now() - this.startedAt) / 1000);
    const trimmed = sanitizeShellOutput(this.combined).trimEnd();
    const lineCount = trimmed.length === 0 ? 0 : trimmed.split('\n').length;
    this.runningHidesRows = this.combinedTruncated || lineCount > RUNNING_TAIL_LINES;

    const children: Element[] = [];
    let extra = 0;
    if (trimmed.length === 0) {
      children.push(indentedDimLine('Running…', false));
    } else if (this.expanded) {
      if (this.combinedTruncated) {
        children.push(dimHint(TRUNCATED_RUNNING_NOTICE));
      }
      children.push(indentedDimLine(trimmed, true));
    } else {
      const lines = trimmed.split('\n');
      const tail = lines.slice(-RUNNING_TAIL_LINES);
      extra = Math.max(0, lines.length - RUNNING_TAIL_LINES);
      children.push(indentedDimLine(tail.join('\n'), true));
    }

    const timingText = `${extra > 0 ? `+${String(extra)} lines ` : ''}(${String(elapsed)}s)`;
    children.push(buildTimingRow(timingText, this.runningHidesRows));
    children.push(dimHint('(ctrl+b to run in background)'));
    box.replaceChildren(...children);
  }

  private clearTimer(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private renderText(): string {
    try {
      if (this.backgrounded) {
        return `  ${currentTheme.fg('textDim', 'Moved to background.')}`;
      }
      const elapsed = Math.floor((Date.now() - this.startedAt) / 1000);
      const dim = (s: string): string => currentTheme.fg('textDim', s);
      const trimmed = sanitizeShellOutput(this.combined).trimEnd();
      const lineCount = trimmed.length === 0 ? 0 : trimmed.split('\n').length;
      this.runningHidesRows = this.combinedTruncated || lineCount > RUNNING_TAIL_LINES;
      let body: string;
      let extra = 0;
      if (trimmed.length === 0) {
        body = `  ${dim('Running…')}`;
      } else if (this.expanded) {
        const notice = this.combinedTruncated ? `  ${dim(TRUNCATED_RUNNING_NOTICE)}\n` : '';
        body =
          notice +
          trimmed
            .split('\n')
            .map((line) => `  ${dim(line)}`)
            .join('\n');
      } else {
        const lines = trimmed.split('\n');
        const tail = lines.slice(-RUNNING_TAIL_LINES);
        extra = Math.max(0, lines.length - RUNNING_TAIL_LINES);
        body = tail.map((line) => `  ${dim(line)}`).join('\n');
      }
      const timing = `  ${dim(`${extra > 0 ? `+${extra} lines ` : ''}(${elapsed}s)`)}`;
      const hint = `  ${dim('(ctrl+b to run in background)')}`;
      return `${body}\n${timing}\n${hint}`;
    } catch {
      return '  (output unavailable)';
    }
  }
}

function dimHint(text: string): Box {
  return new HintRow({ color: themeColor('textDim') }, { paddingLeft: 2 }, text).element;
}

function buildTimingRow(text: string, interactive: boolean): Box {
  if (!interactive) return dimHint(text);
  const row = new Box();
  Object.assign(row.style, { flexDirection: 'row', userSelect: 'none' });
  const indent = new TextBlock('  ');
  Object.assign(indent.style, { width: 2, flexShrink: 0, textWrap: 'nowrap' });
  const label = new TextBlock(text);
  Object.assign(label.style, {
    flexGrow: 1,
    flexBasis: 0,
    textWrap: 'nowrap',
    color: themeColor('textDim'),
  });
  row.append(indent, label);
  bindPointerLook(row, (look) => {
    const background = look === undefined ? undefined : POINTER_BACKGROUNDS[look];
    indent.style.backgroundColor = background;
    label.style.backgroundColor = background;
  });
  return row;
}
