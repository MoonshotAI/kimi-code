import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { parseColor, truncateToWidth, visibleWidth, type MarkdownTheme } from '@moonshot-ai/pi-tui';
import { type Box, DOM_ELEMENT } from '@moonshot-ai/pi-tui/dom';
import chalk from 'chalk';

import { indented } from '#/tui/components/dialogs/dialog-elements';
import { Markdown } from '#/tui/components/markdown/markdown';
import { createMarkdownOptions } from '#/tui/utils/markdown-options';
import { toTerminalHyperlink } from '#/utils/terminal-hyperlink';

import { borderTitle, framedBox } from './message-elements';
import { WidthAwareDomBox } from './tool-renderers/types';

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

export class PlanBoxComponent extends WidthAwareDomBox {
  private readonly markdown: Markdown;
  private readonly status: PlanBoxOptions['status'];
  private cachedWidth: number | undefined;
  private cachedLines: string[] | undefined;
  private bodies = new WeakMap<Box, Box>();

  constructor(
    private readonly plan: string,
    private readonly markdownTheme: MarkdownTheme,
    private readonly borderHex: string,
    private readonly planPath?: string,
    opts?: PlanBoxOptions,
  ) {
    super();
    this.markdown = this.createMarkdown();
    this.status = opts?.status;
  }

  protected override onInvalidate(): void {
    this.cachedWidth = undefined;
    this.cachedLines = undefined;
    this.markdown.invalidate?.();
    this.bodies = new WeakMap();
  }

  protected override populateDomBox(box: Box, width: number): void {
    const body = this.bodies.get(box) ?? this.createMarkdown()[DOM_ELEMENT]();
    this.bodies.set(box, body);
    if (width <= LEFT_MARGIN + 2 + 2 * SIDE_PADDING) {
      box.replaceChildren(body);
      return;
    }
    const frame = framedBox(
      {
        borderStyle: 'solid',
        borderColor: parseColor(this.borderHex),
        paddingLeft: SIDE_PADDING,
        paddingRight: SIDE_PADDING,
      },
      borderTitle(this.buildTitle(Math.max(2, width - LEFT_MARGIN - 2)), chalk.hex(this.borderHex)),
      body,
    );
    box.replaceChildren(indented(LEFT_MARGIN, frame));
  }

  private createMarkdown(): Markdown {
    return new Markdown(
      this.plan.trim(),
      0,
      0,
      this.markdownTheme,
      undefined,
      createMarkdownOptions(),
    );
  }

  render(width: number): string[] {
    const safeWidth = Math.max(0, width);
    if (safeWidth <= 0) return [''];
    if (safeWidth < LEFT_MARGIN + 4) {
      return this.markdown.render(Math.max(1, safeWidth)).map((line) => truncateToWidth(line, safeWidth, '…'));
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
