// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import { getIcon, type IconName } from '../../../src/renderer/ui/icons/icons';
import BottomSheet from '../../../src/renderer/features/dialogs/BottomSheet.vue';

let app: App | undefined;
let host: HTMLDivElement;
let clock = 1000;

function mountSheet(opts: { withInnerList?: boolean } = {}): { open: { value: boolean } } {
  const open = ref(false);
  app = createApp({
    render: () =>
      h(
        BottomSheet,
        {
          modelValue: open.value,
          title: '菜单',
          'onUpdate:modelValue': (v: boolean) => {
            open.value = v;
          },
        },
        {
          default: () =>
            opts.withInnerList
              ? [
                  h('div', { class: 'inner-list' }, [
                    h('button', { type: 'button', class: 'inner-row' }, '列表项'),
                  ]),
                ]
              : [h('button', { type: 'button', class: 'row-btn' }, '重命名')],
        },
      ),
  });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
  app.mount(host);
  return open;
}

function touchEv(type: string, x: number, y: number, target: EventTarget): Event {
  const point = { identifier: 1, clientX: x, clientY: y };
  const touches = type === 'touchend' || type === 'touchcancel' ? [] : [point];
  const changedTouches = [point];
  const ev = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(ev, {
    touches: { value: touches },
    targetTouches: { value: touches },
    changedTouches: { value: changedTouches },
  });
  target.dispatchEvent(ev);
  return ev;
}

function pointerEv(type: string, x: number, y: number, target: EventTarget): void {
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
  Object.defineProperties(ev, {
    pointerType: { value: 'mouse' },
    pointerId: { value: 7 },
    isPrimary: { value: true },
  });
  target.dispatchEvent(ev);
}

function query<T extends HTMLElement = HTMLElement>(sel: string): T {
  const el = document.body.querySelector<T>(sel);
  if (!el) throw new Error(`Expected element for selector ${sel}`);
  return el;
}

beforeEach(() => {
  clock = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  HTMLElement.prototype.setPointerCapture = vi.fn();
  HTMLElement.prototype.releasePointerCapture = vi.fn();
  HTMLElement.prototype.hasPointerCapture = () => false;
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host.remove();
  vi.restoreAllMocks();
  Reflect.deleteProperty(HTMLElement.prototype, 'setPointerCapture');
  Reflect.deleteProperty(HTMLElement.prototype, 'releasePointerCapture');
  Reflect.deleteProperty(HTMLElement.prototype, 'hasPointerCapture');
});

describe('BottomSheet pull content area down to dismiss', () => {
  it('closes the sheet when dragging down on a body button past the close threshold', async () => {
    const open = mountSheet();
    open.value = true;
    await nextTick();
    await nextTick();

    const btn = query<HTMLButtonElement>('.sheet-body .row-btn');
    touchEv('touchstart', 160, 200, btn);
    clock += 60;
    touchEv('touchmove', 160, 215, btn);
    clock += 60;
    const moveEv = touchEv('touchmove', 160, 380, btn);
    await nextTick();
    expect(moveEv.defaultPrevented).toBe(true);
    expect(query('.sheet-panel').style.transform).toContain('translateY(180px)');

    touchEv('touchend', 160, 380, btn);
    expect(open.value).toBe(false);
  });

  it('lets a scrolled-down inner list scroll back to top first, then pulls the sheet closed once at top', async () => {
    const open = mountSheet({ withInnerList: true });
    open.value = true;
    await nextTick();
    await nextTick();

    const list = query('.inner-list');
    const row = query<HTMLButtonElement>('.inner-row');
    list.scrollTop = 80;

    touchEv('touchstart', 160, 200, row);
    clock += 60;
    touchEv('touchmove', 160, 320, row);
    touchEv('touchend', 160, 320, row);

    expect(open.value).toBe(true);
    expect(query('.sheet-panel').style.transform).toBe('');

    list.scrollTop = 0;
    clock += 500;
    touchEv('touchstart', 160, 200, row);
    clock += 60;
    touchEv('touchmove', 160, 360, row);
    touchEv('touchend', 160, 360, row);

    expect(open.value).toBe(false);
  });

  it('snaps the sheet back open when pulled down below the threshold', async () => {
    const open = mountSheet();
    open.value = true;
    await nextTick();
    await nextTick();

    const btn = query<HTMLButtonElement>('.sheet-body .row-btn');
    touchEv('touchstart', 160, 200, btn);
    clock += 60;
    touchEv('touchmove', 160, 230, btn);
    clock += 60;
    touchEv('touchend', 160, 230, btn);
    await nextTick();

    expect(open.value).toBe(true);
    expect(query('.sheet-panel').style.transform).toBe('');
  });

  it('supports mouse pull-down on body while keeping taps on content buttons working', async () => {
    const open = mountSheet();
    open.value = true;
    await nextTick();
    await nextTick();

    const btn = query<HTMLButtonElement>('.sheet-body .row-btn');
    pointerEv('pointerdown', 150, 200, btn);
    clock += 60;
    pointerEv('pointermove', 150, 350, window);
    clock += 60;
    pointerEv('pointerup', 150, 350, window);
    expect(open.value).toBe(false);

    open.value = true;
    await nextTick();
    await nextTick();

    let taps = 0;
    const btn2 = query<HTMLButtonElement>('.sheet-body .row-btn');
    btn2.addEventListener('click', () => {
      taps += 1;
    });
    btn2.click();
    expect(taps).toBe(1);
  });
});
