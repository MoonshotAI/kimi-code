import type { HostCompatFingerprint } from '../src/shared/pr-preview';

export function computeNativeSourceHash(desktopRoot?: string): string;
export function computeWindowsBashLockHash(desktopRoot?: string): string;
export function electronAbiMajor(electronVersion: string): number;
export function computeHostCompat(desktopRoot?: string): HostCompatFingerprint;
export const HOST_COMPAT: HostCompatFingerprint;
