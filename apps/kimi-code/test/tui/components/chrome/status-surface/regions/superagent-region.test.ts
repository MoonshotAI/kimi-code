import { describe, expect, it, mock } from 'bun:test';

import type { RegionRenderContext } from '#/tui/components/chrome/status-surface/region';
import { SuperAgentRegion } from '#/tui/components/chrome/status-surface/regions/superagent-region';

const ANSI_SGR = /\[[0-9;]*m/g;

function strip(text: string): string {
  return text.replaceAll(ANSI_SGR, '');
}

function context(width = 80, budget = 1): RegionRenderContext {
  return {
    width,
    budget,
    focused: false,
    palette: { warning: '#ffcc00', primary: '#00aaff' } as RegionRenderContext['palette'],
  };
}

describe('SuperAgentRegion', () => {
  it('takes no rows while the runtime is healthy', () => {
    const region = new SuperAgentRegion();
    expect(region.isEmpty()).toBe(true);
    expect(region.measure(80)).toBe(0);
    expect(region.render(context())).toEqual([]);

    region.setStatus({ attention: 0, working: 0 });
    expect(region.isEmpty()).toBe(true);
    expect(region.measure(80)).toBe(0);
    expect(region.render(context())).toEqual([]);
  });

  it('shows one working line while work is in progress', () => {
    const region = new SuperAgentRegion();
    region.setStatus({ attention: 0, working: 3 });
    expect(region.isEmpty()).toBe(false);
    expect(region.measure(80)).toBe(1);
    const rows = region.render(context());
    expect(rows).toHaveLength(1);
    expect(strip(rows[0] ?? '')).toBe('SuperAgent: 3 working');
  });

  it('shows the attention line and prefers it over working', () => {
    const region = new SuperAgentRegion();
    region.setStatus({ attention: 2, working: 3 });
    const rows = region.render(context());
    expect(rows).toHaveLength(1);
    expect(strip(rows[0] ?? '')).toBe('SuperAgent: 2 need you');
  });

  it('notifies the surface on every status change', () => {
    const region = new SuperAgentRegion();
    const onChange = mock();
    region.onChange = onChange;
    region.setStatus({ attention: 1, working: 0 });
    region.setStatus(undefined);
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('sits in the left column and never folds', () => {
    const region = new SuperAgentRegion();
    expect(region.placement()).toBe('left');
    expect(region.isExpanded()).toBe(true);
    expect(region.hasHiddenContent()).toBe(false);
    expect(region.handleKey('enter')).toBe(false);
  });
});
