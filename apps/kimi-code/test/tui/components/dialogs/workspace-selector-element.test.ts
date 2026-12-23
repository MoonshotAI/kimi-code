import type { ManagedWorkspace } from '@moonshot-ai/kimi-code-sdk';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { WorkspaceSelectorComponent } from '#/tui/components/dialogs/workspace-selector';
import { currentTheme } from '#/tui/theme';
import { darkColors, lightColors } from '#/tui/theme/colors';
import { invalidateThemedContent } from '#/tui/tui-state';

import {
  asLines,
  blurToEditor,
  click,
  copyRows,
  expectElementsSameAsLines,
  key,
  pastClickGuard,
  pointer,
  showOnDomHost,
  wheel,
  type Step,
} from '../../../helpers/element-parity';

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

const UP = '\u001B[A';
const DOWN = '\u001B[B';
const RIGHT = '\u001B[C';
const ESC = '\u001B';

function workspace(name: string, overrides: Partial<ManagedWorkspace> = {}): ManagedWorkspace {
  return {
    kind: 'personal',
    key: `personal:${name}`,
    target: { kind: 'personal' },
    name,
    kindLabel: 'Personal workspace',
    current: false,
    disabled: false,
    switchable: true,
    roles: ['ROLE_OWNER'],
    ...overrides,
  } as ManagedWorkspace;
}

function business(name: string, id: string, overrides: Partial<ManagedWorkspace> = {}): ManagedWorkspace {
  return workspace(name, {
    kind: 'business',
    key: `business:${id}`,
    target: { kind: 'business', businessId: id },
    businessId: id,
    status: 'STATUS_ACTIVE',
    kindLabel: 'Business workspace',
    ...overrides,
  } as Partial<ManagedWorkspace>);
}

const WORKSPACES = [
  workspace('Alice'),
  business('Acme Corp', '1', { current: true }),
  business('Acme Corp', '2', { status: 'STATUS_DISABLED', disabled: true, switchable: false } as Partial<ManagedWorkspace>),
];

const MANY = Array.from({ length: 12 }, (_, index) => workspace(`Team ${String(index)}`, { current: index === 7 }));

function selector(workspaces: readonly ManagedWorkspace[], record: (name: string) => void, pageSize?: number) {
  return new WorkspaceSelectorComponent({
    workspaces,
    pageSize,
    onSelect: (chosen) => record(`${chosen.name} ${chosen.key}`),
    onCancel: vi.fn(),
  });
}

function expectSameAsLines(
  workspaces: readonly ManagedWorkspace[],
  steps: readonly Step[] = [],
  pageSize?: number,
): Promise<readonly string[]> {
  return expectElementsSameAsLines<string>((record) => selector(workspaces, record, pageSize), steps, { width: 80 });
}

let chalkLevel = chalk.level;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  chalkLevel = chalk.level;
  chalk.level = 3;
});

afterEach(() => {
  copies.length = 0;
  vi.useRealTimers();
  chalk.level = chalkLevel;
  currentTheme.setPalette(darkColors);
});

describe('WorkspaceSelectorComponent on the new host', () => {
  it('draws the workspaces, their kinds and marks, and the warning for a disabled one as the lines did', async () => {
    await expectSameAsLines(WORKSPACES, [key(DOWN), key('\r'), key(UP), key(UP)]);
  });

  it('searches, finds nothing and pages as the lines did', async () => {
    await expectSameAsLines(WORKSPACES, [key('a'), key('c'), key('\u007F'), key('z'), key('z'), key(ESC)]);
    await expectSameAsLines(MANY, [key(RIGHT), key(RIGHT), key(RIGHT), key(UP), key('1')], 5);
  });

  it('selects the workspace under the pointer, scrolls with the wheel and picks one on a click, as the lines did', async () => {
    const picked = await expectSameAsLines(MANY, [
      pointer(35, 'Team 6'),
      wheel('Team 6', true),
      pointer(35, 'Team 11'),
      wheel('Team 11', false),
      pastClickGuard,
      click('Team 8'),
    ], 5);
    expect(picked).toEqual(['Team 8 personal:Team 8']);

    const directPicked: string[] = [];
    const direct = Object.assign(selector(MANY, (chosen) => directPicked.push(chosen), 5), {
      handleMouse: () => undefined,
    });
    const screen = await showOnDomHost(direct, { width: 80 });
    try {
      pastClickGuard(screen);
      pointer(35, 'Team 6')(screen);
      await screen.vt.waitForRender();
      expect(screen.vt.getViewport().find((row) => row.includes('Team 6'))).toContain('❯ Team 6');
      wheel('Team 6', true)(screen);
      await screen.vt.waitForRender();
      expect(screen.vt.getViewport().join('\n')).toContain('Team 11');
      click('Team 11')(screen);
      await screen.vt.waitForRender();
      expect(directPicked).toEqual(['Team 11 personal:Team 11']);
    } finally {
      screen.state.ui.stop();
    }
  });

  it('warns on a click on a disabled workspace, as the lines did', async () => {
    const picked = await expectSameAsLines(WORKSPACES, [pastClickGuard, click('disabled'), pointer(35, 'Alice')]);
    expect(picked).toEqual([]);
  });

  it('fades without the focus and follows a theme switch, as the lines did', async () => {
    await expectSameAsLines(WORKSPACES, [blurToEditor]);
    await expectSameAsLines(WORKSPACES, [
      (screen) => {
        currentTheme.setPalette(lightColors);
        invalidateThemedContent(screen.state);
        screen.state.ui.requestRender(true);
      },
    ]);
  });

  it('keeps a long name whole while the row has room, where the lines cut it at half the width', async () => {
    const long = [workspace('A workspace with a name longer than half of the row'), workspace('Bob')];
    const shown = await Promise.all(
      [false, true].map(async (asElements) => {
        const panel = selector(long, vi.fn());
        const screen = await showOnDomHost(asElements ? panel : asLines(panel), { width: 80 });
        try {
          return screen.vt.getViewport().filter((row) => row.includes('Personal workspace')).map((row) => row.trimEnd());
        } finally {
          screen.state.ui.stop();
        }
      }),
    );
    expect(shown[0]).toEqual([
      '   ❯ A workspace with a name longer than ha…  Personal workspace',
      '     Bob                                      Personal workspace',
    ]);
    expect(shown[1]).toEqual([
      '   ❯ A workspace with a name longer than half of the row  Personal workspace',
      '     Bob                                                  Personal workspace',
    ]);
  });

  it('ends a cut row with one …, where the lines ended it with ...', async () => {
    const shown = await Promise.all(
      [false, true].map(async (asElements) => {
        const panel = selector(WORKSPACES, vi.fn());
        const screen = await showOnDomHost(asElements ? panel : asLines(panel), { width: 30 });
        try {
          return screen.vt.getViewport().filter((row) => row.includes('Acme')).map((row) => row.trimEnd());
        } finally {
          screen.state.ui.stop();
        }
      }),
    );
    expect(shown[0]).toEqual(['   ❯ Acme Corp  Business w...', '     Acme Corp  Business w...']);
    expect(shown[1]).toEqual(['   ❯ Acme Corp  Business wor…', '     Acme Corp  Business wor…']);
  });

  it('copies the workspaces without the pointer, the current mark or the indentation', async () => {
    const screen = await showOnDomHost(selector(WORKSPACES, vi.fn()), { width: 80 });
    try {
      expect(await copyRows(screen, copies, 'Switch workspace', 'disabled')).toBe(
        [
          'Switch workspace  (type to search)',
          '↑↓ navigate · Enter select · Esc cancel',
          '',
          'Alice\tPersonal workspace',
          'Acme Corp\tBusiness workspace',
          'Acme Corp\tBusiness workspace  disabled',
        ].join('\n'),
      );
    } finally {
      screen.state.ui.stop();
    }
  });
});
