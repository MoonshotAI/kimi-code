import { UI_PREFERENCE_KEY_PATTERN } from '@moonshot-ai/kimi-code-product/ui-preferences';
import { expect, it } from 'vitest';

import { UI_PREFERENCE_KEY_WIRE_PATTERN, uiPreferenceKeySchema } from '../src/protocol/rest-ui-preferences';

it('the protocol accepts exactly the preference keys the store accepts', () => {
  expect(UI_PREFERENCE_KEY_WIRE_PATTERN.source).toBe(UI_PREFERENCE_KEY_PATTERN.source);
  expect(UI_PREFERENCE_KEY_WIRE_PATTERN.flags).toBe(UI_PREFERENCE_KEY_PATTERN.flags);
  for (const key of ['sidebar.pinned_sessions', 'a.b', 'Sidebar.pinned', 'sidebar', 'sidebar..pinned', 'sidebar.9lives', '']) {
    expect(uiPreferenceKeySchema.safeParse(key).success, key).toBe(UI_PREFERENCE_KEY_PATTERN.test(key));
  }
});
