import { beforeEach, inject } from 'vitest';

declare module 'vitest' {
  export interface ProvidedContext {
    tuiDomSkips: Readonly<Record<string, string>>;
  }
}

const skips = inject('tuiDomSkips');

beforeEach(({ task, skip }) => {
  const reason = skips[task.fullName];
  if (reason !== undefined) skip(reason);
});
