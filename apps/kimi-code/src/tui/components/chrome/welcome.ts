import { truncateToWidth, visibleWidth } from '@moonshot-ai/pi-tui';
import { type Element, spansFromAnsi } from '@moonshot-ai/pi-tui/dom';
import chalk from 'chalk';

import { effectiveModelAlias } from '@moonshot-ai/kimi-code-sdk/lite';

import { blankRow } from '#/tui/components/dialogs/dialog-elements';
import {
  framedBox,
  truncatedLine,
  unwrapped,
  WidthAwareMessageComponent,
} from '#/tui/components/messages/message-elements';
import { unselectableAnsiNodes } from '#/tui/components/messages/truncated-header-line';
import {
  getRainbowDanceView,
  isRainbowDancing,
  renderDanceWelcomeHeader,
  type WelcomeHeaderRow,
} from '#/tui/easter-eggs/dance';
import type { AppState } from '#/tui/types';
import { currentTheme } from '#/tui/theme';
import { sessionWorkDir, sessionWorktree } from '#/tui/utils/session-work-dir';
import { abbreviateHome } from '#/utils/paths';

const NARROWEST_BOX = 24;
const LOGO = ['▐█▛█▛█▌', '▐█████▌'] as const;
const LOGO_WIDTH = Math.max(...LOGO.map((row) => visibleWidth(row)));
const LOGO_GAP = '  ';
const PRODUCT_TITLE = 'Welcome to Kimi Code!';

export class WelcomeComponent extends WidthAwareMessageComponent {
  private shown: string | undefined;

  constructor(private readonly state: AppState) {
    super({ paddingTop: 1 });
  }

  syncAfterLayout(): void {
    if (this.shown !== undefined && this.shown !== this.shownContent()) this.element.rebuild();
  }

  private shownContent(): string {
    const phase = isRainbowDancing() ? getRainbowDanceView()?.phase : undefined;
    return [phase, ...this.infoLines()].join('\n');
  }

  protected buildElements(width: number): Element[] {
    this.shown = this.shownContent();
    if (width < NARROWEST_BOX) return this.plainLines().map((line) => truncatedLine(line, width));
    const contentWidth = width - 4;
    return [
      framedBox(
        { paddingTop: 1, paddingBottom: 1, paddingLeft: 2 },
        ...this.headerRows(contentWidth).map(({ logo, text }) =>
          unwrapped(...unselectableAnsiNodes(logo + LOGO_GAP), ...spansFromAnsi(text)),
        ),
        blankRow(),
        ...this.infoLines().map((line) => truncatedLine(line, contentWidth)),
      ),
      blankRow(),
    ];
  }

  render(width: number): string[] {
    const safeWidth = Math.max(0, width);
    const primary = (s: string): string => chalk.hex(currentTheme.palette.primary)(s);

    if (safeWidth < NARROWEST_BOX) {
      return ['', ...this.plainLines()].map((line) => truncateToWidth(line, safeWidth, '…'));
    }

    const innerWidth = Math.max(1, safeWidth - 4);
    const pad = '  ';
    const contentLines: string[] = [
      ...this.headerRows(innerWidth).map(({ logo, text }) => logo + LOGO_GAP + text),
      '',
      ...this.infoLines(),
    ];

    const lines: string[] = [
      '',
      primary('╭' + '─'.repeat(safeWidth - 2) + '╮'),
      primary('│') + ' '.repeat(safeWidth - 2) + primary('│'),
    ];

    for (const content of contentLines) {
      const truncated = truncateToWidth(content, innerWidth, '…');
      const vis = visibleWidth(truncated);
      const rightPad = Math.max(0, innerWidth - vis);
      lines.push(primary('│') + pad + truncated + ' '.repeat(rightPad) + primary('│'));
    }

    lines.push(primary('│') + ' '.repeat(safeWidth - 2) + primary('│'));
    lines.push(primary('╰' + '─'.repeat(safeWidth - 2) + '╯'));
    lines.push('');

    return lines.map((line) => truncateToWidth(line, safeWidth, '…'));
  }

  private isLoggedOut(): boolean {
    return !this.state.model;
  }

  private modelLabel(): string {
    if (this.isLoggedOut()) {
      return chalk.hex(currentTheme.palette.warning)('not set, run /login or /provider');
    }
    const activeModel = this.state.availableModels[this.state.model];
    const effective = activeModel === undefined ? undefined : effectiveModelAlias(activeModel);
    return effective?.displayName ?? effective?.model ?? this.state.model;
  }

  private plainLines(): string[] {
    const title = chalk.bold.hex(currentTheme.palette.primary)(PRODUCT_TITLE);
    const prompt = this.isLoggedOut()
      ? chalk.hex(currentTheme.palette.warning)('Run /login or /provider to get started.')
      : chalk.hex(currentTheme.palette.textDim)('Send /help for help information.');
    return [title, prompt, `Model: ${this.modelLabel()}`];
  }

  private headerRows(contentWidth: number): readonly WelcomeHeaderRow[] {
    const textWidth = Math.max(4, contentWidth - LOGO_WIDTH - LOGO_GAP.length);
    const primary = chalk.hex(currentTheme.palette.primary);
    const prompt = truncateToWidth(
      chalk.hex(currentTheme.palette.textDim)(
        this.isLoggedOut()
          ? 'Run /login or /provider to get started.'
          : 'Send /help for help information.',
      ),
      textWidth,
      '…',
    );
    if (isRainbowDancing()) return renderDanceWelcomeHeader(LOGO, textWidth, prompt);
    const title = truncateToWidth(
      chalk.bold.hex(currentTheme.palette.primary)(PRODUCT_TITLE),
      textWidth,
      '…',
    );
    return [
      { logo: primary(LOGO[0].padEnd(LOGO_WIDTH)), text: title },
      { logo: primary(LOGO[1].padEnd(LOGO_WIDTH)), text: prompt },
    ];
  }

  private infoLines(): string[] {
    const label = chalk.bold.hex(currentTheme.palette.textDim);
    const worktree = sessionWorktree(this.state);
    const lines = [label('Directory: ') + sessionWorkDir(this.state)];
    if (worktree !== undefined) {
      lines.push(label('Worktree:  ') + `${worktree.name} of ${abbreviateHome(worktree.repoRoot)}`);
    }
    lines.push(
      label('Session:   ') + this.state.sessionId,
      label('Model:     ') + this.modelLabel(),
      label('Version:   ') + this.state.version,
    );
    if (this.state.mcpServersSummary) lines.push(label('MCP:       ') + this.state.mcpServersSummary);
    return lines;
  }
}
