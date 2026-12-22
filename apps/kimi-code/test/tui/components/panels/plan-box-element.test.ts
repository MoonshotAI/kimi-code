import { pathToFileURL } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { PlanBoxComponent, type PlanBoxOptions } from '#/tui/components/messages/plan-box';
import { darkColors } from '#/tui/theme/colors';
import { createMarkdownTheme } from '#/tui/theme/pi-tui-theme';
import { openUrl } from '#/utils/open-url';

import { click, copyRows, settle } from '../../../helpers/element-parity';
import { expectMessagesDrawnAsLines, findOnScreen, withMessages } from '../../../helpers/message-parity';

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

vi.mock('#/utils/open-url', () => ({ openUrl: vi.fn() }));

const PLAN = `# Move the report generator

Read the callers first, then switch them to the new storage API one package at a time so that each step can be reverted.

- update \`packages/core\`
- update the **command line** and its [guide](https://example.com/guide)

\`\`\`ts
export const answer = 42;
\`\`\`

| Step | Owner |
| --- | --- |
| read | 小明 |
`;

function plan(text: string, path?: string, status?: PlanBoxOptions['status']): PlanBoxComponent {
  return new PlanBoxComponent(text, createMarkdownTheme(), darkColors.success, path, { status });
}

afterEach(() => {
  copies.length = 0;
  vi.mocked(openUrl).mockClear();
});

describe('plan box element', () => {
  it('looks like its rendered lines', async () => {
    await expectMessagesDrawnAsLines(() => [
      plan(PLAN),
      plan(PLAN, '/tmp/plans/move-the-report-generator.md'),
      plan('One line.', '/tmp/plans/a-file-name-that-is-much-too-long-for-a-narrow-terminal-window.md', {
        label: 'Rejected',
        colorHex: darkColors.error,
      }),
      plan('One line.', 'relative/plan.md', { label: 'Approved', colorHex: darkColors.success }),
      plan('One line.', undefined, { label: 'Rejected', colorHex: darkColors.error }),
    ]);
  });

  it('copies the title and the plan without the border', async () => {
    const text = 'Read the callers first, then switch them to the new storage API one package at a time.';
    await withMessages([plan(text, '/tmp/plans/move.md')], async (screen) => {
      expect(await copyRows(screen, copies, 'plan: move.md', 'at a time.')).toBe(`plan: move.md\n${text}`);
      expect(await findOnScreen(screen, 'storage API')).toBe('1/1');
    });
  });

  it('still shows its text in a terminal too narrow for a box around it', async () => {
    await withMessages(
      [plan('one two')],
      (screen) => {
        expect(screen.vt.getViewport().join('\n')).toMatch(/one[^]*two/);
      },
      { width: 8 },
    );
  });

  it('opens the plan file from the title', async () => {
    await withMessages([plan('One line.', '/tmp/plans/move.md')], async (screen) => {
      click('move.md')(screen);
      await settle(screen);
      expect(openUrl).toHaveBeenCalledExactlyOnceWith(pathToFileURL('/tmp/plans/move.md').href);
    });
  });
});
