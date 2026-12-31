import { afterEach, expect, it, vi } from 'vitest';

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;

afterEach(() => {
  Object.defineProperty(process, 'platform', platform);
  vi.resetModules();
});

it.each([
  ['darwin', 'Reads run automatically, as do file edits in a Git repository; everything else asks first.'],
  ['linux', 'Reads run automatically, as do file edits in a Git repository; everything else asks first.'],
  ['win32', 'Reads run automatically; everything else asks first.'],
])('tells editors on %s what the default mode asks about', async (system, description) => {
  Object.defineProperty(process, 'platform', { ...platform, value: system });
  vi.resetModules();
  const { ACP_MODES } = await import('../src/modes');
  expect(ACP_MODES.find(({ id }) => id === 'default')?.description).toBe(description);
});
