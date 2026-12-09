import { afterEach, describe, expect, it, mock, onTestFinished, setSystemTime } from 'bun:test';
import { stripVTControlCharacters } from 'node:util';

import { visibleWidth, type TuiMouseEvent } from '@moonshot-ai/pi-tui';
import chalk from 'chalk';

import { setExperimentalFeatures } from '#/tui/commands/experimental-flags';
import {
  ChoicePickerComponent,
  PreviewChoicePickerComponent,
  type ChoiceOption,
} from '#/tui/components/dialogs/choice-picker';
import { EditorSelectorComponent } from '#/tui/components/dialogs/editor-selector';
import { PermissionSelectorComponent } from '#/tui/components/dialogs/permission-selector';
import { SettingsSelectorComponent } from '#/tui/components/dialogs/settings-selector';
import { ThemeSelectorComponent } from '#/tui/components/dialogs/theme-selector';
import { UpdatePreferenceSelectorComponent } from '#/tui/components/dialogs/update-preference-selector';
import { currentTheme } from '#/tui/theme';

function mouse(
  type: 'move' | 'press' | 'release' | 'click' | 'wheel',
  y: number,
  wheelDelta?: number,
): TuiMouseEvent {
  return {
    type,
    button: type === 'move' || type === 'wheel' ? 'none' : 'left',
    x: 4,
    y,
    screenX: 4,
    screenY: y,
    width: 80,
    height: 30,
    shift: false,
    alt: false,
    ctrl: false,
    wheelDelta,
  };
}

/** Ages the picker past the click-settling window without touching real time. */
function pastSettleWindow(): void {
  setSystemTime(new Date(Date.now() + 1_000));
  onTestFinished(() => {
    setSystemTime();
  });
}

const ANSI_SGR = /\[[0-9;]*m/g;

function strip(text: string): string {
  return text.replaceAll(ANSI_SGR, '');
}

describe('ChoicePickerComponent', () => {
  it('line-budgets a page of described options on a short terminal', () => {
    const picker = new ChoicePickerComponent({
      title: 'Pick one',
      terminalRows: () => 14,
      options: Array.from({ length: 8 }, (_, i) => ({
        value: `v${i}`,
        label: `Option ${i}`,
        description: 'word '.repeat(12),
      })),
      onSelect: mock(),
      onCancel: mock(),
    });
    picker.focused = true;
    const DOWN = '\u001B[B';
    for (let i = 0; i < 3; i++) picker.handleInput(DOWN); // select Option 3

    const lines = picker.render(80);
    expect(lines.length).toBeLessThanOrEqual(14);
    const out = lines.map(strip).join('\n');
    expect(out).toContain('❯ Option 3');
    expect(out).toContain('─');
  });

  it('keeps ordinary notices as plain text', () => {
    const picker = new ChoicePickerComponent({
      title: 'Pick one',
      notice: '**Plain notice**',
      options: [{ value: 'keep', label: 'Keep current' }],
      onSelect: mock(),
      onCancel: mock(),
    });

    expect(picker.render(100).map(strip)).toContain(' **Plain notice**');
  });

  it.each([24, 100])('renders Markdown notices and preserves paragraphs at width %s', (width) => {
    const picker = new ChoicePickerComponent({
      title: 'Migration',
      notice: {
        markdown:
          '### Upgrade\n\nUse **next** model.\n\n- Faster replies\n- [Details](https://example.com/upgrade)',
      },
      options: [{ value: 'keep', label: 'Keep current' }],
      onSelect: mock(),
      onCancel: mock(),
    });

    const rendered = picker.render(width);
    const lines = rendered.map(stripVTControlCharacters);
    const output = lines.join('\n');
    expect(output).toContain(' Upgrade');
    expect(output).toContain(' Use next model.');
    expect(output).toContain('Faster replies');
    expect(output).toContain('Details');
    expect(output).not.toContain('###');
    expect(output).not.toContain('**');
    expect(output).not.toContain('[Details]');
    const paragraph = lines.findIndex((line) => line.includes('Use next model.'));
    expect(lines[paragraph - 1]?.trim()).toBe('');
    expect(lines[paragraph + 1]?.trim()).toBe('');
    expect(rendered.every((line) => visibleWidth(line) <= width)).toBe(true);
  });

  it('uses the model-dialog header vocabulary (capitalized keys, "type to search")', () => {
    const picker = new ChoicePickerComponent({
      title: 'Add provider',
      options: [
        { value: 'a', label: 'Alpha' },
        { value: 'b', label: 'Beta' },
      ],
      searchable: true,
      onSelect: mock(),
      onCancel: mock(),
    });
    const lines = picker.render(120).map(strip);

    const titleIdx = lines.findIndex((l) => l.includes('Add provider'));
    expect(titleIdx).toBeGreaterThanOrEqual(0);
    // Title carries the same "(type to search)" suffix as /model and /provider.
    expect(lines[titleIdx]).toContain('(type to search)');
    expect(lines[titleIdx]).not.toContain('type to filter');
    // Hint sits directly under the title and uses lowercase key vocabulary.
    const hint = lines[titleIdx + 1];
    expect(hint).toContain('↑↓ navigate');
    expect(hint).toContain('Enter select');
    expect(hint).toContain('Esc cancel');
    expect(hint).not.toContain('enter select');
    expect(hint).not.toContain('esc cancel');
    // Blank line separates the hint from the body, like the model dialog.
    expect(lines[titleIdx + 2]).toBe('');
  });

  it('draws the highlighted preview between the list and the border at the tallest preview height', () => {
    const previews: Record<string, readonly string[]> = {
      a: ['alpha one'],
      b: ['beta one', 'beta two', 'beta three'],
      c: ['gamma one', 'gamma two'],
    };
    const picker = new PreviewChoicePickerComponent({
      title: 'Pick one',
      options: [
        { value: 'a', label: 'Alpha' },
        { value: 'b', label: 'Beta' },
        { value: 'c', label: 'Gamma' },
      ],
      preview: { render: (value) => previews[value] ?? [], invalidate: mock(), dispose: mock() },
      onSelect: mock(),
      onCancel: mock(),
    });
    const border = '─'.repeat(60);
    const frames = ['a', 'b', 'c'].map(() => {
      const lines = picker.render(60).map(strip);
      picker.handleInput('\u001B[B');
      return lines;
    });

    expect(frames[1]!.slice(4, 7)).toEqual(['    Alpha', '  ❯ Beta', '    Gamma']);
    expect(frames.map((lines) => lines.slice(7))).toEqual([
      ['', ' Preview', '', 'alpha one', '', '', '', border],
      ['', ' Preview', '', 'beta one', 'beta two', 'beta three', '', border],
      ['', ' Preview', '', 'gamma one', 'gamma two', '', '', border],
    ]);
  });

  it('keeps left and right paging the options when the preview has no file scroller', () => {
    const options = Array.from({ length: 12 }, (_, index) => ({
      value: String(index),
      label: `Option ${String(index)}`,
    }));
    const picker = new PreviewChoicePickerComponent({
      title: 'Pick one',
      options,
      preview: { render: () => ['sample'], invalidate: mock(), dispose: mock() },
      onSelect: mock(),
      onCancel: mock(),
    });

    picker.handleInput('\u001B[C');
    expect(picker.render(40).map(strip).some((line) => line.includes('❯ Option 8'))).toBe(true);
    picker.handleInput('\u001B[D');
    expect(picker.render(40).map(strip).some((line) => line.includes('❯ Option 0'))).toBe(true);
  });

  it('keeps the plain picker keys, pointer, and focus fade around the preview, and releases it', () => {
    pastSettleWindow();
    const previousLevel = chalk.level;
    chalk.level = 3;
    onTestFinished(() => {
      chalk.level = previousLevel;
    });
    const onSelect = mock();
    const onCancel = mock();
    const preview = { render: (value: string) => [`${value} sample`], invalidate: mock(), dispose: mock() };
    const picker = new PreviewChoicePickerComponent({
      title: 'Pick one',
      options: [
        { value: 'a', label: 'Alpha' },
        { value: 'b', label: 'Beta' },
      ],
      preview,
      onSelect,
      onCancel,
    });
    picker.focused = true;
    const focused = picker.render(60);
    picker.focused = false;
    expect(picker.render(60)).toEqual(focused.map((line) => currentTheme.fade(line)));
    const betaRow = focused.map(strip).indexOf('    Beta');
    const previewRow = focused.map(strip).indexOf('a sample');

    expect(picker.handleMouse(mouse('click', previewRow))).toMatchObject({ handled: true, focus: true });
    expect(picker.handleMouse(mouse('click', betaRow))).toMatchObject({ handled: true, focus: true });
    expect(onSelect).not.toHaveBeenCalled();

    picker.focused = true;
    expect(picker.handleMouse(mouse('move', betaRow))).toMatchObject({ handled: true, render: true });
    expect(picker.render(60).map(strip)).toContain('b sample');
    for (const type of ['press', 'release', 'click'] as const) picker.handleMouse(mouse(type, betaRow));
    expect(onSelect).not.toHaveBeenCalled();
    picker.handleInput('\u001B[A');
    picker.handleInput(' ');
    expect(onSelect).toHaveBeenLastCalledWith('a');
    picker.handleInput('\r');
    expect(onSelect).toHaveBeenCalledTimes(2);
    picker.handleInput('\u001B');
    expect(onCancel).toHaveBeenCalledTimes(1);

    picker.invalidate();
    expect(preview.invalidate).toHaveBeenCalledTimes(1);
    picker.dispose();
    expect(preview.dispose).toHaveBeenCalledTimes(1);
  });

  it('renders a plain picker as its list between two borders', () => {
    const picker = new ChoicePickerComponent({
      title: 'Pick one',
      options: [
        { value: 'a', label: 'Alpha', description: 'First choice' },
        { value: 'b', label: 'Beta' },
      ],
      currentValue: 'b',
      onSelect: mock(),
      onCancel: mock(),
    });

    expect(picker.render(40).map(strip)).toEqual([
      '─'.repeat(40),
      ' Pick one',
      ' ↑↓ navigate · ←→ page · Enter select...',
      '',
      '    Alpha',
      '    First choice',
      '  ❯ Beta ← current',
      '',
      '─'.repeat(40),
    ]);
  });

  it('renders optional descriptions below choice labels', () => {
    const picker = new ChoicePickerComponent({
      title: 'Select permission mode',
      options: [
        {
          value: 'manual',
          label: 'Manual',
          description: 'Ask before commands, edits, and other risky actions.',
        },
        {
          value: 'auto',
          label: 'Auto',
          description: 'Automatically approve tool actions and plan transitions.',
        },
      ],
      currentValue: 'manual',
      onSelect: mock(),
      onCancel: mock(),
    });

    const out = picker.render(120).map(strip);

    expect(out).toContain('  ❯ Manual ← current');
    expect(out).toContain('    Ask before commands, edits, and other risky actions.');
    expect(out).toContain('    Automatically approve tool actions and plan transitions.');
  });

  it('renders domain selector wrappers with their configured options', () => {
    const onSelect = mock();
    const onCancel = mock();

    const editor = new EditorSelectorComponent({
      currentValue: 'vim',
      onSelect,
      onCancel,
    });
    expect(editor.render(120).map(strip)).toContain('  ❯ Vim ← current');

    const theme = new ThemeSelectorComponent({
      currentValue: 'light',
      onSelect,
      onCancel,
    });
    expect(theme.render(120).map(strip)).toContain('  ❯ Light ← current');

    const permission = new PermissionSelectorComponent({
      currentValue: 'manual',
      initialValue: 'yolo',
      onSelect,
      onCancel,
    });
    const permissionOutput = permission.render(120).map(strip);
    expect(permissionOutput).toContain('  ❯ Ask When Needed');
    expect(permissionOutput).toContain('    Always Ask ← current');

    const settings = new SettingsSelectorComponent({
      onSelect,
      onCancel,
    });
    const settingsOutput = settings.render(120).map(strip);
    expect(settingsOutput).toContain('  ❯ Model');
    expect(settingsOutput).toContain('    Switch the active model and thinking mode.');
    expect(settingsOutput).toContain('    TUI mode');
    expect(settingsOutput).toContain('    Choose the regular or fullscreen layout.');

    const upgradePreference = new UpdatePreferenceSelectorComponent({
      currentValue: true,
      onSelect,
      onCancel,
    });
    const upgradePreferenceOutput = upgradePreference.render(120).map(strip);
    expect(upgradePreferenceOutput).toContain('  ❯ On ← current');
    expect(upgradePreferenceOutput).toContain('    Install new versions in the background.');
  });

  it('routes Space into the query for searchable lists instead of selecting', () => {
    const onSelect = mock();
    const picker = new ChoicePickerComponent({
      title: 'Select a provider',
      options: [
        { value: 'openai', label: 'OpenAI' },
        { value: 'azure', label: 'Azure OpenAI' },
      ],
      searchable: true,
      onSelect,
      onCancel: mock(),
    });

    picker.handleInput(' ');
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('selects on Space when the list is not searchable', () => {
    const onSelect = mock();
    const picker = new ChoicePickerComponent({
      title: 'Pick one',
      options: [{ value: 'a', label: 'Alpha' }],
      onSelect,
      onCancel: mock(),
    });

    picker.handleInput(' ');
    expect(onSelect).toHaveBeenCalledWith('a');
  });

  it.each([' ', '\u001B[32u'])('requires Enter when spaceSelect is disabled (%j)', (space) => {
    const onSelect = mock();
    const picker = new ChoicePickerComponent({
      title: 'Confirm migration',
      options: [{ value: 'switch', label: 'Switch model' }],
      spaceSelect: false,
      onSelect,
      onCancel: mock(),
    });
    picker.handleInput(space);
    expect(onSelect).not.toHaveBeenCalled();
    picker.handleInput('\r');
    expect(onSelect).toHaveBeenCalledWith('switch');
  });

  it('renders the selected option description in descriptionTone, others in textMuted', () => {
    const options: ChoiceOption[] = [
      { value: 'none', label: 'No attachment', description: 'Text feedback only' },
      {
        value: 'logs+codebase',
        label: 'Logs + codebase',
        description: 'Include your codebase for deeper diagnosis.',
        descriptionTone: 'warning',
      },
    ];

    const renderDescLine = (currentValue: string): string | undefined => {
      const picker = new ChoicePickerComponent({
        title: 'Share diagnostic info?',
        options,
        currentValue,
        onSelect: mock(),
        onCancel: mock(),
      });
      return picker.render(120).find((line) => strip(line).includes('Include your codebase'));
    };

    const warningLine = currentTheme.fg(
      'warning',
      '    Include your codebase for deeper diagnosis.',
    );
    const mutedLine = currentTheme.fg(
      'textMuted',
      '    Include your codebase for deeper diagnosis.',
    );

    // Selected option: description uses the configured tone.
    expect(renderDescLine('logs+codebase')).toBe(warningLine);
    // Unselected option: description falls back to textMuted.
    expect(renderDescLine('none')).toBe(mutedLine);
  });
  it('moves selection with the pointer and activates the same option on click', () => {
    const onSelect = mock();
    const picker = new ChoicePickerComponent({
      title: 'Pick one',
      options: [
        { value: 'a', label: 'Alpha', description: 'First description' },
        { value: 'b', label: 'Beta', description: 'Second description' },
      ],
      currentValue: 'a',
      onSelect,
      onCancel: mock(),
    });
    pastSettleWindow();
    picker.focused = true;
    const before = picker.render(80).map(strip);
    const descriptionRow = before.findIndex((line) => line.includes('Second description'));

    expect(picker.handleMouse(mouse('move', descriptionRow))).toEqual({
      handled: true,
      render: true,
    });
    const hovered = picker.render(80).map(strip);
    expect(hovered).toContain('  ❯ Beta');
    expect(hovered.find((line) => line.includes('Alpha'))).not.toContain('❯');
    expect(onSelect).not.toHaveBeenCalled();

    for (const type of ['press', 'release', 'click'] as const)
      picker.handleMouse(mouse(type, descriptionRow));
    expect(onSelect).toHaveBeenCalledWith('b');
  });

  it('uses the mouse wheel to turn existing pages', () => {
    const picker = new SettingsSelectorComponent({ onSelect: mock(), onCancel: mock() });
    picker.focused = true;
    picker.render(80);

    expect(picker.handleMouse(mouse('wheel', 5, 1))).toEqual({ handled: true, render: true });
    expect(picker.render(80).map(strip).join('\n')).toContain('Page 2/2');
    expect(picker.handleMouse(mouse('wheel', 5, -1))).toEqual({ handled: true, render: true });
    expect(picker.render(80).map(strip).join('\n')).toContain('Page 1/2');
  });

  it('fades while unfocused and makes the first click only take focus', () => {
    const onSelect = mock();
    const picker = new ChoicePickerComponent({
      title: 'Pick one',
      options: [{ value: 'a', label: 'Alpha' }],
      onSelect,
      onCancel: mock(),
    });
    pastSettleWindow();
    picker.focused = true;
    const focused = picker.render(80);
    picker.focused = false;
    expect(picker.render(80)).toEqual(focused.map((line) => currentTheme.fade(line)));
    const row = focused.map(strip).findIndex((line) => line.includes('Alpha'));

    expect(picker.handleMouse(mouse('click', row))).toEqual({ handled: true, focus: true });
    expect(onSelect).not.toHaveBeenCalled();

    picker.focused = true;
    for (const type of ['press', 'release', 'click'] as const) picker.handleMouse(mouse(type, row));
    expect(onSelect).toHaveBeenCalledWith('a');
  });
});

describe('SettingsSelectorComponent experimental entries', () => {
  afterEach(() => {
    setExperimentalFeatures([]);
  });

  it('dispatches every listed option through the guard, prompt optimizer included', () => {
    setExperimentalFeatures([{ id: 'prompt_optimizer', enabled: true }]);
    const selected: string[] = [];
    const picker = new SettingsSelectorComponent({
      onSelect: (value) => selected.push(value),
      onCancel: mock(),
    });
    picker.focused = true;

    for (let i = 0; i < 15; i++) {
      picker.handleInput('\r');
      if (i < 14) picker.handleInput('\u001B[B');
    }
    expect(selected).toEqual([
      'model',
      'permission',
      'theme',
      'tuiMode',
      'mermaid',
      'language',
      'editor',
      'followUpBehavior',
      'survey',
      'experiments',
      'upgrade',
      'usage',
      'advisor',
      'github_token',
      'promptOptimizer',
    ]);
  });

  it('renders the prompt optimizer row last when the flag is on', () => {
    setExperimentalFeatures([{ id: 'prompt_optimizer', enabled: true }]);
    const picker = new SettingsSelectorComponent({ onSelect: mock(), onCancel: mock() });
    picker.focused = true;

    for (let i = 0; i < 15; i++) picker.handleInput('\u001B[B');
    const out = picker.render(120).map(strip);
    expect(out).toContain('  ❯ Prompt optimizer');
    expect(out).toContain('    Thinking effort and time budget for the Ctrl+P rewrite.');
  });

  it('omits the prompt optimizer entry when the flag is off', () => {
    setExperimentalFeatures([]);
    const selected: string[] = [];
    const picker = new SettingsSelectorComponent({
      onSelect: (value) => selected.push(value),
      onCancel: mock(),
    });
    picker.focused = true;

    expect(picker.render(120).map(strip).join('\n')).not.toContain('Prompt optimizer');

    for (let i = 0; i < 13; i++) picker.handleInput('\u001B[B');
    picker.handleInput('\r');
    expect(selected).toEqual(['github_token']);
  });
});
