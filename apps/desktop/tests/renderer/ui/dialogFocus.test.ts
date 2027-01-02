// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import { afterEach, describe, expect, it } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { Dialog, IconResolverKey } from '../../../src/renderer/ui';

let app: App | null = null;

afterEach(() => {
  app?.unmount();
  app = null;
  document.body.innerHTML = '';
});

async function openDialog(): Promise<HTMLElement> {
  const host = document.createElement('div');
  document.body.append(host);
  app = createApp(
    defineComponent({
      render: () =>
        h(
          Dialog,
          { open: true, title: 'Model config' },
          {
            default: () => h('button', { type: 'button', class: 'inside' }, 'Save'),
            foot: () => h('button', { type: 'button', class: 'last' }, 'Confirm'),
          },
        ),
    }),
  );
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, () => defineComponent({ render: () => h('svg') }));
  app.mount(host);
  await nextTick();
  await nextTick();
  return document.querySelector<HTMLElement>('.ui-dialog')!;
}

describe('Dialog initial focus', () => {
  it('focuses the dialog panel instead of the close button when no initialFocus is given', async () => {
    const panel = await openDialog();
    expect(document.activeElement).toBe(panel);
  });

  it('wraps Shift+Tab from the panel to the last focusable control inside the dialog', async () => {
    const panel = await openDialog();
    panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(panel.querySelector('.last'));
  });
});
