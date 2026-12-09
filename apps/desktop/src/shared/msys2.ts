export interface Msys2Status {
  readonly shouldPrompt: boolean;
  readonly installed: boolean;
  readonly bashPath?: string;
}

export type Msys2InstallError = 'winget-not-found' | 'winget-failed' | 'bash-not-found';

export interface Msys2InstallResult {
  readonly ok: boolean;
  readonly bashPath?: string;
  readonly error?: Msys2InstallError;
}
