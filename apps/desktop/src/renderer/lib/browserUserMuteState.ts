const userMutedBrowserIds = new Set<string>();

export function markBrowserTabUserMuted(browserId: string, muted: boolean): void {
  if (!browserId) return;
  if (muted) {
    userMutedBrowserIds.add(browserId);
  } else {
    userMutedBrowserIds.delete(browserId);
  }
}

export function isBrowserTabUserMuted(browserId: string): boolean {
  return Boolean(browserId) && userMutedBrowserIds.has(browserId);
}

export function clearBrowserTabUserMuted(browserId: string): void {
  if (browserId) {
    userMutedBrowserIds.delete(browserId);
  }
}

export function __resetBrowserUserMuteStateForTests(): void {
  userMutedBrowserIds.clear();
}
