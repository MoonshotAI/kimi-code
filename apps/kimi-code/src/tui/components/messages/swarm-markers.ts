import { truncateToWidth } from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, type DomComponent, themeColor } from '@moonshot-ai/pi-tui/dom';

import { singleLine, span } from '#/tui/components/dialogs/dialog-elements';
import { STATUS_BULLET } from '#/tui/constant/symbols';
import { t } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';

export type SwarmModeMarkerState = 'active' | 'inactive' | 'ended';

export class SwarmModeMarkerComponent extends Box implements DomComponent {
  constructor(private readonly state: SwarmModeMarkerState) {
    super();
    const line = singleLine('', { bold: true, color: themeColor(swarmMarkerToken(state)) });
    line.append(span(STATUS_BULLET, { userSelect: 'none' }), swarmMarkerLabel(state));
    this.style.paddingTop = 1;
    this.append(line);
  }

  invalidate(): void {}

  render(width: number): string[] {
    const safeWidth = Math.max(0, width);
    if (safeWidth <= 0) return [''];

    const token = swarmMarkerToken(this.state);
    const marker = currentTheme.boldFg(token, STATUS_BULLET);
    const label = currentTheme.boldFg(token, swarmMarkerLabel(this.state));
    return ['', truncateToWidth(marker + label, safeWidth, '…')];
  }

  [DOM_ELEMENT](): Box {
    return this;
  }
}

function swarmMarkerToken(state: SwarmModeMarkerState): 'textDim' | 'success' {
  return state === 'inactive' ? 'textDim' : 'success';
}

function swarmMarkerLabel(state: SwarmModeMarkerState): string {
  switch (state) {
    case 'active':
      return t({ en: 'Swarm activated', zh: 'Swarm 模式已开启' });
    case 'inactive':
      return t({ en: 'Swarm deactivated', zh: 'Swarm 模式已关闭' });
    case 'ended':
      return t({ en: 'Swarm ended', zh: 'Swarm 已结束' });
  }
}
