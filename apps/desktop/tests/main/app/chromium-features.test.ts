import { describe, expect, it } from 'vitest';

import { disableTcpPortRandomizationOnWindows } from '../../../src/main/app/chromium-features';

function commandLineWith(initial: Record<string, string>) {
  const switches = new Map(Object.entries(initial));
  return {
    switches,
    getSwitchValue: (name: string) => switches.get(name) ?? '',
    appendSwitch: (name: string, value?: string) => {
      switches.set(name, value ?? '');
    },
  };
}

describe('disableTcpPortRandomizationOnWindows', () => {
  it('turns off random local ports on Windows so loopback connects to the embedded server do not fail with ERR_NO_BUFFER_SPACE', () => {
    const commandLine = commandLineWith({});
    disableTcpPortRandomizationOnWindows(commandLine, 'win32');
    expect(commandLine.switches.get('disable-features')).toBe('TcpPortRandomizationWin');
  });

  it('keeps the features already disabled on the command line, because Chromium reads only the last --disable-features', () => {
    const commandLine = commandLineWith({ 'disable-features': 'Translate, MediaRouter' });
    disableTcpPortRandomizationOnWindows(commandLine, 'win32');
    expect(commandLine.switches.get('disable-features')).toBe('Translate,MediaRouter,TcpPortRandomizationWin');
  });

  it('leaves a list that already turns it off unchanged', () => {
    const commandLine = commandLineWith({ 'disable-features': 'Translate,TcpPortRandomizationWin' });
    disableTcpPortRandomizationOnWindows(commandLine, 'win32');
    expect(commandLine.switches.get('disable-features')).toBe('Translate,TcpPortRandomizationWin');
  });

  it.each(['darwin', 'linux'] as const)('leaves the command line alone on %s', (platform) => {
    const commandLine = commandLineWith({ 'disable-features': 'Translate' });
    disableTcpPortRandomizationOnWindows(commandLine, platform);
    expect(commandLine.switches.get('disable-features')).toBe('Translate');
  });
});
