// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import Switch from '../../../src/renderer/ui/components/ui/Switch.vue';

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

const sfc = readFileSync(resolve(__dirname, '../../../src/renderer/ui/components/ui/Switch.vue'), 'utf8');
const style = Array.from(sfc.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g), (m) => m[1]).join('\n');

describe('Switch', () => {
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
    const { host: el } = await mountSwitch({ modelValue: true, size: 'md', decorative: true });
    expect(el.querySelector('button')).toBeNull();
    const visual = el.querySelector<HTMLElement>('.ui-switch')!;
    expect(visual.getAttribute('aria-hidden')).toBe('true');
    expect(visual.classList.contains('ui-switch--md')).toBe(true);
    expect(visual.classList.contains('is-on')).toBe(true);
  });

  it('uses 32×18 and 44×24 borderless tracks with 2px thumb insets', () => {
    expect(style).toMatch(/\.ui-switch\s*\{[^}]*width:\s*32px;[^}]*height:\s*18px;[^}]*border:\s*none;/);
    expect(style).toMatch(/\.ui-switch--md\s*\{[^}]*width:\s*44px;[^}]*height:\s*24px;/);
    expect(style).toMatch(/--ui-switch-thumb:\s*14px;[^}]*--ui-switch-inset:\s*2px;/);
    expect(style).toMatch(/\.ui-switch--md\s*\{[^}]*--ui-switch-thumb:\s*20px;/);
  });

  it('uses KMBlue for the on track and F3 fill for the off track without borders', () => {
    expect(style).toContain('background: var(--color-fill-3);');
    expect(style).toMatch(/\.ui-switch\.is-on\s*\{\s*background:\s*var\(--color-accent\);\s*\}/);
    expect(style).not.toContain('var(--color-line-strong)');
  });

  it('shrinks the thumb only on direct pointer hover anchored to its edge, and drops transitions under reduced motion', () => {
    expect(style).toMatch(/button\.ui-switch\.is-hover:not\(:disabled\) \.ui-switch__thumb\s*\{[^}]*width:\s*var\(--ui-switch-hover-thumb\);[^}]*height:\s*var\(--ui-switch-hover-thumb\);/);
    expect(style).toMatch(/button\.ui-switch\.is-on\.is-hover:not\(:disabled\) \.ui-switch__thumb\s*\{\s*left:\s*calc\(100% - var\(--ui-switch-hover-thumb\) - var\(--ui-switch-inset\)\);\s*\}/);
    expect(style).not.toMatch(/\.ui-switch[^{]*:hover/);
    expect(style).not.toContain('1.125');
    expect(style).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.ui-switch,\s*\.ui-switch__thumb\s*\{\s*transition:\s*none;\s*\}\s*\}/);
  });

  it('tracks direct pointer hover on the switch itself and ignores touch pointers', async () => {
    const { host: el } = await mountSwitch({ modelValue: false });
    const button = el.querySelector<HTMLButtonElement>('button[role="switch"]')!;
    const pointer = (type: string, pointerType: string): Event => {
      const event = new Event(type, { bubbles: false });
      Object.defineProperty(event, 'pointerType', { value: pointerType });
      return event;
    };

    button.dispatchEvent(pointer('pointerenter', 'touch'));
    await nextTick();
    expect(button.classList.contains('is-hover')).toBe(false);

    button.dispatchEvent(pointer('pointerenter', 'mouse'));
    await nextTick();
    expect(button.classList.contains('is-hover')).toBe(true);

    button.dispatchEvent(pointer('pointerleave', 'mouse'));
    await nextTick();
    expect(button.classList.contains('is-hover')).toBe(false);
  });

  it('still toggles when a wrapping label text is clicked', async () => {
    host = document.createElement('div');
    document.body.append(host);
    const emitted: boolean[] = [];
    app = createApp({
      render: () =>
        h('label', [
          h('span', '系统通知'),
          h(Switch, {
            modelValue: false,
            label: '系统通知',
            'onUpdate:modelValue': (value: boolean) => emitted.push(value),
          }),
        ]),
    });
    app.mount(host);
    await nextTick();

    host.querySelector('span')!.click();
    await nextTick();
    expect(emitted).toEqual([true]);
  });

  it('dims off-disabled switches to 40% and uses a 40% KMBlue track with the DS disabled thumb for on-disabled switches', () => {
    const tokens = readFileSync(resolve(__dirname, '../../../src/renderer/ui/style.css'), 'utf8');
    expect(style).toMatch(/\.ui-switch\.is-disabled\s*\{\s*opacity:\s*0\.4;\s*\}/);
    expect(style).toMatch(/\.ui-switch\.is-on\.is-disabled\s*\{[^}]*opacity:\s*1;[^}]*background:\s*color-mix\(in srgb, var\(--color-accent\) 40%, transparent\);/);
    expect(style).toMatch(/\.ui-switch\.is-on\.is-disabled \.ui-switch__thumb\s*\{\s*background:\s*var\(--color-switch-thumb-disabled\);\s*\}/);
    expect(tokens).toContain('--color-switch-thumb-disabled: light-dark(#ffffff, rgba(255, 255, 255, 0.4));');
  });
});
