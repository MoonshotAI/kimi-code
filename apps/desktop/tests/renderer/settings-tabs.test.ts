import { describe, expect, it } from 'vitest';
import { SETTINGS_TABS, visibleSettingsTabs } from '../../src/renderer/lib/settingsTabs';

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
