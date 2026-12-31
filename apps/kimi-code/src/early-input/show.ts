import { existsSync } from 'node:fs';

import { loadTuiConfig, resolveTuiMode } from '#/tui/config';
import { DEFAULT_LOCALE, setLocale } from '#/tui/i18n';
import { currentTheme, getColorPalette } from '#/tui/theme';
import { getNativeStagedStateFile } from '#/utils/paths';

import { EarlyInput } from './early-input';
import { earlyInputDecided, setEarlyInput } from './slot';

export async function showEarlyInput(): Promise<void> {
  if (earlyInputDecided()) return;
  setEarlyInput(await createEarlyInput());
}

async function createEarlyInput(): Promise<EarlyInput | undefined> {
  if (process.argv.length > 2 || !process.stdin.isTTY || !process.stdout.isTTY) return undefined;
  const { env } = process;
  if (env['TERM'] === 'dumb' || env['KIMI_CODE_NATIVE_ASSET_SMOKE'] === '1') return undefined;
  if (env['OSC7577_TOKEN'] !== undefined || existsSync(getNativeStagedStateFile(process.execPath))) return undefined;
  try {
    const config = await loadTuiConfig(undefined, () => {});
    if (resolveTuiMode(config.tuiMode).mode !== 'fullscreen') return undefined;
    setLocale(config.language ?? DEFAULT_LOCALE);
    if (config.theme !== 'auto') currentTheme.setPalette(await getColorPalette(config.theme));
    return new EarlyInput({ detectTheme: config.theme === 'auto', disablePasteBurst: config.disablePasteBurst });
  } catch {
    return undefined;
  }
}
