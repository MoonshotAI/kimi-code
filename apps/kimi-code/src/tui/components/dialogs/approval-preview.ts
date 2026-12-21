import {
  Key,
  matchesKey,
  stripTerminalSequences,
  visibleWidth,
  type Terminal,
  type TuiMouseDispatchResult,
  type TuiMouseEvent,
} from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  ScrollView,
  Span,
  spansFromAnsi,
  TextBlock,
  themeColor,
  type DomComponent,
} from '@moonshot-ai/pi-tui/dom';

import { normalizeCapsLockedCtrl } from '#/tui/components/editor/custom-editor';
import { highlightLines, langFromPath } from '#/tui/components/media/code-highlight';
import { renderDiffLinesClustered } from '#/tui/components/media/diff-preview';
import type { DiffDisplayBlock, FileContentDisplayBlock } from '#/tui/reverse-rpc/types';
import { currentTheme } from '#/tui/theme';
import { printableChar } from '#/tui/utils/printable-key';
import { isSettlingClick } from '#/tui/utils/terminal-focus';

import { showText, singleLine, span, splitAnsiPrefixUnselectable } from './dialog-elements';
import { ElementButtons } from './element-button';
import { unfocusedContainerMouse } from './form-elements';
import {
  fitViewerLine,
  FramedScrollViewer,
  type ViewerFooterItem,
} from './framed-scroll-viewer';

export type ApprovalPreviewBlock = DiffDisplayBlock | FileContentDisplayBlock;

export interface ApprovalPreviewViewerProps {
  readonly block: ApprovalPreviewBlock;
  readonly onClose: () => void;
  readonly requestRender?: () => void;
}

class PreviewScrollView extends ScrollView {
  private readonly onAfterLayout: () => void;

  constructor(onAfterLayout: () => void) {
    super();
    this.onAfterLayout = onAfterLayout;
  }

  protected override afterLayout(contentHeight: number, viewportHeight: number): void {
    super.afterLayout(contentHeight, viewportHeight);
    this.onAfterLayout();
  }
}

interface PreviewDomElements {
  readonly root: Box;
  readonly headerBlock: TextBlock;
  readonly scrollView: PreviewScrollView;
  readonly bodyBlock: TextBlock;
  readonly positionBlock: TextBlock;
  readonly buttons: ElementButtons;
}

export class ApprovalPreviewViewer extends FramedScrollViewer implements DomComponent {
  private readonly props: ApprovalPreviewViewerProps;
  private readonly domShownAt = Date.now();
  private bodyLines: string[];
  private headerTitle: string;
  private dom: PreviewDomElements | undefined;
  private domTotalLines = 0;
  private domLeftFooterWidth = 0;

  constructor(props: ApprovalPreviewViewerProps, terminal: Terminal) {
    super({ terminal, requestRender: props.requestRender });
    this.props = props;
    const built = buildBody(props.block);
    this.bodyLines = built.lines;
    this.headerTitle = built.title;
  }

  override invalidate(): void {
    const built = buildBody(this.props.block);
    this.bodyLines = built.lines;
    this.headerTitle = built.title;
    super.invalidate();
    this.syncDomContent();
  }

  override handleMouse(event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
    if (this.dom?.root.isConnected === true) {
      return unfocusedContainerMouse(this, this.focused, event);
    }
    return super.handleMouse(event);
  }

  override handleInput(data: string): void {
    if (this.dom?.root.isConnected !== true) {
      super.handleInput(data);
      return;
    }
    const normalized = normalizeCapsLockedCtrl(data);
    const printable = printableChar(data);
    if (
      matchesKey(data, Key.escape) ||
      printable === 'q' ||
      printable === 'Q' ||
      matchesKey(normalized, Key.ctrl('e'))
    ) {
      this.props.onClose();
      return;
    }
    const scroll = this.dom.scrollView;
    const visible = Math.max(1, scroll.clientHeight);
    const max = Math.max(0, scroll.scrollHeight - visible);
    const pageStep = Math.max(1, visible - 1);
    if (matchesKey(data, Key.up) || printable === 'k') {
      scroll.scrollTop = Math.max(0, scroll.scrollTop - 1);
      return;
    }
    if (matchesKey(data, Key.down) || printable === 'j') {
      scroll.scrollTop = Math.min(max, scroll.scrollTop + 1);
      return;
    }
    if (
      matchesKey(data, Key.pageUp) ||
      printable === ' ' ||
      matchesKey(data, Key.space) ||
      data === '\u0002' ||
      matchesKey(normalized, Key.ctrl('b'))
    ) {
      scroll.scrollTop = Math.max(0, scroll.scrollTop - pageStep);
      return;
    }
    if (
      matchesKey(data, Key.pageDown) ||
      data === '\u0006' ||
      matchesKey(normalized, Key.ctrl('f'))
    ) {
      scroll.scrollTop = Math.min(max, scroll.scrollTop + pageStep);
      return;
    }
    if (matchesKey(data, Key.home) || printable === 'g') {
      scroll.scrollTop = 0;
      return;
    }
    if (matchesKey(data, Key.end) || printable === 'G') {
      scroll.scrollToBottom();
    }
  }

  [DOM_ELEMENT](): Box {
    if (this.dom === undefined) {
      this.dom = this.createDom();
      this.syncDomContent();
    }
    return this.dom.root;
  }

  protected override handleExtraKey(data: string): boolean {
    if (matchesKey(normalizeCapsLockedCtrl(data), Key.ctrl('e'))) {
      this.props.onClose();
      return true;
    }
    return false;
  }

  protected renderHeaderLine(width: number): string {
    const title = currentTheme.boldFg('primary', ' Preview ');
    return fitViewerLine(title + this.headerTitle, width);
  }

  protected getBodyLines(): readonly string[] {
    return this.bodyLines;
  }

  protected getFooterItems(): readonly ViewerFooterItem[] {
    return [
      { keys: '↑↓', label: 'line' },
      { keys: 'PgUp/PgDn', label: 'page' },
      { keys: 'g/G', label: 'top/bot' },
      { keys: 'Q/Esc/Ctrl+E', label: 'cancel', onClick: () => this.props.onClose() },
    ];
  }

  protected onClose(): void {
    this.props.onClose();
  }

  private createDom(): PreviewDomElements {
    const root = new Box();
    Object.assign(root.style, {
      flexDirection: 'column',
      flexGrow: 1,
      flexBasis: 0,
    });

    const headerBlock = singleLine('', {
      height: 1,
      flexShrink: 0,
      userSelect: 'none',
    });

    const frame = new Box();
    Object.assign(frame.style, {
      flexDirection: 'column',
      flexGrow: 1,
      flexBasis: 0,
      minHeight: 1,
      borderStyle: 'solid',
      borderColor: themeColor('primary'),
      paddingLeft: 1,
      userSelect: 'contain',
    });

    const scrollView = new PreviewScrollView(() => this.syncDomFooter());
    Object.assign(scrollView.style, {
      flexGrow: 1,
      flexBasis: 0,
      overscrollBehavior: 'contain',
    });
    scrollView.addEventListener('scroll', () => this.syncDomFooter());

    const bodyBlock = new TextBlock('');
    Object.assign(bodyBlock.style, {
      textWrap: 'nowrap',
      textOverflow: 'ellipsis',
    });
    scrollView.append(bodyBlock);
    frame.append(scrollView);

    const footerRow = new Box();
    Object.assign(footerRow.style, {
      flexDirection: 'row',
      height: 1,
      flexShrink: 0,
      userSelect: 'none',
    });

    const leftRow = new Box();
    Object.assign(leftRow.style, {
      flexDirection: 'row',
      flexShrink: 1,
      minWidth: 0,
      userSelect: 'none',
    });
    leftRow.append(singleLine(' ', { flexShrink: 0, userSelect: 'none' }));

    let leftWidth = 1;
    const buttons = new ElementButtons({ active: () => this.focused });
    const items = this.getFooterItems();
    items.forEach((item, index) => {
      if (index > 0) {
        leftRow.append(singleLine('  ', { flexShrink: 0, userSelect: 'none' }));
        leftWidth += 2;
      }
      const itemTextWidth = visibleWidth(`${item.keys} ${item.label}`);
      leftWidth += itemTextWidth;
      if (item.onClick === undefined) {
        const passive = singleLine('', { flexShrink: 0, userSelect: 'none' });
        passive.append(
          span(item.keys, { color: themeColor('primary'), bold: true, userSelect: 'none' }),
          ' ',
          span(item.label, { color: themeColor('textMuted'), userSelect: 'none' }),
        );
        leftRow.append(passive);
        return;
      }
      const action = item.onClick;
      const clickable = singleLine('', {
        flexShrink: 0,
        userSelect: 'none',
      });
      clickable.append(
        span(item.keys, { color: themeColor('primary'), bold: true, userSelect: 'none' }),
        ' ',
        span(item.label, { color: themeColor('text'), userSelect: 'none' }),
      );
      buttons.set(`footer:${String(index)}`, clickable, () => {
        if (!isSettlingClick(this.domShownAt)) action();
      });
      leftRow.append(clickable);
    });
    this.domLeftFooterWidth = leftWidth;

    const spacer = new Box();
    Object.assign(spacer.style, {
      flexGrow: 1,
      flexShrink: 1,
      flexBasis: 0,
      minWidth: 0,
      userSelect: 'none',
    });

    const positionBlock = singleLine('', {
      color: themeColor('textMuted'),
      flexShrink: 0,
      userSelect: 'none',
    });
    footerRow.append(leftRow, spacer, positionBlock);

    root.addEventListener('wheel', (event) => {
      if (event.defaultPrevented || event.deltaY === 0) return;
      event.preventDefault();
      const max = Math.max(0, scrollView.scrollHeight - scrollView.clientHeight);
      scrollView.scrollTop = Math.max(0, Math.min(max, scrollView.scrollTop + event.deltaY));
    });

    root.append(headerBlock, frame, footerRow);
    return { root, headerBlock, scrollView, bodyBlock, positionBlock, buttons };
  }

  private syncDomContent(): void {
    const dom = this.dom;
    if (dom === undefined) return;
    const prefix = span(' Preview ', {
      color: themeColor('primary'),
      bold: true,
      userSelect: 'none',
    });
    if (this.props.block.type === 'file_content') {
      dom.headerBlock.replaceChildren(
        prefix,
        span(this.props.block.path, { color: themeColor('textStrong'), userSelect: 'none' }),
      );
      const lang = this.props.block.language ?? langFromPath(this.props.block.path);
      const highlighted = highlightLines(this.props.block.content, lang);
      this.domTotalLines = highlighted.length;
      const nodes: (Span | string)[] = [];
      highlighted.forEach((codeLine, index) => {
        if (index > 0) nodes.push('\n');
        nodes.push(
          span(`${String(index + 1).padStart(4)}  `, {
            color: themeColor('diffGutter'),
            userSelect: 'none',
          }),
          ...spansFromAnsi(codeLine),
        );
      });
      dom.bodyBlock.replaceChildren(...nodes);
    } else {
      dom.headerBlock.replaceChildren(prefix, ...spansFromAnsi(this.headerTitle));
      this.domTotalLines = this.bodyLines.length;
      const nodes: (Span | string)[] = [];
      this.bodyLines.forEach((ansiLine, index) => {
        const plain = stripTerminalSequences(ansiLine);
        const isMeta = plain.trimStart().startsWith('… ');
        if (index > 0) {
          nodes.push(isMeta ? span('\n', { userSelect: 'none' }) : '\n');
        }
        if (isMeta) {
          for (const part of spansFromAnsi(ansiLine)) {
            if (typeof part === 'string') {
              nodes.push(span(part, { userSelect: 'none' }));
            } else {
              part.style.userSelect = 'none';
              nodes.push(part);
            }
          }
          return;
        }
        const gutterMatch = /^(\s*\d+ )/.exec(plain);
        const gutterLen = gutterMatch?.[1]?.length ?? 0;
        nodes.push(...splitAnsiPrefixUnselectable(spansFromAnsi(ansiLine), gutterLen));
      });
      dom.bodyBlock.replaceChildren(...nodes);
    }
    this.syncDomFooter();
  }

  private syncDomFooter(): void {
    const dom = this.dom;
    if (dom === undefined) return;
    dom.buttons.refresh();
    const viewRows = Math.max(
      1,
      dom.scrollView.clientHeight > 0
        ? dom.scrollView.clientHeight
        : Math.max(3, this.terminal.rows) - 4,
    );
    const total = this.domTotalLines;
    const maxScroll = Math.max(0, total - viewRows);
    const clampedTop = Math.max(0, Math.min(dom.scrollView.scrollTop, maxScroll));
    const percent = maxScroll === 0 ? 100 : Math.round((clampedTop / maxScroll) * 100);
    const lineFrom = total === 0 ? 0 : clampedTop + 1;
    const lineTo = Math.min(total, clampedTop + viewRows);
    const position = ` ${String(lineFrom)}-${String(lineTo)} / ${String(total)} (${String(percent)}%) `;
    const rootWidth = dom.root.getBoundingClientRect().width;
    const availableWidth = Math.max(1, rootWidth > 0 ? rootWidth : this.terminal.columns);
    const hidePosition = this.domLeftFooterWidth + 2 + visibleWidth(position) > availableWidth;
    if (dom.positionBlock.hidden !== hidePosition) {
      dom.positionBlock.hidden = hidePosition;
    }
    showText(dom.positionBlock, position);
  }
}

interface BuiltBody {
  lines: string[];
  title: string;
}

function buildBody(block: ApprovalPreviewBlock): BuiltBody {
  if (block.type === 'diff') {
    return buildDiffBody(block);
  }
  return buildFileContentBody(block);
}

function buildDiffBody(block: DiffDisplayBlock): BuiltBody {
  const rendered = renderDiffLinesClustered(
    block.old_text,
    block.new_text,
    block.path,
    {
      contextLines: 3,
      oldStart: block.old_start ?? 1,
      newStart: block.new_start ?? 1,
    },
  );
  const [header = '', ...rest] = rendered;
  return { lines: rest, title: header.replace(/^ +/, '') };
}

function buildFileContentBody(block: FileContentDisplayBlock): BuiltBody {
  const lang = block.language ?? langFromPath(block.path);
  const highlighted = highlightLines(block.content, lang);
  const lines = highlighted.map(
    (line, i) => currentTheme.fg('diffGutter', String(i + 1).padStart(4) + '  ') + line,
  );
  const title = currentTheme.fg('textStrong', block.path);
  return { lines, title };
}
