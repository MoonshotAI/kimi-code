// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IconButton } from '../src/index';

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function mount(props: Record<string, unknown>): HTMLButtonElement {
  app = createApp({ render: () => h(IconButton, props, () => 'x') });
  app.mount(host);
  return host.querySelector('button')!;
}

async function showTooltip(button: HTMLButtonElement): Promise<HTMLElement | null> {
  const MoveEvent: typeof MouseEvent = typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
  for (const clientX of [10, 30]) {
    const event = new MoveEvent('pointermove', { bubbles: true, clientX, clientY: 10 });
    Object.defineProperty(event, 'pointerType', { value: 'mouse' });
    button.dispatchEvent(event);
  }
  await vi.advanceTimersByTimeAsync(200);
  await nextTick();
  await nextTick();
  return document.body.querySelector<HTMLElement>('.ui-tip__bubble');
}

describe('IconButton', () => {
  it('renders the xs size class', async () => {
    const button = mount({ size: 'xs', label: 'close' });
    await nextTick();
    expect(button.classList.contains('ui-icon-button--xs')).toBe(true);
  });

  it('draws a tooltip arrow when tooltipArrow is set', async () => {
    vi.useFakeTimers();
    const button = mount({ label: 'close', tooltip: 'Close', tooltipArrow: true });
    await nextTick();

    const bubble = await showTooltip(button);
    expect(bubble).not.toBeNull();
    expect(bubble!.classList.contains('ui-tip__bubble--arrow')).toBe(true);
    expect(bubble!.querySelector('.ui-tip__arrow')).not.toBeNull();
    expect(bubble!.textContent).toContain('Close');
  });

  it('leaves the arrow off by default', async () => {
    vi.useFakeTimers();
    const button = mount({ label: 'close', tooltip: 'Close' });
    await nextTick();

    const bubble = await showTooltip(button);
    expect(bubble).not.toBeNull();
    expect(bubble!.classList.contains('ui-tip__bubble--arrow')).toBe(false);
    expect(bubble!.querySelector('.ui-tip__arrow')).toBeNull();
  });
});
