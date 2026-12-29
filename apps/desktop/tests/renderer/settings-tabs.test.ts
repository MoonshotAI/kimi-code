import { describe, expect, it } from 'vitest';
import { SETTINGS_TABS, visibleSettingsNavGroups, visibleSettingsTabs } from '../../src/renderer/lib/settingsTabs';

describe('visibleSettingsTabs', () => {
  it('lists every tab in the desktop shell without the moved plugins tab', () => {
    expect(visibleSettingsTabs(true).map((tab) => tab.id)).toEqual(
      SETTINGS_TABS.map((tab) => tab.id),
    );
    expect(SETTINGS_TABS.map((tab) => tab.id as string)).not.toContain('plugins');
  });

  it('hides the browser, remote control, and shortcuts tabs without the desktop bridge', () => {
    expect(visibleSettingsTabs(false).map((tab) => tab.id)).toEqual([
      'general',
      'account',
      'agent',
      'providers',
      'hosts',
      'worktrees',
      'advanced',
      'lab',
      'archived',
    ]);
  });
});

describe('visibleSettingsNavGroups', () => {
  it('orders the three nav groups as basics, connections with the extensions link, and about', () => {
    expect(
      visibleSettingsNavGroups(true).map((group) => [group.id, group.items.map((item) => item.id)]),
    ).toEqual([
      ['basics', ['general', 'account', 'agent', 'providers']],
      ['connections', ['hosts', 'remoteControl', 'browser', 'worktrees', 'extensions', 'shortcuts']],
      ['about', ['advanced', 'lab', 'archived']],
    ]);
  });

  it('drops desktop-only tabs on web without leaving an empty group', () => {
    const groups = visibleSettingsNavGroups(false);
    expect(groups.map((group) => [group.id, group.items.map((item) => item.id)])).toEqual([
      ['basics', ['general', 'account', 'agent', 'providers']],
      ['connections', ['hosts', 'worktrees', 'extensions']],
      ['about', ['advanced', 'lab', 'archived']],
    ]);
    expect(groups.every((group) => group.items.length > 0)).toBe(true);
  });
});
