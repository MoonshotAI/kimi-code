import type { Page } from '@playwright/test';

type CardFailure = {
  readonly original: WeakRef<Page>;
  readonly answering: WeakRef<Page>;
  readonly originalClosed: boolean;
  readonly answeringClosed: boolean;
  readonly cause: unknown;
};

const failures = new WeakMap<Error, CardFailure>();

export function recordApprovalInterruption(error: Error, original: Page, answering: Page): void {
  try {
    failures.set(error, {
      original: new WeakRef(original), answering: new WeakRef(answering),
      originalClosed: original.isClosed(), answeringClosed: answering.isClosed(), cause: error.cause,
    });
  } catch {
    return;
  }
}

export function approvalInterruption(error: unknown, original: Page, answering: Page) {
  if (!(error instanceof Error) || original === answering) return undefined;
  const failure = failures.get(error);
  if (!failure || failure.original.deref() !== original || failure.answering.deref() !== answering || failure.cause !== error.cause) return undefined;
  return { originalClosed: failure.originalClosed, answeringClosed: failure.answeringClosed, cause: failure.cause };
}
