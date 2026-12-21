import { truncateToWidth, type Component } from '@moonshot-ai/pi-tui';
import { DOM_ELEMENT, type Box, type DomComponent } from '@moonshot-ai/pi-tui/dom';

import { STATUS_BULLET } from '#/tui/constant/symbols';
import { currentTheme, type ColorToken } from '#/tui/theme';
import { createSimpleMarkerLineDom } from './marker-row-dom';

export type SwarmModeMarkerState = 'active' | 'inactive' | 'ended';

export class SwarmModeMarkerComponent implements Component, DomComponent {
  private element: Box | undefined;

  constructor(private readonly state: SwarmModeMarkerState) {}

  invalidate(): void {}

  private token(): ColorToken {
    return this.state === 'inactive' ? 'textDim' : 'success';
  }

  [DOM_ELEMENT](): Box {
    this.element ??= createSimpleMarkerLineDom(
      STATUS_BULLET,
      swarmMarkerLabel(this.state),
      this.token(),
      { bold: true, nowrap: true },
    );
    return this.element;
  }

  render(width: number): string[] {
    const safeWidth = Math.max(0, width);
    if (safeWidth <= 0) return [''];

    const token = this.token();
    const marker = currentTheme.boldFg(token, STATUS_BULLET);
    const label = currentTheme.boldFg(token, swarmMarkerLabel(this.state));
    return ['', truncateToWidth(marker + label, safeWidth, '…')];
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
