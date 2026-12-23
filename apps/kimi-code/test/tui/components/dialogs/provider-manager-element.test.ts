import type { ProviderConfig } from '@moonshot-ai/kimi-code-sdk';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ProviderManagerComponent } from '#/tui/components/dialogs/provider-manager';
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

const PROVIDERS = {
  'corp-openai': { baseUrl: 'https://corp.test/v1', registry: 'corp-test' },
  'corp-claude': { baseUrl: 'https://corp.test/anthropic', registry: 'corp-test' },
  acme: { baseUrl: 'https://acme.test', displayName: 'Acme Gateway' },
  local: { baseUrl: 'http://127.0.0.1:8080/v1' },
} as unknown as Record<string, ProviderConfig>;

const MANY = Object.fromEntries(
  Array.from({ length: 11 }, (_, index) => [`team-${String(index)}`, { baseUrl: `https://team-${String(index)}.test` }]),
) as unknown as Record<string, ProviderConfig>;

function manager(
  providers: Record<string, ProviderConfig>,
  record: (event: string) => void,
  activeProviderId = 'acme',
): ProviderManagerComponent {
  return new ProviderManagerComponent({
    providers,
    activeProviderId,
    onAdd: () => record('add'),
    onDeleteSource: (ids) => record(`delete ${ids.join(',')}`),
    onClose: () => record('close'),
  });
}

function expectSameAsLines(
  providers: Record<string, ProviderConfig>,
  steps: readonly Step[] = [],
  width = 60,
): Promise<readonly string[]> {
  return expectElementsSameAsLines<string>((record) => manager(providers, record), steps, { width });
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

describe('ProviderManagerComponent on the new host', () => {
  it('draws the platforms, their addresses, the current mark and the add row, and moves the pointer, as the lines did', async () => {
    const picked = await expectSameAsLines(PROVIDERS, [key(UP), key(DOWN), key(DOWN), key(DOWN), key('\r')]);
    expect(picked).toEqual(['add']);
  });

  it('asks before deleting a platform and deletes it on y, as the lines did', async () => {
    const picked = await expectSameAsLines(PROVIDERS, [key(UP), key('d'), key('n'), key('D'), key(ESC), key('D'), key('y')]);
    expect(picked).toEqual(['delete corp-openai,corp-claude']);
  });

  it('pages the platforms as the lines did', async () => {
    await expectSameAsLines(MANY, [key(RIGHT), key(UP), key(RIGHT), key('\u001B[5~')]);
  });

  it('fades nothing without the focus and follows a theme switch, as the lines did', async () => {
    await expectSameAsLines(PROVIDERS, [
      blurToEditor,
      (screen) => {
        currentTheme.setPalette(lightColors);
        invalidateThemedContent(screen.state);
        screen.state.ui.requestRender(true);
      },
    ]);
  });

  it('selects the platform under the pointer and adds one on a click on the add row, where the lines did not react', async () => {
    const shown = await Promise.all(
      [false, true].map(async (asElements) => {
        const picked: string[] = [];
        const panel = manager(PROVIDERS, (event) => picked.push(event));
        if (asElements) Object.assign(panel, { handleMouse: () => undefined });
        const screen = await showOnDomHost(asElements ? panel : asLines(panel), { width: 60 });
        const pointed = (): string[] =>
          screen.vt.getViewport().filter((row) => row.includes('❯')).map((row) => row.trim());
        try {
          pointer(35, 'corp.test/v1')(screen);
          await screen.vt.waitForRender();
          const hovered = pointed();
          pastClickGuard(screen);
          click('http://127.0.0.1')(screen);
          await screen.vt.waitForRender();
          const clicked = pointed();
          click('Add New Platform')(screen);
          await screen.vt.waitForRender();
          key('D')(screen);
          await screen.vt.waitForRender();
          key(UP)(screen);
          key('D')(screen);
          await screen.vt.waitForRender();
          pointer(35, 'acme.test')(screen);
          click('Add New Platform')(screen);
          await screen.vt.waitForRender();
          return { hovered, clicked, confirming: pointed(), picked };
        } finally {
          screen.state.ui.stop();
        }
      }),
    );
    expect(shown[0]).toEqual({
      hovered: ['❯ Acme Gateway ← current'],
      clicked: ['❯ Acme Gateway ← current'],
      confirming: ['❯ Acme Gateway ← current'],
      picked: [],
    });
    expect(shown[1]).toEqual({
      hovered: ['❯ corp-test'],
      clicked: ['❯ local'],
      confirming: ['❯ local'],
      picked: ['add'],
    });
  });

  it('wraps the hint, where the lines cut it', async () => {
    const shown = await Promise.all(
      [false, true].map(async (asElements) => {
        const panel = manager(PROVIDERS, vi.fn());
        const screen = await showOnDomHost(asElements ? panel : asLines(panel), { width: 30 });
        try {
          return screen.vt
            .getViewport()
            .filter((row) => /navigate|Esc cancel/.test(row))
            .map((row) => row.trimEnd());
        } finally {
          screen.state.ui.stop();
        }
      }),
    );
    expect(shown).toEqual([['  ↑↓ navigate · D delete ·...'], ['  ↑↓ navigate · D delete ·', '  Esc cancel']]);
  });

  it('copies the platforms and their addresses without the pointer, the current mark or the indentation', async () => {
    const screen = await showOnDomHost(manager(PROVIDERS, vi.fn()), { width: 60 });
    try {
      expect(await copyRows(screen, copies, 'Providers', 'Add New Platform')).toBe(
        [
          'Providers',
          '↑↓ navigate · D delete · Esc cancel',
          '',
          'corp-test',
          'https://corp.test/v1',
          'Acme Gateway',
          'https://acme.test',
          'local',
          'http://127.0.0.1:8080/v1',
          '[ Add New Platform ]',
        ].join('\n'),
      );
    } finally {
      screen.state.ui.stop();
    }
  });
});
