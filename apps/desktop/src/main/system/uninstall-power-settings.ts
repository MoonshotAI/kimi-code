import { app } from 'electron';
import { log } from '../diagnostics/log';
import { setLidSleepPreventionEnabled } from './prevent-lid-sleep';

export const UNINSTALL_RESTORE_EXIT_CODES = {
  success: 0,
  failed: 1,
  instanceRunning: 2,
} as const;

export async function restorePowerSettingsForUninstall(): Promise<void> {
  if (process.platform !== 'win32') {
    app.exit(UNINSTALL_RESTORE_EXIT_CODES.failed);
    return;
  }
  if (!app.requestSingleInstanceLock()) {
    log.warn('[uninstall] cannot restore lid-close power settings: another instance holds the single-instance lock');
    app.exit(UNINSTALL_RESTORE_EXIT_CODES.instanceRunning);
    return;
  }
  try {
    await app.whenReady();
    await setLidSleepPreventionEnabled(false);
    log.info('[uninstall] restored lid-close power settings');
    app.exit(UNINSTALL_RESTORE_EXIT_CODES.success);
  } catch (error) {
    log.warn(`[uninstall] failed to restore lid-close power settings: ${error instanceof Error ? error.message : String(error)}`);
    app.exit(UNINSTALL_RESTORE_EXIT_CODES.failed);
  }
}
