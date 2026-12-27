import { Key, matchesKey, type Terminal } from '@moonshot-ai/pi-tui';

import {
  highlightLines,
  highlightStyleKey,
  langFromPath,
} from '#/tui/components/media/code-highlight';
import { renderDiffLinesClustered } from '#/tui/components/media/diff-preview';
import { t } from '#/tui/i18n';
import type { DiffDisplayBlock, FileContentDisplayBlock } from '#/tui/reverse-rpc/types';
import { currentTheme, type ColorPalette } from '#/tui/theme';
import { isRenderCacheEnabled } from '#/tui/utils/render-cache';

import {
  fitViewerLine,
  FramedScrollViewer,
  scrollFooterItems,
  type ViewerFooterItem,
} from './framed-scroll-viewer';

export type ApprovalPreviewBlock = DiffDisplayBlock | FileContentDisplayBlock;

export interface ApprovalPreviewViewerProps {
  readonly block: ApprovalPreviewBlock;
  readonly onClose: () => void;
  readonly requestRender?: () => void;
}

export class ApprovalPreviewViewer extends FramedScrollViewer {
  private readonly props: ApprovalPreviewViewerProps;
  private bodyLines: string[];
  private headerTitle: string;
  private renderedPalette: ColorPalette;
  private renderedStyleKey: string;
  private renderedLocale: string;

  constructor(props: ApprovalPreviewViewerProps, terminal: Terminal) {
    super({ terminal, requestRender: props.requestRender });
    this.props = props;
    this.renderedPalette = currentTheme.palette;
    this.renderedStyleKey = highlightStyleKey();
    this.renderedLocale = currentLocaleKey();
    const built = buildBody(props.block);
    this.bodyLines = built.lines;
    this.headerTitle = built.title;
  }

  override invalidate(): void {
    this.syncBody();
    super.invalidate();
  }

  protected override handleExtraKey(data: string): boolean {
    if (matchesKey(data, Key.ctrl('e'))) {
      this.props.onClose();
      return true;
    }
    return false;
  }

  protected renderHeaderLine(width: number): string {
    this.syncBody();
    const title = currentTheme.boldFg('primary', t({ en: ' Preview ', zh: ' 预览 ' }));
    return fitViewerLine(title + this.headerTitle, width);
  }

  protected getBodyLines(): readonly string[] {
    this.syncBody();
    return this.bodyLines;
  }

  private syncBody(): void {
    const nextPalette = currentTheme.palette;
    const nextStyleKey = highlightStyleKey();
    const nextLocale = currentLocaleKey();
    if (
      !isRenderCacheEnabled() ||
      this.renderedPalette !== nextPalette ||
      this.renderedStyleKey !== nextStyleKey ||
      this.renderedLocale !== nextLocale
    ) {
      this.renderedPalette = nextPalette;
      this.renderedStyleKey = nextStyleKey;
      this.renderedLocale = nextLocale;
      const built = buildBody(this.props.block);
      this.bodyLines = built.lines;
      this.headerTitle = built.title;
    }
  }

  protected getFooterItems(): readonly ViewerFooterItem[] {
    return [
      ...scrollFooterItems(),
      {
        keys: 'Q/Esc/Ctrl+E',
        label: t({ en: 'cancel', zh: '关闭' }),
        onClick: () => this.props.onClose(),
      },
    ];
  }

  protected onClose(): void {
    this.props.onClose();
  }
}

function currentLocaleKey(): string {
  return t({ en: 'en', zh: 'zh' });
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
