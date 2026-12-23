import { describe, expect, it } from 'vitest';

import { buildPluginHumanSummaryItems, buildPluginPermissionRows } from '../../../src/renderer/features/plugins/pluginUiPermissions';

const t = (key: string, params?: Record<string, unknown>) =>
  params === undefined ? key : `${key}:${JSON.stringify(params)}`;

const ui = {
  marketplaces: [
    { id: 'acme-internal', title: 'Acme Internal', url: 'https://catalog.example.com/marketplace.json' },
    { id: 'acme-lab', title: 'Acme Lab', url: 'https://lab.example.com/index.json' },
  ],
};

describe('plugin marketplace permission summaries', () => {
  it('lists each declared marketplace source in the install confirmation', () => {
    const items = buildPluginHumanSummaryItems({ permissions: { scopes: ['plugins:manage'] }, ui, t });
    expect(items.slice(0, 2)).toEqual([
      {
        key: 'slot:marketplace:acme-internal',
        label: 'settings.plugins.contribMarketplaceSummary:{"title":"Acme Internal"}',
        icon: 'plugin',
        code: 'https://catalog.example.com/marketplace.json',
      },
      {
        key: 'slot:marketplace:acme-lab',
        label: 'settings.plugins.contribMarketplaceSummary:{"title":"Acme Lab"}',
        icon: 'plugin',
        code: 'https://lab.example.com/index.json',
      },
    ]);
  });

  it('adds a toggleable marketplaces governance row gated by the plugins:manage grant', () => {
    const declared = { scopes: ['plugins:manage' as const] };
    const pending = buildPluginPermissionRows(declared, t, { scopes: [] }, ui);
    expect(pending[0]).toEqual({
      capabilityKey: 'marketplaces',
      label: 'settings.plugins.contribMarketplaceSummary:{"title":"Acme Internal, Acme Lab"}',
      code: 'marketplaces',
      granted: false,
    });
    expect(buildPluginPermissionRows(declared, t, declared, ui)[0]?.granted).toBe(true);
    expect(buildPluginPermissionRows(declared, t, declared, {}).some((row) => row.capabilityKey === 'marketplaces')).toBe(false);
  });
});
