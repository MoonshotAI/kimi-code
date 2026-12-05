/**
 * CLI-owned data path helpers.
 *
 * These paths are for local app data such as logs and input history. Config
 * files are owned by Core/SDK and intentionally do not live behind this module.
 */

import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  KIMI_CODE_BANNER_DIR_NAME,
  KIMI_CODE_BANNER_STATE_FILE_NAME,
  KIMI_CODE_BIN_DIR_NAME,
  KIMI_CODE_CACHE_DIR_NAME,
  KIMI_CODE_DATA_DIR_NAME,
  KIMI_CODE_HOME_ENV,
  KIMI_CODE_INPUT_HISTORY_DIR_NAME,
  KIMI_CODE_MODEL_MIGRATION_STATE_FILE_NAME,
  KIMI_CODE_NATIVE_STAGED_STATE_FILE_NAME,
  KIMI_CODE_NATIVE_STAGING_DIR_NAME,
  KIMI_CODE_PLUGIN_UPDATE_NOTICE_STATE_FILE_NAME,
  KIMI_CODE_RECOMMENDED_EFFORT_STATE_FILE_NAME,
  KIMI_CODE_TUI_MODE_PROMPT_STATE_FILE_NAME,
  KIMI_CODE_UPDATE_INSTALL_LOCK_FILE_NAME,
  KIMI_CODE_UPDATE_INSTALL_STATE_FILE_NAME,
  KIMI_CODE_UPDATE_DIR_NAME,
  KIMI_CODE_UPDATE_ROLLOUT_LOG_FILE_NAME,
  KIMI_CODE_UPDATE_STATE_FILE_NAME,
} from '#/constant/app';

/**
 * Return the root data directory for Kimi Code.
 *
 * Priority: `KIMI_CODE_HOME` env var > `~/.kimi-code`.
 */
export function getDataDir(): string {
  const envDir = process.env[KIMI_CODE_HOME_ENV];
  if (envDir) {
    return envDir;
  }
  return join(homedir(), KIMI_CODE_DATA_DIR_NAME);
}

/**
 * Return the CLI cache directory: `<dataDir>/cache/`.
 */
export function getCacheDir(): string {
  return join(getDataDir(), KIMI_CODE_CACHE_DIR_NAME);
}

/**
 * Return the managed tools directory: `<dataDir>/bin/`.
 */
export function getBinDir(): string {
  return join(getDataDir(), KIMI_CODE_BIN_DIR_NAME);
}

/**
 * Return the update cache file: `<dataDir>/updates/latest.json`.
 */
export function getUpdateStateFile(): string {
  return join(getDataDir(), KIMI_CODE_UPDATE_DIR_NAME, KIMI_CODE_UPDATE_STATE_FILE_NAME);
}

/**
 * Return the update install state file: `<dataDir>/updates/install.json`.
 */
export function getUpdateInstallStateFile(): string {
  return join(getDataDir(), KIMI_CODE_UPDATE_DIR_NAME, KIMI_CODE_UPDATE_INSTALL_STATE_FILE_NAME);
}

/**
 * Return the update install lock file: `<dataDir>/updates/install.lock`.
 */
export function getUpdateInstallLockFile(): string {
  return join(getDataDir(), KIMI_CODE_UPDATE_DIR_NAME, KIMI_CODE_UPDATE_INSTALL_LOCK_FILE_NAME);
}

/**
 * Return the rollout decision log: `<dataDir>/updates/rollout.log`.
 */
export function getUpdateRolloutLogFile(): string {
  return join(getDataDir(), KIMI_CODE_UPDATE_DIR_NAME, KIMI_CODE_UPDATE_ROLLOUT_LOG_FILE_NAME);
}

/**
 * Return the plugin update notice state file: `<dataDir>/updates/plugin-notices.json`.
 */
export function getPluginUpdateNoticeStateFile(): string {
  return join(
    getDataDir(),
    KIMI_CODE_UPDATE_DIR_NAME,
    KIMI_CODE_PLUGIN_UPDATE_NOTICE_STATE_FILE_NAME,
  );
}

/**
 * Return the native staged-update directory: `<exe dir>/.staging/`.
 *
 * Anchored on the running executable (not `~/.kimi-code/bin`) because the
 * Windows installer honors `KIMI_INSTALL_DIR`, and the swap's atomic renames
 * require the staged binary to sit on the same volume as the exe.
 */
export function getNativeStagingDir(exePath: string): string {
  return join(dirname(exePath), KIMI_CODE_NATIVE_STAGING_DIR_NAME);
}

/**
 * Return the staged-update metadata file: `<exe dir>/.staging/staged.json`.
 */
export function getNativeStagedStateFile(exePath: string): string {
  return join(getNativeStagingDir(exePath), KIMI_CODE_NATIVE_STAGED_STATE_FILE_NAME);
}

/**
 * Return the banner display state file: `<dataDir>/cache/banner/state.json`.
 */
export function getBannerStateFile(): string {
  return join(getCacheDir(), KIMI_CODE_BANNER_DIR_NAME, KIMI_CODE_BANNER_STATE_FILE_NAME);
}

export function getRecommendedEffortStateFile(): string {
  return join(getDataDir(), KIMI_CODE_RECOMMENDED_EFFORT_STATE_FILE_NAME);
}

export function getModelMigrationStateFile(): string {
  return join(getDataDir(), KIMI_CODE_MODEL_MIGRATION_STATE_FILE_NAME);
}

export function getTuiModePromptStateFile(): string {
  return join(getDataDir(), KIMI_CODE_TUI_MODE_PROMPT_STATE_FILE_NAME);
}

/**
 * Return the user input history file for a given working directory.
 * Layout: `<dataDir>/user-history/<md5(cwd)>.jsonl`.
 */
export function getInputHistoryFile(workDir: string): string {
  const hash = new Bun.CryptoHasher('md5').update(workDir, 'utf-8').digest('hex');
  return join(getDataDir(), KIMI_CODE_INPUT_HISTORY_DIR_NAME, `${hash}.jsonl`);
}

export function abbreviateHome(path: string, home = homedir()): string {
  if (home === '') return path;
  const cleanHome = home.replace(/[\\/]+$/, '');
  if (cleanHome === '') return path;
  const foldedHome = cleanHome.replaceAll('\\', '/');
  const foldedPath = path.replaceAll('\\', '/');
  if (foldedPath === foldedHome) return '~';
  if (foldedPath.startsWith(`${foldedHome}/`)) {
    return `~${path.slice(cleanHome.length)}`;
  }
  return path;
}
