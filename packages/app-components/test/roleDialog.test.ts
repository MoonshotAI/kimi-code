// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type Component } from 'vue';
import { afterEach, describe, expect, it } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import IconColorButton from '../src/projects/IconColorButton.vue';
import { ROLE_COLORS, ROLE_ICON_IDS, suggestRoleLook } from '../src/projects/roleIcons';

const cleanups: Array<() => void> = [];

function mount(component: Component, props: () => Record<string, unknown>, locale: 'en' | 'zh' = 'en') {
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp({ render: () => h(component, props()) });
  app.use(createKimiI18n({ locale }));
  app.mount(host);
  cleanups.push(() => {
    app.unmount();
    host.remove();
  });
  return host;
}

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

function mountPicker(locale: 'en' | 'zh' = 'en') {
  const icon = ref('x-eye');
  const color = ref('violet');
  const host = mount(
    IconColorButton,
    () => ({
      icon: icon.value,
      color: color.value,
      'onUpdate:icon': (v: string) => (icon.value = v),
      'onUpdate:color': (v: string) => (color.value = v),
    }),
    locale,
  );
  return { host, icon, color, button: host.querySelector<HTMLButtonElement>('.icb-button')! };
}

describe('icon and colour picker', () => {
  it('offers eight colours and 24 icons, focuses the chosen icon, and applies a choice at once', async () => {
    const { host, icon, color, button } = mountPicker();
    button.click();
    await nextTick();
    await nextTick();
    expect(host.querySelectorAll('[data-color]')).toHaveLength(8);
    expect(host.querySelectorAll('[data-icon]')).toHaveLength(24);
    expect(document.activeElement?.getAttribute('data-icon')).toBe('x-eye');

    host.querySelector<HTMLElement>('[data-color="green"]')!.click();
    host.querySelector<HTMLElement>('[data-icon="server"]')!.click();
    await nextTick();
    expect([icon.value, color.value]).toEqual(['server', 'green']);
    expect(host.querySelector('.icb-picker')).not.toBeNull();
    expect(host.querySelector('[data-icon="server"]')!.getAttribute('aria-pressed')).toBe('true');
  });

  it('closes on Escape without passing it on, and returns focus to the button', async () => {
    const { host, button } = mountPicker();
    button.click();
    await nextTick();
    await nextTick();
    let passedOn = false;
    const listen = () => (passedOn = true);
    document.addEventListener('keydown', listen);
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    document.removeEventListener('keydown', listen);
    await nextTick();
    expect(host.querySelector('.icb-picker')).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(passedOn).toBe(false);
  });

  it('names every icon and colour in both languages', async () => {
    for (const locale of ['en', 'zh'] as const) {
      const { host, button } = mountPicker(locale);
      button.click();
      await nextTick();
      const labels = [...host.querySelectorAll('.icp button')].map((b) => b.getAttribute('aria-label') ?? '');
      expect(labels).toHaveLength(ROLE_COLORS.length + ROLE_ICON_IDS.length);
      expect(labels.filter((l) => l === '' || l.includes('projectDetails'))).toEqual([]);
    }
  });

  it('suggests a look no other role has', () => {
    expect(suggestRoleLook([])).toEqual({ icon: 'thinking', color: 'teal' });
    expect(suggestRoleLook([{ icon: 'thinking', color: 'teal' }, { icon: 'x-code', color: 'blue' }])).toEqual({
      icon: 'terminal',
      color: 'indigo',
    });
  });
});
