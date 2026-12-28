import { parseColor, truncateToWidth, visibleWidth, type Component } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  Span,
  TextBlock,
  themeColor,
  type DomComponent,
} from '@moonshot-ai/pi-tui/dom';

import { effectiveModelAlias } from '@moonshot-ai/kimi-code-sdk/lite';

import { WIDTH_BEFORE_LAYOUT } from '#/tui/constant/rendering';
import { danceWelcomeColors, isRainbowDancing, renderDanceWelcomeHeader } from '#/tui/easter-eggs/dance';
import { t, type LocalizedText } from '#/tui/i18n';
import type { AppState } from '#/tui/types';
import { currentTheme, fgHex } from '#/tui/theme';
import { sessionWorkDir, sessionWorktree } from '#/tui/utils/session-work-dir';
import { padEndToWidth } from '#/tui/utils/text-width';
import { abbreviateHome } from '#/utils/paths';

const LOGO = ['▐█▛█▛█▌', '▐█████▌'] as const;
const TITLE: LocalizedText = { en: 'Welcome to Kimi Code!', zh: '欢迎使用 Kimi Code！' };
const BOXED_MIN_WIDTH = 24;
const INFO_FIELDS = ['directory', 'worktree', 'session', 'model', 'version', 'mcp'] as const;
type InfoField = (typeof INFO_FIELDS)[number];
const INFO_LABELS: Readonly<Record<InfoField, LocalizedText>> = {
  directory: { en: 'Directory:', zh: '目录：' },
  worktree: { en: 'Worktree:', zh: '工作树：' },
  session: { en: 'Session:', zh: '会话：' },
  model: { en: 'Model:', zh: '模型：' },
  version: { en: 'Version:', zh: '版本：' },
  mcp: { en: 'MCP:', zh: 'MCP：' },
};
const COMPACT_MODEL_LABEL: LocalizedText = { en: 'Model: ', zh: '模型：' };

interface InfoItem {
  readonly field: InfoField;
  readonly value: string;
  readonly warning: boolean;
}

interface WelcomeContent {
  readonly loggedOut: boolean;
  readonly prompt: string;
  readonly model: string;
  readonly info: readonly InfoItem[];
}

function infoLabelWidth(info: readonly InfoItem[]): number {
  return Math.max(...info.map(({ field }) => visibleWidth(t(INFO_LABELS[field])))) + 1;
}

function welcomeContent(state: AppState): WelcomeContent {
  const loggedOut = !state.model;
  const activeModel = state.availableModels[state.model];
  const effectiveActiveModel = activeModel === undefined ? undefined : effectiveModelAlias(activeModel);
  const model = loggedOut
    ? t({ en: 'not set, run /login or /provider', zh: '未设置，运行 /login 或 /provider' })
    : (effectiveActiveModel?.displayName ?? effectiveActiveModel?.model ?? state.model);
  const worktree = sessionWorktree(state);
  const info: InfoItem[] = [{ field: 'directory', value: sessionWorkDir(state), warning: false }];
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

class WelcomeLine extends TextBlock {
  constructor() {
    super();
    this.style.textWrap = 'nowrap';
    this.style.textOverflow = 'ellipsis';
  }
}

class WelcomeInfoRow extends Box {
  readonly label = new WelcomeLine();
  readonly value = new WelcomeLine();

  constructor() {
    super();
    this.style.flexDirection = 'row';
    this.label.style.flexShrink = 0;
    this.label.style.bold = true;
    this.label.style.color = themeColor('textDim');
    this.append(this.label, this.value);
  }
}

export interface WelcomeViewOptions {
  state?: AppState | null;
  layoutWidth?: number;
}

export class WelcomeView extends Box {
  readonly #boxed = new Box();
  readonly #compact = new Box();
  readonly #logoChars: readonly (readonly Span[])[];
  readonly #title = new WelcomeLine();
  readonly #prompt = new WelcomeLine();
  readonly #info = new Map<InfoField, WelcomeInfoRow>();
  readonly #compactTitle = new WelcomeLine();
  readonly #compactPrompt = new WelcomeLine();
  readonly #compactModelLabel = new Span();
  readonly #compactModel = new Span();
  #titleChars: readonly Span[] = [];
  #state: AppState | null = null;
  #layoutWidth = WIDTH_BEFORE_LAYOUT;

  constructor(options: WelcomeViewOptions = {}) {
    super();

    const logo = new TextBlock();
    logo.style.flexShrink = 0;
    logo.style.userSelect = 'none';
    logo.style.pointerEvents = 'none';
    this.#logoChars = LOGO.map((row) => Array.from(row, (char) => new Span(char)));
    for (const [index, chars] of this.#logoChars.entries()) {
      if (index > 0) logo.append('\n');
      logo.append(...chars);
    }
    this.#prompt.style.color = themeColor('textDim');
    const heading = new Box();
    heading.style.flexGrow = 1;
    heading.style.flexBasis = 0;
    heading.append(this.#title, this.#prompt);
    const header = new Box();
    header.style.flexDirection = 'row';
    header.style.columnGap = 2;
    header.append(logo, heading);

    const gap = new Box();
    gap.style.height = 1;
    const frame = new Box();
    frame.style.borderStyle = 'rounded';
    frame.style.borderColor = themeColor('primary');
    frame.style.paddingTop = 1;
    frame.style.paddingBottom = 1;
    frame.style.paddingLeft = 2;
    frame.append(header, gap);
    for (const field of INFO_FIELDS) {
      const row = new WelcomeInfoRow();
      this.#info.set(field, row);
      frame.append(row);
    }
    this.#boxed.style.paddingTop = 1;
    this.#boxed.style.paddingBottom = 1;
    this.#boxed.append(frame);

    this.#compactTitle.style.color = themeColor('primary');
    this.#compactTitle.style.bold = true;
    const compactModel = new WelcomeLine();
    compactModel.append(this.#compactModelLabel, this.#compactModel);
    this.#compact.style.paddingTop = 1;
    this.#compact.append(this.#compactTitle, this.#compactPrompt, compactModel);
    this.append(this.#boxed, this.#compact);

    this.layoutWidth = options.layoutWidth ?? WIDTH_BEFORE_LAYOUT;
    this.state = options.state ?? null;
  }

  get state(): AppState | null {
    return this.#state;
  }

  set state(value: AppState | null) {
    this.#state = value;
    this.refresh();
  }

  get layoutWidth(): number {
    return this.#layoutWidth;
  }

  set layoutWidth(value: number) {
    this.#layoutWidth = value;
    const boxed = value >= BOXED_MIN_WIDTH;
    this.#boxed.hidden = !boxed;
    this.#compact.hidden = boxed;
  }

  refresh(): void {
    this.hidden = this.#state === null;
    if (this.#state === null) return;
    const content = welcomeContent(this.#state);
    const title = t(TITLE);
    if (this.#title.textContent !== title) {
      this.#titleChars = Array.from(title, (char) => new Span(char));
      this.#title.replaceChildren(...this.#titleChars);
      this.#compactTitle.textContent = title;
    }
    this.#prompt.textContent = content.prompt;
    this.#compactPrompt.textContent = content.prompt;
    this.#compactPrompt.style.color = themeColor(content.loggedOut ? 'warning' : 'textDim');
    this.#compactModelLabel.textContent = t(COMPACT_MODEL_LABEL);
    this.#compactModel.textContent = content.model;
    this.#compactModel.style.color = content.loggedOut ? themeColor('warning') : undefined;
    const labelWidth = infoLabelWidth(content.info);
    for (const [field, row] of this.#info) {
      const shown = content.info.find((item) => item.field === field);
      row.hidden = shown === undefined;
      row.label.textContent = t(INFO_LABELS[field]);
      row.label.style.width = labelWidth;
      row.value.textContent = shown?.value ?? '';
      row.value.style.color = shown?.warning === true ? themeColor('warning') : undefined;
    }
    const dance = danceWelcomeColors(LOGO, title);
    for (const [row, chars] of this.#logoChars.entries()) {
      paintChars(chars, dance?.logo[row], false);
    }
    paintChars(this.#titleChars, dance?.title, true);
  }
}

export class WelcomeComponent implements Component, DomComponent {
  private view: WelcomeView | undefined;
  private layoutWidth = WIDTH_BEFORE_LAYOUT;

  constructor(private readonly state: AppState) {}

  invalidate(): void {
    this.refresh();
  }

  setLayoutWidth(width: number): void {
    this.layoutWidth = width;
    if (this.view !== undefined) this.view.layoutWidth = width;
  }

  refresh(): void {
    this.view?.refresh();
  }

  render(width: number): string[] {
    const safeWidth = Math.max(0, width);
    const primary = (s: string): string => fgHex(currentTheme.palette.primary)(s);
    const view = welcomeContent(this.state);
    const warn = fgHex(currentTheme.palette.warning);

    if (safeWidth < BOXED_MIN_WIDTH) {
      const title = fgHex(currentTheme.palette.primary).bold(t(TITLE));
      const prompt = view.loggedOut
        ? warn(view.prompt)
        : fgHex(currentTheme.palette.textDim)(view.prompt);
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
      fgHex(currentTheme.palette.primary).bold(t(TITLE)),
      textWidth,
      '…',
    );
    const dim = fgHex(currentTheme.palette.textDim);
    const labelStyle = (s: string): string => fgHex(currentTheme.palette.textDim).bold(s);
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

  [DOM_ELEMENT](): WelcomeView {
    this.view ??= new WelcomeView({ state: this.state, layoutWidth: this.layoutWidth });
    return this.view;
  }
}

function paintChars(
  chars: readonly Span[],
  dance: readonly (string | undefined)[] | undefined,
  bold: boolean,
): void {
  for (const [index, char] of chars.entries()) {
    const color = dance?.[index];
    if (dance === undefined) {
      char.style.color = themeColor('primary');
      char.style.bold = bold;
    } else {
      char.style.color = color === undefined ? undefined : parseColor(color);
      char.style.bold = bold && color !== undefined;
    }
  }
}
