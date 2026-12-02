import { describe, expect, it, mock } from 'bun:test';

import { Text } from '@moonshot-ai/pi-tui';

import { OverflowScrollView } from '#/tui/components/chrome/dock-section';

describe('OverflowScrollView', () => {
  it('reports layout and scroll movement to its owner', () => {
    const onScroll = mock();
    const onLayout = mock();
    const view = new OverflowScrollView(new Text('x', 0, 0), { onScroll, onLayout });

    view.updateLayout(100, 10, () => {});
    expect(onLayout).toHaveBeenCalled();
    expect(onScroll).not.toHaveBeenCalled();

    view.scrollBy(5);
    expect(onScroll).toHaveBeenLastCalledWith(5);

    view.scrollToStart();
    expect(onScroll).toHaveBeenLastCalledWith(0);
  });

  it('keeps a follow-end body pinned after the content grows', () => {
    const view = new OverflowScrollView(new Text('x', 0, 0), { follow: 'end' });
    view.updateLayout(100, 10, () => {});
    expect(view.scrollTop).toBe(90);

    view.updateLayout(120, 10, () => {});
    expect(view.scrollTop).toBe(110);
  });

  it('reports the overflow state only when it changes', () => {
    const view = new OverflowScrollView(new Text('x', 0, 0));
    view.updateLayout(5, 10, () => {});
    expect(view.consumeOverflowChange()).toBe(false);

    view.updateLayout(20, 10, () => {});
    expect(view.consumeOverflowChange()).toBe(true);
    expect(view.consumeOverflowChange()).toBe(false);

    view.updateLayout(5, 10, () => {});
    expect(view.consumeOverflowChange()).toBe(true);
  });
});
