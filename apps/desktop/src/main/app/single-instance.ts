import { app } from 'electron';

let lockAcquired: boolean | undefined;

export function acquireSingleInstanceLock(): boolean {
  lockAcquired ??= app.requestSingleInstanceLock();
  return lockAcquired;
}
