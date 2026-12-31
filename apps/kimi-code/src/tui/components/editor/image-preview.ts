import type { TuiDomScreen } from '@moonshot-ai/pi-tui';
import { DOM_ELEMENT, Image, Popover } from '@moonshot-ai/pi-tui/dom';

import { imageSource, type ImageAttachmentStore } from '#/tui/utils/image-attachment-store';
import { findMediaPlaceholders } from '#/tui/utils/image-placeholder';

import type { Composer } from './composer';
import { COMPOSER_COLORS } from './composer-view';
import type { TextPoint } from './prompt-input';
import { offsetOf } from './prompt-text';

const MAX_COLUMNS = 40;
const MAX_ROWS = 11;

export interface ImageMarker {
  readonly id: number;
  readonly line: number;
  readonly start: number;
  readonly end: number;
}

export function previewedMarker(input: {
  readonly lines: readonly string[];
  readonly caret: TextPoint;
  readonly pastedText: string | undefined;
}): ImageMarker | undefined {
  const { lines, caret } = input;
  const atCaret = imageMarkers(lines[caret.line] ?? '', caret.line).find(
    (marker) => marker.start <= caret.col && caret.col <= marker.end,
  );
  if (atCaret !== undefined) return atCaret;
  const pasted = imageMarkers(input.pastedText ?? '', 0)[0];
  if (pasted === undefined) return undefined;
  return lines
    .flatMap((text, line) => imageMarkers(text, line))
    .find((marker) => marker.id === pasted.id);
}

function imageMarkers(text: string, line: number): ImageMarker[] {
  return findMediaPlaceholders(text)
    .filter((placeholder) => placeholder.kind === 'image')
    .map(({ id, start, end }) => ({ id, line, start, end }));
}

export class ImagePreview {
  private readonly composer: Composer;
  private readonly attachments: ImageAttachmentStore;
  private readonly popover = new Popover();
  private readonly image = new Image();
  private readonly disposeEffect: () => void;
  private shown: ImageMarker | undefined;
  private dismissed: number | undefined;

  constructor(
    host: TuiDomScreen,
    composer: Composer,
    attachments: ImageAttachmentStore,
  ) {
    this.composer = composer;
    this.attachments = attachments;
    this.popover.anchor = composer[DOM_ELEMENT]();
    this.popover.placement = 'top-start';
    this.popover.closeOnOutsideClick = true;
    Object.assign(this.popover.style, {
      borderStyle: 'rounded',
      borderColor: COMPOSER_COLORS.border,
    });
    this.popover.append(this.image);
    this.popover.addEventListener('cancel', () => {
      this.dismissed = this.shown?.id;
    });
    host.document.root.append(this.popover);
    composer[DOM_ELEMENT]().addEventListener('click', ({ button }) => {
      if (button !== 'left' || this.dismissed === undefined) return;
      this.dismissed = undefined;
      host.requestRender();
    });
    this.disposeEffect = host.addLayoutEffect(() => {
      if (this.sync()) host.requestRender();
    });
  }

  dispose(): void {
    this.disposeEffect();
    this.popover.remove();
  }

  private markerLeft(
    lines: readonly string[],
    marker: ImageMarker,
    frameX: number,
  ): number | undefined {
    const { textArea } = this.composer;
    const { y: top, height } = textArea.getBoundingClientRect();
    const row = textArea
      .createValueRange(
        offsetOf(lines, { line: marker.line, col: marker.start }),
        offsetOf(lines, { line: marker.line, col: marker.end }),
      )
      .getClientRects()
      .find(({ y }) => y >= top && y < top + height);
    return row === undefined ? undefined : Math.max(0, row.x - frameX);
  }

  private sync(): boolean {
    const { composer } = this;
    const lines = composer.getLines();
    const marker = previewedMarker({
      lines,
      caret: composer.getCursor(),
      pastedText: composer.pastedText,
    });
    if (marker?.id !== this.dismissed) this.dismissed = undefined;
    const attachment = marker === undefined ? undefined : this.attachments.get(marker.id);
    const frame = composer[DOM_ELEMENT]().getBoundingClientRect();
    const menuOpen = (composer.getAutocompleteList()?.suggestions.length ?? 0) > 0;
    if (
      marker === undefined ||
      marker.id === this.dismissed ||
      attachment?.kind !== 'image' ||
      !composer.focused ||
      menuOpen ||
      frame.y < 3
    ) {
      return this.hide();
    }
    const left = this.markerLeft(lines, marker, frame.x);
    if (left === undefined) return this.hide();
    this.image.src = imageSource(attachment);
    if (this.image.naturalWidth === 0) return this.hide();
    Object.assign(this.image.style, {
      maxWidth: MAX_COLUMNS,
      maxHeight: Math.min(MAX_ROWS, frame.y - 2),
    });
    this.popover.style.left = left;
    this.shown = marker;
    if (this.popover.open) return false;
    this.popover.show();
    return true;
  }

  private hide(): boolean {
    this.shown = undefined;
    if (!this.popover.open) return false;
    this.popover.close();
    return true;
  }
}
