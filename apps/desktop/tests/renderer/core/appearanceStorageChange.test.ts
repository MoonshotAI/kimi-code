// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { nextTick } from 'vue';

import { useAppearance } from '../../../src/renderer/core/composables/useAppearance';

describe('following appearance changes made in another window', () => {
  it('takes a new color scheme and font scale from their storage keys', async () => {
    const appearance = useAppearance();
    appearance.followStorageChange({ key: 'kimi-web.color-scheme', newValue: 'dark' });
    appearance.followStorageChange({ key: 'kimi-web.font-scale', newValue: 'large' });
    expect(appearance.colorScheme.value).toBe('dark');
    expect(appearance.fontScale.value).toBe('large');
    await nextTick();
    expect(document.documentElement.dataset['colorScheme']).toBe('dark');
  });

  it('ignores unknown values, cleared keys and other keys', () => {
    const appearance = useAppearance();
    appearance.setColorScheme('light');
    appearance.setFontScale('small');
    appearance.followStorageChange({ key: 'kimi-web.color-scheme', newValue: 'sepia' });
    appearance.followStorageChange({ key: 'kimi-web.font-scale', newValue: 'xxlarge' });
    appearance.followStorageChange({ key: 'kimi-web.color-scheme', newValue: null });
    appearance.followStorageChange({ key: 'kimi-web.locale', newValue: 'dark' });
    expect(appearance.colorScheme.value).toBe('light');
    expect(appearance.fontScale.value).toBe('small');
  });
});
