import { describe, expect, it, vi } from 'vitest';

const requestSingleInstanceLock = vi.hoisted(() => vi.fn(() => false));

vi.mock('electron', () => ({ app: { requestSingleInstanceLock } }));

import { acquireSingleInstanceLock } from '../../../src/main/app/single-instance';

describe('acquireSingleInstanceLock', () => {
  it('asks Electron only once so a second instance hands off to the running one a single time', () => {
    expect(acquireSingleInstanceLock()).toBe(false);
    expect(acquireSingleInstanceLock()).toBe(false);
    expect(requestSingleInstanceLock).toHaveBeenCalledOnce();
  });
});
