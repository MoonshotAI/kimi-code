import {
  Input,
  matchesKey,
  Key,
  decodeKittyPrintable,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from '@moonshot-ai/pi-tui';
import {
  Box,
  type Element,
  Input as DomInput,
  Span,
  spansFromAnsi,
  TextBlock,
  themeColor,
} from '@moonshot-ai/pi-tui/dom';

import type { DockLayout, DockPart } from '#/tui/components/chrome/dock-section';
import { normalizeCapsLockedCtrl } from '#/tui/components/editor/custom-editor';
import { highlightLines, langFromPath } from '#/tui/components/media/code-highlight';
import { renderDiffLinesClustered } from '#/tui/components/media/diff-preview';
import type {
  ApprovalPanelChoice,
  DiffDisplayBlock,
  DisplayBlock,
  FileContentDisplayBlock,
  PendingApproval,
} from '#/tui/reverse-rpc/types';
import { currentTheme, type ColorPalette } from '#/tui/theme';
import { sanitizeShellOutput } from '#/tui/utils/shell-output';
import { isSettlingClick } from '#/tui/utils/terminal-focus';

import {
  blankRow,
  fadeUnlessFocused,
  indented,
  PointerPressTracker,
  showText,
  singleLine,
  span,
} from './dialog-elements';
import {
  DockInputSection,
  handleDockCommonKeyDown,
  HOVER_BG,
  syncControlFocus,
  tokenThemeColor,
} from './form-elements';
import { paintHoverRow } from './hover-row';

export interface ApprovalPanelResponse {
  readonly response: 'approved' | 'approved_for_session' | 'rejected' | 'cancelled';
  readonly feedback?: string | undefined;
  readonly selected_label?: string | undefined;
}

function truncateOneLine(text: string, max: number): string {
  const firstLine = text.split('\n')[0] ?? '';
  return firstLine.length > max ? firstLine.slice(0, max - 1) + '…' : firstLine;
}

const DIFF_SUMMARY_MAX_LINES = 10;
const DESCRIPTION_AREA_MAX_ROWS = 3;
const REVIEW_DETAIL_MAX_LINES = 2;
const CONTENT_SUMMARY_MAX_LINES = 10;
const ANSI_SGR_RE = /\u001B\[[0-9;]*m/g;

interface BlockStyles {
  strong: (s: string) => string;
  dim: (s: string) => string;
  accent: (s: string) => string;
  gutter: (s: string) => string;
  errorBold: (s: string) => string;
  warning: (s: string) => string;
}

function makeBlockStyles(): BlockStyles {
  return {
    strong: (s) => currentTheme.fg('textStrong', s),
    dim: (s) => currentTheme.fg('textDim', s),
    accent: (s) => currentTheme.fg('accent', s),
    gutter: (s) => currentTheme.fg('diffGutter', s),
    errorBold: (s) => currentTheme.boldFg('error', s),
    warning: (s) => currentTheme.fg('warning', s),
  };
}

function appendWrappedLine(
  lines: string[],
  firstPrefix: string,
  continuationPrefix: string,
  content: string,
  width: number,
): void {
  const prefixWidth = Math.max(visibleWidth(firstPrefix), visibleWidth(continuationPrefix));
  const wrapped = wrapTextWithAnsi(content, Math.max(1, width - prefixWidth));
  if (wrapped.length === 0) {
    lines.push(firstPrefix);
    return;
  }
  lines.push(`${firstPrefix}${wrapped[0] ?? ''}`);
  for (let i = 1; i < wrapped.length; i++) {
    lines.push(`${continuationPrefix}${wrapped[i] ?? ''}`);
  }
}

function renderShellDisplayBlock(
  block: Extract<DisplayBlock, { type: 'shell' }>,
  s: BlockStyles,
  width: number,
): string[] {
  const lines: string[] = [];
  if (block.cwd !== undefined && block.cwd.length > 0) {
    lines.push(s.dim(`cwd: ${block.cwd}`));
  }
  if (block.danger !== undefined) {
    lines.push(s.errorBold(`Dangerous: ${block.danger}`));
  }
  const cmdLines = block.command.length > 0 ? block.command.split('\n') : [''];
  cmdLines.forEach((cmdLine, idx) => {
    const prefix = idx === 0 ? `${s.accent('$')} ` : `${s.dim('·')} `;
    appendWrappedLine(lines, prefix, '  ', s.strong(cmdLine), width);
  });
  if (block.description !== undefined && block.description.length > 0) {
    lines.push(`  ${s.dim(block.description)}`);
  }
  return lines;
}

function renderDisplayBlock(
  block: DisplayBlock,
  s: BlockStyles,
  contentWidth: number,
): string[] {
  switch (block.type) {
    case 'diff':
      return renderDiffLinesClustered(block.old_text, block.new_text, block.path, {
        contextLines: 3,
        expandKeyHint: 'ctrl+e to preview',
        maxLines: DIFF_SUMMARY_MAX_LINES,
      });
    case 'file_content': {
      const lang = block.language ?? langFromPath(block.path);
      const allLines = highlightLines(block.content, lang);
      const shown = allLines.slice(0, CONTENT_SUMMARY_MAX_LINES);
      const lines = [s.strong(block.path)];
      for (const [i, line] of shown.entries()) {
        lines.push(s.gutter(String(i + 1).padStart(4) + '  ') + line);
      }
      const remaining = allLines.length - shown.length;
      if (remaining > 0) {
        lines.push(
          s.dim(
            `     … ${String(remaining)} more line${remaining > 1 ? 's' : ''} hidden (ctrl+e to preview)`,
          ),
        );
      }
      return lines;
    }
    case 'shell':
      return renderShellDisplayBlock(block, s, contentWidth);
    case 'file_op': {
      const op = s.accent(block.operation.padEnd(5));
      const lines = [`${op} ${s.strong(block.path)}`];
      if (block.detail !== undefined && block.detail.length > 0) {
        lines.push(s.dim(block.detail));
      }
      return lines;
    }
    case 'url_fetch': {
      const method = s.accent((block.method ?? 'GET').toUpperCase().padEnd(5));
      return [`${method} ${s.strong(block.url)}`];
    }
    case 'search': {
      const lines = [`${s.accent('search')} ${s.strong(block.query)}`];
      if (block.scope !== undefined && block.scope.length > 0) {
        lines.push(s.dim(`scope: ${block.scope}`));
      }
      return lines;
    }
    case 'invocation': {
      const lines = [`${s.accent(block.kind.padEnd(5))} ${s.strong(block.name)}`];
      if (block.description !== undefined && block.description.length > 0) {
        lines.push(s.dim(truncateOneLine(block.description, 200)));
      }
      return lines;
    }
    case 'review':
      return block.title === undefined
        ? reviewDetail(block.detail, contentWidth, s.warning)
        : [s.warning(block.title), ...reviewDetail(block.detail, contentWidth, s.dim)];
    case 'brief':
      return block.text
        ? block.text.split('\n').map((line) => (line.length > 0 ? s.strong(line) : ''))
        : [];
    case 'background_task':
      return [
        s.strong(`${block.status} ${block.kind} task ${block.task_id}: ${block.description}`),
      ];
    case 'todo':
      return block.items.map((item) => s.strong(`- [${item.status}] ${item.title}`));
    default:
      return [];
  }
}

function reviewDetail(detail: string, contentWidth: number, dim: (text: string) => string): string[] {
  const width = Math.max(1, contentWidth);
  const wrapped = wrapTextWithAnsi(sanitizeShellOutput(detail), width);
  const shown = wrapped.slice(0, REVIEW_DETAIL_MAX_LINES);
  if (wrapped.length > REVIEW_DETAIL_MAX_LINES && shown.length > 0) {
    const last = shown.length - 1;
    shown[last] = `${truncateToWidth(shown[last] ?? '', width - 1, '')}…`;
  }
  return shown.map((line) => dim(line));
}

function splitAnsiPrefixUnselectable(
  nodes: readonly (Span | string)[],
  prefixChars: number,
): (Span | string)[] {
  if (prefixChars <= 0) return [...nodes];
  const out: (Span | string)[] = [];
  let remaining = prefixChars;
  for (const node of nodes) {
    const text = typeof node === 'string' ? node : node.textContent;
    const baseStyle = typeof node === 'string' ? {} : { ...node.style };
    if (remaining <= 0) {
      out.push(node);
      continue;
    }
    if (text.length <= remaining) {
      out.push(span(text, { ...baseStyle, userSelect: 'none' }));
      remaining -= text.length;
      continue;
    }
    out.push(span(text.slice(0, remaining), { ...baseStyle, userSelect: 'none' }));
    const rest = text.slice(remaining);
    out.push(typeof node === 'string' ? rest : span(rest, baseStyle));
    remaining = 0;
  }
  return out;
}

function buildDisplayBlockElements(block: DisplayBlock): Box[] {
  switch (block.type) {
    case 'diff': {
      const rendered = renderDiffLinesClustered(block.old_text, block.new_text, block.path, {
        contextLines: 3,
        expandKeyHint: 'ctrl+e to preview',
        maxLines: DIFF_SUMMARY_MAX_LINES,
      });
      if (rendered.length === 0) return [];
      const header = singleLine('');
      header.append(...spansFromAnsi(rendered[0]!));
      const out: Box[] = [];
      const wrap = new Box();
      wrap.append(header);
      const bodyLines = rendered.slice(1);
      if (bodyLines.length > 0) {
        const diffBlock = new TextBlock('');
        diffBlock.style.textWrap = 'nowrap';
        diffBlock.style.textOverflow = 'ellipsis';
        bodyLines.forEach((ansiLine, index) => {
          const plain = ansiLine.replaceAll(ANSI_SGR_RE, '');
          const isMeta = plain.trimStart().startsWith('… ');
          if (index > 0) {
            diffBlock.append(isMeta ? span('\n', { userSelect: 'none' }) : '\n');
          }
          if (isMeta) {
            for (const part of spansFromAnsi(ansiLine)) {
              if (typeof part === 'string') {
                diffBlock.append(span(part, { userSelect: 'none' }));
              } else {
                part.style.userSelect = 'none';
                diffBlock.append(part);
              }
            }
            return;
          }
          const gutterMatch = /^(\s*\d+ )/.exec(plain);
          const gutterLen = gutterMatch?.[1]?.length ?? 0;
          diffBlock.append(...splitAnsiPrefixUnselectable(spansFromAnsi(ansiLine), gutterLen));
        });
        wrap.append(diffBlock);
      }
      out.push(wrap);
      return out;
    }
    case 'file_content': {
      const lang = block.language ?? langFromPath(block.path);
      const allLines = highlightLines(block.content, lang);
      const shown = allLines.slice(0, CONTENT_SUMMARY_MAX_LINES);
      const wrap = new Box();
      wrap.append(singleLine(block.path, { color: themeColor('textStrong') }));
      if (shown.length > 0) {
        const codeBlock = new TextBlock('');
        codeBlock.style.textWrap = 'nowrap';
        codeBlock.style.textOverflow = 'ellipsis';
        shown.forEach((codeLine, index) => {
          if (index > 0) codeBlock.append('\n');
          codeBlock.append(
            span(`${String(index + 1).padStart(4)}  `, {
              color: themeColor('diffGutter'),
              userSelect: 'none',
            }),
            ...spansFromAnsi(codeLine),
          );
        });
        wrap.append(codeBlock);
      }
      const remaining = allLines.length - shown.length;
      if (remaining > 0) {
        wrap.append(
          singleLine(
            `     … ${String(remaining)} more line${remaining > 1 ? 's' : ''} hidden (ctrl+e to preview)`,
            { color: themeColor('textDim'), userSelect: 'none' },
          ),
        );
      }
      return [wrap];
    }
    case 'shell': {
      const wrap = new Box();
      if (block.cwd !== undefined && block.cwd.length > 0) {
        wrap.append(singleLine(`cwd: ${block.cwd}`, { color: themeColor('textDim') }));
      }
      if (block.danger !== undefined) {
        wrap.append(
          singleLine(`Dangerous: ${block.danger}`, { color: themeColor('error'), bold: true }),
        );
      }
      const cmdLines = block.command.length > 0 ? block.command.split('\n') : [''];
      cmdLines.forEach((cmdLine, idx) => {
        const row = new Box();
        row.style.flexDirection = 'row';
        const marker = singleLine(idx === 0 ? '$ ' : '· ', {
          color: themeColor(idx === 0 ? 'accent' : 'textDim'),
          flexShrink: 0,
          userSelect: 'none',
        });
        const cmdText = new TextBlock(cmdLine);
        Object.assign(cmdText.style, {
          flexGrow: 1,
          flexBasis: 0,
          color: themeColor('textStrong'),
        });
        row.append(marker, cmdText);
        wrap.append(row);
      });
      if (block.description !== undefined && block.description.length > 0) {
        const desc = new TextBlock(block.description);
        desc.style.color = themeColor('textDim');
        wrap.append(indented(2, desc));
      }
      return [wrap];
    }
    case 'file_op': {
      const wrap = new Box();
      const head = singleLine('');
      head.append(
        span(`${block.operation.padEnd(5)} `, { color: themeColor('accent') }),
        span(block.path, { color: themeColor('textStrong') }),
      );
      wrap.append(head);
      if (block.detail !== undefined && block.detail.length > 0) {
        const detail = new TextBlock(block.detail);
        detail.style.color = themeColor('textDim');
        wrap.append(detail);
      }
      return [wrap];
    }
    case 'url_fetch': {
      const wrap = new Box();
      const line = singleLine('');
      line.append(
        span(`${(block.method ?? 'GET').toUpperCase().padEnd(5)} `, { color: themeColor('accent') }),
        span(block.url, { color: themeColor('textStrong') }),
      );
      wrap.append(line);
      return [wrap];
    }
    case 'search': {
      const wrap = new Box();
      const line = singleLine('');
      line.append(
        span('search ', { color: themeColor('accent') }),
        span(block.query, { color: themeColor('textStrong') }),
      );
      wrap.append(line);
      if (block.scope !== undefined && block.scope.length > 0) {
        wrap.append(singleLine(`scope: ${block.scope}`, { color: themeColor('textDim') }));
      }
      return [wrap];
    }
    case 'invocation': {
      const wrap = new Box();
      const line = singleLine('');
      line.append(
        span(`${block.kind.padEnd(5)} `, { color: themeColor('accent') }),
        span(block.name, { color: themeColor('textStrong') }),
      );
      wrap.append(line);
      if (block.description !== undefined && block.description.length > 0) {
        wrap.append(
          singleLine(truncateOneLine(block.description, 200), { color: themeColor('textDim') }),
        );
      }
      return [wrap];
    }
    case 'review': {
      const wrap = new Box();
      const cleaned = sanitizeShellOutput(block.detail);
      if (block.title !== undefined) {
        wrap.append(singleLine(block.title, { color: themeColor('warning') }));
        const detailBlock = new TextBlock(cleaned);
        Object.assign(detailBlock.style, {
          color: themeColor('textDim'),
          maxHeight: REVIEW_DETAIL_MAX_LINES,
        });
        wrap.append(detailBlock);
      } else {
        const detailBlock = new TextBlock(cleaned);
        Object.assign(detailBlock.style, {
          color: themeColor('warning'),
          maxHeight: REVIEW_DETAIL_MAX_LINES,
        });
        wrap.append(detailBlock);
      }
      return [wrap];
    }
    case 'brief': {
      if (!block.text) return [];
      const wrap = new Box();
      for (const line of block.text.split('\n')) {
        wrap.append(
          line.length > 0
            ? singleLine(line, { color: themeColor('textStrong') })
            : blankRow(),
        );
      }
      return [wrap];
    }
    case 'background_task': {
      const wrap = new Box();
      wrap.append(
        singleLine(
          `${block.status} ${block.kind} task ${block.task_id}: ${block.description}`,
          { color: themeColor('textStrong') },
        ),
      );
      return [wrap];
    }
    case 'todo': {
      const wrap = new Box();
      for (const item of block.items) {
        wrap.append(
          singleLine(`- [${item.status}] ${item.title}`, { color: themeColor('textStrong') }),
        );
      }
      return [wrap];
    }
    default:
      return [];
  }
}

function normalizeApprovalText(text: string): string {
  return text.replaceAll('\r\n', '\n').trim();
}

function isDuplicateBriefBlock(block: DisplayBlock, description: string): boolean {
  if (block.type !== 'brief' || block.text.trim().length === 0) return false;
  const normalizedDescription = normalizeApprovalText(description);
  if (normalizedDescription.length === 0) return false;
  const normalizedBlockText = normalizeApprovalText(block.text);
  if (normalizedBlockText === normalizedDescription) return true;
  const blockLines = normalizedBlockText.split('\n');
  if (blockLines.length <= 1) return false;
  return normalizeApprovalText(blockLines.slice(1).join('\n')) === normalizedDescription;
}

function headerFor(toolName: string): string {
  switch (toolName) {
    case 'Bash':
      return 'Run this command?';
    case 'Write':
      return 'Write this file?';
    case 'Edit':
      return 'Apply these edits?';
    case 'TaskStop':
      return 'Stop this task?';
    case 'ExitPlanMode':
      return 'Ready to build with this plan?';
    default:
      return `Approve ${toolName}?`;
  }
}

export interface ApprovalPanelOptions {
  readonly layout?: DockLayout;
  readonly isTerminalFocused?: () => boolean;
  readonly onFocusUpdates?: () => boolean;
}

interface ApprovalOptionDom {
  readonly container: Box;
  readonly normalRow: Box;
  readonly choiceLine: TextBlock;
  readonly pointer: Span;
  readonly label: Span;
  readonly inlineDesc: Box | undefined;
  readonly feedbackRow: Box;
}

interface ApprovalDomElements {
  readonly head: Box;
  readonly body: Box;
  readonly foot: Box;
  readonly options: readonly ApprovalOptionDom[];
  readonly feedbackInput: DomInput;
  readonly descSpacer: Box;
  readonly descArea: Box;
  readonly descLines: readonly TextBlock[];
  readonly hint: TextBlock;
  laidOutWidth: number;
  lastTerminalFocused: boolean;
  renderedPalette: ColorPalette;
  renderedTerminalBg: string;
}

export class ApprovalPanelComponent extends DockInputSection<ApprovalDomElements> {
  private selectedIndex = 0;
  private feedbackMode = false;
  private readonly feedbackInput = new Input();
  private onResponse: (response: ApprovalPanelResponse) => void;
  private request: PendingApproval;
  private readonly onToggleToolOutput: (() => void) | undefined;
  private readonly onOpenPreview:
    | ((block: DiffDisplayBlock | FileContentDisplayBlock) => void)
    | undefined;
  private readonly isTerminalFocused: () => boolean;
  private readonly onFocusUpdates: (() => boolean) | undefined;
  private readonly shownAt = Date.now();
  private readonly press = new PointerPressTracker();
  private choiceRows: readonly number[] = [];
  private hoverIndex: number | undefined;
  private domHoverIndex: number | undefined;

  constructor(
    request: PendingApproval,
    onResponse: (response: ApprovalPanelResponse) => void,
    onToggleToolOutput?: () => void,
    onOpenPreview?: (block: DiffDisplayBlock | FileContentDisplayBlock) => void,
    options: ApprovalPanelOptions = {},
  ) {
    super(options.layout);
    this.request = request;
    this.onResponse = onResponse;
    this.onToggleToolOutput = onToggleToolOutput;
    this.onOpenPreview = onOpenPreview;
    this.isTerminalFocused = options.isTerminalFocused ?? (() => true);
    this.onFocusUpdates = options.onFocusUpdates;
    this.feedbackInput.onSubmit = (value) => {
      this.submit(this.selectedIndex, value);
    };
    this.feedbackInput.onEscape = () => {
      this.feedbackMode = false;
      this.feedbackInput.setValue('');
    };
  }

  protected override onFocusStateChanged(focused: boolean): void {
    if (!focused) this.domHoverIndex = undefined;
  }

  override consumeOverflowChange(): boolean {
    let changed = super.consumeOverflowChange();
    const dom = this.dom;
    if (dom?.foot.isConnected === true) {
      const width = dom.foot.getBoundingClientRect().width;
      const termFocused = this.isTerminalFocused();
      if (
        (width > 0 && width !== dom.laidOutWidth) ||
        termFocused !== dom.lastTerminalFocused ||
        changed
      ) {
        if (width > 0) dom.laidOutWidth = width;
        dom.lastTerminalFocused = termFocused;
        changed = true;
        this.syncDom(false);
      }
    }
    return changed;
  }

  protected override createDom(): ApprovalDomElements {

    const head = new Box();
    Object.assign(head.style, { borderTopStyle: 'solid' });
    const titleLine = singleLine('');
    titleLine.append(
      span('▶ ', { color: themeColor('borderFocus'), bold: true, userSelect: 'none' }),
      span(headerFor(this.request.data.tool_name), {
        color: themeColor('borderFocus'),
        bold: true,
      }),
    );
    if (this.request.data.environment !== undefined) {
      titleLine.append(
        span(`  ${this.request.data.environment}`, { color: themeColor('textDim') }),
      );
    }
    head.append(indented(2, titleLine));
    const blocks = this.visibleBlocks();
    if (blocks.length > 0 || this.request.data.description) {
      head.append(blankRow());
    }

    const body = new Box();
    body.style.paddingLeft = 2;
    this.populateDomBody(body);

    const foot = new Box();
    Object.assign(foot.style, { borderBottomStyle: 'solid' });
    this.press.watch(foot);

    const feedbackInput = new DomInput();
    if (this.feedbackInput.getValue().length > 0) {
      feedbackInput.value = this.feedbackInput.getValue();
    }
    Object.assign(feedbackInput.style, {
      flexGrow: 1,
      flexBasis: 0,
      minWidth: 4,
      color: themeColor('text'),
    });
    feedbackInput.addEventListener('input', () => {
      this.feedbackInput.setValue(feedbackInput.value);
    });

    const options: ApprovalOptionDom[] = this.request.data.choices.map((option, idx) => {
      const labelWithNum = `${String(idx + 1)}. ${option.label}`;
      const pointer = span('  ', {
        color: themeColor('accent'),
        bold: true,
        userSelect: 'none',
      });
      const numSpan = span(`${String(idx + 1)}. `, { userSelect: 'none' });
      const label = new Span();
      label.append(numSpan, option.label);
      const choiceLine = singleLine('');
      choiceLine.append(pointer, label);
      const normalRow = indented(2, choiceLine);

      let inlineDesc: Box | undefined;
      if (option.description !== undefined && option.description.length > 0) {
        const descBlock = new TextBlock(option.description);
        descBlock.style.color = themeColor('textDim');
        inlineDesc = indented(7, descBlock);
      }

      const feedbackRow = new Box();
      Object.assign(feedbackRow.style, { flexDirection: 'row', paddingLeft: 2 });
      const prefix = singleLine(`▶ ${labelWithNum}  `, {
        color: themeColor('accent'),
        bold: true,
        flexShrink: 0,
        userSelect: 'none',
      });
      feedbackRow.append(prefix);
      feedbackRow.hidden = true;
      feedbackRow.addEventListener('pointerdown', (event) => {
        if (event.button !== 'left') return;
        if (event.target !== feedbackInput && feedbackInput.isConnected) {
          feedbackInput.focus();
        }
      });

      const container = new Box();
      container.append(normalRow, ...(inlineDesc === undefined ? [] : [inlineDesc]), feedbackRow);

      normalRow.addEventListener('pointerenter', (event) => {
        if (event.buttons === 0 && this.isFocused && !this.feedbackMode) {
          this.domHoverIndex = idx;
          this.syncDom(false);
        }
      });
      normalRow.addEventListener('pointermove', (event) => {
        if (
          event.buttons === 0 &&
          this.isFocused &&
          !this.feedbackMode &&
          this.domHoverIndex !== idx
        ) {
          this.domHoverIndex = idx;
          this.syncDom(false);
        }
      });
      normalRow.addEventListener('pointerleave', () => {
        if (this.domHoverIndex === idx) {
          this.domHoverIndex = undefined;
          this.syncDom(false);
        }
      });

      this.press.bind(normalRow, {
        active: () => this.isFocused,
        selectOnHover: () => false,
        shownAt: this.shownAt,
        select: () => {},
        activate: () => {
          this.domHoverIndex = undefined;
          this.clickChoice(idx);
          this.syncDom(true);
        },
      });

      return { container, normalRow, choiceLine, pointer, label, inlineDesc, feedbackRow };
    });

    const descSpacer = blankRow();
    const descLines = Array.from({ length: DESCRIPTION_AREA_MAX_ROWS }, () =>
      singleLine('', { color: themeColor('text') }),
    );
    const descArea = new Box();
    descArea.style.paddingLeft = 2;
    descArea.append(...descLines);

    const hint = singleLine('', { color: themeColor('textDim'), userSelect: 'none' });

    foot.append(
      blankRow(),
      ...options.map((entry) => entry.container),
      descSpacer,
      descArea,
      blankRow(),
      indented(2, hint),
    );

    foot.addEventListener('keydown', (event) => {
      if (
        handleDockCommonKeyDown(event, {
          onFocusUpdates: this.onFocusUpdates,
          onCancel: () => this.onResponse({ response: 'rejected' }),
          onToggleToolOutput: this.onToggleToolOutput,
          onScroll: (lines) => this.scrollBody(lines),
        })
      ) {
        return;
      }
      if (matchesKey(event.sequence, Key.ctrl('e'))) {
        event.preventDefault();
        const previewable = this.findPreviewableBlock();
        if (previewable !== undefined && this.onOpenPreview !== undefined) {
          this.onOpenPreview(previewable);
        }
        return;
      }
      if (!this.feedbackMode) return;
      if (matchesKey(event.sequence, Key.up)) {
        event.preventDefault();
        this.feedbackMode = false;
        this.selectedIndex =
          (this.selectedIndex - 1 + this.choiceCount()) % this.choiceCount();
        this.syncDom(true);
        return;
      }
      if (matchesKey(event.sequence, Key.down)) {
        event.preventDefault();
        this.feedbackMode = false;
        this.selectedIndex = (this.selectedIndex + 1) % this.choiceCount();
        this.syncDom(true);
        return;
      }
      if (matchesKey(event.sequence, Key.enter)) {
        event.preventDefault();
        this.submit(this.selectedIndex, feedbackInput.value);
      }
    });

    return {
      head,
      body,
      foot,
      options,
      feedbackInput,
      descSpacer,
      descArea,
      descLines,
      hint,
      laidOutWidth: 0,
      lastTerminalFocused: this.isTerminalFocused(),
      renderedPalette: currentTheme.palette,
      renderedTerminalBg: currentTheme.terminalBackground(),
    };
  }

  private populateDomBody(body: Box): void {
    const blocks = this.visibleBlocks();
    const children: Element[] = [];
    for (const block of blocks) {
      children.push(...buildDisplayBlockElements(block));
    }
    if (this.request.data.description && blocks.every((block) => block.type === 'review')) {
      for (const descLine of this.request.data.description.split('\n')) {
        children.push(singleLine(descLine, { color: themeColor('textDim') }));
      }
    }
    body.replaceChildren(...children);
  }

  protected override syncDom(moveFocus: boolean): void {
    const dom = this.dom;
    if (dom === undefined) return;
    this.ensureValidSelection();

    const terminalBg = currentTheme.terminalBackground();
    if (dom.renderedPalette !== currentTheme.palette || dom.renderedTerminalBg !== terminalBg) {
      dom.renderedPalette = currentTheme.palette;
      dom.renderedTerminalBg = terminalBg;
      this.populateDomBody(dom.body);
    }

    const termFocused = this.isTerminalFocused();
    dom.lastTerminalFocused = termFocused;
    const active = this.isFocused && termFocused;
    const borderToken = this.isFocused ? 'borderFocus' : 'border';
    dom.head.style.borderColor = tokenThemeColor(borderToken);
    dom.foot.style.borderColor = tokenThemeColor(borderToken);
    fadeUnlessFocused(dom.head, active);
    fadeUnlessFocused(dom.body, active);
    fadeUnlessFocused(dom.foot, active);

    const docked = this.layout !== undefined;
    const hovered = this.isFocused && !this.feedbackMode ? this.domHoverIndex : undefined;
    const choices = this.request.data.choices;

    let activeFeedbackRow: Box | undefined;
    dom.options.forEach((optDom, idx) => {
      const choice = choices[idx];
      const isSelected = idx === this.selectedIndex;
      const typingFeedback =
        this.feedbackMode && choice?.requires_feedback === true && isSelected;
      optDom.normalRow.hidden = typingFeedback;
      optDom.feedbackRow.hidden = !typingFeedback;
      if (optDom.inlineDesc !== undefined) {
        optDom.inlineDesc.hidden = docked || typingFeedback;
      }
      if (typingFeedback) {
        activeFeedbackRow = optDom.feedbackRow;
        if (dom.feedbackInput.parent !== optDom.feedbackRow) {
          optDom.feedbackRow.append(dom.feedbackInput);
        }
      } else {
        showText(optDom.pointer, isSelected ? '▶ ' : '  ');
        Object.assign(optDom.label.style, {
          color: tokenThemeColor(isSelected ? 'accent' : 'textStrong'),
          bold: isSelected,
        });
        optDom.choiceLine.style.backgroundColor = idx === hovered ? HOVER_BG : undefined;
      }
    });

    const measuredWidth =
      dom.laidOutWidth > 0 ? dom.laidOutWidth : dom.foot.getBoundingClientRect().width;
    const footWidth = measuredWidth > 0 ? measuredWidth : 80;
    const areaWidth = Math.max(1, footWidth - 2);
    const descriptionRows = (option: ApprovalPanelChoice | undefined): string[] =>
      option?.description === undefined || option.description.length === 0
        ? []
        : wrapTextWithAnsi(option.description, areaWidth);
    const areaHeight = docked
      ? Math.min(
          DESCRIPTION_AREA_MAX_ROWS,
          Math.max(0, ...choices.map((choice) => descriptionRows(choice).length)),
        )
      : 0;

    dom.descSpacer.hidden = areaHeight === 0;
    dom.descArea.hidden = areaHeight === 0;
    if (areaHeight > 0) {
      const shownRows = descriptionRows(choices[hovered ?? this.selectedIndex]);
      dom.descLines.forEach((lineBlock, rowIdx) => {
        lineBlock.hidden = rowIdx >= areaHeight;
        if (rowIdx < areaHeight) {
          const cut = rowIdx === areaHeight - 1 && shownRows.length > areaHeight;
          const text = cut
            ? `${truncateToWidth(shownRows[rowIdx]!, Math.max(1, areaWidth - 1), '')}…`
            : (shownRows[rowIdx] ?? '');
          showText(lineBlock, text);
        }
      });
    }

    if (!this.isFocused) {
      showText(dom.hint, 'esc back to approval');
    } else if (this.feedbackMode) {
      showText(dom.hint, 'Type feedback · ↵ submit.');
    } else {
      const expandHint = this.visibleBlocks().some(
        (block) => block.type === 'diff' || block.type === 'file_content',
      )
        ? ' · ctrl+e preview'
        : '';
      const scrollHint = this.bodyOverflows(footWidth) ? ' · shift+↑/↓ scroll' : '';
      showText(
        dom.hint,
        `↑/↓ select · ${buildNumericHint(choices.length)} choose · ↵ confirm${expandHint}${scrollHint}`,
      );
    }

    syncControlFocus(
      [{ element: dom.feedbackInput, active: activeFeedbackRow !== undefined }],
      moveFocus && this.isFocused,
    );
  }

  private submit(index: number, feedback: string = ''): void {
    const option = this.choiceAt(index);
    if (!option) return;
    this.onResponse({
      response: option.response,
      feedback: feedback || undefined,
      selected_label: option.selected_label,
    });
  }

  private selectAndSubmit(index: number): void {
    const option = this.choiceAt(index);
    if (!option) return;
    if (option.requires_feedback === true) {
      this.selectedIndex = index;
      this.feedbackMode = true;
    } else {
      this.submit(index);
    }
  }

  handleInput(data: string): void {
    this.hoverIndex = undefined;
    this.domHoverIndex = undefined;
    if (matchesKey(normalizeCapsLockedCtrl(data), Key.ctrl('n')) && this.onFocusUpdates?.() === true) {
      return;
    }

    if (
      matchesKey(data, Key.escape) ||
      matchesKey(data, Key.ctrl('c')) ||
      matchesKey(data, Key.ctrl('d'))
    ) {
      this.onResponse({ response: 'rejected' });
      return;
    }

    if (matchesKey(data, Key.ctrl('e'))) {
      const previewable = this.findPreviewableBlock();
      if (previewable !== undefined && this.onOpenPreview !== undefined) {
        this.onOpenPreview(previewable);
      }
      return;
    }

    if (matchesKey(data, Key.ctrl('o'))) {
      this.onToggleToolOutput?.();
      return;
    }

    if (matchesKey(data, 'shift+up') || matchesKey(data, 'shift+down')) {
      this.scrollBody(matchesKey(data, 'shift+up') ? -1 : 1);
      return;
    }

    if (this.feedbackMode) {
      if (matchesKey(data, Key.up)) {
        this.feedbackMode = false;
        this.selectedIndex = (this.selectedIndex - 1 + this.choiceCount()) % this.choiceCount();
        this.syncDom(true);
        return;
      }
      if (matchesKey(data, Key.down)) {
        this.feedbackMode = false;
        this.selectedIndex = (this.selectedIndex + 1) % this.choiceCount();
        this.syncDom(true);
        return;
      }
      this.feedbackInput.handleInput(data);
      if (this.dom !== undefined && this.dom.feedbackInput.value !== this.feedbackInput.getValue()) {
        this.dom.feedbackInput.value = this.feedbackInput.getValue();
      }
      this.syncDom(true);
      return;
    }

    if (this.choiceCount() === 0) return;
    if (matchesKey(data, Key.up)) {
      this.selectedIndex = (this.selectedIndex - 1 + this.choiceCount()) % this.choiceCount();
      this.syncDom(false);
      return;
    }
    if (matchesKey(data, Key.down)) {
      this.selectedIndex = (this.selectedIndex + 1) % this.choiceCount();
      this.syncDom(false);
      return;
    }
    if (matchesKey(data, Key.enter)) {
      this.selectAndSubmit(this.selectedIndex);
      this.syncDom(true);
      return;
    }

    const printable = decodeKittyPrintable(data) ?? data;
    const numericIndex = Number(printable) - 1;
    if (Number.isInteger(numericIndex) && numericIndex >= 0 && numericIndex < this.choiceCount()) {
      this.selectAndSubmit(numericIndex);
      this.syncDom(true);
    }
  }

  protected renderPart(part: DockPart, width: number): string[] {
    const lines =
      part === 'head'
        ? this.renderHead(width)
        : part === 'body'
          ? this.renderBody(width)
          : this.renderFoot(width);
    return this.isFocused && this.isTerminalFocused() ? lines : lines.map((line) => currentTheme.fade(line));
  }

  protected override handlePartMouse(
    part: DockPart,
    event: TuiMouseEvent,
  ): TuiMouseEventResult | undefined {
    if (this.dom?.foot.isConnected === true) return undefined;
    const index = part === 'foot' ? this.choiceRows.indexOf(event.y) : -1;
    if (event.type === 'move') {
      const hovered = index === -1 || this.feedbackMode || !this.isFocused ? undefined : index;
      if (hovered === this.hoverIndex) return index === -1 ? undefined : { handled: true };
      this.hoverIndex = hovered;
      return { handled: true, render: true };
    }
    if (event.button !== 'left') return undefined;
    if (event.type === 'click' && !this.isFocused) return { handled: true, focus: true };
    if (index === -1) return undefined;
    if (event.type === 'click' && !isSettlingClick(this.shownAt)) {
      this.clickChoice(index);
    }
    return { handled: true };
  }

  private clickChoice(index: number): void {
    if (!this.feedbackMode) {
      this.selectAndSubmit(index);
      return;
    }
    this.selectedIndex = index;
    this.feedbackMode = this.choiceAt(index)?.requires_feedback === true;
  }

  private renderHead(width: number): string[] {
    const borderColorBold = (text: string) => currentTheme.boldFg('borderFocus', text);
    const dim = (text: string) => currentTheme.fg('textDim', text);
    const environment = this.request.data.environment;
    const lines = [
      currentTheme.fg(this.isFocused ? 'borderFocus' : 'border', '─'.repeat(width)),
      `  ${borderColorBold('▶')} ${borderColorBold(headerFor(this.request.data.tool_name))}` +
        (environment === undefined ? '' : `  ${dim(environment)}`),
    ];
    if (this.visibleBlocks().length > 0 || this.request.data.description) lines.push('');
    return lines.map((line) => truncateToWidth(line, width));
  }

  private renderBody(width: number): string[] {
    const { data } = this.request;
    const blocks = this.visibleBlocks();
    const lines: string[] = [];
    if (blocks.length > 0) {
      const blockStyles = makeBlockStyles();
      for (const block of blocks) {
        for (const line of renderDisplayBlock(block, blockStyles, Math.max(1, width - 2))) {
          lines.push(`  ${line}`);
        }
      }
    }
    if (data.description && blocks.every((block) => block.type === 'review')) {
      for (const descLine of data.description.split('\n')) {
        lines.push(`  ${currentTheme.fg('textDim', descLine)}`);
      }
    }
    return lines.map((line) => truncateToWidth(line, width));
  }

  private renderFoot(width: number): string[] {
    this.ensureValidSelection();
    this.feedbackInput.focused = this.isFocused && this.feedbackMode;
    const { data } = this.request;
    const dim = (text: string) => currentTheme.fg('textDim', text);
    const strong = (text: string) => currentTheme.fg('textStrong', text);
    const selectColorBold = (text: string) => currentTheme.boldFg('accent', text);
    const indent = (text: string): string => `  ${text}`;
    const docked = this.layout !== undefined;
    const hoverBackground = this.isFocused && !this.feedbackMode ? currentTheme.hoverBackground() : undefined;
    const hovered = hoverBackground === undefined ? undefined : this.hoverIndex;
    const descriptionRows = (option: ApprovalPanelChoice, rowWidth: number): string[] =>
      option.description === undefined || option.description.length === 0
        ? []
        : wrapTextWithAnsi(option.description, rowWidth);

    const lines: string[] = [''];
    const choiceRows: number[] = [];
    for (const [idx, option] of data.choices.entries()) {
      const isSelected = idx === this.selectedIndex;
      const labelWithNum = `${String(idx + 1)}. ${option.label}`;
      const typingFeedback = this.feedbackMode && option.requires_feedback === true && isSelected;
      choiceRows.push(lines.length);
      const choiceLine = typingFeedback
        ? this.renderInlineFeedbackLine(width - 2, labelWithNum)
        : isSelected
          ? `${selectColorBold('▶')} ${selectColorBold(labelWithNum)}`
          : `  ${strong(labelWithNum)}`;
      const line = indent(choiceLine);
      lines.push(
        idx === hovered && hoverBackground !== undefined
          ? paintHoverRow(line, width, hoverBackground)
          : line,
      );
      if (!docked && !typingFeedback) {
        for (const descLine of descriptionRows(option, Math.max(20, width - 7))) {
          lines.push(indent(`     ${dim(descLine)}`));
        }
      }
    }
    this.choiceRows = choiceRows;

    if (docked) {
      const areaWidth = Math.max(1, width - 2);
      const areaHeight = Math.min(
        DESCRIPTION_AREA_MAX_ROWS,
        Math.max(0, ...data.choices.map((choice) => descriptionRows(choice, areaWidth).length)),
      );
      if (areaHeight > 0) {
        const shown = data.choices[hovered ?? this.selectedIndex];
        const rows = shown === undefined ? [] : descriptionRows(shown, areaWidth);
        lines.push('');
        for (let row = 0; row < areaHeight; row++) {
          const cut = row === areaHeight - 1 && rows.length > areaHeight;
          const text = cut ? `${truncateToWidth(rows[row]!, areaWidth - 1, '')}…` : (rows[row] ?? '');
          lines.push(indent(currentTheme.fg('text', text)));
        }
      }
    }

    lines.push('');
    if (!this.isFocused) {
      lines.push(indent(dim('esc back to approval')));
    } else if (this.feedbackMode) {
      lines.push(indent(dim('Type feedback · ↵ submit.')));
    } else {
      const expandHint = this.visibleBlocks().some(
        (block) => block.type === 'diff' || block.type === 'file_content',
      )
        ? ' · ctrl+e preview'
        : '';
      const scrollHint = this.bodyOverflows(width) ? ' · shift+↑/↓ scroll' : '';
      lines.push(
        indent(
          dim(
            `↑/↓ select · ${buildNumericHint(data.choices.length)} choose · ↵ confirm${expandHint}${scrollHint}`,
          ),
        ),
      );
    }
    lines.push(currentTheme.fg(this.isFocused ? 'borderFocus' : 'border', '─'.repeat(width)));
    return lines.map((line) => truncateToWidth(line, width));
  }

  private visibleBlocks(): DisplayBlock[] {
    const { data } = this.request;
    return data.display
      .filter((block) => !isDuplicateBriefBlock(block, data.description))
      .slice(0, 5);
  }

  private findPreviewableBlock(): DiffDisplayBlock | FileContentDisplayBlock | undefined {
    for (const block of this.request.data.display) {
      if (block.type === 'diff' || block.type === 'file_content') return block;
    }
    return undefined;
  }

  private choiceAt(index: number): ApprovalPanelChoice | undefined {
    return this.request.data.choices[index];
  }

  private choiceCount(): number {
    return this.request.data.choices.length;
  }

  private ensureValidSelection(): void {
    const count = this.choiceCount();
    if (count === 0) {
      this.selectedIndex = 0;
      return;
    }
    if (this.selectedIndex < 0 || this.selectedIndex >= count) {
      this.selectedIndex = Math.max(0, Math.min(this.selectedIndex, count - 1));
    }
  }

  private renderInlineFeedbackLine(width: number, labelWithNum: string): string {
    const prefix = `${currentTheme.boldFg('accent', '▶')} ${currentTheme.boldFg('accent', labelWithNum)}  `;
    const inputWidth = Math.max(4, width - visibleWidth(prefix) + 2);
    const inputLine = this.feedbackInput.render(inputWidth)[0] ?? '> ';
    const inlineInput = inputLine.startsWith('> ') ? inputLine.slice(2) : inputLine;
    return prefix + inlineInput;
  }

  override invalidate(): void {
    super.invalidate();
    this.feedbackInput.invalidate();
    this.syncDom(false);
  }
}

function buildNumericHint(count: number): string {
  if (count <= 0) return '↵';
  return Array.from({ length: Math.min(count, 9) }, (_, idx) => String(idx + 1)).join('/');
}
