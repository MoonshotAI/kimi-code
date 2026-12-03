import { afterAll, beforeAll, describe, expect, it, mock, type Mock } from 'bun:test';

import type { ModelAlias } from '@moonshot-ai/kimi-code-sdk';
import chalk from 'chalk';

import { TabbedModelSelectorComponent } from '#/tui/components/dialogs/tabbed-model-selector';
import { currentTheme } from '#/tui/theme';
import { darkColors, lightColors } from '#/tui/theme/colors';
import { mouse, pastSettlingWindow } from '#test/helpers/mouse';

const ESC = String.fromCodePoint(27);
const SGR = new RegExp(`${ESC}\\[[0-9;]*m`, 'g');
const strip = (s: string): string => s.replaceAll(SGR, '');

/** The first row that contains every needle, or -1. */
function rowContaining(screen: readonly string[], ...needles: string[]): number {
  return screen.findIndex((line) => needles.every((needle) => line.includes(needle)));
}
const TAB = '\t';
const RIGHT = `${ESC}[C`;
const PRIMARY_BG = '48;2;79;168;255';

function model(displayName: string, provider: string): ModelAlias {
  return {
    provider,
    model: displayName.toLowerCase().replaceAll(' ', '-'),
    maxContextSize: 200_000,
    displayName,
    capabilities: ['thinking'],
  } as unknown as ModelAlias;
}

function make(): {
  component: TabbedModelSelectorComponent;
  onSelect: Mock<(...args: any[]) => any>;
} {
  const onSelect = mock();
  const component = new TabbedModelSelectorComponent({
    models: {
      k2: model('Kimi K2', 'managed:kimi-code'),
      gpt: model('GPT-5', 'openai'),
    },
    currentValue: 'k2',
    currentThinkingEffort: 'off',
    onSelect,
    onCancel: mock(),
  });
  component.focused = true;
  return { component, onSelect };
}

describe('TabbedModelSelectorComponent', () => {
  let previousLevel: typeof chalk.level;
  const previousPalette = currentTheme.palette;
  const previousWasLight = currentTheme.isLight;
  beforeAll(() => {
    previousLevel = chalk.level;
    chalk.level = 3;
    currentTheme.setPalette(darkColors, 'dark');
  });
  afterAll(() => {
    chalk.level = previousLevel;
    currentTheme.setPalette(previousPalette, previousWasLight ? 'light' : 'dark');
  });

  it('renders an "All" + per-provider tab strip', () => {
    const out = strip(make().component.render(120).join('\n'));
    expect(out).toContain('All');
    expect(out).toContain('Kimi Code');
    expect(out).toContain('openai');
  });

  it('labels a provider tab and its models with the provider display name when one is set', () => {
    const component = new TabbedModelSelectorComponent({
      models: { gpt: model('GPT-5', 'openai') },
      providers: { openai: { displayName: 'My Gateway' } },
      currentValue: 'gpt',
      currentThinkingEffort: 'off',
      onSelect: mock(),
      onCancel: mock(),
    });
    const out = strip(component.render(120).join('\n'));
    expect(out).toContain('My Gateway');
    expect(out).toMatch(/GPT-5\s+My Gateway/);
    expect(out).not.toContain('openai');
  });

  it('highlights the active tab with a filled background (AskUserQuestion style)', () => {
    const raw = make().component.render(120).join('\n');
    expect(raw).toContain(PRIMARY_BG);
  });

  it('repaints the tab strip from the current theme palette without remounting', () => {
    const { component } = make();
    const stripLine = (lines: string[]): string =>
      lines.find((l) => l.includes('All') && l.includes('openai')) ?? '';
    const previous = currentTheme.palette;
    const wasLight = currentTheme.isLight;
    try {
      currentTheme.setPalette(darkColors, 'dark');
      const darkStrip = stripLine(component.render(120));
      currentTheme.setPalette(lightColors, 'light');
      const lightStrip = stripLine(component.render(120));
      expect(darkStrip).not.toBe(lightStrip);
    } finally {
      currentTheme.setPalette(previous, wasLight ? 'light' : 'dark');
    }
  });

  it("opens on the All tab by default (showing every provider's models)", () => {
    const out = strip(make().component.render(120).join('\n'));
    expect(out).toContain('Kimi K2');
    expect(out).toContain('GPT-5');
  });

  it('cycles provider tabs with Tab', () => {
    const { component } = make();
    component.handleInput(TAB);
    component.handleInput(TAB);
    const out = strip(component.render(120).join('\n'));
    expect(out).toContain('GPT-5');
    expect(out).not.toContain('Kimi K2');
  });

  it('forwards thinking toggle (←/→) and selection (Enter) to the active tab', () => {
    const { component, onSelect } = make();
    component.handleInput(RIGHT);
    component.handleInput('\r');
    expect(onSelect).toHaveBeenCalledWith({ alias: 'k2', thinking: 'on' });
  });

  it('frames the tab strip with a blank line above and below it', () => {
    const lines = make().component.render(120).map(strip);
    const hintIdx = lines.findIndex((l) => l.includes('navigate') && l.includes('Esc cancel'));
    const stripIdx = lines.findIndex((l) => l.includes('All') && l.includes('openai'));
    expect(hintIdx).toBeGreaterThanOrEqual(0);
    expect(lines[hintIdx + 1]).toBe('');
    expect(stripIdx).toBe(hintIdx + 2);
    expect(lines[stripIdx + 1]).toBe('');
  });

  it('mentions the Tab provider switch first in the hint line', () => {
    const lines = make().component.render(120).map(strip);
    const hint = lines.find((l) => l.includes('navigate') && l.includes('Esc cancel'));
    expect(hint).toBeDefined();
    expect(hint).toContain('Tab toggle provider');
    expect(hint!.indexOf('Tab toggle provider')).toBeLessThan(hint!.indexOf('↑↓ navigate'));
  });

  it('renders the default title, and a custom title when provided', () => {
    expect(strip(make().component.render(120).join('\n'))).toContain('Select a model');

    const titled = new TabbedModelSelectorComponent({
      models: { k2: model('Kimi K2', 'managed:kimi-code') },
      currentValue: 'k2',
      currentThinkingEffort: 'off',
      title: ' Choose a model for this task',
      onSelect: mock(),
      onCancel: mock(),
    });
    const out = strip(titled.render(120).join('\n'));
    expect(out).toContain('Choose a model for this task');
    expect(out).not.toContain('Select a model ');
  });

  it('keeps the tab strip between hint and list when a warning line is present', () => {
    const component = new TabbedModelSelectorComponent({
      models: {
        k2: model('Kimi K2', 'managed:kimi-code'),
        gpt: model('GPT-5', 'openai'),
      },
      currentValue: 'k2',
      currentThinkingEffort: 'off',
      warning: 'Switching may increase token usage.',
      onSelect: mock(),
      onCancel: mock(),
    });
    const lines = component.render(120).map(strip);
    const hintIdx = lines.findIndex((l) => l.includes('navigate') && l.includes('Esc cancel'));
    expect(lines[hintIdx + 1]).toContain('Switching may increase token usage.');
    expect(lines[hintIdx + 2]).toBe('');
    const stripIdx = lines.findIndex((l) => l.includes('All') && l.includes('openai'));
    expect(stripIdx).toBe(hintIdx + 3);
    expect(lines[stripIdx + 1]).toBe('');
    expect(lines.findIndex((l) => l.includes('Kimi K2'))).toBeGreaterThan(stripIdx);
  });
});

describe('TabbedModelSelectorComponent — mouse', () => {
  it('picks a model in the active tab through the tab strip offset', () => {
    const { component, onSelect } = make();
    pastSettlingWindow();
    const rows = component.render(120).map(strip);
    const row = rows.findIndex((line) => line.includes('GPT-5'));
    expect(row).toBeGreaterThan(0);

    for (const type of ['press', 'release', 'click'] as const) {
      component.handleMouse(mouse(type, row));
    }
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ alias: 'gpt' }));
  });

  it('switches tabs when a tab in the strip is clicked', () => {
    const { component } = make();
    const rows = component.render(120).map(strip);
    const tabRow = rows.findIndex((line) => line.includes('All') && line.includes('openai'));
    expect(tabRow).toBeGreaterThan(0);

    const column = rows[tabRow]!.indexOf('openai');
    component.handleMouse(mouse('click', tabRow, undefined, column + 1));

    const after = component.render(120).map(strip);
    expect(after.some((line) => line.includes('GPT-5'))).toBe(true);
    expect(after.some((line) => line.includes('Kimi K2'))).toBe(false);
  });

  it('does not switch tabs on a right-click', () => {
    const { component } = make();
    const rows = component.render(120).map(strip);
    const tabRow = rowContaining(rows, 'All', 'openai');
    const column = rows[tabRow]!.indexOf('openai');

    component.handleMouse({ ...mouse('click', tabRow, undefined, column + 1), button: 'right' });

    const after = component.render(120).map(strip);
    expect(after.some((line) => line.includes('Kimi K2'))).toBe(true);
    expect(after.some((line) => line.includes('GPT-5'))).toBe(true);
  });
});
