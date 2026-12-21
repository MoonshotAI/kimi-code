import { Text, truncateToWidth, type Component } from '@moonshot-ai/pi-tui';
import {
  DOM_ELEMENT,
  Span,
  TextBlock,
  themeColor,
  type Box,
  type DomComponent,
} from '@moonshot-ai/pi-tui/dom';

import { MESSAGE_INDENT } from '#/tui/constant/rendering';
import { FAILURE_MARK, STATUS_BULLET } from '#/tui/constant/symbols';
import { currentTheme, type ColorToken } from '#/tui/theme';
import type { BackgroundAgentStatusData, BackgroundAgentStatusPhase } from '#/tui/types';
import { createMarkerContentDom } from './marker-row-dom';

export class BackgroundAgentStatusComponent implements Component, DomComponent {
  private element: Box | undefined;

  constructor(private readonly data: BackgroundAgentStatusData) {}

  get phase(): BackgroundAgentStatusPhase {
    return this.data.phase;
  }

  invalidate(): void {}

  private tone(): ColorToken {
    return this.data.phase === 'started'
      ? 'primary'
      : this.data.phase === 'completed'
        ? 'success'
        : 'error';
  }

  private bulletMark(): string {
    return this.data.phase === 'failed' || this.data.phase === 'killed'
      ? FAILURE_MARK
      : STATUS_BULLET;
  }

  [DOM_ELEMENT](): Box {
    if (this.element !== undefined) return this.element;
    const tone = this.tone();
    const { root, markerBlock, content } = createMarkerContentDom({
      markerWidth: MESSAGE_INDENT.length,
    });
    markerBlock.style.color = themeColor(tone);
    markerBlock.textContent = this.bulletMark();

    const textBlock = new TextBlock();
    const headlineSpan = new Span(this.data.headline);
    headlineSpan.style.color = themeColor(tone);
    textBlock.append(headlineSpan);
    if (this.data.detail !== undefined && this.data.detail.length > 0) {
      const detailSpan = new Span(` (${this.data.detail})`);
      detailSpan.style.color = themeColor('textDim');
      textBlock.append(detailSpan);
    }
    content.append(textBlock);

    this.element = root;
    return root;
  }

  render(width: number): string[] {
    const safeWidth = Math.max(0, width);
    if (safeWidth <= 0) return [''];

    const tone = this.tone();
    const bullet = currentTheme.fg(tone, this.bulletMark());
    const text =
      currentTheme.fg(tone, this.data.headline) +
      (this.data.detail !== undefined && this.data.detail.length > 0
        ? currentTheme.fg('textDim', ` (${this.data.detail})`)
        : '');

    const textComponent = new Text(text, 0, 0);
    const contentWidth = Math.max(1, safeWidth - MESSAGE_INDENT.length);
    const contentLines = textComponent.render(contentWidth);
    return [
      '',
      ...contentLines.map((line, index) => (index === 0 ? bullet : MESSAGE_INDENT) + line),
    ].map((line) => truncateToWidth(line, safeWidth, '…'));
  }
}
