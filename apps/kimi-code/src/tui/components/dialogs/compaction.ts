import { Container, Text, Spacer } from '@moonshot-ai/pi-tui';
import type { TUI } from '@moonshot-ai/pi-tui';
import {
  type Box,
  DOM_ELEMENT,
  type DomComponent,
  type Element,
  type Span,
  spansFromAnsi,
} from '@moonshot-ai/pi-tui/dom';

import {
  indentedLines,
  indentedText,
  MessageElement,
  textBlock,
} from '#/tui/components/messages/message-elements';
import { unselectableAnsiNodes } from '#/tui/components/messages/truncated-header-line';
import { MESSAGE_INDENT } from '#/tui/constant/rendering';
import { STATUS_BULLET } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';

const BLINK_INTERVAL = 500;

export class CompactionComponent extends Container implements DomComponent {
  private readonly ui: TUI | undefined;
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
  private marker: Span | undefined;
  private readonly element = new MessageElement(() => this.buildElements(), { paddingTop: 1 });

  constructor(ui?: TUI, instruction?: string, tip?: string) {
    super();
    this.ui = ui;
    this.instruction = instruction;
    this.tip = tip;

    this.addChild(new Spacer(1));
    this.headerText = new Text(this.buildHeader(), 0, 0);
    this.addChild(this.headerText);
    this.addInstructionChild();

    this.startBlink();
  }

  private addInstructionChild(): void {
    if (this.instruction !== undefined) {
      this.instructionText = new Text(currentTheme.dim(`  ${this.instruction}`), 0, 0);
      this.addChild(this.instructionText);
    }
  }

  private removeInstructionChild(): void {
    if (this.instructionText === undefined) return;
    const index = this.children.indexOf(this.instructionText);
    if (index !== -1) {
      this.children.splice(index, 1);
    }
    this.instructionText = undefined;
  }

  override invalidate(): void {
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
    super.invalidate();
    this.element.rebuild();
  }

  [DOM_ELEMENT](): Box {
    return this.element.get();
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
    this.element.rebuild();
    this.ui?.requestRender();
  }

  markCanceled(): void {
    if (this.done || this.canceled) return;
    this.canceled = true;
    this.stopBlink();
    this.headerText.setText(this.buildHeader());
    this.element.rebuild();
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
    this.element.rebuild();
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
      .map((line) => `  ${line}`)
      .join('\n');
    this.summaryText = new Text(currentTheme.dim(indentedSummary), 0, 0);
    this.addChild(this.summaryText);
  }

  private removeSummaryChild(): void {
    if (this.summaryText === undefined) return;
    const index = this.children.indexOf(this.summaryText);
    if (index !== -1) {
      this.children.splice(index, 1);
    }
    this.summaryText = undefined;
  }

  dispose(): void {
    this.stopBlink();
  }

  private buildElements(): Element[] {
    const marker = unselectableAnsiNodes(this.coloredMarker())[0]!;
    this.marker = marker;
    this.showMarker();
    const blocks = [
      textBlock(
        marker,
        ...spansFromAnsi(this.headline()),
        ...unselectableAnsiNodes(this.shortcutHint()),
      ),
    ];
    if (this.instruction !== undefined) {
      blocks.push(textBlock(...indentedText(currentTheme.dim(this.instruction))));
    }
    if (this.expanded && this.hasHiddenContent()) {
      blocks.push(textBlock(...indentedLines(currentTheme.dim(this.summary ?? ''))));
    }
    return blocks;
  }

  private showMarker(): void {
    if (this.marker !== undefined) this.marker.textContent = this.markerShown() ? STATUS_BULLET : MESSAGE_INDENT;
  }

  private markerShown(): boolean {
    return this.done || this.canceled || this.blinkOn;
  }

  private coloredMarker(): string {
    return currentTheme.fg(this.done ? 'success' : this.canceled ? 'warning' : 'text', STATUS_BULLET);
  }

  private headline(): string {
    if (this.done) {
      const label = currentTheme.boldFg('success', 'Compaction complete');
      const detail =
        this.tokensBefore !== undefined && this.tokensAfter !== undefined
          ? currentTheme.dim(` (${String(this.tokensBefore)} → ${String(this.tokensAfter)} tokens)`)
          : '';
      return `${label}${detail}`;
    }
    if (this.canceled) return currentTheme.boldFg('warning', 'Compaction cancelled');
    const label = currentTheme.boldFg('primary', 'Compacting context…');
    const tip = this.tip ? currentTheme.fg('textDim', ` · Tip: ${this.tip}`) : '';
    return `${label}${tip}`;
  }

  private shortcutHint(): string {
    return this.done && this.hasHiddenContent()
      ? currentTheme.dim(` (Ctrl-O to ${this.expanded ? 'hide' : 'show'} compaction summary)`)
      : '';
  }

  private buildHeader(): string {
    const bullet = this.markerShown() ? this.coloredMarker() : MESSAGE_INDENT;
    return `${bullet}${this.headline()}${this.shortcutHint()}`;
  }

  private startBlink(): void {
    this.blinkTimer = setInterval(() => {
      this.blinkOn = !this.blinkOn;
      this.headerText.setText(this.buildHeader());
      this.showMarker();
      this.ui?.requestRender();
    }, BLINK_INTERVAL);
  }

  private stopBlink(): void {
    if (this.blinkTimer !== null) {
      clearInterval(this.blinkTimer);
      this.blinkTimer = null;
    }
  }
}
