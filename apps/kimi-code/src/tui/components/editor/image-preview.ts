import type { Component, TuiDomScreen } from '@moonshot-ai/pi-tui';
import { Image, Popover, spansFromAnsi } from '@moonshot-ai/pi-tui/dom';

import { currentTheme } from '#/tui/theme';
import type { ImageAttachmentStore } from '#/tui/utils/image-attachment-store';
import { findMediaPlaceholders } from '#/tui/utils/image-placeholder';

import type { CustomEditor } from './custom-editor';
import { editorFrame } from './editor-frame';

const MAX_COLUMNS = 40;
const MAX_ROWS = 11;

interface TextPosition {
  readonly line: number;
  readonly col: number;
}

export interface ImageMarker {
  readonly id: number;
  readonly line: number;
  readonly start: number;
  readonly end: number;
}

export function previewedMarker(input: {
  readonly lines: readonly string[];
  readonly caret: TextPosition;
  readonly pastedText: string | undefined;
}): ImageMarker | undefined {
  const { lines, caret } = input;
  const atCaret = imageMarkers(lines[caret.line] ?? '', caret.line).find(
    (marker) => marker.start <= caret.col && caret.col <= marker.end,
  );
  if (atCaret !== undefined) return atCaret;
  const pasted = imageMarkers(input.pastedText ?? '', 0)[0];
  if (pasted === undefined) return undefined;
  return lines.flatMap((text, line) => imageMarkers(text, line)).find((marker) => marker.id === pasted.id);
}

function imageMarkers(text: string, line: number): ImageMarker[] {
  return findMediaPlaceholders(text)
    .filter((placeholder) => placeholder.kind === 'image')
    .map(({ id, start, end }) => ({ id, line, start, end }));
}

export class ImagePreview {
  private readonly host: TuiDomScreen;
  private readonly editor: CustomEditor;
  private readonly anchor: Component;
  private readonly attachments: ImageAttachmentStore;
  private readonly popover = new Popover();
  private readonly image = new Image();
  private readonly sources = new WeakMap<Uint8Array, `data:${string}`>();
  private readonly disposeEffect: () => void;
  private shown: ImageMarker | undefined;
  private dismissed: number | undefined;

  constructor(
    host: TuiDomScreen,
    editor: CustomEditor,
    anchor: Component,
    attachments: ImageAttachmentStore,
  ) {
    this.host = host;
    this.editor = editor;
    this.anchor = anchor;
    this.attachments = attachments;
    this.popover.anchor = { getBoundingClientRect: () => editorFrame(host, anchor) };
    this.popover.placement = 'top-start';
    this.popover.closeOnOutsideClick = true;
    this.popover.style.borderStyle = 'rounded';
    this.popover.append(this.image);
    this.popover.addEventListener('cancel', () => {
      this.dismissed = this.shown?.id;
    });
    host.document.root.append(this.popover);
    editor.onClick = () => {
      if (this.dismissed === undefined) return;
      this.dismissed = undefined;
      host.requestRender();
    };
    this.disposeEffect = host.addLayoutEffect(() => {
      if (this.sync()) host.requestRender();
    });
  }

  dispose(): void {
    this.disposeEffect();
    this.editor.onClick = undefined;
    this.popover.remove();
  }

  private sync(): boolean {
    const { editor } = this;
    const marker = previewedMarker({
      lines: editor.getLines(),
      caret: editor.getCursor(),
      pastedText: editor.pastedText,
    });
    if (marker?.id !== this.dismissed) this.dismissed = undefined;
    const attachment = marker === undefined ? undefined : this.attachments.get(marker.id);
    const frame = editorFrame(this.host, this.anchor);
    const menuOpen = (editor.getAutocompleteList()?.suggestions.length ?? 0) > 0;
    if (
      marker === undefined ||
      marker.id === this.dismissed ||
      attachment?.kind !== 'image' ||
      !editor.focused ||
      menuOpen ||
      frame === null ||
      frame.y < 3
    ) {
      return this.hide();
    }
    this.image.src = this.sourceOf(attachment.bytes, attachment.mime);
    if (this.image.naturalWidth === 0) return this.hide();
    Object.assign(this.image.style, { maxWidth: MAX_COLUMNS, maxHeight: Math.min(MAX_ROWS, frame.y - 2) });
    Object.assign(this.popover.style, {
      left: editor.cellAt(marker.line, marker.start)?.x ?? 0,
      borderColor: borderColor(),
    });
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

  private sourceOf(bytes: Uint8Array, mime: string): `data:${string}` {
    let source = this.sources.get(bytes);
    if (source === undefined) {
      source = `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
      this.sources.set(bytes, source);
    }
    return source;
  }
}

function borderColor() {
  const [node] = spansFromAnsi(currentTheme.fg('border', 'x'));
  return node === undefined || typeof node === 'string' ? undefined : node.style.color;
}
