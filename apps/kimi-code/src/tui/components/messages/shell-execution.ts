import type { Component } from '@moonshot-ai/pi-tui';
import { Container, Text } from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, Span, TextBlock, themeColor, type Element } from '@moonshot-ai/pi-tui/dom';

import { DECORATION } from '#/tui/components/dialogs/dialog-elements';
import { currentTheme } from '#/tui/theme';
import type { ToolCallBlockData, ToolResultBlockData } from '#/tui/types';
import { isRenderCacheEnabled } from '#/tui/utils/render-cache';
import { sanitizeShellOutput } from '#/tui/utils/shell-output';

import { outcomeRows } from './tool-renderers/outcome';
import { TruncatedOutputComponent } from './tool-renderers/truncated';
import type { CloneableDomComponent, ResultRenderer } from './tool-renderers/types';
import { isSpilledToolOutput, PREVIEW_LINES } from './tool-renderers/types';

export interface ShellExecutionOptions {
  readonly command?: string;
  readonly result?: ToolResultBlockData;
  readonly expanded?: boolean;
  readonly showCommand?: boolean;
  readonly commandPreviewLines?: number;
  readonly expandHint?: boolean;
}

export class ShellExecutionComponent extends Container implements CloneableDomComponent {
  private readonly options: ShellExecutionOptions;
  private outputComponent: TruncatedOutputComponent | undefined;
  private domElement: Box | undefined;
  private cardLayoutWidth = 76;
  private detailLayoutWidth = 76;
  private renderCache:
    | { width: number; lines: string[]; childRefs: Component[]; childLines: (readonly string[])[] }
    | undefined;

  constructor(options: ShellExecutionOptions) {
    super();
    this.options = options;

    if (options.showCommand === true) {
      this.addCommandPreview(options.command ?? '', options.commandPreviewLines);
    }

    if (options.result !== undefined) {
      this.addResultPreview(options.result, options.expanded ?? false, options.expandHint ?? true);
    }
  }

  override invalidate(): void {
    this.renderCache = undefined;
    super.invalidate();
    if (this.domElement !== undefined) {
      this.populateDomBox(this.domElement, false);
    }
  }

  [DOM_ELEMENT](): Box {
    if (this.domElement === undefined) {
      this.domElement = new Box();
      this.populateDomBox(this.domElement, false);
    }
    return this.domElement;
  }

  createDomElement(): Box {
    const box = new Box();
    this.populateDomBox(box, true);
    return box;
  }

  setOutput(output: string): void {
    this.outputComponent?.setOutput(sanitizeShellOutput(output));
  }

  setLayoutWidth(width: number): void {
    const next = Math.max(1, width);
    if (next === this.cardLayoutWidth) return;
    this.cardLayoutWidth = next;
    this.outputComponent?.setLayoutWidth(next);
  }

  setDetailLayoutWidth(width: number): void {
    const next = Math.max(1, width);
    if (next === this.detailLayoutWidth) return;
    this.detailLayoutWidth = next;
    this.outputComponent?.setDetailLayoutWidth(next);
  }

  private populateDomBox(box: Box, cloneOutput: boolean): void {
    const children: Element[] = [];
    if (this.options.showCommand === true) {
      const commandBox = this.buildCommandPreviewElement(
        this.options.command ?? '',
        this.options.commandPreviewLines,
      );
      if (commandBox !== undefined) children.push(commandBox);
    }
    if (this.outputComponent !== undefined) {
      children.push(
        cloneOutput ? this.outputComponent.createDomElement() : this.outputComponent[DOM_ELEMENT](),
      );
    }
    box.replaceChildren(...children);
  }

  private buildCommandPreviewElement(
    command: string,
    previewLines: number | undefined,
  ): Box | undefined {
    if (command.length === 0) return undefined;
    const allLines = command.split('\n');
    const lines = previewLines === undefined ? allLines : allLines.slice(0, previewLines);
    const box = new Box();
    Object.assign(box.style, { paddingLeft: 2, paddingRight: 2 });
    const block = new TextBlock();
    for (const [index, line] of lines.entries()) {
      if (index > 0) block.append('\n');
      const prefix = new Span(index === 0 ? '$ ' : '  ');
      Object.assign(prefix.style, DECORATION);
      if (index === 0) prefix.style.color = themeColor('shellMode');
      block.append(prefix);
      if (line.length > 0) {
        const text = new Span(line);
        text.style.dim = true;
        block.append(text);
      }
    }
    box.append(block);
    return box;
  }

  override render(width: number): string[] {
    const cache = this.renderCache;
    const childRefs = this.children;
    const childLines = childRefs.map((child) => child.render(width));
    if (
      isRenderCacheEnabled() &&
      cache?.width === width &&
      cache.childRefs.length === childRefs.length &&
      cache.childRefs.every(
        (child, index) => child === childRefs[index] && cache.childLines[index] === childLines[index],
      )
    ) {
      return cache.lines;
    }
    const lines = childLines.flat();
    if (isRenderCacheEnabled()) this.renderCache = { width, lines, childRefs: [...childRefs], childLines };
    return lines;
  }

  private addCommandPreview(command: string, previewLines: number | undefined): void {
    if (command.length === 0) return;
    const allLines = command.split('\n');
    const lines = previewLines === undefined ? allLines : allLines.slice(0, previewLines);
    for (const [i, line] of lines.entries()) {
      const text =
        i === 0
          ? currentTheme.fg('shellMode', '$ ') + currentTheme.dim(line)
          : `  ${currentTheme.dim(line)}`;
      this.addChild(new Text(text, 2, 0));
    }
  }

  private addResultPreview(
    result: ToolResultBlockData,
    expanded: boolean,
    expandHint: boolean,
  ): void {
    if (!result.output) return;
    const output = new TruncatedOutputComponent(sanitizeShellOutput(result.output), {
      expanded,
      isError: result.is_error ?? false,
      maxLines: PREVIEW_LINES,
      expandHint,
      color: 'textMuted',
    });
    this.outputComponent = output;
    this.addChild(output);
  }

  wasTruncated(): boolean {
    return this.outputComponent?.wasTruncated() ?? false;
  }

  wasTruncatedAt(width: number): boolean {
    return this.outputComponent?.wasTruncatedAt(width) ?? false;
  }
}

export const shellExecutionResultRenderer: ResultRenderer = (
  _toolCall: ToolCallBlockData,
  result: ToolResultBlockData,
  ctx,
): Component[] => {
  if (!ctx.expanded && result.is_error !== true) {
    const leadsWithMetadata =
      result.output.startsWith('task_id:') || isSpilledToolOutput(result.output);
    return outcomeRows(result.output, leadsWithMetadata ? 'first' : 'last');
  }
  return [
    new ShellExecutionComponent({
      result,
      expanded: ctx.expanded,
    }),
  ];
};
