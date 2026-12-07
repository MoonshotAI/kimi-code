import type { HostCompatFingerprint } from '../shared/pr-preview';

declare global {
  const __KIMI_CORE_VERSION__: string;
  const __KIMI_HOST_COMPAT__: HostCompatFingerprint;
}

export {};
