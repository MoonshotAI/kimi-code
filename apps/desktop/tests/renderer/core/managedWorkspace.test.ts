import { createKimiI18n } from '../../../src/renderer/i18n';
import { describe, expect, it } from 'vitest';

import { managedWorkspaceDisplayName } from '../../../src/renderer/core/lib/managedWorkspace';

describe('managedWorkspaceDisplayName', () => {
  it('falls back to localized "Not set" / "未设置" for empty and whitespace-only business names', () => {
    const i18n = createKimiI18n({ locale: 'en' });
    const translate = (key: string) => i18n.global.t(key);

    for (const name of ['', '   ']) {
      expect(managedWorkspaceDisplayName({ kind: 'business', name }, translate)).toBe('Not set');
    }

    i18n.global.locale.value = 'zh';
    for (const name of ['', '   ']) {
      expect(managedWorkspaceDisplayName({ kind: 'business', name }, translate)).toBe('未设置');
    }
  });

  it('keeps non-empty business names and personal names unchanged', () => {
    const i18n = createKimiI18n({ locale: 'zh' });
    const translate = (key: string) => i18n.global.t(key);

    expect(managedWorkspaceDisplayName({ kind: 'business', name: 'Acme Studio' }, translate)).toBe(
      'Acme Studio',
    );
    expect(managedWorkspaceDisplayName({ kind: 'personal', name: 'Alice' }, translate)).toBe(
      'Alice',
    );
  });
});
