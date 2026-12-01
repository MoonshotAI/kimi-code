import chalk from 'chalk';

import { t } from '#/i18n';

import type {
  RegionId,
  RegionKey,
  RegionPlacement,
  RegionRenderContext,
  StatusRegion,
} from '../region';

export interface SuperAgentRegionStatus {
  readonly attention: number;
  readonly working: number;
}

export class SuperAgentRegion implements StatusRegion {
  readonly id: RegionId = 'superagent';
  readonly priority = 10;
  readonly minRows = 1;

  private status: SuperAgentRegionStatus | undefined;
  private expanded = true;
  onChange: (() => void) | undefined;

  placement(): RegionPlacement {
    return 'left';
  }

  setStatus(status: SuperAgentRegionStatus | undefined): void {
    this.status = status;
    this.onChange?.();
  }

  currentStatus(): SuperAgentRegionStatus | undefined {
    return this.status;
  }

  isEmpty(): boolean {
    const status = this.status;
    if (status === undefined) return true;
    return status.attention <= 0 && status.working <= 0;
  }

  measure(_width: number): number {
    return this.isEmpty() ? 0 : 1;
  }

  render(ctx: RegionRenderContext): string[] {
    const status = this.status;
    if (status === undefined || this.isEmpty()) return [];
    if (status.attention > 0) {
      return [
        chalk.hex(ctx.palette.warning)(
          t('tui.superagent.regionAttention', { count: status.attention }),
        ),
      ];
    }
    return [
      chalk.hex(ctx.palette.primary)(
        t('tui.superagent.regionWorking', { count: status.working }),
      ),
    ];
  }

  isExpanded(): boolean {
    return this.expanded;
  }

  setExpanded(expanded: boolean): void {
    this.expanded = expanded;
  }

  hasHiddenContent(): boolean {
    return false;
  }

  handleKey(_key: RegionKey): boolean {
    return false;
  }
}
