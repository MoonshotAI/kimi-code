import { describe, expect, it } from 'vitest';
import { parseMarketCardArtifact } from '../src/client';
import { dashboardUrl, readDashboardTargetFromLocation } from '../src/lib/sessionRoute';

const reference = { schema_version: 1, kind: 'market_card', workspace_id: 'workspace A', card_id: '00000000-0000-4000-8000-000000000001', run_id: '00000000-0000-4000-8000-000000000002', title: 'Example' };
const output = [JSON.stringify(reference)];

describe('persisted market card references', () => {
  it.each(['CreateMarketCard', 'RefreshMarketCard'])('opens the exact saved card only for a complete canonical %s result', (name) => {
    expect(parseMarketCardArtifact(name, output)).toEqual({
      workspaceId: reference.workspace_id, cardId: reference.card_id, runId: reference.run_id, title: reference.title,
    });
    expect(parseMarketCardArtifact(`mcp__${name}`, output)).toBeUndefined();
    expect(parseMarketCardArtifact(name, ['error', ...output])).toBeUndefined();
    for (const overrides of [{ schema_version: 2 }, { kind: 'file' }, { run_id: null }, { card_id: '../card' }, { workspace_id: ' ' }]) {
      expect(parseMarketCardArtifact(name, [JSON.stringify({ ...reference, ...overrides })])).toBeUndefined();
    }
  });
  it('round trips encoded workspace and card identifiers and rejects malformed paths', () => {
    const target = { kind: 'detail', workspaceId: '目录/a b', cardId: 'quote%20' } as const;
    expect(dashboardUrl(target)).toBe('/dashboard/workspaces/%E7%9B%AE%E5%BD%95%2Fa%20b/cards/quote%2520');
    expect(readDashboardTargetFromLocation({ pathname: dashboardUrl(target) })).toEqual(target);
    expect(readDashboardTargetFromLocation({ pathname: '/workspaces/%E7%9B%AE%E5%BD%95%2Fa%20b/dashboard/cards/quote%2520' })).toEqual(target);
    expect(readDashboardTargetFromLocation({ pathname: '/dashboard/workspaces/a/cards' })).toBeNull();
    expect(readDashboardTargetFromLocation({ pathname: '/workspaces/a/dashboard/cards/%' })).toBeNull();
    expect(readDashboardTargetFromLocation({ pathname: '/sessions/a' })).toBeUndefined();
  });

  it('opens the global overview without a project and recognizes old project overview links', () => {
    const target = { kind: 'overview' } as const;
    expect(dashboardUrl(target)).toBe('/dashboard');
    expect(readDashboardTargetFromLocation({ pathname: '/dashboard' })).toEqual(target);
    expect(readDashboardTargetFromLocation({ pathname: '/workspaces/a/dashboard' })).toEqual(target);
    expect(readDashboardTargetFromLocation({ pathname: '/dashboard/unknown' })).toBeNull();
  });
});
