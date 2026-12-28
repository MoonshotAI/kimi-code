// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import Checkbox from '../../../src/renderer/ui/components/ui/Checkbox.vue';

let app: App | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  host = undefined;
});

async function mountCheckbox(props: Record<string, unknown>) {
  host = document.createElement('div');
  document.body.append(host);
  const updated: boolean[] = [];
  const changed: boolean[] = [];
  app = createApp(Checkbox, {
    modelValue: false,
    label: 'kimi-k3',
    ...props,
    'onUpdate:modelValue': (value: boolean) => updated.push(value),
    onChange: (value: boolean) => changed.push(value),
  });
  app.mount(host);
  await nextTick();
  return { host, updated, changed };
}

const sfc = readFileSync(resolve(__dirname, '../../../src/renderer/ui/components/ui/Checkbox.vue'), 'utf8');
const style = Array.from(sfc.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g), (m) => m[1]).join('\n');

describe('Checkbox', () => {
  it('emits update:modelValue and change on toggle, and stays silent when disabled', async () => {
    const { host: el, updated, changed } = await mountCheckbox({ modelValue: false });
    const input = el.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(input.getAttribute('aria-label')).toBe('kimi-k3');
    expect(input.getAttribute('aria-checked')).toBeNull();
    expect(el.querySelector('.ui-check')?.classList.contains('ui-check--sm')).toBe(true);
    input.click();
    await nextTick();
    expect(updated).toEqual([true]);
    expect(changed).toEqual([true]);

    app?.unmount();
    const disabled = await mountCheckbox({ modelValue: true, disabled: true });
    const disabledInput = disabled.host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(disabledInput.disabled).toBe(true);
    disabledInput.click();
    await nextTick();
    expect(disabled.updated).toEqual([]);
    expect(disabled.changed).toEqual([]);
  });

  it('exposes indeterminate as aria-checked="mixed" with the box marked on', async () => {
    const { host: el } = await mountCheckbox({ modelValue: false, indeterminate: true });
    const input = el.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(input.indeterminate).toBe(true);
    expect(input.getAttribute('aria-checked')).toBe('mixed');
    expect(el.querySelector('.ui-check')?.classList.contains('is-on')).toBe(true);
  });

  it('renders a decorative checkbox hidden from assistive technology without an input', async () => {
    const { host: el } = await mountCheckbox({ modelValue: true, decorative: true, size: 'md' });
    expect(el.querySelector('input')).toBeNull();
    const visual = el.querySelector<HTMLElement>('.ui-check')!;
    expect(visual.getAttribute('aria-hidden')).toBe('true');
    expect(visual.classList.contains('ui-check--md')).toBe(true);
    expect(visual.classList.contains('is-on')).toBe(true);
  });

  it('matches the 07c box geometry: 12px sm / 16px md inside a 16/20px slot, 1px F4 stroke, 3px/4px radius, transparent rest fill', () => {
    expect(style).toMatch(/\.ui-check__box\s*\{[^}]*width:\s*12px;[^}]*height:\s*12px;[^}]*margin:\s*2px;[^}]*border:\s*1px solid var\(--color-fill-4\);[^}]*border-radius:\s*3px;[^}]*background:\s*var\(--ui-check-background, transparent\);/);
    expect(style).toMatch(/\.ui-check--md \.ui-check__box\s*\{\s*width:\s*16px;\s*height:\s*16px;\s*border-radius:\s*4px;\s*\}/);
    expect(style).toMatch(/\.ui-check\.is-on \.ui-check__box\s*\{\s*background:\s*var\(--ui-check-background, var\(--color-accent\)\);\s*border-color:\s*var\(--color-accent\);\s*\}/);
    expect(style).not.toContain('var(--color-line-strong)');
    expect(style).not.toContain('var(--radius-sm)');
  });
});
