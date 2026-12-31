import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import { FAKE_PROVIDER_DEFAULTS, fakeModelConfig, held, say, startFakeModel } from '@moonshot-ai/testkit/model';
import { useKimiServices } from '@moonshot-ai/testkit/vitest';
import { parse, stringify } from 'smol-toml';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  applyCopyOnSelectChoice,
  applyFollowUpBehaviorChoice,
  applyLanguageChoice,
  applyMermaidPreferenceChoice,
  applyScrollSpeedChoice,
  applyTranscriptConfigChoice,
  applyTuiModeChoice,
  applyUpdatePreferenceChoice,
  handleEditorCommand,
  handleThemeCommand,
} from '#/tui/commands/config';
import type { SlashCommandHost } from '#/tui/commands/dispatch';
import { DEFAULT_LOCALE, setLocale } from '#/tui/i18n';
import { currentTheme, darkColors, lightColors } from '#/tui/theme';

import { eventually, KEY, openCommandTerminal, openConversation, writeFiles, type CommandTerminal } from './command-terminal';

vi.mock('#/utils/clipboard/clipboard-text', () => ({
  copyTextToClipboard: async () => { throw new Error('tests must not touch the clipboard'); },
}));
vi.mock('#/cli/update/source', async (original) => ({
  ...(await original<typeof import('#/cli/update/source')>()),
  detectInstallSource: async () => 'npm-global',
}));

useKimiServices();

afterEach(() => {
  setLocale(DEFAULT_LOCALE);
});

const savedLook = async (terminal: CommandTerminal) =>
  parse(await readFile(join(terminal.home.dataDir, 'tui.toml'), 'utf8'));

const statusBar = (terminal: CommandTerminal) =>
  stripVTControlCharacters(terminal.state.footer.render(160).join('\n'));

async function pickLanguage(
  terminal: CommandTerminal,
  titles: readonly [string, string],
  ...keys: string[]
): Promise<void> {
  terminal.enter('/settings');
  await terminal.answer(titles[0], KEY.down, KEY.down, KEY.down, KEY.enter);
  await terminal.answer(titles[1], ...keys, KEY.enter);
}

describe('commands that change how the terminal looks and edits', () => {
  it('keeps the picked theme and editor in tui.toml', async () => {
    const terminal = await openCommandTerminal({}, {
      'themes/ember.json': JSON.stringify({ name: 'ember', colors: { primary: '#83A598' } }),
      'themes/broken.json': '{',
    });
    terminal.enter('/theme');
    await terminal.answer('Select theme', KEY.down, KEY.enter);
    await terminal.shows('Theme set to "light".');
    expect(currentTheme.palette).toEqual(lightColors);
    expect(await savedLook(terminal)).toMatchObject({ theme: 'light', editor: { command: '' } });

    terminal.enter('/theme');
    await terminal.answer('Select theme', KEY.up, KEY.escape);
    terminal.enter('/theme light');
    await terminal.shows('Theme unchanged: "light".');
    terminal.enter('/theme nothere');
    await terminal.shows('Unknown theme: nothere');
    terminal.enter('/theme broken');
    await terminal.shows('Unknown theme: broken');
    terminal.enter('/theme');
    await terminal.answer('Custom: broken', KEY.down, KEY.enter);
    await terminal.shows('Theme "broken" could not be loaded.');
    expect(currentTheme.palette).toEqual(lightColors);
    expect(await savedLook(terminal)).toMatchObject({ theme: 'light' });

    terminal.enter('/editor');
    await terminal.answer('Select external editor', KEY.up, KEY.enter);
    await eventually(async () => { expect(await savedLook(terminal)).toMatchObject({ editor: { command: 'nano' } }); });
    terminal.enter('/editor');
    await terminal.answer('Select external editor', KEY.up, KEY.escape);
    terminal.enter('/theme ember');
    await terminal.shows('Theme set to "ember".');
    expect(currentTheme.palette).toEqual({ ...darkColors, primary: '#83A598' });
    expect(await savedLook(terminal)).toMatchObject({ theme: 'ember', editor: { command: 'nano' } });
    terminal.enter('/version');
    await terminal.shows('Kimi Code v0.0.0-test');
  });

  it.each<readonly [string, (host: SlashCommandHost) => Promise<void>, Record<string, unknown>]>([
    ['automatic updates', (host) => applyUpdatePreferenceChoice(host, false), { upgrade: { auto_install: false } }],
    ['mermaid diagrams', (host) => applyMermaidPreferenceChoice(host, false), { markdown: { mermaid: 'off' } }],
    ['copy on select', (host) => applyCopyOnSelectChoice(host, false), { copy_on_select: false }],
    ['scroll speed', (host) => applyScrollSpeedChoice(host, 5), { wheel_scroll_lines: 5 }],
    ['thinking', (host) => applyTranscriptConfigChoice(host, { thinking: 'grouped' }), { transcript: { tool_call_density: 'detailed', thinking: 'grouped' } }],
    ['TUI mode', (host) => applyTuiModeChoice(host, 'regular'), { tui_mode: 'regular' }],
    ['follow-up behavior', (host) => applyFollowUpBehaviorChoice(host, 'steer'), { follow_up_behavior: 'steer' }],
    ['editor', (host) => handleEditorCommand(host, 'vim'), { editor: { command: 'vim' } }],
    ['theme', (host) => handleThemeCommand(host, 'light'), { theme: 'light' }],
    ['language', (host) => applyLanguageChoice(host, 'zh'), { language: 'zh' }],
  ])('keeps what another window saved when it saves %s', async (_setting, change, saved) => {
    const terminal = await openCommandTerminal();
    const other = {
      theme: 'dark',
      notifications: { enabled: true, notification_condition: 'always' },
      status_line: { items: ['model', 'cwd'] },
      transcript: { tool_call_density: 'detailed', thinking: 'ungrouped' },
    };
    await writeFiles(terminal.home.dataDir, { 'tui.toml': stringify(other) });

    await change(terminal.host);

    expect(await savedLook(terminal)).toMatchObject({ ...other, ...saved });
  });

  it.each([
    ['Tool call density', { thinking: 'ungrouped' }],
    ['Thinking folding', { tool_call_density: 'balanced' }],
  ] as const)('keeps the other transcript setting saved while the %s menu is open', async (setting, otherChange) => {
    const initial = { tool_call_density: 'compact', thinking: 'grouped' };
    const files = (transcript: typeof initial) => ({ 'tui.toml': stringify({ tui_mode: 'fullscreen', transcript }) });
    const terminal = await openCommandTerminal({}, files(initial));

    terminal.enter('/settings');
    await terminal.opens('Settings');
    const seen = new Set<string>();
    while (!terminal.dialog().includes(`❯ ${setting}`)) {
      const menu = terminal.dialog();
      if (seen.has(menu)) throw new Error(`Cannot find ${setting} in Settings`);
      seen.add(menu);
      await terminal.answer('Settings', KEY.down);
    }
    await terminal.answer('Settings', KEY.enter);
    await terminal.opens(setting);

    await writeFiles(terminal.home.dataDir, files({ ...initial, ...otherChange }));
    await terminal.answer(setting, KEY.down, KEY.enter);
    await terminal.shows('Transcript display settings updated.');
    expect(await savedLook(terminal)).toMatchObject({ transcript: { tool_call_density: 'balanced', thinking: 'ungrouped' } });
  });

  it('keeps the colors when the theme cannot be saved', async () => {
    const terminal = await openCommandTerminal({}, { 'tui.toml/taken': '' });
    const before = currentTheme.palette;

    terminal.enter('/theme light');

    await terminal.shows('Failed to save theme: ');
    expect(terminal.state.appState.theme).toBe('dark');
    expect(currentTheme.palette).toBe(before);
  });

  it('switches the language during a reply, and keeps it in tui.toml', async () => {
    const { terminal, model } = await openConversation([held('reply', say('Hello.'))]);
    const track = vi.spyOn(terminal.harness, 'track');
    terminal.enter('Hi');
    await model.hold('reply').reached();

    await pickLanguage(terminal, ['Settings', 'Select language']);
    await terminal.shows('Language unchanged: English.');
    await expect(savedLook(terminal)).rejects.toThrow('ENOENT');

    await pickLanguage(terminal, ['Settings', 'Select language'], KEY.down);
    await terminal.shows('界面语言已设为简体中文。');
    expect(await savedLook(terminal)).toMatchObject({ language: 'zh' });
    expect(track).toHaveBeenCalledWith('language_switch', { language: 'zh' });
    model.hold('reply').release();
    await terminal.shows('Hello.');

    await pickLanguage(terminal, ['设置', '选择语言'], KEY.up);
    await terminal.shows('Language set to English.');
    expect(await savedLook(terminal)).toMatchObject({ language: 'en' });
    model.verify();
  });

  it('keeps the language when it cannot be saved', async () => {
    const terminal = await openCommandTerminal({}, { 'tui.toml/taken': '' });

    await pickLanguage(terminal, ['Settings', 'Select language'], KEY.down);

    await terminal.shows('Failed to save language: ');
    expect(terminal.state.appState.language).toBeUndefined();
    expect(statusBar(terminal)).toContain('context: 0%');
  });

  it('takes the language from tui.toml on /reload-tui, and English once the line is gone', async () => {
    const terminal = await openCommandTerminal();
    await writeFiles(terminal.home.dataDir, { 'tui.toml': 'language = "zh"\n' });
    terminal.enter('/reload-tui');
    await eventually(() => {
      expect(statusBar(terminal)).toContain('上下文：0%');
    });

    await writeFiles(terminal.home.dataDir, { 'tui.toml': '' });
    terminal.enter('/reload-tui');
    await eventually(() => {
      expect(statusBar(terminal)).toContain('context: 0%');
    });
  });

  it('leaves tui.toml to /reload-tui instead of reloading it on /reload', async () => {
    const terminal = await openCommandTerminal();
    await writeFiles(terminal.home.dataDir, { 'tui.toml': 'theme = "light"\n\n[status_line]\nitems = ["model", "weather"]\n' });
    terminal.enter('/reload');
    await terminal.shows('config.toml reloaded; no active session.');
    expect(terminal.state.appState.theme).toBe('dark');
    expect(terminal.state.appState.statusLine?.items).not.toEqual(['model']);
    expect(terminal.screen()).not.toContain('ignoring unknown status_line item');

    terminal.enter('/reload-tui');
    await terminal.shows('[tui.toml] ignoring unknown status_line item: weather', 'TUI config reloaded.');
    expect(terminal.state.appState).toMatchObject({ theme: 'light', statusLine: { items: ['model'] } });
    expect(currentTheme.palette).toEqual(lightColors);

    await writeFiles(terminal.home.dataDir, { 'tui.toml': 'theme = ' });
    terminal.enter('/reload-tui');
    await terminal.shows('Error: Invalid TUI config in ~/.kimi-code/tui.toml');
  });
});

describe('commands that change how Kimi works', () => {
  it('switches the model for good or for this session only', async () => {
    const model = await startFakeModel({ checkPromptCache: false });
    onTestFinished(() => model.close());
    model.script(say('One.'), say('Two.'), say('Three.'));
    const config = fakeModelConfig(model);
    const other = (name: string) => ({ provider: 'testkit', model: name, maxContextSize: 100_000 });
    const terminal = await openCommandTerminal({ ...config, models: { ...config.models, second: other('second-model'), third: other('third-model') } });
    await terminal.ask('First', 'One.');

    terminal.enter('/model nothere');
    await terminal.shows('Unknown model alias: nothere');
    expect(terminal.dialog()).toBe('');
    terminal.enter('/model third');
    await terminal.answer('third-model', KEY.escape);
    terminal.enter('/model second');
    await terminal.answer('second-model', KEY.enter);
    await eventually(async () => { expect((await terminal.savedConfig())['default_model']).toBe('second'); });
    await terminal.ask('Second', 'Two.');
    terminal.enter('/model third');
    await terminal.answer('third-model', '\u001Bs');
    await eventually(() => { expect(terminal.state.appState.model).toBe('third'); });
    await terminal.ask('Third', 'Three.');

    expect(model.requests('main').map((request) => request.body)).toMatchObject([
      { model: FAKE_PROVIDER_DEFAULTS.modelName },
      { model: 'second-model' },
      { model: 'third-model' },
    ]);
    expect((await terminal.savedConfig())['default_model']).toBe('second');
    expect(terminal.screen()).toContain('Switched to second-model with thinking off.');
    model.verify();
  });

  it('switches plan mode and the permission mode of the conversation', async () => {
    const { terminal } = await openConversation([say('Hello.')]);
    await terminal.ask('Hi', 'Hello.');
    terminal.enter('/plan maybe');
    await terminal.shows('Unknown plan subcommand: maybe');
    terminal.enter('/plan off');
    await terminal.shows('Plan mode is already off');
    terminal.enter('/plan on');
    await terminal.shows('Plan mode: ON', 'Plan will be created here: ');
    expect((await terminal.session?.getStatus())?.planMode).toBe(true);
    terminal.enter('/plan clear');
    await terminal.shows('Plan cleared');
    terminal.enter('/plan off');
    await terminal.shows('Plan mode: OFF');
    expect((await terminal.session?.getStatus())?.planMode).toBe(false);

    terminal.enter('/permission');
    await terminal.answer('Select permission mode', KEY.enter);
    await terminal.shows('Permission mode unchanged: Always Ask.');
    terminal.enter('/permission');
    await terminal.answer('Select permission mode', KEY.down, KEY.escape);
    expect(terminal.state.appState.permissionMode).toBe('manual');
    terminal.enter('/permission');
    await terminal.answer('Select permission mode', KEY.down, KEY.enter);
    await terminal.shows('Permission mode: Ask When Needed');
    expect((await terminal.session?.getStatus())?.permission).toBe('yolo');
  });

  it('switches Lab features on in config.toml and in the open conversation, and changes nothing on Esc', async () => {
    const { terminal } = await openConversation([say('Hello.')]);
    await terminal.ask('Hi', 'Hello.');
    terminal.enter('/lab');
    await terminal.answer('Enable all Beta features', ' ', KEY.escape);
    expect(terminal.dialog()).toBe('');
    expect(await terminal.savedConfig()).not.toHaveProperty('experimental');

    terminal.enter('/lab');
    await terminal.answer('Enable all Beta features', ' ', KEY.enter);
    await terminal.shows('Experimental features updated.', 'Hello.');
    expect(terminal.screen()).not.toContain('Session reloaded.');
    expect(terminal.dialog()).toBe('');
    expect(await terminal.savedConfig()).toMatchObject({ experimental: { cli: { beta: true } } });

    terminal.enter('/lab');
    await terminal.answer('Enable all Beta features', 'r', 'e', 'v', ' ', KEY.enter);
    await terminal.shows('Start a new session to use Tool approval review', 'Tool approval review will use your main model', 'Run /login to use the default Kimi Code review setup');
    expect(await terminal.savedConfig()).toMatchObject({ experimental: { cli: { beta: true, auto_review: true } } });
  });
});

describe('/export-debug-zip', () => {
  it('writes the conversation to a ZIP in the current folder, and says where', async () => {
    const { terminal } = await openConversation([say('Hello.')]);
    await terminal.ask('Hi', 'Hello.');
    vi.spyOn(process, 'cwd').mockReturnValue(terminal.home.workspace);

    terminal.enter('/export-debug-zip');

    await terminal.shows('Exporting session…', 'Export complete');
    const [name, ...others] = await readdir(terminal.home.workspace);
    expect(others).toEqual([]);
    expect(name).toMatch(/^kimi-debug-.*\.zip$/);
    expect(terminal.screen().replaceAll(/\s/g, '')).toContain(name);
    expect((await readFile(join(terminal.home.workspace, name!))).subarray(0, 2).toString()).toBe('PK');
  });
});
