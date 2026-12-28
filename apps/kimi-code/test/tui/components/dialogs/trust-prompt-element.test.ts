import type { WorkspaceTrustInfo } from '@moonshot-ai/kimi-code-sdk';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TrustPromptComponent, type TrustPromptChoice } from '#/tui/components/dialogs/trust-prompt';
import { currentTheme } from '#/tui/theme';
import { darkColors, lightColors } from '#/tui/theme/colors';
import { invalidateThemedContent } from '#/tui/tui-state';

import {
  asLines,
  click,
  copyRows,
  drag,
  dragRows,
  expectElementsSameAsLines,
  key,
  pastClickGuard,
  pointer,
  settle,
  showOnDomHost,
  wheel,
  type Screen,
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
const LEFT = '\u001B[D';
const RIGHT = '\u001B[C';
const PAGE_DOWN = '\u001B[6~';

const projectRoot = '/tmp/example-project';

function info(overrides: Partial<WorkspaceTrustInfo> = {}): WorkspaceTrustInfo {
  return {
    trusted: false,
    projectRoot,
    gatedMcpServers: [],
    gatedAdditionalDirs: [],
    additionalDirSources: [],
    instructionSources: { agentsMdPaths: [], skills: [], agentProfiles: [], paths: [] },
    warnings: [],
    ...overrides,
  };
}

const MIXED = info({
  gatedMcpServers: [
    { name: 'github', transport: 'stdio', command: 'npx', origin: `${projectRoot}/.mcp.json` },
    { name: 'docs', transport: 'http', url: 'https://example.test/docs', origin: `${projectRoot}/.kimi-code/mcp.json` },
  ],
  gatedAdditionalDirs: ['/tmp/shared-assets', '/Users/example/Documents'],
  additionalDirSources: [`${projectRoot}/.kimi-code/local.toml`],
  instructionSources: {
    agentsMdPaths: [`${projectRoot}/AGENTS.md`],
    skills: ['lint-fix'],
    agentProfiles: ['reviewer'],
    paths: [`${projectRoot}/AGENTS.md`, `${projectRoot}/.kimi-code/skills/`, `${projectRoot}/.kimi-code/agents/`],
  },
  warnings: ['Could not read /tmp/example-project/.kimi-code/broken.toml'],
});

const MANY = info({
  gatedMcpServers: Array.from({ length: 14 }, (_, index) => ({
    name: `server-${String(index)}`,
    transport: 'stdio' as const,
    origin: `/outside/source-${String(index)}/mcp.json`,
  })),
  gatedAdditionalDirs: ['/outside/directory'],
  additionalDirSources: [`${projectRoot}/.kimi-code/local.toml`],
});

const spacedRoot = '/tmp/example   project';
const spacedWarning = 'Could not read   /tmp/example   project/.kimi-code/broken.toml';

const SPACED = info({
  projectRoot: spacedRoot,
  gatedMcpServers: Array.from({ length: 14 }, (_, index) => ({
    name: `server-${String(index)}`,
    transport: 'stdio' as const,
    origin: `${spacedRoot}/team   ${String(index)}/mcp.json`,
  })),
  gatedAdditionalDirs: ['/tmp/shared   assets'],
  additionalDirSources: [`${spacedRoot}/.kimi-code/local   config.toml`],
  warnings: ['', spacedWarning, '', 'Skipped   two   servers'],
});

let rows = 34;

function prompt(trust: WorkspaceTrustInfo, record: (choice: TrustPromptChoice) => void): TrustPromptComponent {
  return new TrustPromptComponent({ info: trust, getAvailableRows: () => rows - 1, onSelect: record });
}

function expectSameAsLines(
  trust: WorkspaceTrustInfo,
  steps: readonly Step[] = [],
  options: { readonly width?: number } = {},
): Promise<readonly TrustPromptChoice[]> {
  return expectElementsSameAsLines<TrustPromptChoice>((record) => prompt(trust, record), steps, {
    width: options.width ?? 60,
    height: rows,
  });
}

const resizeTo =
  (height: number): Step =>
  (screen: Screen) => {
    rows = height;
    screen.vt.resize(screen.vt.columns, height);
  };

interface ShownPage {
  readonly rows: readonly string[];
  readonly note: string;
}

function shownPage(screen: Screen): ShownPage {
  const viewport = screen.vt.getViewport().map((row) => row.trimEnd());
  const top = viewport.findIndex((row) => row.includes('↑↓ navigate')) + 2;
  const note = viewport.findIndex((row) => row.includes('←→ page'));
  const bottom = note === -1 ? viewport.findIndex((row) => row.includes('Trust is remembered')) : note;
  return { rows: viewport.slice(top, bottom), note: viewport[note]?.trim() ?? '' };
}

async function turnPage(screen: Screen, data: string): Promise<ShownPage> {
  screen.vt.sendInput(data);
  await settle(screen);
  return shownPage(screen);
}

function withoutTrailingBlanks(rows: readonly string[]): readonly string[] {
  const end = rows.findLastIndex((row) => row !== '') + 1;
  return rows.slice(0, end);
}

let chalkLevel = chalk.level;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  chalkLevel = chalk.level;
  chalk.level = 3;
  rows = 34;
});

afterEach(() => {
  copies.length = 0;
  vi.useRealTimers();
  chalk.level = chalkLevel;
  currentTheme.setPalette(darkColors);
});

describe('TrustPromptComponent on the new host', () => {
  it('draws the project, what trusting it starts and the choices, and moves the pointer, as the lines did', async () => {
    await expectSameAsLines(MIXED, [key(DOWN), key(UP)]);
    await expectSameAsLines(info());
  });

  it('pages the sources as the lines did', async () => {
    rows = 20;
    await expectSameAsLines(MANY, [key(RIGHT), key(RIGHT), key(LEFT), key(PAGE_DOWN), key(DOWN)]);
  });

  it('keeps the page and its number together under the wheel, as the lines did', async () => {
    rows = 20;
    await expectSameAsLines(MANY, [
      wheel(projectRoot, true),
      wheel(projectRoot, true),
      key(RIGHT),
      wheel('source-9', false),
      wheel('←→ page', true),
    ]);
  });

  it('pages again after a resize, as the lines did', async () => {
    rows = 20;
    await expectSameAsLines(MANY, [key(RIGHT), resizeTo(24), key(RIGHT), resizeTo(40)]);
  });

  it('shows each row on exactly one page, the last one included, with runs of spaces and empty warnings', async () => {
    rows = 60;
    const tall = await showOnDomHost(prompt(SPACED, vi.fn()), { width: 60, height: rows });
    let whole: ShownPage;
    try {
      whole = shownPage(tall);
    } finally {
      tall.state.ui.stop();
    }
    expect(whole.note).toBe('');
    for (const height of [20, 26]) {
      rows = height;
      const screen = await showOnDomHost(prompt(SPACED, vi.fn()), { width: 60, height });
      try {
        const forward = [shownPage(screen)];
        const pageCount = Number(/\/ (\d+)$/.exec(forward[0]!.note)?.[1]);
        expect(pageCount, `pages at height ${String(height)}`).toBeGreaterThan(1);
        while (forward.length < pageCount) forward.push(await turnPage(screen, RIGHT));
        expect(await turnPage(screen, RIGHT), `past the last page at height ${String(height)}`).toEqual(forward.at(-1));
        const paged = withoutTrailingBlanks(forward.flatMap((page) => page.rows));
        expect(paged, `pages at height ${String(height)}`).toEqual(whole.rows);
        const back = [forward.at(-1)!];
        while (back.length < pageCount) back.unshift(await turnPage(screen, LEFT));
        expect(back, `pages back at height ${String(height)}`).toEqual(forward);
      } finally {
        screen.state.ui.stop();
      }
    }
  });

  it('draws runs of spaces and empty warnings, and pages them, as the lines did', async () => {
    rows = 20;
    const asksToEnlarge: Step = (screen) => {
      expect(screen.vt.getViewport().some((row) => row.includes('Enlarge terminal'))).toBe(true);
    };
    await expectSameAsLines(SPACED, [
      key(RIGHT),
      resizeTo(9),
      resizeTo(20),
      key(RIGHT),
      key(RIGHT),
      resizeTo(9),
      asksToEnlarge,
      key(LEFT),
      key(RIGHT),
      key(LEFT),
      resizeTo(20),
      resizeTo(26),
      key(LEFT),
      key(PAGE_DOWN),
    ]);
  });

  it('asks for a larger terminal, then confirms again after a resize, as the lines did', async () => {
    rows = 9;
    vi.setSystemTime(Date.now());
    const picked = await expectSameAsLines(MIXED, [
      key('\r'),
      pastClickGuard,
      click('Trust this project?'),
      resizeTo(34),
      key(DOWN),
      key('\r'),
    ]);
    expect(picked).toEqual(['distrust']);
  });

  it('selects the choice under the pointer and confirms on a click, as the lines did', async () => {
    const picked = await expectSameAsLines(MIXED, [
      pointer(35, 'Exit'),
      pointer(35, 'Trust and continue'),
      pastClickGuard,
      click('Exit'),
    ]);
    expect(picked).toEqual(['distrust']);

    const onSelect = vi.fn();
    const direct = Object.assign(prompt(MIXED, onSelect), { handleMouse: () => undefined });
    const screen = await showOnDomHost(direct, { width: 60, height: rows });
    try {
      pastClickGuard(screen);
      pointer(35, 'Exit')(screen);
      await screen.vt.waitForRender();
      expect(screen.vt.getViewport().find((row) => row.includes('Exit'))).toContain('❯ Exit');
      click('Trust and continue')(screen);
      await screen.vt.waitForRender();
      expect(onSelect).toHaveBeenCalledExactlyOnceWith('trust');
    } finally {
      screen.state.ui.stop();
    }
  });

  it('follows a theme switch as the lines did', async () => {
    await expectSameAsLines(MIXED, [
      (screen) => {
        currentTheme.setPalette(lightColors);
        invalidateThemedContent(screen.state);
        screen.state.ui.requestRender(true);
      },
    ]);
  });

  it('wraps the hint, where the lines cut it', async () => {
    const shown = await Promise.all(
      [false, true].map(async (asElements) => {
        const panel = prompt(info(), vi.fn());
        const screen = await showOnDomHost(asElements ? panel : asLines(panel), { width: 30 });
        try {
          return screen.vt
            .getViewport()
            .filter((row) => /navigate|Esc exit/.test(row))
            .map((row) => row.trimEnd());
        } finally {
          screen.state.ui.stop();
        }
      }),
    );
    expect(shown).toEqual([['  ↑↓ navigate · Enter sele...'], ['  ↑↓ navigate ·', '  Enter select · Esc exit']]);
  });

  it('asks for a larger terminal at the heights where the lines did, although its hint wraps', async () => {
    const asksAt: number[][] = [];
    for (const asElements of [false, true]) {
      const panel = prompt(MIXED, vi.fn());
      rows = 34;
      const screen = await showOnDomHost(asElements ? panel : asLines(panel), { width: 30, height: rows });
      const heights: number[] = [];
      for (let height = 24; height >= 10; height--) {
        resizeTo(height)(screen);
        await settle(screen);
        if (screen.vt.getViewport().some((row) => row.includes('Enlarge'))) heights.push(height);
      }
      asksAt.push(heights);
      screen.state.ui.stop();
    }
    expect(asksAt[0]!.length).toBeGreaterThan(0);
    expect(asksAt[1]).toEqual(asksAt[0]);
  });

  it('copies the project and its sources without the title, the choices, the pointer or the indentation, and selects nothing from a drag that starts on the title', async () => {
    const screen = await showOnDomHost(prompt(MIXED, vi.fn()), { width: 80 });
    try {
      const rows = screen.vt.getViewport();
      const title = rows.findIndex((row) => row.includes('Trust this project?'));
      const below = rows.findIndex((row) => row.includes('Exit')) + 1;
      expect(await drag(screen, copies, { x: rows[title]!.indexOf('Trust'), y: title }, { x: 0, y: below })).toEqual({
        copied: undefined,
        highlighted: [],
      });
      expect((await drag(screen, copies, { x: 0, y: title - 1 }, { x: 0, y: below })).copied).toBe(
        [
          '/tmp/example-project',
          '',
          'Start 2 MCP servers automatically',
          'Config: .mcp.json, .kimi-code/mcp.json',
          '',
          'Access 2 folders outside this project',
          'Config: .kimi-code/local.toml',
          '',
          'Load project instructions and agent profiles',
          'Check: AGENTS.md · .kimi-code/skills/ · .kimi-code/agents/',
          '',
          'Could not read /tmp/example-project/.kimi-code/broken.toml',
          'Trust is remembered for this project, including future project config changes.',
          'Tool approvals follow your permission settings.',
        ].join('\n'),
      );
    } finally {
      screen.state.ui.stop();
    }
  });

  it('selects nothing from a drag that starts on a choice, and copies the notes above the choices without them', async () => {
    const screen = await showOnDomHost(prompt(MIXED, vi.fn()), { width: 80 });
    try {
      const rows = screen.vt.getViewport();
      const notes = rows.findIndex((row) => row.includes('Tool approvals follow'));
      for (const start of ['Trust and continue', 'Exit']) {
        const y = rows.findIndex((row) => row.includes(start));
        expect(await drag(screen, copies, { x: rows[y]!.indexOf(start), y }, { x: 0, y: notes }), start).toEqual({
          copied: undefined,
          highlighted: [],
        });
      }
      expect(await dragRows(screen, copies, 'Tool approvals follow', 'Exit')).toEqual({
        copied: 'Tool approvals follow your permission settings.',
        highlighted: ['Tool approvals follow your permission settings.'],
      });
    } finally {
      screen.state.ui.stop();
    }
  });

  it('copies the project and a wrapped warning with their runs of spaces, each on one line', async () => {
    const trust = info({ projectRoot: spacedRoot, warnings: [spacedWarning, ''] });
    const screen = await showOnDomHost(prompt(trust, vi.fn()), { width: 40 });
    try {
      const viewport = screen.vt.getViewport();
      const warning = viewport.findIndex((row) => row.includes('Could not read   /tmp/example'));
      expect(viewport[warning + 1]).toContain('project/.kimi-code/broken.toml');
      expect(await copyRows(screen, copies, spacedRoot, 'Exit')).toBe(
        [
          spacedRoot,
          '',
          spacedWarning,
          '',
          'Trust is remembered for this project, including future project config changes.',
          'Tool approvals follow your permission settings.',
        ].join('\n'),
      );
    } finally {
      screen.state.ui.stop();
    }
  });

  it('ignores settling clicks on options before the click guard window elapses', async () => {
    expect(await expectSameAsLines(MIXED, [click('Trust and continue')])).toEqual([]);
  });
});
