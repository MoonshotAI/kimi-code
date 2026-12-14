import { visibleWidth, wrapTextWithAnsi, type Component } from '@moonshot-ai/pi-tui';
import {
  AnsiComponentElement,
  Box,
  DOM_ELEMENT,
  type DomComponent,
  spansFromAnsi,
  TextBlock,
} from '@moonshot-ai/pi-tui/dom';

import { ImageThumbnail } from '#/tui/components/media/image-thumbnail';
import { USER_MESSAGE_BULLET } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';
import type { ImageAttachment } from '#/tui/utils/image-attachment-store';
import { findInlineSkillTokens } from '#/tui/utils/inline-skill-tokens';
import { renderMessageLines } from '#/tui/utils/message-lines';
import { markOsc133Zone } from '#/tui/utils/osc133';
import { isRenderCacheEnabled } from '#/tui/utils/render-cache';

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

export class UserMessageComponent implements DomComponent {
  private text: string;
  private readonly marker: string;
  private readonly skillNames?: readonly string[];
  private imageThumbnails: ImageThumbnail[];
  private steerPending: boolean;
  private readonly element = new Box();
  private readonly markerBlock = new TextBlock();
  private readonly body = new TextBlock();

  private renderCache: { width: number; lines: string[] } | undefined;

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
    this.imageThumbnails = images?.map((img) => new ImageThumbnail(img)) ?? [];

    const content = new Box();
    Object.assign(content.style, { flexGrow: 1, flexBasis: 0 });
    content.append(this.body, ...this.imageThumbnails.map((thumbnail) => new AnsiComponentElement(thumbnail)));
    Object.assign(this.markerBlock.style, {
      width: visibleWidth(this.marker),
      flexShrink: 0,
      userSelect: 'none',
    });
    Object.assign(this.element.style, { flexDirection: 'row', paddingTop: 1 });
    this.element.append(this.markerBlock, content);
    this.styleText();
  }

  private markRenderDirty(): void {
    this.renderCache = undefined;
  }

  private styleText(): void {
    const text = this.colorText(this.text);
    const shown = text.trim() !== '';
    const style = (styled: string): string => (this.steerPending ? currentTheme.fade(styled) : styled);
    const marker = shown && this.marker.length > 0 ? currentTheme.boldFg('roleUser', this.marker) : '';
    this.markerBlock.replaceChildren(...spansFromAnsi(style(marker)));
    this.body.replaceChildren(...(shown ? spansFromAnsi(style(text)) : []));
  }

  isSteerPending(): boolean {
    return this.steerPending;
  }

  setSteerPending(pending: boolean): void {
    if (this.steerPending === pending) return;
    this.steerPending = pending;
    this.markRenderDirty();
    this.styleText();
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
    this.markRenderDirty();
    this.styleText();
    for (const img of this.imageThumbnails) {
      img.invalidate?.();
    }
  }

  [DOM_ELEMENT](): Box {
    return this.element;
  }

  render(width: number): string[] {
    const safeWidth = Math.max(0, width);
    if (safeWidth <= 0) return [''];

    if (
      isRenderCacheEnabled() &&
      this.renderCache !== undefined &&
      this.renderCache.width === safeWidth
    ) {
      return this.renderCache.lines;
    }

    const rendered = markOsc133Zone(
      renderMessageLines(this.element, safeWidth, visibleWidth(this.marker)),
    );
    if (isRenderCacheEnabled()) {
      this.renderCache = { width: safeWidth, lines: rendered };
    }
    return rendered;
  }
}

function normalizeSkillTokenName(name: string): string {
  return name.startsWith('skill:') ? name.slice('skill:'.length) : name;
}

export class ReplayTurnBoundaryComponent implements Component {
  invalidate(): void {}
  render(_width: number): string[] {
    return [];
  }
}
