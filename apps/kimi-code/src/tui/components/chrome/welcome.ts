import type { Component } from '@moonshot-ai/pi-tui';
import { truncateToWidth, visibleWidth } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  Span,
  spansFromAnsi,
  TextBlock,
  themeColor,
  type DomComponent,
} from '@moonshot-ai/pi-tui/dom';
import chalk from 'chalk';

import { effectiveModelAlias } from '@moonshot-ai/kimi-code-sdk/lite';

import { isRainbowDancing, renderDanceWelcomeHeader } from '#/tui/easter-eggs/dance';
import { currentTheme } from '#/tui/theme';
import type { AppState } from '#/tui/types';
import type { HasLayoutWidth } from '#/tui/utils/component-capabilities';
import { setBoxChildren } from '#/tui/utils/message-lines';
import { sessionWorkDir, sessionWorktree } from '#/tui/utils/session-work-dir';
import { abbreviateHome } from '#/utils/paths';

const LOGO = ['▐█▛█▛█▌', '▐█████▌'] as const;
const WIDE_BREAKPOINT = 24;
const LOGGED_OUT_MODEL_LABEL = 'not set, run /login or /provider';

interface InfoRowDom {
  readonly block: TextBlock;
  readonly valueSpan: Span;
}

interface WelcomeDom {
  readonly root: Box;
  readonly card: Box;
  readonly logoBlock: TextBlock;
  readonly titleBlock: TextBlock;
  readonly promptBlock: TextBlock;
  readonly directoryRow: InfoRowDom;
  readonly worktreeRow: InfoRowDom;
  readonly sessionRow: InfoRowDom;
  readonly modelRow: InfoRowDom;
  readonly versionRow: InfoRowDom;
  readonly mcpRow: InfoRowDom;
  readonly narrowBox: Box;
  readonly narrowPromptBlock: TextBlock;
  readonly narrowModelLabelSpan: Span;
  readonly narrowModelValueSpan: Span;
}

function createInfoRowDom(label: string): InfoRowDom {
  const block = new TextBlock();
  Object.assign(block.style, {
    textWrap: 'nowrap',
    textOverflow: 'ellipsis',
  });
  const labelSpan = new Span(label);
  Object.assign(labelSpan.style, {
    color: themeColor('textDim'),
    bold: true,
  });
  const valueSpan = new Span();
  block.append(labelSpan, valueSpan);
  return { block, valueSpan };
}

export class WelcomeComponent implements Component, DomComponent, HasLayoutWidth {
  private state: AppState;
  private layoutWidth = 80;
  private dom: WelcomeDom | undefined;

  constructor(state: AppState) {
    this.state = state;
  }

  invalidate(): void {
    this.syncDom();
  }

  setLayoutWidth(width: number): void {
    const next = Math.max(1, width);
    if (next === this.layoutWidth) return;
    this.layoutWidth = next;
    this.syncDom();
  }

  [DOM_ELEMENT](): Box {
    if (this.dom === undefined) {
      const root = new Box();
      root.style.paddingTop = 1;

      const card = new Box();
      Object.assign(card.style, {
        borderStyle: 'rounded',
        borderColor: themeColor('primary'),
        paddingLeft: 2,
        paddingRight: 2,
        paddingTop: 1,
        paddingBottom: 1,
      });

      const logoWidth = Math.max(...LOGO.map((row) => visibleWidth(row)));
      const headerRow = new Box();
      Object.assign(headerRow.style, { flexDirection: 'row', gap: 2 });

      const logoBlock = new TextBlock();
      Object.assign(logoBlock.style, {
        width: logoWidth,
        flexShrink: 0,
        textWrap: 'nowrap',
        userSelect: 'none',
      });

      const headerTextCol = new Box();
      Object.assign(headerTextCol.style, { flexGrow: 1, flexBasis: 0 });

      const titleBlock = new TextBlock();
      Object.assign(titleBlock.style, {
        textWrap: 'nowrap',
        textOverflow: 'ellipsis',
      });

      const promptBlock = new TextBlock();
      Object.assign(promptBlock.style, {
        textWrap: 'nowrap',
        textOverflow: 'ellipsis',
        color: themeColor('textDim'),
      });
      headerTextCol.append(titleBlock, promptBlock);
      headerRow.append(logoBlock, headerTextCol);

      const spacerBox = new Box();
      Object.assign(spacerBox.style, { height: 1, userSelect: 'none' });

      const directoryRow = createInfoRowDom('Directory: ');
      const worktreeRow = createInfoRowDom('Worktree:  ');
      const sessionRow = createInfoRowDom('Session:   ');
      const modelRow = createInfoRowDom('Model:     ');
      const versionRow = createInfoRowDom('Version:   ');
      const mcpRow = createInfoRowDom('MCP:       ');

      card.append(
        headerRow,
        spacerBox,
        directoryRow.block,
        worktreeRow.block,
        sessionRow.block,
        modelRow.block,
        versionRow.block,
        mcpRow.block,
      );

      const narrowBox = new Box();
      const narrowTitle = new TextBlock('Welcome to Kimi Code!');
      Object.assign(narrowTitle.style, {
        color: themeColor('primary'),
        bold: true,
        textWrap: 'nowrap',
        textOverflow: 'ellipsis',
      });
      const narrowPromptBlock = new TextBlock();
      Object.assign(narrowPromptBlock.style, {
        textWrap: 'nowrap',
        textOverflow: 'ellipsis',
      });
      const narrowModelBlock = new TextBlock();
      Object.assign(narrowModelBlock.style, {
        textWrap: 'nowrap',
        textOverflow: 'ellipsis',
      });
      const narrowModelLabelSpan = new Span('Model: ');
      const narrowModelValueSpan = new Span();
      narrowModelBlock.append(narrowModelLabelSpan, narrowModelValueSpan);
      narrowBox.append(narrowTitle, narrowPromptBlock, narrowModelBlock);

      this.dom = {
        root,
        card,
        logoBlock,
        titleBlock,
        promptBlock,
        directoryRow,
        worktreeRow,
        sessionRow,
        modelRow,
        versionRow,
        mcpRow,
        narrowBox,
        narrowPromptBlock,
        narrowModelLabelSpan,
        narrowModelValueSpan,
      };
    }
    this.syncDom();
    return this.dom.root;
  }

  private resolvedModelLabel(): { readonly isLoggedOut: boolean; readonly text: string } {
    const isLoggedOut = !this.state.model;
    if (isLoggedOut) {
      return { isLoggedOut: true, text: LOGGED_OUT_MODEL_LABEL };
    }
    const activeModel = this.state.availableModels[this.state.model];
    const effective = activeModel === undefined ? undefined : effectiveModelAlias(activeModel);
    return {
      isLoggedOut: false,
      text: effective?.displayName ?? effective?.model ?? this.state.model,
    };
  }

  private syncDom(): void {
    const dom = this.dom;
    if (dom === undefined) return;
    const { isLoggedOut, text: modelLabel } = this.resolvedModelLabel();
    const promptText = isLoggedOut
      ? 'Run /login or /provider to get started.'
      : 'Send /help for help information.';

    if (this.layoutWidth < WIDE_BREAKPOINT) {
      dom.root.style.paddingBottom = 0;
      dom.narrowPromptBlock.style.color = themeColor(isLoggedOut ? 'warning' : 'textDim');
      dom.narrowPromptBlock.textContent = promptText;
      dom.narrowModelValueSpan.style.color = isLoggedOut ? themeColor('warning') : undefined;
      dom.narrowModelValueSpan.textContent = modelLabel;
      setBoxChildren(dom.root, [dom.narrowBox]);
      return;
    }

    dom.root.style.paddingBottom = 1;
    if (isRainbowDancing()) {
      const [danceRow0 = '', danceRow1 = ''] = renderDanceWelcomeHeader(LOGO, 200, '');
      const sep0 = danceRow0.indexOf('  ');
      const sep1 = danceRow1.indexOf('  ');
      const logoAnsi0 = sep0 >= 0 ? danceRow0.slice(0, sep0) : LOGO[0];
      const titleAnsi = sep0 >= 0 ? danceRow0.slice(sep0 + 2) : 'Welcome to Kimi Code!';
      const logoAnsi1 = sep1 >= 0 ? danceRow1.slice(0, sep1) : LOGO[1];
      dom.logoBlock.style.color = undefined;
      dom.logoBlock.replaceChildren(...spansFromAnsi(`${logoAnsi0}\n${logoAnsi1}`));
      dom.titleBlock.style.color = undefined;
      dom.titleBlock.style.bold = undefined;
      dom.titleBlock.replaceChildren(...spansFromAnsi(titleAnsi));
    } else {
      dom.logoBlock.style.color = themeColor('primary');
      dom.logoBlock.textContent = `${LOGO[0]}\n${LOGO[1]}`;
      dom.titleBlock.style.color = themeColor('primary');
      dom.titleBlock.style.bold = true;
      dom.titleBlock.textContent = 'Welcome to Kimi Code!';
    }

    dom.promptBlock.textContent = promptText;
    dom.directoryRow.valueSpan.textContent = sessionWorkDir(this.state);

    const worktree = sessionWorktree(this.state);
    if (worktree === undefined) {
      dom.worktreeRow.block.hidden = true;
    } else {
      dom.worktreeRow.block.hidden = false;
      dom.worktreeRow.valueSpan.textContent = `${worktree.name} of ${abbreviateHome(worktree.repoRoot)}`;
    }

    dom.sessionRow.valueSpan.textContent = this.state.sessionId;
    dom.modelRow.valueSpan.style.color = isLoggedOut ? themeColor('warning') : undefined;
    dom.modelRow.valueSpan.textContent = modelLabel;
    dom.versionRow.valueSpan.textContent = this.state.version;

    if (this.state.mcpServersSummary) {
      dom.mcpRow.block.hidden = false;
      dom.mcpRow.valueSpan.textContent = this.state.mcpServersSummary;
    } else {
      dom.mcpRow.block.hidden = true;
    }

    setBoxChildren(dom.root, [dom.card]);
  }

  render(width: number): string[] {
    const safeWidth = Math.max(0, width);
    const primary = (s: string): string => chalk.hex(currentTheme.palette.primary)(s);
    const { isLoggedOut, text: resolvedModel } = this.resolvedModelLabel();

    if (safeWidth < WIDE_BREAKPOINT) {
      const title = chalk.bold.hex(currentTheme.palette.primary)('Welcome to Kimi Code!');
      const prompt = isLoggedOut
        ? chalk.hex(currentTheme.palette.warning)('Run /login or /provider to get started.')
        : chalk.hex(currentTheme.palette.textDim)('Send /help for help information.');
      const model = isLoggedOut
        ? chalk.hex(currentTheme.palette.warning)(LOGGED_OUT_MODEL_LABEL)
        : resolvedModel;
      return ['', title, prompt, `Model: ${model}`].map((line) =>
        truncateToWidth(line, safeWidth, '…'),
      );
    }

    const innerWidth = Math.max(1, safeWidth - 4);
    const pad = '  ';

    const logoWidth = Math.max(...LOGO.map((row) => visibleWidth(row)));
    const gap = '  ';
    const textWidth = Math.max(4, innerWidth - logoWidth - gap.length);

    const rightRow0 = truncateToWidth(
      chalk.bold.hex(currentTheme.palette.primary)('Welcome to Kimi Code!'),
      textWidth,
      '…',
    );
    const dim = chalk.hex(currentTheme.palette.textDim);
    const labelStyle = chalk.bold.hex(currentTheme.palette.textDim);
    const rightRow1 = truncateToWidth(
      dim(
        isLoggedOut
          ? 'Run /login or /provider to get started.'
          : 'Send /help for help information.',
      ),
      textWidth,
      '…',
    );

    let renderedHeaderLines = [
      primary(LOGO[0].padEnd(logoWidth)) + gap + rightRow0,
      primary(LOGO[1].padEnd(logoWidth)) + gap + rightRow1,
    ];
    if (isRainbowDancing()) {
      renderedHeaderLines = renderDanceWelcomeHeader(LOGO, textWidth, rightRow1);
    }

    const modelValue = isLoggedOut
      ? chalk.hex(currentTheme.palette.warning)(LOGGED_OUT_MODEL_LABEL)
      : resolvedModel;

    const worktree = sessionWorktree(this.state);
    const infoLines = [
      labelStyle('Directory: ') + sessionWorkDir(this.state),
      ...(worktree === undefined
        ? []
        : [labelStyle('Worktree:  ') + `${worktree.name} of ${abbreviateHome(worktree.repoRoot)}`]),
      labelStyle('Session:   ') + this.state.sessionId,
      labelStyle('Model:     ') + modelValue,
      labelStyle('Version:   ') + this.state.version,
    ];

    if (this.state.mcpServersSummary) {
      infoLines.push(labelStyle('MCP:       ') + this.state.mcpServersSummary);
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
