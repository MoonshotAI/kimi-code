import { truncateToWidth, visibleWidth } from '@moonshot-ai/pi-tui';
import type { Element } from '@moonshot-ai/pi-tui/dom';

import { STATUS_BULLET } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';

import {
  hangingRow,
  markerBlock,
  truncatedLine,
  WidthAwareMessageComponent,
} from './message-elements';

export type SwarmModeMarkerState = 'active' | 'inactive' | 'ended';

export class SwarmModeMarkerComponent extends WidthAwareMessageComponent {
  constructor(private readonly state: SwarmModeMarkerState) {
    super({ paddingTop: 1 });
  }

  protected buildElements(width: number): Element[] {
    return [
      hangingRow(
        markerBlock(this.colored(STATUS_BULLET)),
        truncatedLine(this.colored(swarmMarkerLabel(this.state)), width - visibleWidth(STATUS_BULLET)),
      ),
    ];
  }

  render(width: number): string[] {
    const safeWidth = Math.max(0, width);
    if (safeWidth <= 0) return [''];

    const line = this.colored(STATUS_BULLET) + this.colored(swarmMarkerLabel(this.state));
    return ['', truncateToWidth(line, safeWidth, '…')];
  }

  private colored(text: string): string {
    return currentTheme.boldFg(this.state === 'inactive' ? 'textDim' : 'success', text);
  }
}

function swarmMarkerLabel(state: SwarmModeMarkerState): string {
  switch (state) {
    case 'active':
      return 'Swarm activated';
    case 'inactive':
      return 'Swarm deactivated';
    case 'ended':
      return 'Swarm ended';
  }
}
