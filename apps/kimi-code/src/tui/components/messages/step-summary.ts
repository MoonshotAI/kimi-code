import { Box, DOM_ELEMENT, type DomComponent, TextBlock } from '@moonshot-ai/pi-tui/dom';

import { currentTheme } from '#/tui/theme';

export class StepSummaryComponent extends Box implements DomComponent {
  private thinking = 0;
  private tool = 0;
  private message = 0;
  private line: TextBlock | undefined;

  get isEmpty(): boolean {
    return this.thinking === 0 && this.tool === 0 && this.message === 0;
  }

  addCounts(thinking: number, tool: number, message = 0): void {
    this.thinking += thinking;
    this.tool += tool;
    this.message += message;
    this.syncElement();
  }

  invalidate(): void {}

  [DOM_ELEMENT](): Box {
    if (this.line === undefined) {
      this.line = new TextBlock();
      Object.assign(this.line.style, { dim: true, textWrap: 'nowrap' });
      this.append(this.line);
      this.syncElement();
    }
    return this;
  }

  render(_width: number): string[] {
    const summary = this.summary();
    return summary === undefined ? [] : [currentTheme.dim(summary)];
  }

  private syncElement(): void {
    if (this.line === undefined) return;
    const summary = this.summary();
    this.hidden = summary === undefined;
    this.line.textContent = summary ?? '';
  }

  private summary(): string | undefined {
    const parts: string[] = [];
    if (this.thinking > 0) parts.push(`thinking ${this.thinking} times`);
    if (this.tool > 0) parts.push(`call ${this.tool} tools`);
    if (this.message > 0) parts.push(`${this.message} messages`);
    return parts.length === 0 ? undefined : `\u2026 ${parts.join(', ')}`;
  }
}
