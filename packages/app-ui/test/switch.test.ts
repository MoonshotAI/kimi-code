// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import Switch from '../src/components/ui/Switch.vue';

let app: App | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  host = undefined;
});

async function mountSwitch(props: Record<string, unknown>): Promise<{ host: HTMLDivElement; emitted: boolean[] }> {
  host = document.createElement('div');
  document.body.append(host);
  const emitted: boolean[] = [];
  app = createApp(Switch, {
    modelValue: false,
    label: '系统通知',
    ...props,
    'onUpdate:modelValue': (value: boolean) => emitted.push(value),
  });
  app.mount(host);
  await nextTick();
  return { host, emitted };
}

describe('Switch behavior', () => {
  it('emits the inverse value on click and stays silent when disabled', async () => {
    const { host: el, emitted } = await mountSwitch({ modelValue: false });
    const button = el.querySelector<HTMLButtonElement>('button[role="switch"]')!;
    expect(button.getAttribute('aria-checked')).toBe('false');
    expect(button.getAttribute('aria-label')).toBe('系统通知');
    button.click();
    await nextTick();
    expect(emitted).toEqual([true]);

    app?.unmount();
    const disabled = await mountSwitch({ modelValue: true, disabled: true });
    const disabledButton = disabled.host.querySelector<HTMLButtonElement>('button[role="switch"]')!;
    expect(disabledButton.disabled).toBe(true);
    disabledButton.click();
    await nextTick();
    expect(disabled.emitted).toEqual([]);
  });

  it('renders a decorative switch as hidden from assistive technology without a button', async () => {
    const { host: el } = await mountSwitch({ modelValue: true, size: 'lg', decorative: true });
    expect(el.querySelector('button')).toBeNull();
    const visual = el.querySelector<HTMLElement>('.ui-switch')!;
    expect(visual.getAttribute('aria-hidden')).toBe('true');
    expect(visual.classList.contains('ui-switch--lg')).toBe(true);
    expect(visual.classList.contains('is-on')).toBe(true);
  });
});
