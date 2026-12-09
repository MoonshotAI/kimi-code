// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { attachTooltip } from '../src/components/ui/attachTooltip';

function move(target: Element, x: number): void {
  target.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: x, clientY: x }));
}

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe('attachTooltip', () => {
  it('shows the shared tooltip bubble on hover and removes it when disposed', async () => {
    vi.useFakeTimers();
    const button = document.createElement('button');
    document.body.append(button);
    const dispose = attachTooltip(button, 'Copy link');

    move(document.body, 1);
    move(document.body, 2);
    move(button, 10);
    await vi.advanceTimersByTimeAsync(200);
    await nextTick();
    expect(document.querySelector('.ui-tip-surface[role="tooltip"]')?.textContent).toBe('Copy link');
    expect(button.hasAttribute('title')).toBe(false);

    dispose();
    await nextTick();
    expect(document.querySelector('.ui-tip-surface[role="tooltip"]')).toBeNull();
    move(button, 20);
    await vi.advanceTimersByTimeAsync(200);
    expect(document.querySelector('.ui-tip-surface[role="tooltip"]')).toBeNull();
  });
});
