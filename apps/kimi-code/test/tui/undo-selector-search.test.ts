import { describe, expect, it, mock } from 'bun:test';

import { UndoSelectorComponent, type UndoChoice } from '#/tui/components/dialogs/undo-selector';

function choice(id: string, label: string): UndoChoice {
  return { id, count: 1, input: label, label };
}

describe('UndoSelectorComponent search', () => {
  it('filters the visible choices when the user types', () => {
    const selector = new UndoSelectorComponent({
      choices: [choice('a', 'alpha'), choice('b', 'beta')],
      onSelect: mock(),
      onCancel: mock(),
    });

    selector.handleInput('b');

    const text = selector.render(40).join('\n');
    expect(text).toContain('beta');
    expect(text).not.toContain('alpha');
  });
});
