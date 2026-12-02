/**
 * Welcome panel shown at the top of the TUI.
 * Renders a round-bordered box with the logo, session, model, and version.
 */

import { effectiveModelAlias } from '@moonshot-ai/kimi-code-sdk';
import type { Component } from '@moonshot-ai/pi-tui';
import { truncateToWidth, visibleWidth } from '@moonshot-ai/pi-tui';
import chalk from 'chalk';

import { t } from '#/i18n';
import { isRainbowDancing, renderDanceWelcomeHeader } from '#/tui/easter-eggs/dance';
import { currentTheme } from '#/tui/theme';
import type { AppState } from '#/tui/types';
import { sessionWorkDir, sessionWorktree } from '#/tui/utils/session-work-dir';
import { abbreviateHome } from '#/utils/paths';

export class WelcomeComponent implements Component {
  private state: AppState;

  constructor(state: AppState) {
    this.state = state;
  }

  invalidate(): void {}

  render(width: number): string[] {
    const safeWidth = Math.max(0, width);
    const primary = (s: string): string => chalk.hex(currentTheme.palette.primary)(s);
    const isLoggedOut = !this.state.model;
    const activeModel = this.state.availableModels[this.state.model];
    const effectiveActiveModel =
      activeModel === undefined ? undefined : effectiveModelAlias(activeModel);

    if (safeWidth < 24) {
      const title = chalk.bold.hex(currentTheme.palette.primary)(t('tui.chrome.welcome.title'));
      const prompt = isLoggedOut
        ? chalk.hex(currentTheme.palette.warning)(t('tui.chrome.welcome.loggedOutPrompt'))
        : chalk.hex(currentTheme.palette.textDim)(t('tui.chrome.welcome.helpPrompt'));
      const model = isLoggedOut
        ? chalk.hex(currentTheme.palette.warning)(t('tui.chrome.welcome.modelNotSet'))
        : (effectiveActiveModel?.displayName ?? effectiveActiveModel?.model ?? this.state.model);
      return ['', title, prompt, `${t('tui.chrome.welcome.model')}${model}`].map((line) =>
        truncateToWidth(line, safeWidth, '…'),
      );
    }

    const innerWidth = Math.max(1, safeWidth - 4);
    const pad = '  ';

    // Logo + side-by-side text.
    const logo = ['▐█▛█▛█▌', '▐█████▌'] as const;
    const logoWidth = Math.max(...logo.map((row) => visibleWidth(row)));
    const gap = '  ';
    const textWidth = Math.max(4, innerWidth - logoWidth - gap.length);

    const rightRow0 = truncateToWidth(
      chalk.bold.hex(currentTheme.palette.primary)(t('tui.chrome.welcome.title')),
      textWidth,
      '…',
    );
    const dim = chalk.hex(currentTheme.palette.textDim);
    const labelStyle = chalk.bold.hex(currentTheme.palette.textDim);
    const rightRow1 = truncateToWidth(
      dim(
        isLoggedOut ? t('tui.chrome.welcome.loggedOutPrompt') : t('tui.chrome.welcome.helpPrompt'),
      ),
      textWidth,
      '…',
    );

    let renderedHeaderLines = [
      primary(logo[0].padEnd(logoWidth)) + gap + rightRow0,
      primary(logo[1].padEnd(logoWidth)) + gap + rightRow1,
    ];
    if (isRainbowDancing()) {
      renderedHeaderLines = renderDanceWelcomeHeader(logo, textWidth, rightRow1);
    }

    const modelValue = isLoggedOut
      ? chalk.hex(currentTheme.palette.warning)(t('tui.chrome.welcome.modelNotSet'))
      : (effectiveActiveModel?.displayName ?? effectiveActiveModel?.model ?? this.state.model);

    const worktree = sessionWorktree(this.state);
    const infoLines = [
      labelStyle(t('tui.chrome.welcome.directory')) + sessionWorkDir(this.state),
      ...(worktree === undefined
        ? []
        : [
            labelStyle(t('tui.chrome.welcome.worktree')) +
              `${worktree.name} ${t('tui.chrome.welcome.worktreeOf')} ${abbreviateHome(worktree.repoRoot)}`,
          ]),
      labelStyle(t('tui.chrome.welcome.session')) + this.state.sessionId,
      labelStyle(t('tui.chrome.welcome.model')) + modelValue,
      labelStyle(t('tui.chrome.welcome.version')) + this.state.version,
    ];

    if (this.state.mcpServersSummary) {
      infoLines.push(labelStyle(t('tui.chrome.welcome.mcp')) + this.state.mcpServersSummary);
    }

    const contentLines: string[] = [...renderedHeaderLines, '', ...infoLines];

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
}
