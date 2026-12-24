import { PassThrough } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import { darkColors, detectTerminalTheme, getColorPalette, lightColors } from '#/tui/theme';

const ASK_FOR_BACKGROUND = '\u001B]11;?\u0007';
const reply = (color: string, end = '\u0007') => `\u001B]11;rgb:${color}${end}`;

function terminal(options: { answer?: readonly string[]; isTTY?: boolean; isRaw?: boolean; env?: Readonly<Record<string, string | undefined>> } = {}) {
  for (const name of ['NO_COLOR', 'FORCE_COLOR', 'CI', 'COLORFGBG']) vi.stubEnv(name, options.env?.[name] ?? '');
  const isTTY = options.isTTY ?? true;
  const rawModes: boolean[] = [];
  const written: string[] = [];
  const stdin = Object.assign(new PassThrough(), {
    isTTY,
    isRaw: options.isRaw ?? false,
    setRawMode: (mode: boolean) => { rawModes.push(mode); },
  });
  vi.spyOn(process, 'stdin', 'get').mockReturnValue(stdin as never);
  vi.spyOn(process, 'stdout', 'get').mockReturnValue({
    isTTY,
    write: (text: string) => {
      written.push(text);
      for (const chunk of options.answer ?? []) stdin.emit('data', Buffer.from(chunk));
      return true;
    },
  } as never);
  return { stdin, rawModes, written };
}

describe('matching the theme to the terminal', () => {
  it.each([
    { name: 'a white background', answer: [reply('ffff/ffff/ffff')], theme: 'light' },
    { name: 'a black background', answer: [reply('0000/0000/0000', '\u001B\\')], theme: 'dark' },
    { name: 'a bright yellow background', answer: [reply('ffff/ffff/0000')], theme: 'light' },
    { name: 'a deep blue background', answer: [reply('0000/0000/ffff')], theme: 'dark' },
    { name: 'an answer that arrives in pieces', answer: ['\u001B]11;rgb:ff', 'ff/ffff', '/ffff\u0007'], theme: 'light' },
    { name: 'an answer over a contradicting COLORFGBG', answer: [reply('1e1e/1e1e/1e1e')], env: { COLORFGBG: '0;15' }, theme: 'dark' },
  ])('picks $theme for $name, and leaves the keyboard as it was', async ({ answer, env, theme }) => {
    const { stdin, rawModes, written } = terminal({ answer, env });

    expect(await detectTerminalTheme()).toBe(theme);

    expect(written).toEqual([ASK_FOR_BACKGROUND]);
    expect(rawModes).toEqual([true, false]);
    expect(stdin.listenerCount('data')).toBe(0);
  });

  it.each([
    { COLORFGBG: '0;15', theme: 'light' },
    { COLORFGBG: '0;default;7', theme: 'light' },
    { COLORFGBG: '15;0', theme: 'dark' },
    { COLORFGBG: '15;6', theme: 'dark' },
    { COLORFGBG: '7;8', theme: 'dark' },
    { COLORFGBG: '15;default', theme: 'dark' },
    { COLORFGBG: '', theme: 'dark' },
  ])('goes by COLORFGBG "$COLORFGBG" when the terminal does not answer', async ({ COLORFGBG, theme }) => {
    const { stdin, rawModes } = terminal({ answer: ['x'], env: { COLORFGBG } });

    expect(await detectTerminalTheme({ timeoutMs: 1 })).toBe(theme);

    expect(rawModes).toEqual([true, false]);
    expect(stdin.listenerCount('data')).toBe(0);
  });

  it.each([
    { name: 'output that is not a terminal', isTTY: false, env: {} },
    { name: 'NO_COLOR', isTTY: true, env: { NO_COLOR: '1' } },
    { name: 'FORCE_COLOR=0', isTTY: true, env: { FORCE_COLOR: '0' } },
    { name: 'a CI job', isTTY: true, env: { CI: 'true' } },
  ])('stays dark and asks the terminal nothing for $name', async ({ isTTY, env }) => {
    const { rawModes, written } = terminal({ answer: [reply('ffff/ffff/ffff')], isTTY, env: { COLORFGBG: '0;15', ...env } });

    expect(await detectTerminalTheme()).toBe('dark');

    expect(written).toEqual([]);
    expect(rawModes).toEqual([]);
  });

  it('does not take the keyboard from another reader', async () => {
    const { stdin, rawModes, written } = terminal({ answer: [reply('0000/0000/0000')], env: { COLORFGBG: '0;15' } });
    const reader = vi.fn();
    stdin.on('data', reader);

    expect(await detectTerminalTheme()).toBe('light');

    expect(written).toEqual([]);
    expect(rawModes).toEqual([]);
    expect(stdin.listeners('data')).toEqual([reader]);
  });

  it('keeps a terminal that was already in raw mode in raw mode', async () => {
    const { rawModes } = terminal({ answer: [reply('ffff/ffff/ffff')], isRaw: true });

    expect(await detectTerminalTheme()).toBe('light');

    expect(rawModes).toEqual([]);
  });

  it('uses the colors of the theme in the settings, and dark ones for a theme that is gone', async () => {
    terminal({ answer: [reply('ffff/ffff/ffff')] });

    expect(await getColorPalette('auto')).toEqual(lightColors);
    expect(await getColorPalette('light')).toEqual(lightColors);
    expect(await getColorPalette('dark')).toEqual(darkColors);
    expect(await getColorPalette('no-such-theme')).toEqual(darkColors);
  });
});
