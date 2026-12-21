import { Container, Spacer, Text } from '@moonshot-ai/pi-tui';
import type { TUI } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  Span,
  TextBlock,
  themeColor,
  type DomComponent,
} from '@moonshot-ai/pi-tui/dom';

import { bindInteractiveRow } from '#/tui/components/messages/marker-row-dom';
import { STATUS_BULLET } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';

const BLINK_INTERVAL = 500;

interface CompactionDom {
  readonly root: Box;
  readonly bulletSpan: Span;
  readonly labelSpan: Span;
  readonly tipSpan: Span;
  readonly detailSpan: Span;
  readonly hintSpan: Span;
  readonly instructionBox: Box;
  readonly instructionBlock: TextBlock;
  readonly summaryBox: Box;
  readonly summaryBlock: TextBlock;
  readonly syncLook: () => void;
}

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
  private dom: CompactionDom | undefined;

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
    this.syncDom();
    super.invalidate();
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
    this.syncDom();
    this.ui?.requestRender();
  }

  markCanceled(): void {
    if (this.done || this.canceled) return;
    this.canceled = true;
    this.stopBlink();
    this.headerText.setText(this.buildHeader());
    this.syncDom();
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
    this.syncDom();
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

  [DOM_ELEMENT](): Box {
    if (this.dom !== undefined) return this.dom.root;
    const root = new Box();
    root.style.paddingTop = 1;

    const headerRow = new Box();
    headerRow.style.flexDirection = 'row';

    const headerBlock = new TextBlock();
    headerBlock.style.flexShrink = 1;

    const bulletSpan = new Span(STATUS_BULLET);
    bulletSpan.style.userSelect = 'none';

    const labelSpan = new Span();
    labelSpan.style.bold = true;

    const tipSpan = new Span();
    tipSpan.style.color = themeColor('textDim');

    const detailSpan = new Span();
    detailSpan.style.dim = true;

    const hintSpan = new Span();
    Object.assign(hintSpan.style, {
      dim: true,
      userSelect: 'none',
    });

    headerBlock.append(bulletSpan, labelSpan, tipSpan, detailSpan, hintSpan);

    const padBlock = new TextBlock();
    Object.assign(padBlock.style, {
      flexGrow: 1,
      flexBasis: 0,
      textWrap: 'nowrap',
      userSelect: 'none',
    });
    headerRow.append(headerBlock, padBlock);

    const instructionBox = new Box();
    instructionBox.style.paddingLeft = 2;
    const instructionBlock = new TextBlock(this.instruction ?? '');
    instructionBlock.style.dim = true;
    instructionBox.append(instructionBlock);

    const summaryBox = new Box();
    summaryBox.style.paddingLeft = 2;
    const summaryBlock = new TextBlock();
    summaryBlock.style.dim = true;
    summaryBox.append(summaryBlock);

    const syncLook = bindInteractiveRow(headerRow, {
      isEnabled: () => this.done && this.hasHiddenContent(),
      isSelecting: () =>
        (this.ui as { hasActiveSelection?: () => boolean } | undefined)?.hasActiveSelection?.() ===
        true,
      onActivate: () => {
        this.setExpanded(!this.expanded);
      },
      onLook: (background) => {
        headerBlock.style.backgroundColor = background;
        padBlock.style.backgroundColor = background;
      },
    });

    root.append(headerRow, instructionBox, summaryBox);
    this.dom = {
      root,
      bulletSpan,
      labelSpan,
      tipSpan,
      detailSpan,
      hintSpan,
      instructionBox,
      instructionBlock,
      summaryBox,
      summaryBlock,
      syncLook,
    };
    this.syncDom();
    return root;
  }

  private syncDomBlinkOnly(): void {
    const dom = this.dom;
    if (dom === undefined || this.done || this.canceled) return;
    dom.bulletSpan.style.color = this.blinkOn ? themeColor('text') : undefined;
    dom.bulletSpan.textContent = this.blinkOn ? STATUS_BULLET : '  ';
  }

  private syncDom(): void {
    const dom = this.dom;
    if (dom === undefined) return;

    if (this.done) {
      dom.bulletSpan.style.color = themeColor('success');
      dom.bulletSpan.textContent = STATUS_BULLET;
      dom.labelSpan.style.color = themeColor('success');
      dom.labelSpan.textContent = 'Compaction complete';
      dom.tipSpan.hidden = true;
      if (this.tokensBefore !== undefined && this.tokensAfter !== undefined) {
        dom.detailSpan.hidden = false;
        dom.detailSpan.textContent = ` (${String(this.tokensBefore)} → ${String(this.tokensAfter)} tokens)`;
      } else {
        dom.detailSpan.hidden = true;
      }
      if (this.hasHiddenContent()) {
        dom.hintSpan.hidden = false;
        dom.hintSpan.textContent = ` (Ctrl-O to ${this.expanded ? 'hide' : 'show'} compaction summary)`;
      } else {
        dom.hintSpan.hidden = true;
      }
    } else if (this.canceled) {
      dom.bulletSpan.style.color = themeColor('warning');
      dom.bulletSpan.textContent = STATUS_BULLET;
      dom.labelSpan.style.color = themeColor('warning');
      dom.labelSpan.textContent = 'Compaction cancelled';
      dom.tipSpan.hidden = true;
      dom.detailSpan.hidden = true;
      dom.hintSpan.hidden = true;
    } else {
      dom.bulletSpan.style.color = this.blinkOn ? themeColor('text') : undefined;
      dom.bulletSpan.textContent = this.blinkOn ? STATUS_BULLET : '  ';
      dom.labelSpan.style.color = themeColor('primary');
      dom.labelSpan.textContent = 'Compacting context…';
      if (this.tip !== undefined && this.tip.length > 0) {
        dom.tipSpan.hidden = false;
        dom.tipSpan.textContent = ` · Tip: ${this.tip}`;
      } else {
        dom.tipSpan.hidden = true;
      }
      dom.detailSpan.hidden = true;
      dom.hintSpan.hidden = true;
    }

    dom.instructionBox.hidden = this.instruction === undefined;
    if (this.instruction !== undefined && dom.instructionBlock.textContent !== this.instruction) {
      dom.instructionBlock.textContent = this.instruction;
    }

    const showSummary = this.expanded && this.hasHiddenContent();
    dom.summaryBox.hidden = !showSummary;
    const summaryText = this.summary ?? '';
    if (showSummary && dom.summaryBlock.textContent !== summaryText) {
      dom.summaryBlock.textContent = summaryText;
    }

    dom.syncLook();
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

  private buildHeader(): string {
    if (this.done) {
      const bullet = currentTheme.fg('success', STATUS_BULLET);
      const label = currentTheme.boldFg('success', 'Compaction complete');
      const detail =
        this.tokensBefore !== undefined && this.tokensAfter !== undefined
          ? currentTheme.dim(` (${String(this.tokensBefore)} → ${String(this.tokensAfter)} tokens)`)
          : '';
      const shortcutHint =
        this.summary !== undefined && this.summary.length > 0
          ? currentTheme.dim(` (Ctrl-O to ${this.expanded ? 'hide' : 'show'} compaction summary)`)
          : '';
      return `${bullet}${label}${detail}${shortcutHint}`;
    }
    if (this.canceled) {
      const bullet = currentTheme.fg('warning', STATUS_BULLET);
      const label = currentTheme.boldFg('warning', 'Compaction cancelled');
      return `${bullet}${label}`;
    }
    const bullet = this.blinkOn ? currentTheme.fg('text', STATUS_BULLET) : '  ';
    const label = currentTheme.boldFg('primary', 'Compacting context…');
    const tip = this.tip ? currentTheme.fg('textDim', ` · Tip: ${this.tip}`) : '';
    return `${bullet}${label}${tip}`;
  }

  private startBlink(): void {
    this.blinkTimer = setInterval(() => {
      this.blinkOn = !this.blinkOn;
      this.headerText.setText(this.buildHeader());
      this.syncDomBlinkOnly();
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
