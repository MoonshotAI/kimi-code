import { afterEach, describe, expect, it, jest } from 'bun:test';

import {
  UndoSelectorComponent,
  type UndoChoice,
} from '#/tui/components/dialogs/undo-selector';

const strip = (text: string): string => text.replaceAll(/\u001B\[[0-9;]*m/g, '');

function makeChoices(count: number): readonly UndoChoice[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `turn-${String(i + 1)}`,
    count: count - i,
    input: `prompt ${String(i + 1)}`,
    label: `Message ${String(i + 1)}`,
  }));
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('UndoSelectorComponent', () => {
  it('renders a bounded 5-row window in regular mode starting at the newest message', () => {
    const selector = new UndoSelectorComponent({
      choices: makeChoices(8),
      onSelect: jest.fn(),
      onCancel: jest.fn(),
    });
    const out = selector.render(80).map(strip).join('\n');
    expect(out).toContain('Message 8');
    expect(out).toContain('Message 4');
    expect(out).not.toContain('Message 3');
  });
});
