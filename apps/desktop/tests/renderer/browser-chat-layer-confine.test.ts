// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { confineViewport, realViewportSize } from '../../src/renderer/lib/visibleViewport';

const real = { width: 1135, height: 560 };

function installOwnViewportAccessors(): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, get: () => real.width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, get: () => real.height });
}

describe('confined browser chat layer viewport', () => {
  it('keeps reading the real view size when the window owns its viewport accessors, as in Chromium', () => {
    installOwnViewportAccessors();
    const setVisible = confineViewport();
    setVisible({ width: 446, height: 560 });
    expect(window.innerWidth).toBe(446);
    expect(realViewportSize()).toEqual({ width: 1135, height: 560 });
    real.height = 703;
    expect(realViewportSize()).toEqual({ width: 1135, height: 703 });
    setVisible({ width: 544, height: 703 });
    expect([window.innerWidth, window.innerHeight]).toEqual([544, 703]);
    setVisible(null);
    expect(window.innerWidth).toBe(1135);
  });
});
