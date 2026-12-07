import type { CommandLine } from 'electron';

const DISABLE_FEATURES = 'disable-features';
const TCP_PORT_RANDOMIZATION = 'TcpPortRandomizationWin';

export function disableTcpPortRandomizationOnWindows(
  commandLine: Pick<CommandLine, 'getSwitchValue' | 'appendSwitch'>,
  platform: NodeJS.Platform,
): void {
  if (platform !== 'win32') return;
  const disabled = commandLine
    .getSwitchValue(DISABLE_FEATURES)
    .split(',')
    .map((feature) => feature.trim())
    .filter((feature) => feature.length > 0);
  if (disabled.includes(TCP_PORT_RANDOMIZATION)) return;
  commandLine.appendSwitch(DISABLE_FEATURES, [...disabled, TCP_PORT_RANDOMIZATION].join(','));
}
