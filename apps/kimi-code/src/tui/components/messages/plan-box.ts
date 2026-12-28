import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { truncateToWidth, visibleWidth, type Component, type MarkdownTheme } from '@moonshot-ai/pi-tui';

import { Markdown } from '#/tui/components/markdown/markdown';
import { t, type LocalizedText } from '#/tui/i18n';
import { fgHex } from '#/tui/theme';
import { createMarkdownOptions } from '#/tui/utils/markdown-options';
import { toTerminalHyperlink } from '#/utils/terminal-hyperlink';

const LEFT_MARGIN = 2;
const SIDE_PADDING = 1;
const TITLE_PREFIX: LocalizedText = { en: ' plan: ', zh: ' 计划：' };
const TITLE_SUFFIX = ' ';

export interface PlanBoxOptions {
  status?: {
    readonly label: string;
    readonly colorHex: string;
  };
}

export class PlanBoxComponent implements Component {
  private readonly markdown: Markdown;
  private readonly status: PlanBoxOptions['status'];
  private cachedWidth: number | undefined;
  private cachedLines: string[] | undefined;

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

    const paint = (s: string): string => fgHex(this.borderHex)(s);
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
    const label = t({ en: ' plan', zh: ' 计划' });
    const fallback = `${label} `;
    const statusSuffix = this.buildStatusSuffix();
    const fallbackWithStatus = `${label}${statusSuffix} `;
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
    const title = t(TITLE_PREFIX) + linked + statusSuffix + TITLE_SUFFIX;
    if (visibleWidth(title) > budget) return fallbackTitle;
    return title;
  }

  private buildStatusSuffix(): string {
    const status = this.status;
    if (status === undefined || status.label.length === 0) return '';
    return ` · ${fgHex(status.colorHex)(status.label)}`;
  }
}
