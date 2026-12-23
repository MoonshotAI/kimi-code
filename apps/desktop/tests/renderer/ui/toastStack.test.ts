// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick, ref } from 'vue';
import { describe, expect, it } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import {
  anyMenuOpen,
  IconResolverKey,
  inAppMenuOpen,
  inAppToastOpen,
  inAppTooltipOpen,
  openToastCount,
  Toast,
} from '../../../src/renderer/ui';

describe('Toast floating surface registration', () => {
  it('registers mounted Toast components in inAppToastOpen and releases on unmount without flipping menu or tooltip stacks', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const visible = ref(true);
    const app = createApp({
      render: () =>
        visible.value
          ? h(Toast, {
              variant: 'warning',
              title: 'Configuration warning (loopControl)',
              duration: 0,
            })
          : null,
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(IconResolverKey, (name) =>
      defineComponent({ setup: () => () => h('svg', { 'data-icon': name }) }),
    );
    try {
      expect(inAppToastOpen.value).toBe(false);
      app.mount(host);
      await nextTick();
      expect(openToastCount.value).toBe(1);
      expect(inAppToastOpen.value).toBe(true);
      expect(anyMenuOpen.value).toBe(false);
      expect(inAppMenuOpen.value).toBe(false);
      expect(inAppTooltipOpen.value).toBe(false);

      visible.value = false;
      await nextTick();
      expect(openToastCount.value).toBe(0);
      expect(inAppToastOpen.value).toBe(false);
    } finally {
      app.unmount();
      host.remove();
    }
  });
});
