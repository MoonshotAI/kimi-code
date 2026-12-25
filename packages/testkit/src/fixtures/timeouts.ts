export interface Timeouts {
  readonly wait: number;
  readonly request: number;
  readonly frame: number;
  readonly server: number;
}

export function timeoutsFor(platform: NodeJS.Platform, factor = ''): Timeouts {
  if (factor !== '' && factor !== '1') {
    throw new Error(`TESTKIT_TIMEOUT_FACTOR is ${JSON.stringify(factor)}; set it to 1 to give Windows the limits of the other platforms, or leave it unset.`);
  }
  const scale = platform === 'win32' && factor !== '1' ? 2 : 1;
  return { wait: 10_000 * scale, request: 10_000 * scale, frame: 10_000 * scale, server: 30_000 * scale };
}

export const TIMEOUTS = timeoutsFor(process.platform, process.env['TESTKIT_TIMEOUT_FACTOR']);
