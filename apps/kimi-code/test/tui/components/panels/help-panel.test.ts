import { describe, expect, it, mock } from 'bun:test';

import type { KimiSlashCommand } from '#/tui/commands/index';
import {
  getDefaultKeyboardShortcuts,
  HelpPanelComponent,
} from '#/tui/components/dialogs/help-panel';

function cmd(name: string, description: string, aliases: string[] = []): KimiSlashCommand {
  return {
    name,
    aliases,
    description,
  };
}

function strip(text: string): string {
  return text.replaceAll(/\u001B\[[0-9;]*m/g, '');
}

describe('HelpPanelComponent', () => {
  it('renders keyboard shortcuts + slash commands sections', () => {
    const panel = new HelpPanelComponent({
      commands: [cmd('exit', 'Exit', ['quit', 'q'])],
      onClose: () => {},
    });
    const out = strip(panel.render(80).join('\n'));
    expect(out).toMatch(/help/);
    expect(out).toMatch(/Keyboard shortcuts/);
    expect(out).toMatch(/Shift-Tab/);
    expect(out).toMatch(/Ctrl-O/);
    expect(out).toMatch(/Shift-Enter \/ Ctrl-J/);
    expect(out).toMatch(/Slash commands/);
    expect(out).toMatch(/\/exit \(\/quit, \/q\)/);
    expect(out).toMatch(/Exit/);
  });

  it('sorts unprefixed commands before skill commands and by name within each group', () => {
    const panel = new HelpPanelComponent({
      commands: [
        cmd('zebra', 'Z'),
        cmd('skill:bravo', 'B'),
        cmd('alpha', 'A'),
        cmd('mcp-config', 'M'),
      ],
      onClose: () => {},
    });
    const out = strip(panel.render(80).join('\n'));
    const alphaIdx = out.indexOf('/alpha');
    const mcpConfigIdx = out.indexOf('/mcp-config');
    const zebraIdx = out.indexOf('/zebra');
    const skillBravoIdx = out.indexOf('/skill:bravo');
    expect(alphaIdx).toBeGreaterThan(-1);
    expect(alphaIdx).toBeLessThan(mcpConfigIdx);
    expect(mcpConfigIdx).toBeLessThan(zebraIdx);
    expect(zebraIdx).toBeLessThan(skillBravoIdx);
  });

  it('Escape fires onClose', () => {
    const onClose = mock();
    const panel = new HelpPanelComponent({
      commands: [],
      onClose,
    });
    panel.handleInput('\u001B'); // Esc
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('q / Enter also close the panel', () => {
    const onClose = mock();
    const panel = new HelpPanelComponent({
      commands: [],
      onClose,
    });
    panel.handleInput('q');
    panel.handleInput('\r');
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('clips to maxVisible with a "showing X-Y of Z" tail', () => {
    const many = Array.from({ length: 30 }, (_, i) => cmd(`cmd${String(i)}`, `Desc ${String(i)}`));
    const panel = new HelpPanelComponent({
      commands: many,
      onClose: () => {},
      maxVisible: 6,
    });
    const out = strip(panel.render(80).join('\n'));
    expect(out).toMatch(/showing 1-6 of/);
  });

  it('arrow keys shift the scroll window', () => {
    const many = Array.from({ length: 30 }, (_, i) => cmd(`cmd${String(i)}`, 'd'));
    const panel = new HelpPanelComponent({
      commands: many,
      onClose: () => {},
      maxVisible: 6,
    });
    panel.handleInput('\u001B[B'); // ↓
    panel.handleInput('\u001B[B'); // ↓
    const out = strip(panel.render(80).join('\n'));
    expect(out).toMatch(/showing 3-8 of/);
    panel.handleInput('\u001B[A'); // ↑
    const out2 = strip(panel.render(80).join('\n'));
    expect(out2).toMatch(/showing 2-7 of/);
  });

  it('includes Ctrl-F only in fullscreen mode', () => {
    const regularShortcuts = getDefaultKeyboardShortcuts({ tuiMode: 'regular' });
    const fullscreenShortcuts = getDefaultKeyboardShortcuts({ tuiMode: 'fullscreen' });

    expect(regularShortcuts.some((shortcut) => shortcut.keys === 'Ctrl-F')).toBe(false);
    expect(fullscreenShortcuts).toContainEqual({
      keys: 'Ctrl-F',
      description: 'Search conversation',
    });

    const regularOut = strip(
      new HelpPanelComponent({
        commands: [],
        shortcuts: regularShortcuts,
        onClose: () => {},
      })
        .render(80)
        .join('\n'),
    );
    const fullscreenOut = strip(
      new HelpPanelComponent({
        commands: [],
        shortcuts: fullscreenShortcuts,
        onClose: () => {},
      })
        .render(80)
        .join('\n'),
    );
    expect(regularOut).not.toMatch(/Ctrl-F/);
    expect(fullscreenOut).toMatch(/Ctrl-F/);
    expect(fullscreenOut).toMatch(/Search conversation/);
  });

  it('marks Ctrl-P as off rather than advertising a key that only errors', () => {
    const enabled = new HelpPanelComponent({
      commands: [cmd('exit', 'Exit')],
      shortcuts: getDefaultKeyboardShortcuts({ promptOptimizerEnabled: true }),
      onClose: () => {},
    });
    const onOut = strip(enabled.render(80).join(String.fromCodePoint(10)));
    expect(onOut).toContain('Ctrl-P');
    expect(onOut).not.toContain('Rewrite the drafted prompt with AI (off)');

    const disabled = new HelpPanelComponent({
      commands: [cmd('exit', 'Exit')],
      shortcuts: getDefaultKeyboardShortcuts({ promptOptimizerEnabled: false }),
      onClose: () => {},
    });
    const offOut = strip(disabled.render(80).join(String.fromCodePoint(10)));
    expect(offOut).toContain('Rewrite the drafted prompt with AI (off)');
  });
});

describe('help panel submit shortcut descriptions', () => {
  const QUEUES = 'Submit; queues while Kimi is working';
  const STEERS = 'Submit; steers into the running turn';

  it.each([
    ['queue', true, { Enter: QUEUES, 'Ctrl-Enter': STEERS, 'Ctrl-Q': QUEUES }],
    ['queue', false, { Enter: QUEUES, 'Ctrl-Q': QUEUES }],
    ['steer', true, { Enter: STEERS, 'Ctrl-Enter': QUEUES, 'Ctrl-Q': QUEUES }],
    ['steer', false, { Enter: STEERS, 'Ctrl-Q': QUEUES }],
  ] as const)(
    'describes the submit keys for follow_up_behavior %s (Ctrl-Enter recognized: %s)',
    (followUpBehavior, ctrlEnterRecognized, expected) => {
      const submitKeys = Object.fromEntries(
        getDefaultKeyboardShortcuts({ followUpBehavior, ctrlEnterRecognized })
          .filter((shortcut) => ['Enter', 'Ctrl-Enter', 'Ctrl-Q'].includes(shortcut.keys))
          .map((shortcut) => [shortcut.keys, shortcut.description]),
      );

      expect(submitKeys).toEqual(expected);
    },
  );
});
