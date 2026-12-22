import { visibleWidth, wrapTextWithAnsi, type Component } from '@moonshot-ai/pi-tui';
import {
  AnsiComponentElement,
  Box,
  DOM_ELEMENT,
  type DomComponent,
  type Element,
  Image,
  spansFromAnsi,
  TextBlock,
  themeColor,
} from '@moonshot-ai/pi-tui/dom';

import { ImageThumbnail } from '#/tui/components/media/image-thumbnail';
import { USER_MESSAGE_BULLET } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';
import { imageSource, type ImageAttachment } from '#/tui/utils/image-attachment-store';
import { findInlineSkillTokens } from '#/tui/utils/inline-skill-tokens';
import { renderMessageLines } from '#/tui/utils/message-lines';
import { markOsc133Zone } from '#/tui/utils/osc133';
import { WidthRenderCache } from '#/tui/utils/render-cache';

const MAX_IMAGE_COLUMNS = 40;
const MAX_IMAGE_ROWS = 12;

export function firstContentLineIndex(lines: string[]): number {
  let first = 0;
  while (first < lines.length && lines[first]!.trim() === '') first++;
  return first;
}

export function userMessageLineHeights(text: string, width: number, bullet?: string): number[] {
  const marker = bullet ?? USER_MESSAGE_BULLET;
  const contentWidth = Math.max(1, width - visibleWidth(marker));
  const lines = text.split(/\r?\n/);
  return lines
    .slice(firstContentLineIndex(lines))
    .map((line) => wrapTextWithAnsi(line.replaceAll('\t', '   '), contentWidth).length);
}

interface MessageTree {
  readonly element: Box;
  readonly markerBlock: TextBlock;
  readonly body: TextBlock;
  readonly renderCache: WidthRenderCache;
}

export class UserMessageComponent implements DomComponent {
  private text: string;
  private readonly marker: string;
  private readonly skillNames?: readonly string[];
  private readonly attachments: readonly ImageAttachment[];
  private steerPending: boolean;
  private thumbnails: readonly ImageThumbnail[] = [];
  private domTree: MessageTree | undefined;
  private lineTree: MessageTree | undefined;

  constructor(
    text: string,
    images?: ImageAttachment[],
    bullet?: string,
    skillNames?: readonly string[],
    steerPending = false,
  ) {
    this.text = text;
    this.marker = bullet ?? USER_MESSAGE_BULLET;
    this.skillNames = skillNames;
    this.steerPending = steerPending;
    this.attachments = images ?? [];
  }

  private messageTree(media: readonly Element[]): MessageTree {
    const tree = {
      element: new Box(),
      markerBlock: new TextBlock(),
      body: new TextBlock(),
      renderCache: new WidthRenderCache(),
    };
    const content = new Box();
    Object.assign(content.style, { flexGrow: 1, flexBasis: 0 });
    content.append(tree.body, ...media);
    Object.assign(tree.markerBlock.style, {
      width: visibleWidth(this.marker),
      flexShrink: 0,
      userSelect: 'none',
    });
    Object.assign(tree.element.style, { flexDirection: 'row', paddingTop: 1 });
    tree.element.append(tree.markerBlock, content);
    this.styleText(tree);
    return tree;
  }

  private styleText(tree: MessageTree): void {
    const text = this.colorText(this.text);
    const shown = text.trim() !== '';
    const style = (styled: string): string => (this.steerPending ? currentTheme.fade(styled) : styled);
    const marker = shown && this.marker.length > 0 ? currentTheme.boldFg('roleUser', this.marker) : '';
    tree.renderCache.clear();
    tree.markerBlock.replaceChildren(...spansFromAnsi(style(marker)));
    tree.body.replaceChildren(...(shown ? spansFromAnsi(style(text)) : []));
  }

  private restyleTrees(): void {
    for (const tree of [this.domTree, this.lineTree]) {
      if (tree !== undefined) this.styleText(tree);
    }
  }

  isSteerPending(): boolean {
    return this.steerPending;
  }

  setSteerPending(pending: boolean): void {
    if (this.steerPending === pending) return;
    this.steerPending = pending;
    this.restyleTrees();
  }

  colorText(text: string): string {
    const names = this.skillNames;
    if (names === undefined || names.length === 0) {
      return currentTheme.boldFg('roleUser', text);
    }
    const known = new Set(names.map(normalizeSkillTokenName));
    const tokens = findInlineSkillTokens(text, {
      isKnownSkill: (commandName) => known.has(normalizeSkillTokenName(commandName)),
      includeLeading: true,
    });
    if (tokens.length === 0) {
      return currentTheme.boldFg('roleUser', text);
    }
    const segments: string[] = [];
    let cursor = 0;
    for (const token of tokens) {
      if (token.start > cursor) {
        segments.push(currentTheme.boldFg('roleUser', text.slice(cursor, token.start)));
      }
      segments.push(currentTheme.boldFg('primary', text.slice(token.start, token.end)));
      cursor = token.end;
    }
    if (cursor < text.length) {
      segments.push(currentTheme.boldFg('roleUser', text.slice(cursor)));
    }
    return segments.join('');
  }

  invalidate(): void {
    this.restyleTrees();
    for (const thumbnail of this.thumbnails) thumbnail.invalidate();
  }

  estimateRows(width: number): number {
    const contentWidth = Math.max(1, width - visibleWidth(this.marker));
    const mediaRows = this.attachments.length * 4;
    return 1 + estimateTextRows(this.text, contentWidth) + mediaRows;
  }

  [DOM_ELEMENT](): Box {
    if (this.domTree === undefined) this.domTree = this.messageTree(this.attachments.map(thumbnailImage));
    return this.domTree.element;
  }

  render(width: number): string[] {
    const tree = this.domTree?.element.isConnected ? this.domTree : this.ensureLineTree();
    return tree.renderCache.render(width, (safeWidth) =>
      markOsc133Zone(renderMessageLines(tree.element, safeWidth, visibleWidth(this.marker))),
    );
  }

  private ensureLineTree(): MessageTree {
    if (this.lineTree === undefined) {
      this.thumbnails = this.attachments.map((attachment) => new ImageThumbnail(attachment));
      this.lineTree = this.messageTree(
        this.thumbnails.map((thumbnail) => new AnsiComponentElement(thumbnail)),
      );
    }
    return this.lineTree;
  }
}

function thumbnailImage(attachment: ImageAttachment): Image {
  const image = new Image();
  image.src = imageSource(attachment);
  image.alt = attachment.placeholder;
  Object.assign(image.style, {
    maxWidth: MAX_IMAGE_COLUMNS,
    maxHeight: MAX_IMAGE_ROWS,
    color: themeColor('accent'),
  });
  return image;
}

function normalizeSkillTokenName(name: string): string {
  return name.startsWith('skill:') ? name.slice('skill:'.length) : name;
}

export function estimateTextRows(text: string, width: number): number {
  if (text.length === 0) return 1;
  const cols = Math.max(1, width);
  let rows = 0;
  let lineStart = 0;
  while (lineStart <= text.length) {
    const nextBreak = text.indexOf('\n', lineStart);
    const lineEnd = nextBreak < 0 ? text.length : nextBreak;
    const len = lineEnd - lineStart;
    rows += len <= cols ? 1 : Math.ceil(len / cols);
    if (nextBreak < 0) break;
    lineStart = nextBreak + 1;
  }
  return Math.max(1, rows);
}

export class ReplayTurnBoundaryComponent implements Component, DomComponent {
  private element: Box | undefined;

  invalidate(): void {}

  [DOM_ELEMENT](): Box {
    if (this.element === undefined) {
      const box = new Box();
      box.hidden = true;
      this.element = box;
    }
    return this.element;
  }

  render(_width: number): string[] {
    return [];
  }
}
