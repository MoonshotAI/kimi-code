import { afterEach, describe, expect, it, vi } from 'vitest';

import { PluginCommandComponent } from '#/tui/components/messages/plugin-command';
import { SkillActivationComponent } from '#/tui/components/messages/skill-activation';

import { copyRows } from '../../../helpers/element-parity';
import { expectMessagesDrawnAsLines, findOnScreen, withMessages } from '../../../helpers/message-parity';

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

const LONG_ARGS =
  'review the parser changes in packages/core and list every caller that still depends on the old order of the arguments, then say which of them need a change';

afterEach(() => {
  copies.length = 0;
});

describe('skill and plugin command elements', () => {
  it('look like their rendered lines', async () => {
    await expectMessagesDrawnAsLines(() => [
      new SkillActivationComponent('review', undefined),
      new SkillActivationComponent('review', LONG_ARGS, 'model-tool'),
      new SkillActivationComponent('review', 'first line\n  second line 中文\n\nlast line'),
      new SkillActivationComponent('review', 'x'.repeat(260)),
      new PluginCommandComponent('office', 'create-a-spreadsheet-with-a-very-long-command-name', LONG_ARGS),
      new PluginCommandComponent('office', 'open', '   '),
    ]);
  });

  it('copy without the marker and the indentation', async () => {
    const skill = new SkillActivationComponent('review', LONG_ARGS);
    const command = new PluginCommandComponent('office', 'open', 'report.docx');
    await withMessages([skill, command], async (screen) => {
      expect(await copyRows(screen, copies, '▶ Activated', 'report.docx')).toBe(
        `Activated skill: review\n${LONG_ARGS}\n\nInvoked command: /office:open\nreport.docx`,
      );
      expect(await findOnScreen(screen, 'office:open')).toBe('1/1');
    });
  });
});
