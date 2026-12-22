import type { Element } from '@moonshot-ai/pi-tui/dom';

import { singleLine } from '#/tui/components/dialogs/dialog-elements';
import { currentTheme } from '#/tui/theme';

import { ElementMessageComponent } from './message-elements';

export class StepSummaryComponent extends ElementMessageComponent {
  private thinking = 0;
  private tool = 0;
  private message = 0;

  constructor() {
    super({ userSelect: 'none' });
  }

  get isEmpty(): boolean {
    return this.thinking === 0 && this.tool === 0 && this.message === 0;
  }

  addCounts(thinking: number, tool: number, message = 0): void {
    this.thinking += thinking;
    this.tool += tool;
    this.message += message;
    this.element.rebuild();
  }

  protected buildElements(): Element[] {
    return this.isEmpty ? [] : [singleLine(this.summaryText(), { dim: true, textOverflow: 'clip' })];
  }

  render(_width: number): string[] {
    return this.isEmpty ? [] : [currentTheme.dim(this.summaryText())];
  }

  private summaryText(): string {
    const parts: string[] = [];
    if (this.thinking > 0) parts.push(`thinking ${this.thinking} times`);
    if (this.tool > 0) parts.push(`call ${this.tool} tools`);
    if (this.message > 0) parts.push(`${this.message} messages`);
    return `\u2026 ${parts.join(', ')}`;
  }
}
