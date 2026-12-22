import type { GoalChange } from '@moonshot-ai/kimi-code-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildGoalMarker, GoalMarkerComponent } from '#/tui/components/messages/goal-markers';

import { copyRows, settle } from '../../../helpers/element-parity';
import { expectMessagesDrawnAsLines, findOnScreen, withMessages } from '../../../helpers/message-parity';

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

const DETAIL =
  'The release branch is locked until the security review ends, so the last two steps cannot run and the goal has to wait.';

function marker(status: string, reason?: string, actor?: 'user' | 'model'): GoalMarkerComponent {
  return buildGoalMarker({ kind: 'lifecycle', status, reason } as GoalChange, false, actor)!;
}

function setExpanded(expanded: boolean) {
  return (messages: readonly GoalMarkerComponent[]) => {
    for (const message of messages) message.setExpanded(expanded);
  };
}

afterEach(() => {
  copies.length = 0;
});

describe('goal marker elements', () => {
  it('look like their rendered lines, collapsed and expanded', async () => {
    await expectMessagesDrawnAsLines(
      () => [
        marker('paused'),
        marker('paused', DETAIL),
        marker('paused', 'Paused after interruption'),
        marker('active', undefined, 'user'),
        marker('blocked'),
        marker('blocked', DETAIL),
        new GoalMarkerComponent(DETAIL, DETAIL, 'warning'),
        new GoalMarkerComponent('This title cuts the hint after it', DETAIL, 'warning'),
      ],
      { expanded: setExpanded(true), 'collapsed again': setExpanded(false) },
    );
  });

  it.each([
    '发布分支要等安全审查结束之后才会解锁，所以最后两个步骤现在还不能执行，目标只能继续等待，直到审查的负责人给出明确的结论为止。',
    '等待安全审查结束 之后才能继续执行最后两个步骤 现在目标只能等待 直到审查的负责人给出明确的结论为止',
    `see https://example.com/${'path/'.repeat(20)} first`,
  ])('show and copy every character of a long detail: %s', async (detail) => {
    const blocked = marker('blocked', detail);
    await withMessages(
      [blocked, new GoalMarkerComponent('next', undefined, 'primary')],
      async (screen) => {
        blocked.setExpanded(true);
        screen.state.ui.requestRender();
        await settle(screen);
        const rows = screen.vt.getViewport();
        const head = rows.findIndex((row) => row.includes('Goal blocked'));
        const next = rows.findIndex((row) => row.includes('next'));
        const shown = rows.slice(head + 1, next).map((row) => row.trim());
        expect(shown.join('').replaceAll(' ', '')).toBe(detail.replaceAll(' ', ''));
        expect(await copyRows(screen, copies, 'Goal blocked', shown.at(-1)!)).toBe(`Goal blocked\n${detail}`);
      },
      { width: 44 },
    );
  });

  it('copy without the hint when the terminal is too narrow to show all of it', async () => {
    await withMessages(
      [marker('blocked', DETAIL)],
      async (screen) => {
        expect(screen.vt.getViewport().join('\n')).toContain('Goal blocked (c...');
        expect(await copyRows(screen, copies, 'Goal blocked', 'Goal blocked')).toBe('Goal blocked');
      },
      { width: 24 },
    );
  });

  it('copy without the marker, the hint and the indentation', async () => {
    const blocked = marker('blocked', DETAIL);
    await withMessages([blocked], async (screen) => {
      expect(await copyRows(screen, copies, 'Goal blocked', 'Goal blocked')).toBe('Goal blocked');
      blocked.setExpanded(true);
      screen.state.ui.requestRender();
      await screen.vt.waitForRender();
      expect(await copyRows(screen, copies, 'Goal blocked', 'has to wait.')).toBe(`Goal blocked\n${DETAIL}`);
      expect(await findOnScreen(screen, 'security review')).toBe('1/1');
    });
  });
});
