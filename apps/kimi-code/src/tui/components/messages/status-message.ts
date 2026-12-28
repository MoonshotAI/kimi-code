import { stripVTControlCharacters } from 'node:util';

import { Container, Spacer, Text } from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, type DomComponent, Span, TextBlock, themeColor } from '@moonshot-ai/pi-tui/dom';

import { MESSAGE_INDENT } from '#/tui/constant/rendering';
import { currentTheme } from '#/tui/theme';
import type { ColorToken } from '#/tui/theme';
import { toTerminalHyperlink } from '#/utils/terminal-hyperlink';

export type StatusPart =
  | string
  | { readonly command: string }
  | { readonly text: string; readonly href: string };

export class StatusMessageComponent extends Box implements DomComponent {
  private readonly line: Text;
  private readonly content: string;
  private readonly tone: ColorToken;

  constructor(content: string | readonly StatusPart[], color?: ColorToken) {
    super();
    const parts = typeof content === 'string' ? [content] : content;
    this.content = parts.map(styledPart).join('');
    this.tone = color ?? 'textDim';
    this.line = new Text(this.renderText(), 0, 0);
    const block = new TextBlock();
    block.style.textWrap = 'wrap';
    block.style.color = themeColor(this.tone);
    block.append(...parts.map(partNode));
    this.style.paddingLeft = MESSAGE_INDENT.length;
    this.append(block);
    this.hidden = block.textContent === '';
  }

  invalidate(): void {
    this.line.setText(this.renderText());
  }

  render(width: number): readonly string[] {
    return this.line.render(width);
  }

  [DOM_ELEMENT](): Box {
    return this;
  }

  private renderText(): string {
    return indentLines(currentTheme.fg(this.tone, this.content).replaceAll('\r', ''));
  }
}

function styledPart(part: StatusPart): string {
  if (typeof part === 'string') return part;
  if ('command' in part) return currentTheme.boldFg('primary', part.command);
  return toTerminalHyperlink(part.text, part.href);
}

function partNode(part: StatusPart): Span | string {
  if (typeof part === 'string') return plain(part);
  if ('command' in part) {
    const command = new Span(plain(part.command));
    command.style.color = themeColor('primary');
    command.style.bold = true;
    return command;
  }
  return link(plain(part.text), part.href);
}

function plain(text: string): string {
  return stripVTControlCharacters(text.replaceAll('\r', ''));
}

interface Detail {
  readonly text: string;
  readonly href: string | undefined;
}

export class NoticeMessageComponent extends Box implements DomComponent {
  private readonly lines = new Container();
  private readonly titleLine: Text;
  private readonly detailLine: Text | undefined;
  private readonly title: string;
  private readonly detail: Detail | undefined;

  constructor(title: string, detail: string | undefined, detailHref?: string) {
    super();
    this.title = title;
    this.titleLine = new Text(this.renderTitle(), 0, 0);
    this.lines.addChild(new Spacer(1));
    this.lines.addChild(this.titleLine);
    Object.assign(this.style, { paddingTop: 1, paddingLeft: MESSAGE_INDENT.length });
    const titleBlock = new TextBlock(title);
    titleBlock.style.textWrap = 'wrap';
    titleBlock.style.color = themeColor('textStrong');
    this.append(titleBlock);
    if (detail !== undefined && detail.length > 0) {
      this.detail = { text: detail, href: detailHref };
      this.detailLine = new Text(renderDetail(this.detail), 0, 0);
      this.lines.addChild(this.detailLine);
      this.append(detailBlock(this.detail));
    }
  }

  invalidate(): void {
    this.titleLine.setText(this.renderTitle());
    if (this.detail !== undefined) this.detailLine?.setText(renderDetail(this.detail));
    this.lines.invalidate();
  }

  render(width: number): readonly string[] {
    return this.lines.render(width);
  }

  [DOM_ELEMENT](): Box {
    return this;
  }

  private renderTitle(): string {
    return `${MESSAGE_INDENT}${currentTheme.fg('textStrong', this.title)}`;
  }
}

function detailBlock({ text, href }: Detail): TextBlock {
  const block = new TextBlock(href === undefined ? text : '');
  block.style.textWrap = 'wrap';
  block.style.color = themeColor('textDim');
  if (href !== undefined) block.append(link(text, href));
  return block;
}

function renderDetail({ text, href }: Detail): string {
  return indentLines(currentTheme.fg('textDim', href === undefined ? text : toTerminalHyperlink(text, href)));
}

function link(text: string, href: string): Span {
  const node = new Span(text);
  node.href = href;
  return node;
}

function indentLines(text: string): string {
  return text.split('\n').map((line) => `${MESSAGE_INDENT}${line}`).join('\n');
}
