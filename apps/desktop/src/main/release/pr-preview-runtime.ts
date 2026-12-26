import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { HostCompatFingerprint, PrPreviewActiveInfo } from '../../shared/pr-preview';

export interface PrPreviewRuntimeContext {
  bootstrapped: boolean;
  hostVersion: string;
  hostAppPath: string;
  hostResourcesPath: string;
  hostCompat: HostCompatFingerprint;
  bundleDir: string;
  nativeDir: string | null;
  active: PrPreviewActiveInfo;
  extraWindow?: boolean;
  requestExit?: () => Promise<unknown>;
}

const GLOBAL_RUNTIME_KEY = '__KIMI_PR_PREVIEW_RUNTIME__' as const;

type GlobalWithPrPreview = typeof globalThis & {
  [GLOBAL_RUNTIME_KEY]?: PrPreviewRuntimeContext;
};

export function getPrPreviewRuntimeContext(): PrPreviewRuntimeContext | null {
  return (globalThis as GlobalWithPrPreview)[GLOBAL_RUNTIME_KEY] ?? null;
}

export function setPrPreviewRuntimeContext(context: PrPreviewRuntimeContext | undefined): void {
  const holder = globalThis as GlobalWithPrPreview;
  if (context === undefined) {
    delete holder[GLOBAL_RUNTIME_KEY];
  } else {
    holder[GLOBAL_RUNTIME_KEY] = context;
  }
}

export function isPrPreviewActive(): boolean {
  return getPrPreviewRuntimeContext() !== null;
}

export function getEffectiveHostCompat(): HostCompatFingerprint {
  return getPrPreviewRuntimeContext()?.hostCompat ?? __KIMI_HOST_COMPAT__;
}

export function resolvePrPreviewRendererDistRoot(): string | null {
  const ctx = getPrPreviewRuntimeContext();
  if (ctx === null) return null;
  const distDir = join(ctx.bundleDir, 'desktop-dist');
  return existsSync(join(distDir, 'index.html')) ? distDir : null;
}

export function resolvePrPreviewNativeResource(...segments: string[]): string | null {
  const ctx = getPrPreviewRuntimeContext();
  if (ctx?.nativeDir === null || ctx === null) return null;
  const candidate = join(ctx.nativeDir, ...segments);
  return existsSync(candidate) ? candidate : null;
}
