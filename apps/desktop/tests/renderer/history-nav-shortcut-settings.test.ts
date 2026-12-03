// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createApp, type App } from 'vue';
import { createI18n } from 'vue-i18n';
import ShortcutsPanel from '../../src/renderer/components/settings/ShortcutsPanel.vue';
import shortcuts from '../../../../packages/app-i18n/src/locales/zh/shortcuts';

vi.mock('../../src/renderer/lib/track', () => ({ track: vi.fn() }));

let app: App | undefined;

afterEach(() => {
  app?.unmount();
  app = undefined;
  document.body.replaceChildren();
  Reflect.deleteProperty(window, 'kimiDesktop');
});

function listedActions(): string[] {
  const host = document.body.appendChild(document.createElement('div'));
  app = createApp(ShortcutsPanel);
  app.use(createI18n({ legacy: false, locale: 'zh', messages: { zh: { shortcuts } } }));
  app.mount(host);
  return [...host.querySelectorAll('.sc-row')].map((row) => row.textContent ?? '');
}

it('lists back and forward in the desktop app', () => {
  Object.defineProperty(window, 'kimiDesktop', { configurable: true, value: {} });

  const rows = listedActions();

  expect(rows.some((row) => row.includes(shortcuts.actions.navigateBack.label))).toBe(true);
  expect(rows.some((row) => row.includes(shortcuts.actions.navigateForward.label))).toBe(true);
});

it('leaves back and forward to the browser in kimi web', () => {
  const rows = listedActions();

  expect(rows.length).toBeGreaterThan(0);
  expect(rows.some((row) => row.includes(shortcuts.actions.navigateBack.label))).toBe(false);
  expect(rows.some((row) => row.includes(shortcuts.actions.navigateForward.label))).toBe(false);
});
