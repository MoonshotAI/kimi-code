import {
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
  type TuiPointerEvent,
} from '@moonshot-ai/pi-tui/dom';

import type { DockLayout, DockPart } from '#/tui/components/chrome/dock-section';
import { highlightLines, langFromPath } from '#/tui/components/media/code-highlight';
import {
  renderClusteredDiff,
  renderDiffLinesClustered,
} from '#/tui/components/media/diff-preview';
import { t, type LocalizedText } from '#/tui/i18n';
import type {
  ApprovalPanelChoice,
  DiffDisplayBlock,
  DisplayBlock,
  FileContentDisplayBlock,
  FileOpDisplayBlock,
  PendingApproval,
  TodoDisplayItem,
} from '#/tui/reverse-rpc/types';
import { currentTheme, type ColorPalette } from '#/tui/theme';
import { sanitizeShellOutput } from '#/tui/utils/shell-output';
import { isSettlingClick } from '#/tui/utils/terminal-focus';
import { padEndToWidth } from '#/tui/utils/text-width';

import {
  blankRow,
  fadeUnlessFocused,
  indented,
  multiLine,
  ONE_ROW,
  PointerPressTracker,
  showText,
  singleLine,
  span,
} from './dialog-elements';
import { HintRow, KeyHints } from './key-hints';
import {
  bindPanelKeys,
  DockInputSection,
  focusOnPress,
  handleDockKey,
  HOVER_BG,
  laidOutWidth,
  syncControlFocus,
} from './form-elements';
import { paintHoverRow } from './hover-row';
import { legacyInput, TextField } from './text-field';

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
export const FILE_OPERATION_LABEL: Readonly<Record<FileOpDisplayBlock['operation'], LocalizedText>> = {
  read: { en: 'read', zh: '读取' },
  write: { en: 'write', zh: '写入' },
  edit: { en: 'edit', zh: '编辑' },
  glob: { en: 'glob', zh: '查找' },
  grep: { en: 'grep', zh: '搜索' },
};
const TODO_STATUS_LABEL: Readonly<Record<TodoDisplayItem['status'], LocalizedText>> = {
  pending: { en: 'pending', zh: '待处理' },
  in_progress: { en: 'in_progress', zh: '进行中' },
  done: { en: 'done', zh: '已完成' },
};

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
    lines.push(s.dim(t({ en: `cwd: ${block.cwd}`, zh: `工作目录：${block.cwd}` })));
  }
  if (block.danger !== undefined) {
    lines.push(
      s.errorBold(t({ en: `Dangerous: ${block.danger}`, zh: `高危操作：${block.danger}` })),
    );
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
        expandKeyHint: t({ en: 'ctrl+e to preview', zh: 'ctrl+e 预览' }),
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
            t({
              en: `     … ${String(remaining)} more line${remaining > 1 ? 's' : ''} hidden (ctrl+e to preview)`,
              zh: `     … 还有 ${String(remaining)} 行（ctrl+e 预览）`,
            }),
          ),
        );
      }
      return lines;
    }
    case 'shell':
      return renderShellDisplayBlock(block, s, contentWidth);
    case 'file_op': {
      const op = s.accent(padEndToWidth(t(FILE_OPERATION_LABEL[block.operation]), 5));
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
      const lines = [`${s.accent(t({ en: 'search', zh: '搜索' }))} ${s.strong(block.query)}`];
      if (block.scope !== undefined && block.scope.length > 0) {
        lines.push(s.dim(t({ en: `scope: ${block.scope}`, zh: `范围：${block.scope}` })));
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
        s.strong(
          t({
            en: `${block.status} ${block.kind} task ${block.task_id}: ${block.description}`,
            zh: `${block.status} ${block.kind} 任务 ${block.task_id}：${block.description}`,
          }),
        ),
      ];
    case 'todo':
      return block.items.map((item) =>
        s.strong(`- [${t(TODO_STATUS_LABEL[item.status])}] ${item.title}`),
      );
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
      const { lines, hiddenHint } = renderClusteredDiff(
        block.old_text,
        block.new_text,
        block.path,
        {
          contextLines: 3,
          expandKeyHint: t({ en: 'ctrl+e to preview', zh: 'ctrl+e 预览' }),
          maxLines: DIFF_SUMMARY_MAX_LINES,
        },
      );
      if (lines.length === 0) return [];
      const header = singleLine('');
      header.append(...spansFromAnsi(lines[0]!));
      const out: Box[] = [];
      const wrap = new Box();
      wrap.append(header);
      const bodyLines = lines.slice(1);
      if (bodyLines.length > 0) {
        const diffBlock = new TextBlock('');
        diffBlock.style.textWrap = 'nowrap';
        diffBlock.style.textOverflow = 'ellipsis';
        bodyLines.forEach((ansiLine, index) => {
          const plain = ansiLine.replaceAll(ANSI_SGR_RE, '');
          const isMeta = plain.trimStart().startsWith('… ');
          const nodes = spansFromAnsi(ansiLine);
          if (index > 0) {
            diffBlock.append(isMeta ? span('\n', { userSelect: 'none' }) : '\n');
          }
          if (isMeta) {
            for (const part of nodes) {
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
          diffBlock.append(...splitAnsiPrefixUnselectable(nodes, gutterLen));
        });
        wrap.append(diffBlock);
      }
      if (hiddenHint !== undefined) {
        wrap.append(new HintRow(ONE_ROW, {}, ...spansFromAnsi(hiddenHint)).element);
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
          new HintRow(
            { color: themeColor('textDim') },
            { paddingLeft: 5 },
            t({
              en: `… ${String(remaining)} more line${remaining > 1 ? 's' : ''} hidden (ctrl+e to preview)`,
              zh: `… 还有 ${String(remaining)} 行（ctrl+e 预览）`,
            }),
          ).element,
        );
      }
      return [wrap];
    }
    case 'shell': {
      const wrap = new Box();
      if (block.cwd !== undefined && block.cwd.length > 0) {
        wrap.append(
          singleLine(t({ en: `cwd: ${block.cwd}`, zh: `工作目录：${block.cwd}` }), {
            color: themeColor('textDim'),
          }),
        );
      }
      if (block.danger !== undefined) {
        wrap.append(
          multiLine(t({ en: `Dangerous: ${block.danger}`, zh: `高危操作：${block.danger}` }), {
            color: themeColor('error'),
            bold: true,
          }),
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
        span(`${padEndToWidth(t(FILE_OPERATION_LABEL[block.operation]), 5)} `, {
          color: themeColor('accent'),
        }),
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
        span(t({ en: 'search ', zh: '搜索 ' }), { color: themeColor('accent') }),
        span(block.query, { color: themeColor('textStrong') }),
      );
      wrap.append(line);
      if (block.scope !== undefined && block.scope.length > 0) {
        wrap.append(
          singleLine(t({ en: `scope: ${block.scope}`, zh: `范围：${block.scope}` }), {
            color: themeColor('textDim'),
          }),
        );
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
          multiLine(truncateOneLine(block.description, 200), { color: themeColor('textDim') }),
        );
      }
      return [wrap];
    }
    case 'review': {
      const wrap = new Box();
      const cleaned = sanitizeShellOutput(block.detail);
      if (block.title !== undefined) {
        wrap.append(multiLine(block.title, { color: themeColor('warning') }));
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
            ? multiLine(line, { color: themeColor('textStrong') })
            : blankRow(),
        );
      }
      return [wrap];
    }
    case 'background_task': {
      const wrap = new Box();
      wrap.append(
        singleLine(
          t({
            en: `${block.status} ${block.kind} task ${block.task_id}: ${block.description}`,
            zh: `${block.status} ${block.kind} 任务 ${block.task_id}：${block.description}`,
          }),
          { color: themeColor('textStrong') },
        ),
      );
      return [wrap];
    }
    case 'todo': {
      const wrap = new Box();
      for (const item of block.items) {
        wrap.append(
          singleLine(`- [${t(TODO_STATUS_LABEL[item.status])}] ${item.title}`, {
            color: themeColor('textStrong'),
          }),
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

function descriptionRows(choice: ApprovalPanelChoice | undefined, width: number): string[] {
  return choice?.description === undefined || choice.description.length === 0
    ? []
    : wrapTextWithAnsi(choice.description, width);
}

function descriptionAreaHeight(choices: readonly ApprovalPanelChoice[], width: number): number {
  return Math.min(
    DESCRIPTION_AREA_MAX_ROWS,
    Math.max(0, ...choices.map((choice) => descriptionRows(choice, width).length)),
  );
}

function subagentLabel(name: string): string {
  return t({ en: `sub agent · ${name}`, zh: `subagent · ${name}` });
}

function headerFor(toolName: string): string {
  switch (toolName) {
    case 'Bash':
      return t({ en: 'Run this command?', zh: '运行这条命令？' });
    case 'Write':
      return t({ en: 'Write this file?', zh: '写入这个文件？' });
    case 'Edit':
      return t({ en: 'Apply these edits?', zh: '应用这些修改？' });
    case 'TaskStop':
      return t({ en: 'Stop this task?', zh: '停止这个任务？' });
    case 'ExitPlanMode':
      return t({ en: 'Ready to build with this plan?', zh: '按这个计划开始执行？' });
    default:
      return t({ en: `Approve ${toolName}?`, zh: `批准 ${toolName}？` });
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
  readonly choices: Box;
  readonly options: readonly ApprovalOptionDom[];
  readonly descSpacer: Box;
  readonly descArea: Box;
  readonly descLines: readonly TextBlock[];
  readonly hint: KeyHints;
  laidOutWidth: number;
  lastTerminalFocused: boolean;
  renderedPalette: ColorPalette;
  renderedTerminalBg: string;
}

export class ApprovalPanelComponent extends DockInputSection<ApprovalDomElements> {
  private selectedIndex = 0;
  private feedbackMode = false;
  private readonly feedback = new TextField({
    element: () => {
      const input = new DomInput();
      Object.assign(input.style, {
        flexGrow: 1,
        flexBasis: 0,
        minWidth: 6,
        paddingLeft: 2,
        color: themeColor('text'),
      });
      return input;
    },
    legacy: () => legacyInput(() => this.submitFeedback()),
  });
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
    const body = new Box();
    body.style.paddingLeft = 2;
    this.populateDomBody(body);

    const foot = new Box();
    Object.assign(foot.style, { borderBottomStyle: 'solid' });
    this.press.watch(foot);
    const options = this.request.data.choices.map((choice, index) =>
      this.buildChoiceDom(choice, index),
    );
    const choices = new Box();
    choices.style.userSelect = 'none';
    choices.append(...options.map((entry) => entry.container));
    const descSpacer = blankRow();
    const descLines = Array.from({ length: DESCRIPTION_AREA_MAX_ROWS }, () =>
      singleLine('', { color: themeColor('text'), height: 1 }),
    );
    const descArea = new Box();
    Object.assign(descArea.style, { paddingLeft: 2, userSelect: 'none' });
    descArea.append(...descLines);
    const hint = new KeyHints('textDim', { paddingLeft: 2, flexShrink: 0 });
    foot.append(
      blankRow(),
      choices,
      descSpacer,
      descArea,
      blankRow(),
      hint.element,
    );
    bindPanelKeys(foot, (data) => {
      if (!this.handleKey(data)) {
        if (!matchesKey(data, Key.enter)) return false;
        this.submitFeedback();
      }
      this.syncDom(true);
      return true;
    });

    return {
      head: this.buildHead(),
      body,
      foot,
      choices,
      options,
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

  private buildHead(): Box {
    const { tool_name: toolName, environment, subagent, description } = this.request.data;
    const title = singleLine('');
    title.append(
      span('▶ ', { color: themeColor('borderFocus'), bold: true, userSelect: 'none' }),
      span(headerFor(toolName), { color: themeColor('borderFocus'), bold: true }),
    );
    if (environment !== undefined) {
      title.append(span(`  ${environment}`, { color: themeColor('textDim') }));
    }
    if (subagent !== undefined) {
      title.append(span(`  ${subagentLabel(subagent)}`, { color: themeColor('textDim') }));
    }
    const head = new Box();
    Object.assign(head.style, { borderTopStyle: 'solid' });
    head.append(indented(2, title));
    if (this.visibleBlocks().length > 0 || description) head.append(blankRow());
    return head;
  }

  private buildChoiceDom(choice: ApprovalPanelChoice, index: number): ApprovalOptionDom {
    const number = `${String(index + 1)}. `;
    const pointer = span('  ', { color: themeColor('accent'), bold: true });
    const label = new Span();
    label.append(number, choice.label);
    const choiceLine = singleLine('');
    choiceLine.append(pointer, label);
    const normalRow = indented(2, choiceLine);
    this.bindChoicePointer(normalRow, index);

    let inlineDesc: Box | undefined;
    if (choice.description !== undefined && choice.description.length > 0) {
      const description = new TextBlock(choice.description);
      description.style.color = themeColor('textDim');
      inlineDesc = indented(7, description);
    }

    const feedbackRow = new Box();
    Object.assign(feedbackRow.style, { flexDirection: 'row', paddingLeft: 2 });
    feedbackRow.append(
      singleLine(`▶ ${number}${choice.label}`, {
        color: themeColor('accent'),
        bold: true,
        flexShrink: 0,
      }),
    );
    focusOnPress(feedbackRow, this.feedback.element());

    const container = new Box();
    container.append(normalRow, ...(inlineDesc === undefined ? [] : [inlineDesc]), feedbackRow);
    return { container, normalRow, choiceLine, pointer, label, inlineDesc, feedbackRow };
  }

  private bindChoicePointer(row: Box, index: number): void {
    const hover = (event: TuiPointerEvent): void => {
      if (event.buttons !== 0 || !this.isFocused || this.feedbackMode) return;
      if (this.domHoverIndex === index) return;
      this.domHoverIndex = index;
      this.syncDom(false);
    };
    row.addEventListener('pointerenter', hover);
    row.addEventListener('pointermove', hover);
    row.addEventListener('pointerleave', () => {
      if (this.domHoverIndex !== index) return;
      this.domHoverIndex = undefined;
      this.syncDom(false);
    });
    this.press.bind(row, {
      active: () => this.isFocused,
      selectOnHover: () => false,
      shownAt: this.shownAt,
      select: () => {},
      activate: () => {
        this.domHoverIndex = undefined;
        this.clickChoice(index);
        this.syncDom(true);
      },
    });
  }

  private populateDomBody(body: Box): void {
    const blocks = this.visibleBlocks();
    const children: Element[] = [];
    for (const block of blocks) {
      children.push(...buildDisplayBlockElements(block));
    }
    if (this.request.data.description && blocks.every((block) => block.type === 'review')) {
      for (const descLine of this.request.data.description.split('\n')) {
        children.push(
          descLine === '' ? blankRow() : multiLine(descLine, { color: themeColor('textDim') }),
        );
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

    this.syncFrameDom(dom);
    const width = laidOutWidth(dom.foot, dom.laidOutWidth);
    this.syncChoicesDom(dom);
    this.syncDescriptionDom(dom, Math.max(1, width - 2));
    dom.hint.text = this.hintText(width);
    syncControlFocus(
      [{ element: this.feedback.element(), active: this.feedbackMode }],
      moveFocus && this.isFocused,
    );
  }

  private syncFrameDom(dom: ApprovalDomElements): void {
    dom.lastTerminalFocused = this.isTerminalFocused();
    const active = this.isFocused && dom.lastTerminalFocused;
    const borderColor = themeColor(this.isFocused ? 'borderFocus' : 'border');
    dom.head.style.borderColor = borderColor;
    dom.foot.style.borderColor = borderColor;
    fadeUnlessFocused(dom.head, active);
    fadeUnlessFocused(dom.body, active);
    fadeUnlessFocused(dom.foot, active);
  }

  private hoveredChoice(): number | undefined {
    return this.isFocused && !this.feedbackMode ? this.domHoverIndex : undefined;
  }

  private syncChoicesDom(dom: ApprovalDomElements): void {
    const input = this.feedback.element();
    const hovered = this.hoveredChoice();
    dom.options.forEach((option, index) => {
      const isSelected = index === this.selectedIndex;
      const typing = this.feedbackMode && isSelected;
      option.normalRow.hidden = typing;
      option.feedbackRow.hidden = !typing;
      if (option.inlineDesc !== undefined) {
        option.inlineDesc.hidden = this.layout !== undefined || typing;
      }
      if (typing) {
        if (input.parent !== option.feedbackRow) option.feedbackRow.append(input);
        return;
      }
      showText(option.pointer, isSelected ? '▶ ' : '  ');
      Object.assign(option.label.style, {
        color: themeColor(isSelected ? 'accent' : 'textStrong'),
        bold: isSelected,
      });
      option.choiceLine.style.backgroundColor = index === hovered ? HOVER_BG : undefined;
    });
  }

  private syncDescriptionDom(dom: ApprovalDomElements, width: number): void {
    const { choices } = this.request.data;
    const height = this.layout === undefined ? 0 : descriptionAreaHeight(choices, width);
    dom.descSpacer.hidden = height === 0;
    dom.descArea.hidden = height === 0;
    if (height === 0) return;

    const rows = descriptionRows(choices[this.hoveredChoice() ?? this.selectedIndex], width);
    dom.descLines.forEach((line, index) => {
      const row = rows[index] ?? '';
      const isCut = index === height - 1 && rows.length > height;
      line.hidden = index >= height;
      showText(line, isCut ? `${truncateToWidth(row, Math.max(1, width - 1), '')}…` : row);
    });
  }

  private hintText(width: number): string {
    if (!this.isFocused) return t({ en: 'esc back to approval', zh: 'esc 返回审批' });
    if (this.feedbackMode) return t({ en: 'Type feedback · ↵ submit.', zh: '输入反馈 · ↵ 提交。' });
    const canPreview = this.visibleBlocks().some(
      (block) => block.type === 'diff' || block.type === 'file_content',
    );
    const previewHint = canPreview ? t({ en: ' · ctrl+e preview', zh: ' · ctrl+e 预览' }) : '';
    const scrollHint = this.bodyOverflows(width)
      ? t({ en: ' · shift+↑/↓ scroll', zh: ' · shift+↑/↓ 滚动' })
      : '';
    const choiceHint = t({
      en: `↑/↓ select · ${buildNumericHint(this.choiceCount())} choose · ↵ confirm`,
      zh: `↑/↓ 移动 · ${buildNumericHint(this.choiceCount())} 选择 · ↵ 确认`,
    });
    return `${choiceHint}${previewHint}${scrollHint}`;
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

  private submitFeedback(): void {
    this.submit(this.selectedIndex, this.feedback.value);
  }

  handleInput(data: string): void {
    this.hoverIndex = undefined;
    this.domHoverIndex = undefined;
    if (!this.handleKey(data) && this.feedbackMode) this.feedback.legacy().handleInput(data);
    this.syncDom(true);
  }

  private handleKey(data: string): boolean {
    if (
      handleDockKey(data, {
        onFocusUpdates: this.onFocusUpdates,
        onCancel: () => this.onResponse({ response: 'rejected' }),
        onToggleToolOutput: this.onToggleToolOutput,
        onScroll: (lines) => this.scrollByKey(lines),
      })
    ) {
      return true;
    }
    if (matchesKey(data, Key.ctrl('e'))) {
      const previewable = this.findPreviewableBlock();
      if (previewable !== undefined) this.onOpenPreview?.(previewable);
      return true;
    }
    if (matchesKey(data, Key.up)) {
      this.moveSelection(-1);
      return true;
    }
    if (matchesKey(data, Key.down)) {
      this.moveSelection(1);
      return true;
    }
    return !this.feedbackMode && this.handleChoiceKey(data);
  }

  private moveSelection(step: 1 | -1): void {
    const count = this.choiceCount();
    if (count === 0) return;
    this.feedbackMode = false;
    this.selectedIndex = (this.selectedIndex + step + count) % count;
    this.showChoices();
  }

  protected override onPanelCut(): void {
    this.showChoices();
  }

  private showChoices(): void {
    this.dom?.choices.scrollIntoView({ block: 'nearest' });
    this.dom?.options[this.selectedIndex]?.container.scrollIntoView({ block: 'nearest' });
  }

  private handleChoiceKey(data: string): boolean {
    if (matchesKey(data, Key.enter)) {
      this.selectAndSubmit(this.selectedIndex);
      return true;
    }
    const index = Number(decodeKittyPrintable(data) ?? data) - 1;
    if (!Number.isInteger(index) || index < 0 || index >= this.choiceCount()) return false;
    this.selectAndSubmit(index);
    return true;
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
    const { environment, subagent } = this.request.data;
    const lines = [
      currentTheme.fg(this.isFocused ? 'borderFocus' : 'border', '─'.repeat(width)),
      `  ${borderColorBold('▶')} ${borderColorBold(headerFor(this.request.data.tool_name))}` +
        (environment === undefined ? '' : `  ${dim(environment)}`) +
        (subagent === undefined ? '' : `  ${dim(subagentLabel(subagent))}`),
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
    const { data } = this.request;
    const dim = (text: string) => currentTheme.fg('textDim', text);
    const strong = (text: string) => currentTheme.fg('textStrong', text);
    const selectColorBold = (text: string) => currentTheme.boldFg('accent', text);
    const indent = (text: string): string => `  ${text}`;
    const docked = this.layout !== undefined;
    const hoverBackground = this.isFocused && !this.feedbackMode ? currentTheme.hoverBackground() : undefined;
    const hovered = hoverBackground === undefined ? undefined : this.hoverIndex;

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
      const areaHeight = descriptionAreaHeight(data.choices, areaWidth);
      if (areaHeight > 0) {
        const rows = descriptionRows(data.choices[hovered ?? this.selectedIndex], areaWidth);
        lines.push('');
        for (let row = 0; row < areaHeight; row++) {
          const cut = row === areaHeight - 1 && rows.length > areaHeight;
          const text = cut ? `${truncateToWidth(rows[row]!, areaWidth - 1, '')}…` : (rows[row] ?? '');
          lines.push(indent(currentTheme.fg('text', text)));
        }
      }
    }

    lines.push('');
    lines.push(indent(dim(this.hintText(width))));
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
    const input = this.feedback.legacy();
    input.focused = this.isFocused;
    const inputLine = input.render(inputWidth)[0] ?? '> ';
    const inlineInput = inputLine.startsWith('> ') ? inputLine.slice(2) : inputLine;
    return prefix + inlineInput;
  }

  override invalidate(): void {
    super.invalidate();
    this.syncDom(false);
  }
}

function buildNumericHint(count: number): string {
  if (count <= 0) return '↵';
  return Array.from({ length: Math.min(count, 9) }, (_, idx) => String(idx + 1)).join('/');
}
