import { parseColor, truncateToWidth, visibleWidth } from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, type DomComponent, type Span, type TextBlock, themeColor } from '@moonshot-ai/pi-tui/dom';
import chalk from 'chalk';

import { effectiveModelAlias } from '@moonshot-ai/kimi-code-sdk/lite';

import {
  blankRow,
  DECORATION,
  multiLine,
  singleLine,
  span,
} from '#/tui/components/dialogs/dialog-elements';
import { WIDTH_BEFORE_LAYOUT } from '#/tui/constant/rendering';
import { danceWelcomeColors, isRainbowDancing, renderDanceWelcomeHeader } from '#/tui/easter-eggs/dance';
import type { AppState } from '#/tui/types';
import { currentTheme } from '#/tui/theme';
import { sessionWorkDir, sessionWorktree } from '#/tui/utils/session-work-dir';
import { abbreviateHome } from '#/utils/paths';

const LOGO = ['▐█▛█▛█▌', '▐█████▌'] as const;
const TITLE = 'Welcome to Kimi Code!';
const BOXED_MIN_WIDTH = 24;
const LABEL_WIDTH = 11;
const INFO_LABELS = ['Directory:', 'Worktree:', 'Session:', 'Model:', 'Version:', 'MCP:'] as const;

interface InfoRow {
  readonly label: (typeof INFO_LABELS)[number];
  readonly value: string;
  readonly warning: boolean;
}

interface WelcomeView {
  readonly loggedOut: boolean;
  readonly prompt: string;
  readonly model: string;
  readonly info: readonly InfoRow[];
}

function welcomeView(state: AppState): WelcomeView {
  const loggedOut = !state.model;
  const activeModel = state.availableModels[state.model];
  const effectiveActiveModel = activeModel === undefined ? undefined : effectiveModelAlias(activeModel);
  const model = loggedOut
    ? 'not set, run /login or /provider'
    : (effectiveActiveModel?.displayName ?? effectiveActiveModel?.model ?? state.model);
  const worktree = sessionWorktree(state);
  const info: InfoRow[] = [{ label: 'Directory:', value: sessionWorkDir(state), warning: false }];
  if (worktree !== undefined) {
    info.push({
      label: 'Worktree:',
      value: `${worktree.name} of ${abbreviateHome(worktree.repoRoot)}`,
      warning: false,
    });
  }
  info.push(
    { label: 'Session:', value: state.sessionId, warning: false },
    { label: 'Model:', value: model, warning: loggedOut },
    { label: 'Version:', value: state.version, warning: false },
  );
  if (state.mcpServersSummary) info.push({ label: 'MCP:', value: state.mcpServersSummary, warning: false });
  return {
    loggedOut,
    prompt: loggedOut ? 'Run /login or /provider to get started.' : 'Send /help for help information.',
    model,
    info,
  };
}

interface InfoElements {
  readonly row: Box;
  readonly value: TextBlock;
}

export class WelcomeComponent extends Box implements DomComponent {
  private readonly state: AppState;
  private mounted = false;
  private readonly boxed = new Box();
  private readonly compact = new Box();
  private readonly logoChars: readonly (readonly Span[])[];
  private readonly titleChars: readonly Span[];
  private readonly prompt = singleLine('', { color: themeColor('textDim') });
  private readonly info: ReadonlyMap<InfoRow['label'], InfoElements>;
  private readonly compactPrompt = singleLine('');
  private readonly compactModel = span('', {});

  constructor(state: AppState) {
    super();
    this.state = state;

    const logo = multiLine('', { flexShrink: 0, ...DECORATION });
    this.logoChars = LOGO.map((row, index) => {
      const chars = Array.from(row, (char) => span(char, {}));
      logo.append(...(index === 0 ? [] : ['\n']), ...chars);
      return chars;
    });
    const title = singleLine('');
    this.titleChars = Array.from(TITLE, (char) => span(char, {}));
    title.append(...this.titleChars);
    const heading = new Box();
    Object.assign(heading.style, { flexGrow: 1, flexBasis: 0 });
    heading.append(title, this.prompt);
    const header = new Box();
    Object.assign(header.style, { flexDirection: 'row', columnGap: 2 });
    header.append(logo, heading);

    const info = new Map<InfoRow['label'], InfoElements>();
    const frame = new Box();
    Object.assign(frame.style, {
      borderStyle: 'rounded',
      borderColor: themeColor('primary'),
      paddingTop: 1,
      paddingBottom: 1,
      paddingLeft: 2,
    });
    frame.append(header, blankRow());
    for (const label of INFO_LABELS) {
      const row = new Box();
      row.style.flexDirection = 'row';
      const value = singleLine('');
      row.append(
        singleLine(label, { width: LABEL_WIDTH, flexShrink: 0, bold: true, color: themeColor('textDim') }),
        value,
      );
      frame.append(row);
      info.set(label, { row, value });
    }
    this.info = info;
    Object.assign(this.boxed.style, { paddingTop: 1, paddingBottom: 1 });
    this.boxed.append(frame);

    const compactModel = singleLine('Model: ');
    compactModel.append(this.compactModel);
    this.compact.style.paddingTop = 1;
    this.compact.append(
      singleLine(TITLE, { bold: true, color: themeColor('primary') }),
      this.compactPrompt,
      compactModel,
    );

    this.append(this.boxed, this.compact);
    this.setLayoutWidth(WIDTH_BEFORE_LAYOUT);
  }

  invalidate(): void {
    this.refresh();
  }

  setLayoutWidth(width: number): void {
    const boxed = width >= BOXED_MIN_WIDTH;
    this.boxed.hidden = !boxed;
    this.compact.hidden = boxed;
  }

  refresh(): void {
    if (!this.mounted) return;
    const view = welcomeView(this.state);
    this.prompt.textContent = view.prompt;
    this.compactPrompt.textContent = view.prompt;
    this.compactPrompt.style.color = themeColor(view.loggedOut ? 'warning' : 'textDim');
    this.compactModel.textContent = view.model;
    this.compactModel.style.color = view.loggedOut ? themeColor('warning') : undefined;
    for (const [label, { row, value }] of this.info) {
      const shown = view.info.find((item) => item.label === label);
      row.hidden = shown === undefined;
      value.textContent = shown?.value ?? '';
      value.style.color = shown?.warning === true ? themeColor('warning') : undefined;
    }
    this.paintBrand();
  }

  render(width: number): string[] {
    const safeWidth = Math.max(0, width);
    const primary = (s: string): string => chalk.hex(currentTheme.palette.primary)(s);
    const view = welcomeView(this.state);
    const warn = chalk.hex(currentTheme.palette.warning);

    if (safeWidth < BOXED_MIN_WIDTH) {
      const title = chalk.bold.hex(currentTheme.palette.primary)(TITLE);
      const prompt = view.loggedOut
        ? warn(view.prompt)
        : chalk.hex(currentTheme.palette.textDim)(view.prompt);
      const model = view.loggedOut ? warn(view.model) : view.model;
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
      chalk.bold.hex(currentTheme.palette.primary)(TITLE),
      textWidth,
      '…',
    );
    const dim = chalk.hex(currentTheme.palette.textDim);
    const labelStyle = chalk.bold.hex(currentTheme.palette.textDim);
    const rightRow1 = truncateToWidth(dim(view.prompt), textWidth, '…');

    let renderedHeaderLines = [
      primary(LOGO[0].padEnd(logoWidth)) + gap + rightRow0,
      primary(LOGO[1].padEnd(logoWidth)) + gap + rightRow1,
    ];
    if (isRainbowDancing()) {
      renderedHeaderLines = renderDanceWelcomeHeader(LOGO, textWidth, rightRow1);
    }

    const infoLines = view.info.map(
      ({ label, value, warning }) =>
        labelStyle(label.padEnd(LABEL_WIDTH)) + (warning ? warn(value) : value),
    );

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

  [DOM_ELEMENT](): Box {
    if (!this.mounted) {
      this.mounted = true;
      this.refresh();
    }
    return this;
  }

  private paintBrand(): void {
    const dance = danceWelcomeColors(LOGO, TITLE);
    this.logoChars.forEach((chars, row) => {
      paintChars(chars, dance?.logo[row], false);
    });
    paintChars(this.titleChars, dance?.title, true);
  }
}

function paintChars(chars: readonly Span[], dance: readonly (string | undefined)[] | undefined, bold: boolean): void {
  chars.forEach((char, index) => {
    if (dance === undefined) {
      Object.assign(char.style, { bold, color: themeColor('primary') });
      return;
    }
    const color = dance[index];
    Object.assign(char.style, {
      bold: bold && color !== undefined,
      color: color === undefined ? undefined : parseColor(color),
    });
  });
}
