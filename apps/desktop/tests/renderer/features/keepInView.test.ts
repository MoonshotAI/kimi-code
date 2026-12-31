import { describe, expect, it } from 'vitest';
import { keepInViewDelta } from '../../../src/renderer/features/chat/keepInView';

const view = { top: 100, bottom: 400, height: 300 };

function span(top: number, height: number) {
  return { top, bottom: top + height, height };
}

describe('keepInViewDelta', () => {
  it('leaves the scroll position alone when the row already sits inside the gaps', () => {
    expect(keepInViewDelta(view, span(140, 200), 24)).toBe(0);
  });

  it('scrolls down just enough to clear the bottom gap when the row grows past it', () => {
    expect(keepInViewDelta(view, span(300, 150), 24)).toBe(74);
  });

  it('scrolls up to the top gap when the row starts above it', () => {
    expect(keepInViewDelta(view, span(90, 100), 24)).toBe(-34);
  });

  it('pins the head of a row taller than the view to the top gap', () => {
    expect(keepInViewDelta(view, span(200, 400), 24)).toBe(76);
  });
});
