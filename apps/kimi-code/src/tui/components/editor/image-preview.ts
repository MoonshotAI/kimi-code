import { DOM_ELEMENT, Image, Popover, type TextArea } from '@moonshot-ai/pi-tui/dom';

import { imageSource, type ImageAttachmentStore } from '#/tui/utils/image-attachment-store';
import { findMediaPlaceholders } from '#/tui/utils/image-placeholder';

import type { Composer } from './composer';
import { COMPOSER_COLORS, followComposerView } from './composer-view';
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

export interface ImagePreviewOptions {
  composer?: Composer | null;
  attachments?: Pick<ImageAttachmentStore, 'get'> | null;
}

export class ImagePreview extends Popover {
  readonly #image = new Image();
  #composer: Composer | null = null;
  #attachments: Pick<ImageAttachmentStore, 'get'> | null = null;
  #abort: AbortController | null = null;
  #shown: ImageMarker | undefined;
  #dismissed: number | undefined;

  constructor(options: ImagePreviewOptions = {}) {
    super();

    this.placement = 'top-start';
    this.closeOnOutsideClick = true;
    this.style.borderStyle = 'rounded';
    this.style.borderColor = COMPOSER_COLORS.border;
    this.#image.style.maxWidth = MAX_COLUMNS;
    this.append(this.#image);
    this.addEventListener('cancel', () => {
      this.#dismissed = this.#shown?.id;
    });

    this.attachments = options.attachments ?? null;
    this.composer = options.composer ?? null;
  }

  get composer(): Composer | null {
    return this.#composer;
  }

  set composer(value: Composer | null) {
    if (value === this.#composer) return;
    this.#composer = value;
    this.#dismissed = undefined;
    this.anchor = value?.[DOM_ELEMENT]() ?? null;
    if (!this.isConnected) return;
    this.#followComposer();
    this.#sync();
  }

  get attachments(): Pick<ImageAttachmentStore, 'get'> | null {
    return this.#attachments;
  }

  set attachments(value: Pick<ImageAttachmentStore, 'get'> | null) {
    this.#attachments = value;
    if (this.isConnected) this.#sync();
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.#followComposer();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#abort?.abort();
    this.#abort = null;
  }

  #followComposer(): void {
    this.#abort?.abort();
    this.#abort = null;
    if (this.#composer === null) return;
    this.#abort = new AbortController();
    const { signal } = this.#abort;
    const view = this.#composer[DOM_ELEMENT]();
    followComposerView(view, () => this.#sync(), signal);
    view.addEventListener(
      'click',
      ({ button }) => {
        if (button !== 'left' || this.#dismissed === undefined) return;
        this.#dismissed = undefined;
        this.#sync();
      },
      { signal },
    );
  }

  #sync(): void {
    const composer = this.#composer;
    if (composer === null) {
      this.#hide();
      return;
    }
    const lines = composer.getLines();
    const marker = previewedMarker({
      lines,
      caret: composer.getCursor(),
      pastedText: composer.pastedText,
    });
    if (marker?.id !== this.#dismissed) this.#dismissed = undefined;
    const attachment = marker === undefined ? undefined : this.#attachments?.get(marker.id);
    const view = composer[DOM_ELEMENT]();
    const menuOpen = (composer.getAutocompleteList()?.suggestions.length ?? 0) > 0;
    if (
      marker === undefined ||
      marker.id === this.#dismissed ||
      attachment?.kind !== 'image' ||
      !composer.focused ||
      !view.isConnected ||
      menuOpen
    ) {
      this.#hide();
      return;
    }
    const frame = view.getBoundingClientRect();
    if (frame.y < 3) {
      this.#hide();
      return;
    }
    const left = markerLeft(composer.textArea, lines, marker, frame.x);
    if (left === undefined) {
      this.#hide();
      return;
    }
    this.#image.src = imageSource(attachment);
    if (this.#image.naturalWidth === 0) {
      this.#hide();
      return;
    }
    this.#image.style.maxHeight = Math.min(MAX_ROWS, frame.y - 2);
    this.style.left = left;
    this.#shown = marker;
    if (!this.open) this.show();
  }

  #hide(): void {
    this.#shown = undefined;
    if (this.open) this.close();
  }
}

function markerLeft(
  textArea: TextArea,
  lines: readonly string[],
  marker: ImageMarker,
  frameX: number,
): number | undefined {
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
