// @vitest-environment jsdom
import { createApp, h, nextTick, ref } from 'vue';
import { afterEach, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import ComposerThreadAccess from '../src/composer/ComposerThreadAccess.vue';

let unmount: (() => void) | undefined;
afterEach(() => { unmount?.(); document.body.replaceChildren(); });

it('switches a thread between editing and read-only, and reports only a real change', async () => {
  const readOnly = ref(false);
  const changed = vi.fn((next: boolean) => { readOnly.value = next; });
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp({ render: () => h(ComposerThreadAccess, { readOnly: readOnly.value, 'onUpdate:readOnly': changed }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  unmount = () => app.unmount();
  const button = () => host.querySelector<HTMLButtonElement>('[data-testid="thread-access"]')!;
  const pick = async (label: string) => {
    button().click();
    await nextTick();
    const options = [...document.querySelectorAll<HTMLElement>('.thread-access-option')];
    expect(options.filter((option) => option.getAttribute('aria-checked') === 'true')).toHaveLength(1);
    options.find((option) => option.textContent!.includes(label))!.click();
    await nextTick();
  };

  expect(button().getAttribute('aria-label')).toBe('Can edit files');
  await pick('Can edit files');
  expect(changed).not.toHaveBeenCalled();
  await pick('Read-only');
  expect(changed.mock.calls).toEqual([[true]]);
  expect(button().getAttribute('aria-label')).toBe('Read-only');
});
