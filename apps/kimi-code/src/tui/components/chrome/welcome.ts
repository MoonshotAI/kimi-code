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
import { t, type LocalizedText } from '#/tui/i18n';
import type { AppState } from '#/tui/types';
import { currentTheme } from '#/tui/theme';
import { sessionWorkDir, sessionWorktree } from '#/tui/utils/session-work-dir';
import { padEndToWidth } from '#/tui/utils/text-width';
import { abbreviateHome } from '#/utils/paths';

const LOGO = ['▐█▛█▛█▌', '▐█████▌'] as const;
const TITLE: LocalizedText = { en: 'Welcome to Kimi Code!', zh: '欢迎使用 Kimi Code！' };
const BOXED_MIN_WIDTH = 24;
const INFO_FIELDS = ['directory', 'worktree', 'session', 'model', 'version', 'mcp'] as const;
type InfoField = (typeof INFO_FIELDS)[number];
const INFO_LABELS: Readonly<Record<InfoField, LocalizedText>> = {
  directory: { en: 'Directory:', zh: '工作目录：' },
  worktree: { en: 'Worktree:', zh: 'Worktree：' },
  session: { en: 'Session:', zh: '会话：' },
  model: { en: 'Model:', zh: '模型：' },
  version: { en: 'Version:', zh: '版本：' },
  mcp: { en: 'MCP:', zh: 'MCP：' },
};
const COMPACT_MODEL_LABEL: LocalizedText = { en: 'Model: ', zh: '模型：' };

interface InfoRow {
  readonly field: InfoField;
  readonly value: string;
  readonly warning: boolean;
}

interface WelcomeView {
  readonly loggedOut: boolean;
  readonly prompt: string;
  readonly model: string;
  readonly info: readonly InfoRow[];
}

function infoLabelWidth(info: readonly InfoRow[]): number {
  return Math.max(...info.map(({ field }) => visibleWidth(t(INFO_LABELS[field])))) + 1;
}

function welcomeView(state: AppState): WelcomeView {
  const loggedOut = !state.model;
  const activeModel = state.availableModels[state.model];
  const effectiveActiveModel = activeModel === undefined ? undefined : effectiveModelAlias(activeModel);
  const model = loggedOut
    ? t({ en: 'not set, run /login or /provider', zh: '未设置，运行 /login 或 /provider' })
    : (effectiveActiveModel?.displayName ?? effectiveActiveModel?.model ?? state.model);
  const worktree = sessionWorktree(state);
  const info: InfoRow[] = [{ field: 'directory', value: sessionWorkDir(state), warning: false }];
  if (worktree !== undefined) {
    info.push({
      field: 'worktree',
      value: t({
        en: `${worktree.name} of ${abbreviateHome(worktree.repoRoot)}`,
        zh: `${worktree.name}（属于 ${abbreviateHome(worktree.repoRoot)}）`,
      }),
      warning: false,
    });
  }
  info.push(
    { field: 'session', value: state.sessionId, warning: false },
    { field: 'model', value: model, warning: loggedOut },
    { field: 'version', value: state.version, warning: false },
  );
  if (state.mcpServersSummary)
    info.push({ field: 'mcp', value: state.mcpServersSummary, warning: false });
  return {
    loggedOut,
    prompt: loggedOut
      ? t({
          en: 'Run /login or /provider to get started.',
          zh: '运行 /login 或 /provider 开始使用。',
        })
      : t({ en: 'Send /help for help information.', zh: '输入 /help 查看帮助。' }),
    model,
    info,
  };
}

interface InfoElements {
  readonly row: Box;
  readonly label: TextBlock;
  readonly value: TextBlock;
}

export class WelcomeComponent extends Box implements DomComponent {
  private readonly state: AppState;
  private mounted = false;
  private readonly boxed = new Box();
  private readonly compact = new Box();
  private readonly logoChars: readonly (readonly Span[])[];
  private readonly titleLine = singleLine('');
  private titleChars: readonly Span[] = [];
  private readonly prompt = singleLine('', { color: themeColor('textDim') });
  private readonly info: ReadonlyMap<InfoField, InfoElements>;
  private readonly compactTitle = singleLine('', { bold: true, color: themeColor('primary') });
  private readonly compactPrompt = singleLine('');
  private readonly compactModelLabel = span('', {});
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
    const heading = new Box();
    Object.assign(heading.style, { flexGrow: 1, flexBasis: 0 });
    heading.append(this.titleLine, this.prompt);
    const header = new Box();
    Object.assign(header.style, { flexDirection: 'row', columnGap: 2 });
    header.append(logo, heading);

    const info = new Map<InfoField, InfoElements>();
    const frame = new Box();
    Object.assign(frame.style, {
      borderStyle: 'rounded',
      borderColor: themeColor('primary'),
      paddingTop: 1,
      paddingBottom: 1,
      paddingLeft: 2,
    });
    frame.append(header, blankRow());
    for (const field of INFO_FIELDS) {
      const row = new Box();
      row.style.flexDirection = 'row';
      const label = singleLine('', { flexShrink: 0, bold: true, color: themeColor('textDim') });
      const value = singleLine('');
      row.append(label, value);
      frame.append(row);
      info.set(field, { row, label, value });
    }
    this.info = info;
    Object.assign(this.boxed.style, { paddingTop: 1, paddingBottom: 1 });
    this.boxed.append(frame);

    const compactModel = singleLine('');
    compactModel.append(this.compactModelLabel, this.compactModel);
    this.compact.style.paddingTop = 1;
    this.compact.append(this.compactTitle, this.compactPrompt, compactModel);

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
    const title = t(TITLE);
    if (this.titleLine.textContent !== title) {
      this.titleChars = Array.from(title, (char) => span(char, {}));
      this.titleLine.replaceChildren(...this.titleChars);
      this.compactTitle.textContent = title;
    }
    this.prompt.textContent = view.prompt;
    this.compactPrompt.textContent = view.prompt;
    this.compactPrompt.style.color = themeColor(view.loggedOut ? 'warning' : 'textDim');
    this.compactModelLabel.textContent = t(COMPACT_MODEL_LABEL);
    this.compactModel.textContent = view.model;
    this.compactModel.style.color = view.loggedOut ? themeColor('warning') : undefined;
    const labelWidth = infoLabelWidth(view.info);
    for (const [field, { row, label, value }] of this.info) {
      const shown = view.info.find((item) => item.field === field);
      row.hidden = shown === undefined;
      label.textContent = t(INFO_LABELS[field]);
      label.style.width = labelWidth;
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
      const title = chalk.bold.hex(currentTheme.palette.primary)(t(TITLE));
      const prompt = view.loggedOut
        ? warn(view.prompt)
        : chalk.hex(currentTheme.palette.textDim)(view.prompt);
      const model = view.loggedOut ? warn(view.model) : view.model;
      return ['', title, prompt, `${t(COMPACT_MODEL_LABEL)}${model}`].map((line) =>
        truncateToWidth(line, safeWidth, '…'),
      );
    }

    const innerWidth = Math.max(1, safeWidth - 4);
    const pad = '  ';

    const logoWidth = Math.max(...LOGO.map((row) => visibleWidth(row)));
    const gap = '  ';
    const textWidth = Math.max(4, innerWidth - logoWidth - gap.length);

    const rightRow0 = truncateToWidth(
      chalk.bold.hex(currentTheme.palette.primary)(t(TITLE)),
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
      renderedHeaderLines = renderDanceWelcomeHeader(LOGO, t(TITLE), textWidth, rightRow1);
    }

    const labelWidth = infoLabelWidth(view.info);
    const infoLines = view.info.map(
      ({ field, value, warning }) =>
        labelStyle(padEndToWidth(t(INFO_LABELS[field]), labelWidth)) +
        (warning ? warn(value) : value),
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
    const dance = danceWelcomeColors(LOGO, t(TITLE));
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
