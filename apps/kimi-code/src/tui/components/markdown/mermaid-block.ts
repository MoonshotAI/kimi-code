import {
  Markdown as PiMarkdown,
  truncateToWidth,
  visibleWidth,
  type MarkdownTheme,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import {
  AnsiComponentElement,
  Box,
  DOM_ELEMENT,
  ScrollView,
  Span,
  TextBlock,
  themeColor,
  withAlpha,
  type DomComponent,
  type Element,
  type TuiPointerEvent,
} from '@moonshot-ai/pi-tui/dom';
import type { MermaidArt } from 'lovely-mermaid';

import { currentTheme, type ColorToken } from '#/tui/theme';
import { POINTER_TEXT_ALPHA } from '#/tui/theme/theme';
import type { KimiMarkdownOptions } from '#/tui/components/markdown/markdown';
import {
  isMarkdownAltScreenActive,
  requestMarkdownRender,
} from '#/tui/utils/markdown-options';
import { copyTextToClipboard } from '#/utils/clipboard/clipboard-text';

import {
  colorMermaidArt,
  COULD_NOT_DRAW_MESSAGE,
  drawMermaid,
  MERMAID_ROLE_STYLES,
  trimmedMermaidSpans,
  undrawnDiagramReason,
  type MermaidDrawResult,
} from './mermaid-art';

const COPIED_REVERT_MS = 1500;

const HOVER_BACKGROUND = withAlpha(themeColor('text'), POINTER_TEXT_ALPHA.hovered);
const PRESSED_BACKGROUND = withAlpha(themeColor('text'), POINTER_TEXT_ALPHA.pressed);

type CopyState = 'idle' | 'copied' | 'failed';

const COPY_STATE_LABEL: Readonly<Record<CopyState, string>> = {
  idle: '[Copy Source]',
  copied: '[Copied]',
  failed: '[Copy failed]',
};

const COPY_STATE_TONE: Readonly<Record<CopyState, ColorToken>> = {
  idle: 'accent',
  copied: 'success',
  failed: 'warning',
};

interface DomShell {
  readonly root: Box;
  readonly domBox: Box;
  readonly legacyView: AnsiComponentElement;
}

type DomBody =
  | { readonly kind: 'art'; readonly scrollView: ScrollView; readonly width: number; readonly rows: number }
  | { readonly kind: 'fallback' };

function buildMermaidArtNodes(art: MermaidArt): (Span | string)[] {
  const nodes: (Span | string)[] = [];
  for (const [lineIndex, spans] of art.styled.entries()) {
    if (lineIndex > 0) nodes.push('\n');
    for (const { text, role } of trimmedMermaidSpans(spans)) {
      if (text === '') continue;
      if (role === 'none') {
        nodes.push(text);
        continue;
      }
      const roleStyle = MERMAID_ROLE_STYLES[role];
      const span = new Span(text);
      span.style.color = themeColor(roleStyle.token);
      if (roleStyle.bold === true) span.style.bold = true;
      nodes.push(span);
    }
  }
  return nodes;
}

export class MermaidBlock implements DomComponent {
  private copyState: CopyState = 'idle';
  private pressed = false;
  private hovered = false;
  private domPressed = false;
  private releaseDomPress: (() => void) | undefined;
  private copyRevertTimer: ReturnType<typeof setTimeout> | undefined;
  private codeMarkdown: PiMarkdown | undefined;
  private drawResult: MermaidDrawResult | undefined;
  private domShell: DomShell | undefined;
  private domBody: DomBody | undefined;
  private copyButton: TextBlock | undefined;
  private layout:
    | {
        width: number;
        copyState: CopyState;
        pressed: boolean;
        showButton: boolean;
        lines: string[];
      }
    | undefined;

  constructor(
    private readonly fenceBody: string,
    private readonly fenceRaw: string,
    private readonly paddingX: number,
    private theme: MarkdownTheme,
    private readonly options: KimiMarkdownOptions,
  ) {}

  matches(fenceBody: string, fenceRaw: string): boolean {
    return this.fenceBody === fenceBody && this.fenceRaw === fenceRaw;
  }

  setTheme(theme: MarkdownTheme): void {
    this.theme = theme;
    this.layout = undefined;
    if (this.codeMarkdown !== undefined) {
      this.codeMarkdown.setTheme(theme);
      if (this.domBody?.kind === 'fallback') this.codeMarkdown[DOM_ELEMENT]();
    }
  }

  invalidate(): void {
    this.layout = undefined;
    this.drawResult = undefined;
    if (this.codeMarkdown !== undefined) {
      this.codeMarkdown.invalidate();
      if (this.domBody?.kind === 'fallback') this.codeMarkdown[DOM_ELEMENT]();
    }
  }

  [DOM_ELEMENT](): Box {
    if (this.domShell === undefined) {
      const root = new Box();
      const domBox = new Box();
      domBox.style.paddingLeft = this.paddingX;
      domBox.style.paddingRight = this.paddingX;
      domBox.hidden = true;
      const legacyView = new AnsiComponentElement(this);
      const shell: DomShell = { root, domBox, legacyView };
      const probe = new AnsiComponentElement({
        render: (width) => {
          this.syncElement(shell, width);
          return [];
        },
        invalidate: () => {},
      });
      root.append(probe, domBox, legacyView);
      this.domShell = shell;
    }
    return this.domShell.root;
  }

  render(width: number): string[] {
    const showButton = this.showsCopyButton();
    if (
      this.layout !== undefined &&
      this.layout.width === width &&
      this.layout.copyState === this.copyState &&
      this.layout.pressed === this.pressed &&
      this.layout.showButton === showButton
    ) {
      return this.layout.lines;
    }

    const contentWidth = Math.max(1, width - this.paddingX * 2);
    const content: string[] = [];
    const draw = this.draw();
    if (draw.status === 'ok' && draw.art !== null && draw.art.width <= contentWidth) {
      content.push(...colorMermaidArt(draw.art));
    } else {
      const reason =
        draw.status === 'error'
          ? COULD_NOT_DRAW_MESSAGE
          : draw.art !== null
            ? `mermaid diagram too wide to render (needs ${draw.art.width} columns)`
            : undrawnDiagramReason(this.fenceBody);
      content.push(currentTheme.fg('warning', truncateToWidth(reason, contentWidth, '…')));
      this.codeMarkdown ??= new PiMarkdown(this.fenceRaw, 0, 0, this.theme, undefined, this.options);
      content.push(...this.codeMarkdown.render(contentWidth));
    }
    if (showButton) {
      const label = truncateToWidth(COPY_STATE_LABEL[this.copyState], contentWidth, '…');
      content.push(this.styledCopyLabel(label));
    }

    const leftMargin = ' '.repeat(this.paddingX);
    const rightMargin = ' '.repeat(this.paddingX);
    const lines = content.map((line) => {
      const withMargins = leftMargin + line + rightMargin;
      return withMargins + ' '.repeat(Math.max(0, width - visibleWidth(withMargins)));
    });
    this.layout = { width, copyState: this.copyState, pressed: this.pressed, showButton, lines };
    return lines;
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (!this.showsCopyButton()) return undefined;
    const lines = this.render(event.width);
    if (lines.length === 0) return undefined;
    const label = truncateToWidth(
      COPY_STATE_LABEL[this.copyState],
      Math.max(1, event.width - this.paddingX * 2),
      '…',
    );
    const x = event.x - this.paddingX;
    const onLabel = event.y === lines.length - 1 && x >= 0 && x < visibleWidth(label);

    if (event.type === 'press') {
      if (!onLabel || event.button !== 'left') return undefined;
      this.pressed = true;
      this.options.onVisualStateChange?.();
      return { capture: true, render: true };
    }
    if (event.type === 'drag') {
      return this.pressed ? { handled: true } : undefined;
    }
    if (event.type === 'release') {
      if (!this.pressed) return undefined;
      this.pressed = false;
      this.options.onVisualStateChange?.();
      if (onLabel) this.copySource();
      return { handled: true, render: true };
    }
    return undefined;
  }

  private draw(): MermaidDrawResult {
    return (this.drawResult ??= drawMermaid(this.fenceBody));
  }

  private syncElement({ root, domBox, legacyView }: DomShell, width: number): void {
    if (!root.isConnected) {
      if (!domBox.hidden) domBox.hidden = true;
      if (legacyView.hidden) legacyView.hidden = false;
      return;
    }
    this.ensureDomContent(domBox);
    if (!legacyView.hidden) legacyView.hidden = true;
    if (domBox.hidden) domBox.hidden = false;
    if (this.domBody?.kind === 'art') {
      const contentWidth = Math.max(1, width - this.paddingX * 2);
      const scrollbarRow = this.domBody.rows > 0 && this.domBody.width > contentWidth ? 1 : 0;
      const nextHeight = this.domBody.rows + scrollbarRow;
      if (this.domBody.scrollView.style.height !== nextHeight) {
        this.domBody.scrollView.style.height = nextHeight;
      }
    }
  }

  private ensureDomContent(domBox: Box): void {
    if (this.domBody !== undefined) return;
    const draw = this.draw();
    const children: Element[] = [];
    if (draw.status === 'ok' && draw.art !== null) {
      const scrollView = new ScrollView();
      Object.assign(scrollView.style, { overflowX: 'auto', overflowY: 'hidden' });
      const artBlock = new TextBlock();
      Object.assign(artBlock.style, {
        textWrap: 'nowrap',
        width: Math.max(1, draw.art.width),
      });
      artBlock.append(...buildMermaidArtNodes(draw.art));
      scrollView.append(artBlock);
      children.push(scrollView);
      this.domBody = {
        kind: 'art',
        scrollView,
        width: draw.art.width,
        rows: draw.art.styled.length,
      };
    } else {
      const reason =
        draw.status === 'error' ? COULD_NOT_DRAW_MESSAGE : undrawnDiagramReason(this.fenceBody);
      const warning = new TextBlock(reason);
      Object.assign(warning.style, {
        color: themeColor('warning'),
        textWrap: 'nowrap',
        textOverflow: 'ellipsis',
      });
      this.codeMarkdown ??= new PiMarkdown(this.fenceRaw, 0, 0, this.theme, undefined, this.options);
      children.push(warning, this.codeMarkdown[DOM_ELEMENT]());
      this.domBody = { kind: 'fallback' };
    }
    if (this.options.copySource === true) {
      children.push(this.buildCopyRow());
    }
    domBox.replaceChildren(...children);
  }

  private buildCopyRow(): Box {
    const row = new Box();
    Object.assign(row.style, { flexDirection: 'row', userSelect: 'none' });
    const button = new TextBlock(COPY_STATE_LABEL[this.copyState]);
    Object.assign(button.style, {
      userSelect: 'none',
      textWrap: 'nowrap',
      textOverflow: 'ellipsis',
      cursor: 'pointer',
    });
    button.addEventListener('pointerenter', () => {
      this.hovered = true;
      this.updateCopyButton();
    });
    button.addEventListener('pointerleave', () => {
      this.hovered = false;
      this.updateCopyButton();
    });
    button.addEventListener('pointermove', (event: TuiPointerEvent) => {
      if (this.domPressed && (event.buttons & 1) === 0) this.endDomPress();
    });
    button.addEventListener('pointerdown', (event: TuiPointerEvent) => {
      if (event.button !== 'left') return;
      event.preventDefault();
      event.stopPropagation();
      this.startDomPress(button);
    });
    button.addEventListener('click', (event: TuiPointerEvent) => {
      event.preventDefault();
      event.stopPropagation();
      this.copySource();
    });
    this.copyButton = button;
    this.updateCopyButton();
    row.append(button);
    return row;
  }

  private startDomPress(button: Element): void {
    this.releaseDomPress?.();
    this.domPressed = true;
    this.hovered = true;
    let root: Element = button;
    while (root.parent !== null) root = root.parent;
    const onRelease = (): void => {
      this.endDomPress();
    };
    root.addEventListener('pointerup', onRelease, { capture: true, once: true });
    this.releaseDomPress = () => root.removeEventListener('pointerup', onRelease, { capture: true });
    this.updateCopyButton();
  }

  private endDomPress(): void {
    this.releaseDomPress?.();
    this.releaseDomPress = undefined;
    if (!this.domPressed) return;
    this.domPressed = false;
    this.updateCopyButton();
  }

  private updateCopyButton(): void {
    const button = this.copyButton;
    if (button === undefined) return;
    button.textContent = COPY_STATE_LABEL[this.copyState];
    const pressedLook = this.domPressed && this.hovered;
    button.style.color = themeColor(COPY_STATE_TONE[this.copyState]);
    button.style.backgroundColor = pressedLook
      ? PRESSED_BACKGROUND
      : this.hovered
        ? HOVER_BACKGROUND
        : undefined;
    button.style.bold = pressedLook || undefined;
  }

  private showsCopyButton(): boolean {
    return this.options.copySource === true && isMarkdownAltScreenActive();
  }

  private styledCopyLabel(label: string): string {
    const tone = COPY_STATE_TONE[this.copyState];
    return this.copyState === 'idle' && this.pressed
      ? currentTheme.boldFg(tone, label)
      : currentTheme.fg(tone, label);
  }

  private setCopyState(state: CopyState): void {
    this.copyState = state;
    this.updateCopyButton();
    this.options.onVisualStateChange?.();
    requestMarkdownRender();
  }

  private copySource(): void {
    void copyTextToClipboard(this.fenceBody).then(
      () => {
        if (this.copyRevertTimer !== undefined) clearTimeout(this.copyRevertTimer);
        this.setCopyState('copied');
        this.copyRevertTimer = setTimeout(() => {
          this.copyRevertTimer = undefined;
          this.setCopyState('idle');
        }, COPIED_REVERT_MS);
        this.copyRevertTimer.unref?.();
      },
      () => {
        if (this.copyRevertTimer !== undefined) {
          clearTimeout(this.copyRevertTimer);
          this.copyRevertTimer = undefined;
        }
        this.setCopyState('failed');
      },
    );
  }
}
