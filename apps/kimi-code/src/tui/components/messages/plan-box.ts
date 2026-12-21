import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  parseColor,
  truncateToWidth,
  visibleWidth,
  type Component,
  type MarkdownTheme,
} from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, Span, type DomComponent } from '@moonshot-ai/pi-tui/dom';
import chalk from 'chalk';

import { Markdown } from '#/tui/components/markdown/markdown';
import type { HasLayoutWidth } from '#/tui/utils/component-capabilities';
import { createMarkdownOptions } from '#/tui/utils/markdown-options';
import { setBoxChildren } from '#/tui/utils/message-lines';
import { toTerminalHyperlink } from '#/utils/terminal-hyperlink';
import {
  bindLinkSpanLook,
  createTitledCardDom,
  LayoutWidthTracker,
  syncTitledCardFrame,
  type TitledCardDom,
} from './titled-card-dom';

const LEFT_MARGIN = 2;
const SIDE_PADDING = 1;
const TITLE_PREFIX = ' plan: ';
const TITLE_SUFFIX = ' ';

export interface PlanBoxOptions {
  status?: {
    readonly label: string;
    readonly colorHex: string;
  };
}

export class PlanBoxComponent implements Component, DomComponent, HasLayoutWidth {
  private readonly markdown: Markdown;
  private readonly status: PlanBoxOptions['status'];
  private cachedWidth: number | undefined;
  private cachedLines: string[] | undefined;
  private readonly widthTracker = new LayoutWidthTracker();
  private cardDom: TitledCardDom | undefined;
  private linkSpan: Span | undefined;
  private statusSpan: Span | undefined;

  constructor(
    plan: string,
    markdownTheme: MarkdownTheme,
    private readonly borderHex: string,
    private readonly planPath?: string,
    opts?: PlanBoxOptions,
  ) {
    this.markdown = new Markdown(plan.trim(), 0, 0, markdownTheme, undefined, createMarkdownOptions());
    this.status = opts?.status;
  }

  invalidate(): void {
    this.cachedWidth = undefined;
    this.cachedLines = undefined;
    this.markdown.invalidate?.();
    if (this.cardDom !== undefined) {
      this.syncDom(this.widthTracker.width);
    }
  }

  setLayoutWidth(width: number): void {
    const next = this.widthTracker.update(width, this.cardDom !== undefined);
    if (next !== undefined) this.syncDom(next);
  }

  [DOM_ELEMENT](): Box {
    if (this.cardDom === undefined) {
      this.cardDom = createTitledCardDom('solid', parseColor(this.borderHex), SIDE_PADDING);
      this.linkSpan = bindLinkSpanLook(new Span());
      this.statusSpan = new Span();
      this.syncDom(this.widthTracker.width);
    }
    return this.cardDom.root;
  }

  private syncDom(width: number): void {
    const card = this.cardDom;
    const linkSpan = this.linkSpan;
    const statusSpan = this.statusSpan;
    if (card === undefined || linkSpan === undefined || statusSpan === undefined) return;
    this.widthTracker.rendered = width;
    const markdownElement = this.markdown[DOM_ELEMENT]();

    if (width < LEFT_MARGIN + 4) {
      linkSpan.href = undefined;
      syncTitledCardFrame(card, {
        bordered: false,
        leftMargin: LEFT_MARGIN,
        fallbackChildren: [markdownElement],
      });
      return;
    }

    setBoxChildren(card.body, [markdownElement]);
    syncTitledCardFrame(card, { bordered: true, leftMargin: LEFT_MARGIN });
    const horzLen = Math.max(2, width - LEFT_MARGIN - 2);
    this.syncDomTitle(card, linkSpan, statusSpan, horzLen);
  }

  private syncDomTitle(
    card: TitledCardDom,
    linkSpan: Span,
    statusSpan: Span,
    horzLen: number,
  ): void {
    const budget = Math.max(0, horzLen - 1);
    const status = this.status;
    const hasStatus = status !== undefined && status.label.length > 0;
    const statusPlain = hasStatus ? ` · ${status.label}` : '';
    const planPath = this.planPath;
    const basename = planPath !== undefined && planPath.length > 0 ? path.basename(planPath) : '';

    if (
      basename.length > 0 &&
      visibleWidth(`${TITLE_PREFIX}${basename}${statusPlain}${TITLE_SUFFIX}`) <= budget
    ) {
      linkSpan.textContent = basename;
      linkSpan.href =
        planPath !== undefined && path.isAbsolute(planPath)
          ? pathToFileURL(planPath).href
          : undefined;
      if (hasStatus) {
        statusSpan.textContent = status.label;
        statusSpan.style.color = parseColor(status.colorHex);
        card.titleBlock.replaceChildren(TITLE_PREFIX, linkSpan, ' · ', statusSpan, TITLE_SUFFIX);
      } else {
        card.titleBlock.replaceChildren(TITLE_PREFIX, linkSpan, TITLE_SUFFIX);
      }
      return;
    }

    linkSpan.href = undefined;
    if (hasStatus && visibleWidth(` plan${statusPlain} `) <= budget) {
      statusSpan.textContent = status.label;
      statusSpan.style.color = parseColor(status.colorHex);
      card.titleBlock.replaceChildren(' plan · ', statusSpan, ' ');
      return;
    }
    card.titleBlock.replaceChildren(truncateToWidth(' plan ', budget, '…'));
  }

  render(width: number): string[] {
    const safeWidth = Math.max(0, width);
    if (safeWidth <= 0) return [''];
    if (safeWidth < LEFT_MARGIN + 4) {
      return this.markdown
        .render(Math.max(1, safeWidth))
        .map((line) => truncateToWidth(line, safeWidth, '…'));
    }

    if (this.cachedLines !== undefined && this.cachedWidth === width) {
      return this.cachedLines;
    }

    const horzLen = Math.max(2, safeWidth - LEFT_MARGIN - 2);
    const contentWidth = Math.max(1, horzLen - 2 * SIDE_PADDING);

    const paint = (s: string): string => chalk.hex(this.borderHex)(s);
    const indent = ' '.repeat(LEFT_MARGIN);

    const title = this.buildTitle(horzLen);
    const trailingDashLen = Math.max(0, horzLen - visibleWidth(title));
    const top =
      indent + paint('┌') + paint(title) + paint('─'.repeat(trailingDashLen)) + paint('┐');
    const bottom = indent + paint('└' + '─'.repeat(horzLen) + '┘');

    const rawLines = this.markdown.render(contentWidth);

    const lines: string[] = [top];
    for (const raw of rawLines) {
      const pad = Math.max(0, contentWidth - visibleWidth(raw));
      lines.push(indent + paint('│') + ' ' + raw + ' '.repeat(pad) + ' ' + paint('│'));
    }
    lines.push(bottom);

    const fitted = lines.map((line) => truncateToWidth(line, safeWidth, '…'));
    this.cachedWidth = width;
    this.cachedLines = fitted;
    return fitted;
  }

  private buildTitle(horzLen: number): string {
    const fallback = ' plan ';
    const statusSuffix = this.buildStatusSuffix();
    const fallbackWithStatus = ` plan${statusSuffix} `;
    const budget = Math.max(0, horzLen - 1);
    const fallbackTitle = truncateToWidth(
      visibleWidth(fallbackWithStatus) <= budget ? fallbackWithStatus : fallback,
      budget,
      '…',
    );
    const planPath = this.planPath;
    if (planPath === undefined || planPath.length === 0) return fallbackTitle;
    const basename = path.basename(planPath);
    if (basename.length === 0) return fallbackTitle;
    const linked = path.isAbsolute(planPath)
      ? toTerminalHyperlink(basename, pathToFileURL(planPath).href)
      : basename;
    const title = TITLE_PREFIX + linked + statusSuffix + TITLE_SUFFIX;
    if (visibleWidth(title) > budget) return fallbackTitle;
    return title;
  }

  private buildStatusSuffix(): string {
    const status = this.status;
    if (status === undefined || status.label.length === 0) return '';
    return ` · ${chalk.hex(status.colorHex)(status.label)}`;
  }
}
