// @vitest-environment jsdom
import { effectScope } from 'vue';
import { describe, expect, it } from 'vitest';

import { useViewportWidth } from '../../../src/renderer/client/composables/useViewportWidth';

function resizeTo(width: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  window.dispatchEvent(new Event('resize'));
}

describe('useViewportWidth', () => {
  it('follows window resizes while its effect scope is active and stops once the scope is disposed', () => {
    const scope = effectScope();
    const { viewportWidth } = scope.run(() => useViewportWidth())!;

    resizeTo(900);
    expect(viewportWidth.value).toBe(900);

    scope.stop();
    resizeTo(600);
    expect(viewportWidth.value).toBe(900);
  });

  it('keeps listening until the last scope using it is disposed', () => {
    const first = effectScope();
    const second = effectScope();
    const { viewportWidth } = first.run(() => useViewportWidth())!;
    second.run(() => useViewportWidth());

    first.stop();
    resizeTo(700);
    expect(viewportWidth.value).toBe(700);

    second.stop();
    resizeTo(500);
    expect(viewportWidth.value).toBe(700);
  });
});
