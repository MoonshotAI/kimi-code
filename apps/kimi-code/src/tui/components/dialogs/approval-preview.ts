/**
 * ApprovalPreviewViewer — full-screen preview of an Edit diff or Write
 * file content for the approval flow.
 *
 * Mounted by `kimi-tui.ts` via the same nested-takeover pattern as
 * `TaskOutputViewer`: the active approval panel is preserved underneath
 * and restored on close. The viewer slices its body from the shared frame, so
 * the per-frame render cost stays in `O(viewport)` even when the underlying
 * diff/content is very large — and the wheel scrolls it, because a takeover
 * viewer that does not answer the pointer is dead to it.
 *
 * File content is highlighted a viewport at a time rather than up front:
 * cli-highlight over a several-thousand-line Write blocks the event loop for
 * around a second, which freezes the whole window the moment Ctrl+E opens a
 * preview. Diff bodies are already styled by `renderDiffLinesClustered`.
 */

import { Key, matchesKey, type Terminal } from '@moonshot-ai/pi-tui';

import { t } from '#/i18n';
import { highlightLinesWindow, langFromPath } from '#/tui/components/media/code-highlight';
import { renderDiffLinesClustered } from '#/tui/components/media/diff-preview';
import type { DiffDisplayBlock, FileContentDisplayBlock } from '#/tui/reverse-rpc/types';
import { currentTheme } from '#/tui/theme';

import {
  fitViewerLine,
  FramedScrollViewer,
  type ViewerFooterItem,
} from './framed-scroll-viewer';

export type ApprovalPreviewBlock = DiffDisplayBlock | FileContentDisplayBlock;

export interface ApprovalPreviewViewerProps {
  readonly block: ApprovalPreviewBlock;
  readonly onClose: () => void;
}

export class ApprovalPreviewViewer extends FramedScrollViewer {
  // The preview owns the transcript search hotkey while it is up, as before.
  readonly ownsViewportSearchKey = true;

  private readonly props: ApprovalPreviewViewerProps;
  /** Body lines: already styled for a diff, raw for file content. */
  private bodyLines: string[];
  /** Styles the visible window of a file-content body, with its gutters. */
  private styleBody: BuiltBody['style'];
  /** Title shown in the header (path + diff stats / "Write" label). */
  private headerTitle: string;

  constructor(props: ApprovalPreviewViewerProps, terminal: Terminal) {
    super({ terminal });
    this.props = props;
    const built = buildBody(props.block);
    this.bodyLines = built.lines;
    this.styleBody = built.style;
    this.headerTitle = built.title;
  }

  override invalidate(): void {
    const built = buildBody(this.props.block);
    this.bodyLines = built.lines;
    this.styleBody = built.style;
    this.headerTitle = built.title;
    super.invalidate();
  }

  protected override handleExtraKey(data: string): boolean {
    if (matchesKey(data, Key.ctrl('e'))) {
      this.props.onClose();
      return true;
    }
    return false;
  }

  protected override renderHeaderLine(width: number): string {
    const title = currentTheme.boldFg('primary', t('tui.dialogs.approvalPreview.title'));
    return fitViewerLine(title + this.headerTitle, width);
  }

  protected override getBodyLines(): readonly string[] {
    return this.bodyLines;
  }

  protected override getBodyWindow(
    start: number,
    count: number,
    _innerWidth: number,
  ): readonly string[] {
    return this.styleBody?.(start, count) ?? this.bodyLines.slice(start, start + count);
  }

  protected override getFooterItems(): readonly ViewerFooterItem[] {
    return [
      { keys: '↑↓', label: t('tui.dialogs.viewer.line') },
      { keys: 'PgUp/PgDn', label: t('tui.dialogs.viewer.page') },
      { keys: 'g/G', label: t('tui.dialogs.viewer.topBottom') },
      {
        keys: 'Q/Esc/Ctrl+E',
        label: t('tui.dialogs.viewer.cancel'),
        onClick: () => {
          this.props.onClose();
        },
      },
    ];
  }

  protected override onClose(): void {
    this.props.onClose();
  }
}

interface BuiltBody {
  /** Raw lines; line count drives scrolling even before anything is styled. */
  lines: string[];
  title: string;
  /** Present when `lines` need per-viewport styling. */
  style?: (start: number, count: number) => string[];
}

function buildBody(block: ApprovalPreviewBlock): BuiltBody {
  if (block.type === 'diff') {
    return buildDiffBody(block);
  }
  return buildFileContentBody(block);
}

function buildDiffBody(block: DiffDisplayBlock): BuiltBody {
  // renderDiffLinesClustered emits a `+N -M path` header on its first line
  // followed by every changed line plus surrounding context. We pull the
  // header out into the viewer chrome so the body is purely scrollable diff
  // content; this also means we don't double-render the path.
  const rendered = renderDiffLinesClustered(block.old_text, block.new_text, block.path, {
    contextLines: 3,
    oldStart: block.old_start ?? 1,
    newStart: block.new_start ?? 1,
  });
  const [header = '', ...rest] = rendered;
  return { lines: rest, title: stripLeadingSpace(header) };
}

function buildFileContentBody(block: FileContentDisplayBlock): BuiltBody {
  const lang = block.language ?? langFromPath(block.path);
  const content = block.content;
  return {
    lines: content.split('\n'),
    title: currentTheme.fg('textStrong', block.path),
    style: (start, count) => {
      const { lines } = highlightLinesWindow(content, lang, start, count);
      return lines.map(
        (line, i) => currentTheme.fg('diffGutter', String(start + i + 1).padStart(4) + '  ') + line,
      );
    },
  };
}

function stripLeadingSpace(s: string): string {
  return s.replace(/^ +/, '');
}
