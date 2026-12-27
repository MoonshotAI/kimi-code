import { Text, truncateToWidth } from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, type DomComponent, themeColor } from '@moonshot-ai/pi-tui/dom';

import { DECORATION, multiLine, span } from '#/tui/components/dialogs/dialog-elements';
import { MESSAGE_INDENT } from '#/tui/constant/rendering';
import { FAILURE_MARK, STATUS_BULLET } from '#/tui/constant/symbols';
import { t } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import type { ColorPalette } from '#/tui/theme/colors';
import type { BackgroundAgentStatusData, BackgroundAgentStatusPhase } from '#/tui/types';

export class BackgroundAgentStatusComponent extends Box implements DomComponent {
  private readonly tone: keyof ColorPalette;
  private readonly marker: string;
  private readonly suffix: string | undefined;

  constructor(private readonly data: BackgroundAgentStatusData) {
    super();
    this.tone = data.phase === 'started' ? 'primary' : data.phase === 'completed' ? 'success' : 'error';
    this.marker = data.phase === 'failed' || data.phase === 'killed' ? FAILURE_MARK : STATUS_BULLET;
    this.suffix =
      data.detail !== undefined && data.detail.length > 0
        ? t({ en: ` (${data.detail})`, zh: `（${data.detail}）` })
        : undefined;
    const markerBlock = multiLine(this.marker, {
      width: MESSAGE_INDENT.length,
      flexShrink: 0,
      ...DECORATION,
      color: themeColor(this.tone),
    });
    const text = multiLine(data.headline, { flexGrow: 1, flexBasis: 0, color: themeColor(this.tone) });
    if (this.suffix !== undefined) text.append(span(this.suffix, { color: themeColor('textDim') }));
    Object.assign(this.style, { flexDirection: 'row', paddingTop: 1 });
    this.append(markerBlock, text);
  }

  get phase(): BackgroundAgentStatusPhase {
    return this.data.phase;
  }

  invalidate(): void {}

  render(width: number): string[] {
    const safeWidth = Math.max(0, width);
    if (safeWidth <= 0) return [''];

    const bullet = currentTheme.fg(this.tone, this.marker);
    const text =
      currentTheme.fg(this.tone, this.data.headline) +
      (this.suffix === undefined ? '' : currentTheme.fg('textDim', this.suffix));

    const textComponent = new Text(text, 0, 0);
    const contentWidth = Math.max(1, safeWidth - MESSAGE_INDENT.length);
    const contentLines = textComponent.render(contentWidth);
    return [
      '',
      ...contentLines.map((line, index) => (index === 0 ? bullet : MESSAGE_INDENT) + line),
    ].map((line) => truncateToWidth(line, safeWidth, '…'));
  }

  [DOM_ELEMENT](): Box {
    return this;
  }
}
