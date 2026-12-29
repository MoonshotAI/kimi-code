// @vitest-environment jsdom
import { h, nextTick, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import ScrollArea from '../../../src/renderer/ui/components/ui/ScrollArea.vue';
import Select from '../../../src/renderer/ui/components/ui/Select.vue';
import Toast from '../../../src/renderer/ui/components/ui/Toast.vue';
import { useOverlayScrollbar, type UseOverlayScrollbar } from '../../../src/renderer/ui/composables/useOverlayScrollbar';
import { cleanup, msg, press, render, screen, settle, textOf, typeInto } from '../features/helpers/dom';

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function pointer(target: EventTarget, type: string, at: { x?: number; y?: number; id?: number } = {}): Event {
  const event = Object.assign(
    new MouseEvent(type, { bubbles: true, cancelable: true, clientX: at.x ?? 0, clientY: at.y ?? 0 }), { pointerId: at.id ?? 1 },
  );
  target.dispatchEvent(event);
  return event;
}

describe('the select control', () => {
  const FONTS = [
    { value: 'system', label: 'System', disabled: true, group: 'Built in' },
    { value: 'inter', label: 'Inter', group: 'Built in' },
    { value: 'mono', label: 'Mono', group: 'Installed', description: 'Fixed width' },
    { value: 'serif', label: 'Serif', disabled: true, group: 'Installed' },
    { value: 'slab', label: 'Slab', group: 'Installed' },
  ];

  function mountSelect(initial = 'inter', extra: Record<string, unknown> = {}) {
    const value = ref(initial);
    const changes: string[] = [];
    render(Select, () => ({
      modelValue: value.value, options: FONTS, placeholder: 'Pick a font', 'aria-label': 'Font', ...extra,
      'onUpdate:modelValue': (next: string) => { changes.push(next); value.value = next; },
    }));
    const trigger = screen.getByRole('combobox');
    const key = async (...names: string[]) => {
      let last!: KeyboardEvent;
      for (const name of names) {
        last = press(trigger, name);
        await settle();
      }
      return last;
    };
    return { trigger, changes, key, isOpen: () => screen.queryByRole('listbox') !== null };
  }

  it('is worked by the arrow keys, skipping what is not available and wrapping around', async () => {
    const { trigger, changes, key, isOpen } = mountSelect();
    expect(textOf(trigger)).toBe('Inter');
    trigger.focus();
    expect((await key('ArrowDown')).defaultPrevented).toBe(true);
    expect(isOpen()).toBe(true);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    await key('Enter');
    expect(changes).toEqual(['mono']);
    expect(isOpen()).toBe(false);
    expect(document.activeElement).toBe(trigger);

    await key('Enter', 'ArrowDown', 'ArrowDown', 'Enter');
    await key(' ', 'ArrowUp', ' ');
    await key('Enter', 'Home', 'Enter');
    await key('Enter', 'End', 'Enter');
    expect(changes).toEqual(['mono', 'inter', 'slab', 'inter', 'slab']);
    expect(textOf(trigger)).toBe('Slab');

    for (const name of ['Enter', ' ', 'Enter']) expect((await key(name)).defaultPrevented).toBe(true);
    expect((await key('PageDown')).defaultPrevented).toBe(true);
    expect((await key('Escape')).defaultPrevented).toBe(true);
    expect(isOpen()).toBe(false);
    expect((await key('PageDown')).defaultPrevented).toBe(false);
    await key('Enter', 'ArrowUp', 'Tab');
    expect(isOpen()).toBe(false);
    await key('Enter', 'Enter');
    expect(changes).toHaveLength(5);
  });

  it('is worked by the mouse and names its groups and choices', async () => {
    const { trigger, changes, isOpen } = mountSelect('', {});
    expect(textOf(trigger)).toBe('Pick a font');
    trigger.click();
    await settle();
    const list = screen.getByRole('listbox');
    expect(textOf(list)).toBe('Built in System Inter Installed Mono Fixed width Serif Slab');
    expect(screen.getAllByRole('option').map((option) => option.getAttribute('aria-selected'))).toEqual(Array(5).fill('false'));
    screen.getByRole('option', { name: 'Serif' }).click();
    await settle();
    expect(changes).toEqual([]);
    expect(isOpen()).toBe(true);
    screen.getByRole('option', { name: 'Slab' }).dispatchEvent(new MouseEvent('mouseenter'));
    press(trigger, 'Enter');
    await settle();
    expect(changes).toEqual(['slab']);
    trigger.click();
    await settle();
    expect(screen.getByRole('option', { name: 'Slab' }).getAttribute('aria-selected')).toBe('true');
    screen.getByRole('option', { name: 'Slab' }).click();
    await settle();
    expect(changes).toEqual(['slab']);
    expect(isOpen()).toBe(false);
    for (const open of [true, false]) {
      pointer(trigger, 'pointerdown');
      await settle();
      pointer(trigger, 'pointerup');
      trigger.click();
      await settle();
      expect(isOpen()).toBe(open);
    }
  });

  it('closes when the user clicks or moves elsewhere, but not while pressing inside the list', async () => {
    const outside = document.createElement('button');
    document.body.append(outside);
    const { trigger, changes, isOpen } = mountSelect();
    const open = async () => {
      trigger.focus();
      trigger.click();
      await settle();
    };

    await open();
    pointer(outside, 'pointerdown');
    await settle();
    expect(isOpen()).toBe(false);

    await open();
    const list = screen.getByRole('listbox');
    pointer(list, 'pointerdown');
    outside.focus();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(isOpen()).toBe(true);
    pointer(document, 'pointerup');
    expect(document.activeElement).toBe(trigger);

    outside.focus();
    await vi.waitFor(() => expect(isOpen()).toBe(false));
    expect(document.activeElement).toBe(outside);
    expect(changes).toEqual([]);
  });

  it('keeps the page behind an open list from scrolling and gives scrolling back afterwards', async () => {
    const { trigger } = mountSelect();
    const scroll = (target: EventTarget, type = 'wheel') => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(scroll(document.body)).toBe(false);
    trigger.click();
    await settle();
    expect(scroll(document.body)).toBe(true);
    expect(scroll(screen.getByRole('option', { name: 'Inter' }))).toBe(false);
    pointer(document.body, 'pointerdown');
    await settle();
    expect(scroll(document.body)).toBe(false);
    expect(scroll(document.body, 'touchmove')).toBe(true);
    pointer(document.body, 'pointerup');
    expect(scroll(document.body, 'touchmove')).toBe(false);
    press(trigger, 'Enter');
    await settle();
    expect(scroll(document.body)).toBe(true);
    press(trigger, 'Escape');
    await settle();
    expect(scroll(document.body)).toBe(false);
  });

  it('offers the first available choice when nothing is chosen yet, and keeps the marked choice in sight', async () => {
    const { trigger, changes, key } = mountSelect('');
    const inSight = (name: string) => {
      const list = screen.getByRole('listbox');
      const top = screen.getAllByRole('option').indexOf(screen.getByRole('option', { name })) * 30;
      return top >= list.scrollTop && top + 30 <= list.scrollTop + 60;
    };
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(60);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(30);
    vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function offsetTop(this: HTMLElement) {
      return screen.queryAllByRole('option').indexOf(this) * 30;
    });
    await key('Enter', 'Enter');
    expect(changes).toEqual(['inter']);
    expect((await key('End')).defaultPrevented).toBe(true);
    await key('Enter');
    expect((await key('ArrowUp')).defaultPrevented).toBe(true);
    await key('Escape', 'Enter', 'End');
    expect(inSight('Slab')).toBe(true);
    await key('ArrowDown');
    expect(inSight('Inter')).toBe(true);
    await key('ArrowUp', 'Enter', 'Enter');
    expect(changes).toEqual(['inter', 'slab']);
    expect(inSight('Slab')).toBe(true);
    trigger.blur();
  });

  it('stays open while the user is in another app and still has the focus in this one', async () => {
    const { trigger, isOpen } = mountSelect();
    trigger.focus();
    trigger.click();
    await settle();
    trigger.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    await settle();
    expect(isOpen()).toBe(true);
  });

  it('stays closed when it is disabled', async () => {
    const { trigger, isOpen, key } = mountSelect('inter', { disabled: true });
    trigger.click();
    await key('Enter', 'ArrowDown');
    expect(isOpen()).toBe(false);
  });

  it('defaults to a filled medium control and takes the outlined variant and small size', () => {
    const filled = render(Select, { modelValue: 'inter', options: FONTS });
    const classes = (host: HTMLElement) => [...host.querySelector('.ui-select')!.classList];
    expect(classes(filled.host)).toContain('ui-select--filled');
    expect(classes(filled.host)).toContain('ui-select--md');
    const outlined = render(Select, { modelValue: 'inter', options: FONTS, variant: 'outlined', size: 'sm' });
    expect(classes(outlined.host)).toContain('ui-select--outlined');
    expect(classes(outlined.host)).toContain('ui-select--sm');
  });

  it('clears a chosen value without opening the list, and offers no clear button when empty or disabled', async () => {
    const cleared: number[] = [];
    const value = ref<string>('inter');
    const { host } = render(Select, () => ({
      modelValue: value.value,
      options: FONTS,
      clearable: true,
      clearLabel: 'Clear font',
      'onUpdate:modelValue': (next: string) => { value.value = next; },
      onClear: () => cleared.push(1),
    }));
    const clearButton = () => host.querySelector<HTMLButtonElement>('button[aria-label="Clear font"]');
    clearButton()!.click();
    await settle();
    expect(value.value).toBe('');
    expect(cleared).toHaveLength(1);
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(clearButton()).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('combobox'));

    const disabled = render(Select, { modelValue: 'inter', options: FONTS, clearable: true, disabled: true, clearLabel: 'Clear font' });
    expect(disabled.host.querySelector('button[aria-label="Clear font"]')).toBeNull();
  });

  it('filters choices by label, walks them with the arrows, picks with Enter and forgets the query on close', async () => {
    const { trigger, changes, isOpen } = mountSelect('inter', { filterable: true, filterPlaceholder: 'Filter fonts' });
    trigger.click();
    await settle();
    const input = screen.getByRole('textbox', { name: 'Filter fonts' }) as HTMLInputElement;
    expect(document.activeElement).toBe(input);

    typeInto(input, 'N');
    await settle();
    expect(screen.getAllByRole('option').map(textOf)).toEqual(['Inter', 'Mono Fixed width']);
    press(input, 'ArrowDown');
    await settle();
    press(input, 'Enter');
    await settle();
    expect(changes).toEqual(['mono']);
    expect(isOpen()).toBe(false);
    expect(document.activeElement).toBe(trigger);

    trigger.click();
    await settle();
    const reopened = screen.getByRole('textbox', { name: 'Filter fonts' }) as HTMLInputElement;
    expect(reopened.value).toBe('');
    expect(screen.getAllByRole('option')).toHaveLength(FONTS.length);

    typeInto(reopened, 'zzz');
    await settle();
    expect(screen.queryAllByRole('option')).toEqual([]);
    expect(textOf(screen.getByRole('listbox'))).toBe(msg('mention.noMatch'));

    press(reopened, 'Escape');
    await settle();
    expect(isOpen()).toBe(false);
  });

  it('leaves Enter to the input method while composing', async () => {
    const { trigger, changes, isOpen } = mountSelect('', { filterable: true, filterPlaceholder: 'Filter fonts' });
    trigger.click();
    await settle();
    const input = screen.getByRole('textbox', { name: 'Filter fonts' });
    document.dispatchEvent(new Event('compositionstart'));
    press(input, 'Enter');
    await settle();
    expect(changes).toEqual([]);
    expect(isOpen()).toBe(true);
    input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    press(input, 'Enter');
    await settle();
    expect(changes).toEqual(['inter']);
    expect(isOpen()).toBe(false);
  });

  it('leaves Escape and Tab to the input method while composing', async () => {
    const { trigger, isOpen } = mountSelect('', { filterable: true, filterPlaceholder: 'Filter fonts' });
    trigger.click();
    await settle();
    const input = screen.getByRole('textbox', { name: 'Filter fonts' });
    document.dispatchEvent(new Event('compositionstart'));
    press(input, 'Escape');
    await settle();
    expect(isOpen()).toBe(true);
    press(input, 'Tab');
    await settle();
    expect(isOpen()).toBe(true);
    input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    press(input, 'Escape');
    await settle();
    expect(isOpen()).toBe(false);
  });
});

describe('dragging a scrollbar', () => {
  function sized(el: HTMLElement, metrics: Record<string, number>): HTMLElement {
    for (const [name, value] of Object.entries(metrics)) Object.defineProperty(el, name, { value, configurable: true });
    return el;
  }

  it.each([
    { orientation: 'vertical', client: 'clientHeight', content: 'scrollHeight', scroll: 'scrollTop', axis: 'y' },
    { orientation: 'horizontal', client: 'clientWidth', content: 'scrollWidth', scroll: 'scrollLeft', axis: 'x' },
  ] as const)('moves a $orientation area with the finger that took hold of it', async ({ orientation, client, content, scroll, axis }) => {
    vi.useFakeTimers();
    const setPointerCapture = vi.fn();
    vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '0' }));
    const { host } = render({ render: () => h(ScrollArea, { orientation, hideDelay: 100 }, { default: () => h('p', 'long text') }) });
    const area = sized(host.querySelector<HTMLElement>('[tabindex="0"]')!, { [client]: 200, [content]: 800 });
    area.dispatchEvent(new Event('scroll'));
    await nextTick();
    const bar = area.parentElement!.querySelector<HTMLElement>('[aria-hidden="true"]')!;
    const thumb = Object.assign(bar.firstElementChild as HTMLElement, { setPointerCapture });
    expect(bar.classList.contains('is-visible')).toBe(true);

    pointer(thumb, 'pointermove', { [axis]: 90, id: 7 });
    expect(area[scroll]).toBe(0);
    expect(pointer(thumb, 'pointerdown', { [axis]: 10, id: 7 }).defaultPrevented).toBe(true);
    expect(setPointerCapture).toHaveBeenCalledWith(7);
    pointer(thumb, 'pointermove', { [axis]: 85, id: 8 });
    expect(area[scroll]).toBe(0);
    pointer(thumb, 'pointermove', { [axis]: 85, id: 7 });
    expect(area[scroll]).toBe(300);
    area.dispatchEvent(new Event('scroll'));
    vi.advanceTimersByTime(500);
    await nextTick();
    expect(bar.classList.contains('is-visible')).toBe(true);
    pointer(thumb, 'pointerup', { id: 8 });
    pointer(thumb, 'pointermove', { [axis]: 10, id: 7 });
    expect(area[scroll]).toBe(0);
    pointer(thumb, 'pointerup', { id: 7 });
    pointer(thumb, 'pointermove', { [axis]: 85, id: 7 });
    expect(area[scroll]).toBe(0);
    vi.advanceTimersByTime(100);
    await nextTick();
    expect(bar.classList.contains('is-visible')).toBe(false);
  });

  it('moves a list with the thumb laid over it, and keeps the thumb in sight until it is let go', () => {
    const list = sized(document.createElement('div'), { clientHeight: 200, scrollHeight: 800 });
    let bar!: UseOverlayScrollbar;
    const { unmount } = render({ setup() { bar = useOverlayScrollbar(ref(list)); return () => null; } });
    const thumb = document.createElement('i');
    document.body.append(thumb);
    thumb.addEventListener('pointerdown', (event) => bar.onThumbPointerDown(event as PointerEvent));

    pointer(thumb, 'pointerdown', { y: 0 });
    pointer(window, 'pointermove', { y: 75 });
    expect(list.scrollTop).toBe(0);
    bar.update();
    bar.onThumbMouseEnter();
    expect(bar.thumbVisible.value).toBe(true);
    bar.onThumbMouseLeave();
    expect(bar.thumbVisible.value).toBe(false);

    pointer(thumb, 'pointerdown', { y: 0, id: 3 });
    expect(bar.thumbVisible.value).toBe(true);
    pointer(window, 'pointermove', { y: 75, id: 4 });
    expect(list.scrollTop).toBe(0);
    pointer(window, 'pointermove', { y: 75, id: 3 });
    expect(list.scrollTop).toBe(300);
    pointer(window, 'pointerup', { id: 4 });
    expect(bar.thumbVisible.value).toBe(true);
    pointer(window, 'pointerup', { id: 3 });
    expect(bar.thumbVisible.value).toBe(false);
    pointer(window, 'pointermove', { y: 0, id: 3 });
    expect(list.scrollTop).toBe(300);

    expect(pointer(thumb, 'pointerdown', { y: 0, id: 6 }).defaultPrevented).toBe(true);
    pointer(window, 'pointercancel', { id: 6 });
    expect(bar.thumbVisible.value).toBe(false);
    pointer(window, 'pointermove', { y: 150, id: 6 });
    expect(list.scrollTop).toBe(300);

    pointer(thumb, 'pointerdown', { y: 0, id: 5 });
    unmount();
    pointer(window, 'pointermove', { y: 75, id: 5 });
    expect(list.scrollTop).toBe(300);
  });
});

describe('a notice', () => {
  const details = [{ label: 'Path', value: '/work/config.toml' }, { label: 'Line', value: '12' }];

  function mountToast(props: Record<string, unknown>) {
    const closed = vi.fn();
    render(Toast, { ...props, onClose: closed });
    return { closed, toast: screen.getByRole('status'), button: (name: string) => screen.getByRole('button', { name }) };
  }

  it('waits while the pointer is on it or its details are open, then leaves', async () => {
    vi.useFakeTimers();
    const { closed, toast, button } = mountToast({ title: 'Could not read the settings', tone: 'warning', duration: 1000, details });
    toast.dispatchEvent(new Event('pointerenter'));
    vi.advanceTimersByTime(5000);
    button(msg('warnings.showDetails')).click();
    await nextTick();
    expect(textOf(toast)).toContain('Path /work/config.toml Line 12');
    toast.dispatchEvent(new Event('pointerleave'));
    vi.advanceTimersByTime(5000);
    expect(closed).not.toHaveBeenCalled();
    button(msg('warnings.hideDetails')).click();
    await nextTick();
    expect(textOf(toast)).not.toContain('/work/config.toml');
    vi.advanceTimersByTime(1000);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('waits for a reader who opened its details without a mouse', async () => {
    vi.useFakeTimers();
    const { closed, button } = mountToast({ title: 'Could not read the settings', duration: 1000, details });
    button(msg('warnings.showDetails')).click();
    await nextTick();
    vi.advanceTimersByTime(5000);
    expect(closed).not.toHaveBeenCalled();
  });

  it('copies everything it says and shows that it did for a moment', async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const { button } = mountToast({ title: 'Could not read the settings', message: 'The file is not valid.', details });
    button(msg('warnings.copyDetails')).click();
    await settle(8);
    button(msg('warnings.copyDetails')).click();
    await settle(8);
    expect(writeText).toHaveBeenLastCalledWith(
      `Could not read the settings\nThe file is not valid.\n\n${msg('warnings.diagnostics')}:\nPath: /work/config.toml\nLine: 12`,
    );
    button(msg('warnings.copied'));
    vi.advanceTimersByTime(1400);
    await nextTick();
    button(msg('warnings.copyDetails'));
  });

  it.each(['card', 'bar'] as const)('offers its actions and can be dismissed as a %s', (layout) => {
    const undo = vi.fn();
    const leave = vi.fn(({ dismiss }: { dismiss: () => void }) => dismiss());
    const { closed, button } = mountToast({ title: 'Archived', layout, actions: [{ label: 'Undo', onClick: undo }, { label: 'Leave', onClick: leave }] });
    button('Undo').click();
    expect(undo).toHaveBeenCalledTimes(1);
    expect(closed).not.toHaveBeenCalled();
    button('Leave').click();
    expect(closed).toHaveBeenCalledTimes(1);
    button(msg('common.dismiss')).click();
    expect(closed).toHaveBeenCalledTimes(2);
    expect(undo).toHaveBeenCalledTimes(1);
  });
});
