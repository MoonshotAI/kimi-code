import { Text, truncateToWidth } from '@moonshot-ai/pi-tui';
import type { Element } from '@moonshot-ai/pi-tui/dom';

import { MESSAGE_INDENT } from '#/tui/constant/rendering';
import { FAILURE_MARK, STATUS_BULLET } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';
import type { ColorPalette } from '#/tui/theme/colors';
import type { BackgroundAgentStatusData, BackgroundAgentStatusPhase } from '#/tui/types';

import { ElementMessageComponent, hangingRow, markerBlock, textBlocks } from './message-elements';

export class BackgroundAgentStatusComponent extends ElementMessageComponent {
  constructor(private readonly data: BackgroundAgentStatusData) {
    super({ paddingTop: 1 });
  }

  get phase(): BackgroundAgentStatusPhase {
    return this.data.phase;
  }

  protected buildElements(): Element[] {
    return [hangingRow(markerBlock(this.coloredMarker()), ...textBlocks(this.coloredText()))];
  }

  render(width: number): string[] {
    const safeWidth = Math.max(0, width);
    if (safeWidth <= 0) return [''];

    const bullet = this.coloredMarker();
    const textComponent = new Text(this.coloredText(), 0, 0);
    const contentWidth = Math.max(1, safeWidth - MESSAGE_INDENT.length);
    const contentLines = textComponent.render(contentWidth);
    return [
      '',
      ...contentLines.map((line, index) => (index === 0 ? bullet : MESSAGE_INDENT) + line),
    ].map((line) => truncateToWidth(line, safeWidth, '…'));
  }

  private tone(): keyof ColorPalette {
    switch (this.data.phase) {
      case 'started':
        return 'primary';
      case 'completed':
        return 'success';
      case 'failed':
      case 'killed':
        return 'error';
    }
  }

  private coloredMarker(): string {
    const failed = this.data.phase === 'failed' || this.data.phase === 'killed';
    return currentTheme.fg(this.tone(), failed ? FAILURE_MARK : STATUS_BULLET);
  }

  private coloredText(): string {
    const { headline, detail } = this.data;
    return (
      currentTheme.fg(this.tone(), headline) +
      (detail !== undefined && detail.length > 0 ? currentTheme.fg('textDim', ` (${detail})`) : '')
    );
  }
}
