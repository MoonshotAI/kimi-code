import type { Component } from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, TextBlock, type DomComponent } from '@moonshot-ai/pi-tui/dom';

import { currentTheme } from '#/tui/theme';

export class StepSummaryComponent implements Component, DomComponent {
  private thinking = 0;
  private tool = 0;
  private message = 0;
  private domRoot: Box | undefined;
  private domText: TextBlock | undefined;

  get isEmpty(): boolean {
    return this.thinking === 0 && this.tool === 0 && this.message === 0;
  }

  addCounts(thinking: number, tool: number, message = 0): void {
    this.thinking += thinking;
    this.tool += tool;
    this.message += message;
    this.syncDom();
  }

  invalidate(): void {}

  [DOM_ELEMENT](): Box {
    if (this.domRoot === undefined) {
      const root = new Box();
      const text = new TextBlock();
      text.style.dim = true;
      root.append(text);
      this.domRoot = root;
      this.domText = text;
      this.syncDom();
    }
    return this.domRoot;
  }

  private formatSummary(): string | undefined {
    const parts: string[] = [];
    if (this.thinking > 0) parts.push(`thinking ${this.thinking} times`);
    if (this.tool > 0) parts.push(`call ${this.tool} tools`);
    if (this.message > 0) parts.push(`${this.message} messages`);
    if (parts.length === 0) return undefined;
    return `\u2026 ${parts.join(', ')}`;
  }

  private syncDom(): void {
    if (this.domRoot === undefined || this.domText === undefined) return;
    const summary = this.formatSummary();
    if (summary === undefined) {
      this.domRoot.hidden = true;
      this.domText.textContent = '';
      return;
    }
    this.domRoot.hidden = false;
    this.domText.textContent = summary;
  }

  render(_width: number): string[] {
    const summary = this.formatSummary();
    return summary === undefined ? [] : [currentTheme.dim(summary)];
  }
}
