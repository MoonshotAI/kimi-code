import { Container, Text, Spacer } from '@moonshot-ai/pi-tui';
import type { TUI } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  Span,
  TextBlock,
  themeColor,
  type DomComponent,
} from '@moonshot-ai/pi-tui/dom';

import { inlineHint } from '#/tui/components/dialogs/key-hints';
import { STATUS_BULLET } from '#/tui/constant/symbols';
import { t } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import type { ColorToken } from '#/tui/theme';

const BLINK_INTERVAL = 500;
const BODY_INDENT = '  ';

interface HeaderView {
  readonly marker: string;
  readonly markerTone: ColorToken | undefined;
  readonly label: string;
  readonly labelTone: ColorToken;
  readonly detail: string;
  readonly hint: string;
  readonly tip: string;
}

interface HeaderSpans {
  readonly marker: Span;
  readonly label: Span;
  readonly detail: Span;
  readonly hint: Span;
  readonly tip: Span;
}

export class CompactionComponent extends Box implements DomComponent {
  private readonly ui: TUI | undefined;
  private readonly lines = new Container();
  private readonly headerText: Text;
  private instructionText: Text | undefined;
  private readonly instruction: string | undefined;
  private readonly tip: string | undefined;
  private blinkOn = true;
  private blinkTimer: ReturnType<typeof setInterval> | null = null;
  private done = false;
  private canceled = false;
  private tokensBefore: number | undefined;
  private tokensAfter: number | undefined;
  private summary: string | undefined;
  private summaryText: Text | undefined;
  private expanded = false;
  private readonly header: HeaderSpans;
  private readonly summaryBlock = new TextBlock('');
  private readonly summaryRow = new Box();

  constructor(ui?: TUI, instruction?: string, tip?: string) {
    super();
    this.ui = ui;
    this.instruction = instruction;
    this.tip = tip;

    this.lines.addChild(new Spacer(1));
    this.headerText = new Text(this.buildHeader(), 0, 0);
    this.lines.addChild(this.headerText);
    this.addInstructionChild();

    const marker = new Span('');
    const label = new Span('');
    label.style.bold = true;
    const detail = new Span('');
    detail.style.dim = true;
    const hint = inlineHint('', { dim: true });
    const tipSpan = inlineHint('', { color: themeColor('textDim') });
    this.header = { marker, label, detail, hint, tip: tipSpan };

    const headerBlock = new TextBlock('');
    headerBlock.style.userSelect = 'none';
    headerBlock.append(marker, label, detail, hint, tipSpan);

    this.summaryBlock.style.dim = true;
    this.summaryRow.style.paddingLeft = BODY_INDENT.length;
    this.summaryRow.append(this.summaryBlock);

    this.style.paddingTop = 1;
    this.append(headerBlock);
    if (instruction !== undefined) {
      const instructionBlock = new TextBlock(instruction);
      instructionBlock.style.dim = true;
      const instructionRow = new Box();
      instructionRow.style.paddingLeft = BODY_INDENT.length;
      instructionRow.append(instructionBlock);
      this.append(instructionRow);
    }
    this.append(this.summaryRow);
    this.showHeader();
    this.showSummary();

    this.startBlink();
  }

  override connectedCallback(): void {
    if (!this.done && !this.canceled) this.startBlink();
  }

  override disconnectedCallback(): void {
    this.stopBlink();
  }

  private addInstructionChild(): void {
    if (this.instruction !== undefined) {
      this.instructionText = new Text(currentTheme.dim(`${BODY_INDENT}${this.instruction}`), 0, 0);
      this.lines.addChild(this.instructionText);
    }
  }

  private removeInstructionChild(): void {
    if (this.instructionText === undefined) return;
    this.lines.removeChild(this.instructionText);
    this.instructionText = undefined;
  }

  invalidate(): void {
    this.headerText.setText(this.buildHeader());
    const expanded = this.expanded;
    this.removeInstructionChild();
    if (expanded) {
      this.removeSummaryChild();
    }
    this.addInstructionChild();
    if (expanded) {
      this.addSummaryChild();
    }
    this.lines.invalidate();
    this.showHeader();
  }

  render(width: number): readonly string[] {
    return this.lines.render(width);
  }

  [DOM_ELEMENT](): Box {
    return this;
  }

  markDone(tokensBefore?: number, tokensAfter?: number, summary?: string): void {
    if (this.done || this.canceled) return;
    this.done = true;
    this.tokensBefore = tokensBefore;
    this.tokensAfter = tokensAfter;
    this.summary = summary;
    this.stopBlink();
    this.headerText.setText(this.buildHeader());
    if (this.expanded) {
      this.addSummaryChild();
    }
    this.showHeader();
    this.showSummary();
    this.ui?.requestRender();
  }

  markCanceled(): void {
    if (this.done || this.canceled) return;
    this.canceled = true;
    this.stopBlink();
    this.headerText.setText(this.buildHeader());
    this.showHeader();
    this.ui?.requestRender();
  }

  setExpanded(expanded: boolean): void {
    if (this.expanded === expanded) return;
    this.expanded = expanded;
    if (expanded) {
      this.addSummaryChild();
    } else {
      this.removeSummaryChild();
    }
    this.headerText.setText(this.buildHeader());
    this.showHeader();
    this.showSummary();
    this.ui?.requestRender();
  }

  hasHiddenContent(): boolean {
    return this.summary !== undefined && this.summary.length > 0;
  }

  isExpanded(): boolean {
    return this.expanded;
  }

  omitsExpandHint(): boolean {
    return true;
  }

  private addSummaryChild(): void {
    if (this.summaryText !== undefined || this.summary === undefined || this.summary.length === 0) {
      return;
    }
    const indentedSummary = this.summary
      .split('\n')
      .map((line) => `${BODY_INDENT}${line}`)
      .join('\n');
    this.summaryText = new Text(currentTheme.dim(indentedSummary), 0, 0);
    this.lines.addChild(this.summaryText);
  }

  private removeSummaryChild(): void {
    if (this.summaryText === undefined) return;
    this.lines.removeChild(this.summaryText);
    this.summaryText = undefined;
  }

  dispose(): void {
    this.stopBlink();
  }

  private headerView(): HeaderView {
    if (this.done) {
      const summaryShown = this.summary !== undefined && this.summary.length > 0;
      return {
        marker: STATUS_BULLET,
        markerTone: 'success',
        label: t({ en: 'Compaction complete', zh: '上下文压缩完成' }),
        labelTone: 'success',
        detail:
          this.tokensBefore !== undefined && this.tokensAfter !== undefined
            ? t({
                en: ` (${String(this.tokensBefore)} → ${String(this.tokensAfter)} tokens)`,
                zh: `（${String(this.tokensBefore)} → ${String(this.tokensAfter)} token）`,
              })
            : '',
        hint: summaryShown
          ? t({
              en: ` (Ctrl-O to ${this.expanded ? 'hide' : 'show'} compaction summary)`,
              zh: this.expanded ? ' · Ctrl-O 收起压缩摘要' : ' · Ctrl-O 展开压缩摘要',
            })
          : '',
        tip: '',
      };
    }
    if (this.canceled) {
      return {
        marker: STATUS_BULLET,
        markerTone: 'warning',
        label: t({ en: 'Compaction cancelled', zh: '上下文压缩已取消' }),
        labelTone: 'warning',
        detail: '',
        hint: '',
        tip: '',
      };
    }
    return {
      marker: this.blinkOn ? STATUS_BULLET : '  ',
      markerTone: this.blinkOn ? 'text' : undefined,
      label: t({ en: 'Compacting context…', zh: '正在压缩上下文…' }),
      labelTone: 'primary',
      detail: '',
      hint: '',
      tip: this.tip ? t({ en: ` · Tip: ${this.tip}`, zh: ` · 提示：${this.tip}` }) : '',
    };
  }

  private buildHeader(): string {
    const view = this.headerView();
    const marker =
      view.markerTone === undefined ? view.marker : currentTheme.fg(view.markerTone, view.marker);
    const detail = view.detail === '' ? '' : currentTheme.dim(view.detail);
    const hint = view.hint === '' ? '' : currentTheme.dim(view.hint);
    const tip = view.tip === '' ? '' : currentTheme.fg('textDim', view.tip);
    return `${marker}${currentTheme.boldFg(view.labelTone, view.label)}${detail}${hint}${tip}`;
  }

  private showHeader(): void {
    const view = this.headerView();
    const { marker, label, detail, hint, tip } = this.header;
    marker.textContent = view.marker;
    marker.style.color = view.markerTone === undefined ? undefined : themeColor(view.markerTone);
    label.textContent = view.label;
    label.style.color = themeColor(view.labelTone);
    for (const [node, text] of [
      [detail, view.detail],
      [hint, view.hint],
      [tip, view.tip],
    ] as const) {
      node.textContent = text;
      node.hidden = text === '';
    }
  }

  private showSummary(): void {
    const summary = this.summary ?? '';
    this.summaryBlock.textContent = summary;
    this.summaryRow.hidden = !this.expanded || summary.length === 0;
  }

  private startBlink(): void {
    if (this.blinkTimer !== null || this.done || this.canceled) return;
    this.blinkTimer = setInterval(() => {
      this.blinkOn = !this.blinkOn;
      this.headerText.setText(this.buildHeader());
      this.showHeader();
      this.ui?.requestRender();
    }, BLINK_INTERVAL);
    this.blinkTimer.unref?.();
  }

  private stopBlink(): void {
    if (this.blinkTimer !== null) {
      clearInterval(this.blinkTimer);
      this.blinkTimer = null;
    }
  }
}
