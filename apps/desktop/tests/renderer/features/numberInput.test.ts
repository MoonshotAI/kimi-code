// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, describe, expect, it } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey, NumberInput } from '../../../src/renderer/ui';
import { getIcon, type IconName } from '../../../src/renderer/ui/icons/icons';

let app: App | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  app?.unmount();
  app = null;
  host?.remove();
  host = null;
});

type MountOptions = {
  min?: number;
  max?: number;
  step?: number;
  placeholder?: number;
  size?: 'sm' | 'md';
  disabled?: boolean;
  readonly?: boolean;
  error?: boolean;
  class?: string;
  onChange?: (value: number | null) => void;
  onFocus?: (event: FocusEvent) => void;
  onBlur?: (event: FocusEvent) => void;
};

type NumberInputHandle = {
  focus: () => void;
  blur: () => void;
  el: HTMLInputElement | undefined;
};

function mount(initial: number | null, opts: MountOptions = {}, realIcons = false) {
  const value = ref<number | null>(initial);
  const updates: (number | null)[] = [];
  const handle = ref<NumberInputHandle>();
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () =>
      h(NumberInput, {
        ref: handle,
        modelValue: value.value,
        min: opts.min ?? 9,
        max: opts.max ?? 32,
        step: opts.step,
        size: opts.size,
        placeholder: opts.placeholder,
        disabled: opts.disabled,
        readonly: opts.readonly,
        error: opts.error,
        class: opts.class,
        'aria-label': 'Size',
        'onUpdate:modelValue': (next: number | null) => {
          updates.push(next);
          value.value = next;
        },
        onChange: opts.onChange,
        onFocus: opts.onFocus,
        onBlur: opts.onBlur,
      }),
  });
  app.provide(IconResolverKey, realIcons
    ? (name) => getIcon(name as IconName)?.component
    : (name) => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  const root = host.querySelector<HTMLElement>('.ui-number-input')!;
  const [dec, inc] = [...host.querySelectorAll<HTMLButtonElement>('.ui-number-input__step')];
  const input = host.querySelector<HTMLInputElement>('input')!;
  return { value, updates, root, dec: dec!, inc: inc!, input, handle };
}

async function type(input: HTMLInputElement, text: string) {
  input.value = text;
  input.dispatchEvent(new Event('input'));
  await nextTick();
}

describe('NumberInput', () => {
  it('renders a text field with labelled step buttons', () => {
    const { dec, inc, input } = mount(13);
    expect(input.type).toBe('text');
    expect(input.value).toBe('13');
    expect(input.getAttribute('aria-label')).toBe('Size');
    expect(dec.getAttribute('aria-label')).toBe('Decrease');
    expect(inc.getAttribute('aria-label')).toBe('Increase');
  });

  it('draws a registered minus and plus glyph in the step buttons', () => {
    const { dec, inc } = mount(13, {}, true);
    expect(dec.getAttribute('aria-label')).toBe('Decrease');
    expect(inc.getAttribute('aria-label')).toBe('Increase');
    expect(dec.querySelector('svg')).not.toBeNull();
    expect(inc.querySelector('svg')).not.toBeNull();
    expect(getIcon('minus')).toBeDefined();
    expect(getIcon('plus')).toBeDefined();
  });

  it('steps with the buttons and disables at the bounds', async () => {
    const { value, dec, inc, input } = mount(31);
    inc.click();
    await nextTick();
    expect(value.value).toBe(32);
    expect(input.value).toBe('32');
    expect(inc.disabled).toBe(true);
    expect(dec.disabled).toBe(false);
    dec.click();
    await nextTick();
    expect(value.value).toBe(31);
    expect(inc.disabled).toBe(false);
  });

  it('honours the step and clamps when stepping past a bound', async () => {
    const { value, inc } = mount(30, { step: 5 });
    inc.click();
    await nextTick();
    expect(value.value).toBe(32);
  });

  it('steps from the placeholder when empty', async () => {
    const { value, inc, input } = mount(null, { placeholder: 13 });
    expect(input.value).toBe('');
    inc.click();
    await nextTick();
    expect(value.value).toBe(14);
  });

  it('commits typed values on blur, clamped', async () => {
    const { value, updates, input } = mount(13);
    await type(input, '40');
    expect(updates).toEqual([]);
    input.dispatchEvent(new Event('blur'));
    await nextTick();
    expect(value.value).toBe(32);
    expect(input.value).toBe('32');
  });

  it('commits on Enter and reverts invalid input', async () => {
    const { value, updates, input } = mount(13);
    await type(input, '5');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await nextTick();
    expect(value.value).toBe(9);
    await type(input, 'abc');
    input.dispatchEvent(new Event('blur'));
    await nextTick();
    expect(value.value).toBe(9);
    expect(input.value).toBe('9');
    expect(updates).toEqual([9]);
  });

  it('clears to null when emptied', async () => {
    const { value, input } = mount(13, { placeholder: 13 });
    await type(input, '');
    input.dispatchEvent(new Event('blur'));
    await nextTick();
    expect(value.value).toBeNull();
  });

  it('steps with ArrowUp and ArrowDown', async () => {
    const { value, input } = mount(13);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }));
    await nextTick();
    expect(value.value).toBe(14);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    await nextTick();
    expect(value.value).toBe(12);
  });

  it('emits change with the clamped value on Enter and blur, skipping invalid or unchanged commits', async () => {
    const changes: (number | null)[] = [];
    const { input } = mount(13, { onChange: (next) => changes.push(next) });
    await type(input, '40');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await nextTick();
    await type(input, '32');
    input.dispatchEvent(new Event('blur'));
    await nextTick();
    await type(input, 'abc');
    input.dispatchEvent(new Event('blur'));
    await nextTick();
    await type(input, '');
    input.dispatchEvent(new Event('blur'));
    await nextTick();
    expect(changes).toEqual([32, null]);
  });

  it('emits focus and blur events', async () => {
    const events: string[] = [];
    const { input } = mount(13, {
      onFocus: () => events.push('focus'),
      onBlur: () => events.push('blur'),
    });
    input.dispatchEvent(new FocusEvent('focus'));
    input.dispatchEvent(new FocusEvent('blur'));
    await nextTick();
    expect(events).toEqual(['focus', 'blur']);
  });

  it('locks the field and step buttons when readonly', async () => {
    const { value, root, dec, inc, input } = mount(13, { readonly: true });
    expect(root.classList.contains('is-readonly')).toBe(true);
    expect(input.readOnly).toBe(true);
    expect(dec.disabled).toBe(true);
    expect(inc.disabled).toBe(true);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }));
    await nextTick();
    expect(value.value).toBe(13);
  });

  it('disables the field and step buttons when disabled', () => {
    const { root, dec, inc, input } = mount(13, { disabled: true });
    expect(root.classList.contains('is-disabled')).toBe(true);
    expect(input.disabled).toBe(true);
    expect(dec.disabled).toBe(true);
    expect(inc.disabled).toBe(true);
  });

  it('marks the error state and keeps caller classes on the wrapper', () => {
    const { root, input } = mount(13, { error: true, class: 'w-full' });
    expect(root.classList.contains('has-error')).toBe(true);
    expect(root.classList.contains('w-full')).toBe(true);
    expect(input.classList.contains('w-full')).toBe(false);
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });

  it('exposes focus, blur, and the input element', () => {
    const { input, handle } = mount(13);
    expect(handle.value?.el).toBe(input);
    handle.value?.focus();
    expect(document.activeElement).toBe(input);
    handle.value?.blur();
    expect(document.activeElement).not.toBe(input);
  });
});
