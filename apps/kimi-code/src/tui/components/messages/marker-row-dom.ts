import { Container, Spacer, Text, visibleWidth } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  Span,
  TextBlock,
  themeColor,
  type AlphaColor,
  type DomComponent,
  type Element,
} from '@moonshot-ai/pi-tui/dom';

import { STATUS_BULLET } from '#/tui/constant/symbols';
import { currentTheme, type ColorToken } from '#/tui/theme';
import type { PointerLook } from '#/tui/theme/theme';
import { PlainClicks } from '#/tui/utils/plain-click';
import { bindPointerLook, POINTER_BACKGROUNDS } from './truncated-header-line';

const ARGS_PREVIEW_MAX = 200;

export interface MarkerContentDom {
  readonly root: Box;
  readonly markerBlock: TextBlock;
  readonly content: Box;
}

export function createMarkerContentDom(options?: {
  readonly paddingTop?: number;
  readonly paddingLeft?: number;
  readonly markerWidth?: number;
}): MarkerContentDom {
  const root = new Box();
  Object.assign(root.style, {
    flexDirection: 'row',
    paddingTop: options?.paddingTop ?? 1,
    paddingLeft: options?.paddingLeft,
  });
  const markerBlock = new TextBlock();
  Object.assign(markerBlock.style, {
    width: options?.markerWidth ?? visibleWidth(STATUS_BULLET),
    flexShrink: 0,
    textWrap: 'nowrap',
    userSelect: 'none',
  });
  const content = new Box();
  Object.assign(content.style, { flexGrow: 1, flexBasis: 0 });
  root.append(markerBlock, content);
  return { root, markerBlock, content };
}

export function createSimpleMarkerLineDom(
  marker: string,
  label: string,
  token: ColorToken,
  options?: { readonly bold?: boolean; readonly nowrap?: boolean },
): Box {
  const { root, markerBlock, content } = createMarkerContentDom({
    markerWidth: visibleWidth(marker),
  });
  const bold = options?.bold === true;
  Object.assign(markerBlock.style, {
    color: themeColor(token),
    bold: bold ? true : undefined,
  });
  markerBlock.textContent = marker;

  const textBlock = new TextBlock(label);
  Object.assign(textBlock.style, {
    color: themeColor(token),
    bold: bold ? true : undefined,
    textWrap: options?.nowrap === true ? 'nowrap' : 'wrap',
    textOverflow: options?.nowrap === true ? 'ellipsis' : undefined,
  });
  content.append(textBlock);
  return root;
}

export interface ActivationInvocationView {
  readonly element: Box;
  renderHeaderAnsi(): string;
  renderPreviewAnsi(): string | undefined;
}

function formatArgsPreview(args: string | undefined): string | undefined {
  const trimmed = args?.trim() ?? '';
  if (trimmed.length === 0) return undefined;
  return trimmed.length > ARGS_PREVIEW_MAX ? `${trimmed.slice(0, ARGS_PREVIEW_MAX)}…` : trimmed;
}

export function createActivationInvocationView(
  actionLabel: string,
  targetName: string,
  args: string | undefined,
): ActivationInvocationView {
  const root = new Box();
  root.style.paddingTop = 1;

  const headBlock = new TextBlock();
  const arrowSpan = new Span('▶ ');
  Object.assign(arrowSpan.style, {
    color: themeColor('primary'),
    bold: true,
    userSelect: 'none',
  });
  const actionSpan = new Span(actionLabel);
  Object.assign(actionSpan.style, {
    color: themeColor('primary'),
    bold: true,
  });
  const targetSpan = new Span(targetName);
  Object.assign(targetSpan.style, {
    color: themeColor('roleUser'),
    bold: true,
  });
  headBlock.append(arrowSpan, actionSpan, targetSpan);
  root.append(headBlock);

  const preview = formatArgsPreview(args);
  if (preview !== undefined) {
    const previewBox = new Box();
    previewBox.style.paddingLeft = 2;
    const previewBlock = new TextBlock(preview);
    previewBlock.style.color = themeColor('textDim');
    previewBox.append(previewBlock);
    root.append(previewBox);
  }

  return {
    element: root,
    renderHeaderAnsi: () =>
      currentTheme.boldFg('primary', `▶ ${actionLabel}`) +
      currentTheme.boldFg('roleUser', targetName),
    renderPreviewAnsi: () =>
      preview === undefined ? undefined : `  ${currentTheme.fg('textDim', preview)}`,
  };
}

export class ActivationInvocationContainer extends Container implements DomComponent {
  private readonly headText: Text;
  private readonly previewText?: Text;
  private readonly view: ActivationInvocationView;

  constructor(actionLabel: string, targetName: string, args?: string) {
    super();
    this.view = createActivationInvocationView(actionLabel, targetName, args);
    this.addChild(new Spacer(1));
    this.headText = new Text(this.view.renderHeaderAnsi(), 0, 0);
    this.addChild(this.headText);
    const preview = this.view.renderPreviewAnsi();
    if (preview !== undefined) {
      this.previewText = new Text(preview, 0, 0);
      this.addChild(this.previewText);
    }
  }

  [DOM_ELEMENT](): Box {
    return this.view.element;
  }

  override invalidate(): void {
    this.headText.setText(this.view.renderHeaderAnsi());
    const preview = this.view.renderPreviewAnsi();
    if (this.previewText !== undefined && preview !== undefined) {
      this.previewText.setText(preview);
    }
    super.invalidate();
  }
}

export function bindInteractiveRow(
  target: Element,
  options: {
    readonly isEnabled?: () => boolean;
    readonly isSelecting?: () => boolean;
    readonly onActivate: () => void;
    readonly onLook: (background: AlphaColor | undefined) => void;
  },
): () => void {
  let currentLook: PointerLook | undefined;
  const enabled = (): boolean => options.isEnabled?.() ?? true;
  const syncLook = (): void => {
    const active = enabled();
    target.style.cursor = active ? 'pointer' : undefined;
    options.onLook(
      active && currentLook !== undefined ? POINTER_BACKGROUNDS[currentLook] : undefined,
    );
  };
  const clicks = new PlainClicks(() => options.isSelecting?.() === true);
  clicks.watch(target);
  bindPointerLook(target, (look) => {
    currentLook = look;
    syncLook();
  });
  target.addEventListener('click', (event) => {
    if (event.defaultPrevented || !enabled() || !clicks.accepts(event)) return;
    options.onActivate();
    event.preventDefault();
  });
  syncLook();
  return syncLook;
}
