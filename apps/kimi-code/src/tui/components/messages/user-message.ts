import { stripVTControlCharacters } from 'node:util';

import { visibleWidth, wrapTextWithAnsi } from '@moonshot-ai/pi-tui';
import {
  AnsiComponentElement,
  Box,
  DOM_ELEMENT,
  type DomComponent,
  type Element,
  Image,
  Span,
  spansFromAnsi,
  TextBlock,
  themeColor,
} from '@moonshot-ai/pi-tui/dom';

import { ImageThumbnail } from '#/tui/components/media/image-thumbnail';
import { USER_MESSAGE_BULLET } from '#/tui/constant/symbols';
import { currentTheme, type ColorToken } from '#/tui/theme';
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

interface MessageElements {
  readonly markerBlock: TextBlock;
  readonly body: TextBlock;
  readonly lines: readonly Span[];
}

interface TextSegment {
  readonly text: string;
  readonly skill: boolean;
}

export class UserMessageComponent extends Box implements DomComponent {
  private text: string;
  private readonly marker: string;
  private readonly skillNames?: readonly string[];
  private readonly attachments: readonly ImageAttachment[];
  private steerPending: boolean;
  private readonly color: ColorToken | undefined;
  private thumbnails: readonly ImageThumbnail[] = [];
  private dom: MessageElements | undefined;
  private readonly elementLines = new WidthRenderCache();
  private lineTree: MessageTree | undefined;

  constructor(
    text: string,
    images?: ImageAttachment[],
    bullet?: string,
    skillNames?: readonly string[],
    steerPending = false,
    color?: ColorToken,
  ) {
    super();
    this.text = text;
    this.marker = bullet ?? USER_MESSAGE_BULLET;
    this.skillNames = skillNames;
    this.steerPending = steerPending;
    this.color = color;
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
    tree.markerBlock.style.width = visibleWidth(this.marker);
    tree.markerBlock.style.flexShrink = 0;
    tree.markerBlock.style.userSelect = 'none';
    tree.markerBlock.style.pointerEvents = 'none';
    Object.assign(tree.element.style, { flexDirection: 'row', paddingTop: 1 });
    tree.element.append(tree.markerBlock, content);
    this.styleText(tree);
    return tree;
  }

  private styleText(tree: MessageTree): void {
    const text = this.colorText(this.text);
    const shown = text.trim() !== '';
    const marker = shown && this.marker.length > 0 ? currentTheme.boldFg('roleUser', this.marker) : '';
    tree.renderCache.clear();
    tree.markerBlock.replaceChildren(...spansFromAnsi(this.faded(marker)));
    tree.body.replaceChildren(...(shown ? spansFromAnsi(this.faded(text)) : []));
  }

  private faded(styled: string): string {
    return this.steerPending ? currentTheme.fade(styled) : styled;
  }

  private restyleTrees(): void {
    this.elementLines.clear();
    if (this.lineTree !== undefined) this.styleText(this.lineTree);
  }

  summaryNodes(summary: string): (Span | string)[] {
    return this.segments(summary).map(({ text, skill }) => (skill ? skillSpan(text) : text));
  }

  lineRowEnds(): number[] | undefined {
    const dom = this.dom;
    if (dom === undefined || !this.isConnected) return undefined;
    const first = firstContentLineIndex(this.text.split(/\r?\n/));
    const origin = dom.lines[first]?.getClientRects()[0]?.y ?? dom.body.getBoundingClientRect().y + first;
    const ends: number[] = [];
    let end = 0;
    for (const line of dom.lines.slice(first)) {
      const last = line.getClientRects().at(-1);
      end = last === undefined ? end + 1 : Math.max(end + 1, last.y + 1 - origin);
      ends.push(end);
    }
    return ends;
  }

  isSteerPending(): boolean {
    return this.steerPending;
  }

  setSteerPending(pending: boolean): void {
    if (this.steerPending === pending) return;
    this.steerPending = pending;
    if (this.dom !== undefined) {
      this.dom.markerBlock.style.dim = pending;
      this.dom.body.style.dim = pending;
    }
    this.restyleTrees();
  }

  colorText(text: string): string {
    return this.segments(text)
      .map((segment) => currentTheme.boldFg(segment.skill ? 'primary' : 'roleUser', segment.text))
      .join('');
  }

  private segments(text: string): TextSegment[] {
    const names = this.skillNames;
    if (names === undefined || names.length === 0) return [{ text, skill: false }];
    const known = new Set(names.map(normalizeSkillTokenName));
    const tokens = findInlineSkillTokens(text, {
      isKnownSkill: (commandName) => known.has(normalizeSkillTokenName(commandName)),
      includeLeading: true,
    });
    if (tokens.length === 0) return [{ text, skill: false }];
    const segments: TextSegment[] = [];
    let cursor = 0;
    for (const token of tokens) {
      if (token.start > cursor) segments.push({ text: text.slice(cursor, token.start), skill: false });
      segments.push({ text: text.slice(token.start, token.end), skill: true });
      cursor = token.end;
    }
    if (cursor < text.length) segments.push({ text: text.slice(cursor), skill: false });
    return segments;
  }

  invalidate(): void {
    this.restyleTrees();
    for (const thumbnail of this.thumbnails) thumbnail.invalidate();
  }

  [DOM_ELEMENT](): Box {
    this.dom ??= this.buildElement();
    return this;
  }

  private buildElement(): MessageElements {
    const segments =
      this.color !== undefined
        ? [{ text: stripVTControlCharacters(this.text), skill: false }]
        : this.segments(this.text);
    const { lines, nodes } = splitLines(this.text.length === 0 ? [] : segments);
    const dom = { markerBlock: new TextBlock(), body: new TextBlock(), lines };
    const role = { bold: true, color: themeColor('roleUser'), dim: this.steerPending } as const;
    Object.assign(dom.markerBlock.style, {
      ...role,
      width: visibleWidth(this.marker),
      flexShrink: 0,
      userSelect: 'none',
      pointerEvents: 'none',
    });
    Object.assign(dom.body.style, { ...role, color: themeColor(this.color ?? 'roleUser') });
    if (this.text.length > 0) dom.markerBlock.textContent = this.marker;
    dom.body.append(...nodes);
    const content = new Box();
    Object.assign(content.style, { flexGrow: 1, flexBasis: 0 });
    content.append(dom.body, ...this.attachments.map(thumbnailImage));
    Object.assign(this.style, { flexDirection: 'row', paddingTop: 1 });
    this.append(dom.markerBlock, content);
    return dom;
  }

  render(width: number): string[] {
    if (this.dom !== undefined && this.isConnected) {
      return this.elementLines.render(width, (safeWidth) =>
        markOsc133Zone(renderMessageLines(this, safeWidth, visibleWidth(this.marker))),
      );
    }
    const tree = this.ensureLineTree();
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

function splitLines(segments: readonly TextSegment[]): { lines: Span[]; nodes: (Span | string)[] } {
  const lines: Span[] = [];
  const nodes: (Span | string)[] = [];
  if (segments.length === 0) return { lines, nodes };
  let line = new Span();
  lines.push(line);
  nodes.push(line);
  for (const { text, skill } of segments) {
    const parts = text.split(/(\r?\n)/);
    for (const [index, part] of parts.entries()) {
      if (index % 2 === 1) {
        line = new Span();
        lines.push(line);
        nodes.push(part, line);
      } else if (part.length > 0) {
        line.append(skill ? skillSpan(part) : part);
      }
    }
  }
  return { lines, nodes };
}

function skillSpan(text: string): Span {
  const span = new Span(text);
  span.style.color = themeColor('primary');
  return span;
}

function normalizeSkillTokenName(name: string): string {
  return name.startsWith('skill:') ? name.slice('skill:'.length) : name;
}

export class ReplayTurnBoundaryComponent extends Box implements DomComponent {
  constructor() {
    super();
    this.hidden = true;
  }

  invalidate(): void {}

  render(_width: number): string[] {
    return [];
  }

  [DOM_ELEMENT](): Box {
    return this;
  }
}
