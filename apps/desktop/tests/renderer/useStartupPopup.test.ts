import { effectScope, nextTick, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useStartupPopup, type StartupPopupCandidate } from '../../src/renderer/composables/useStartupPopup';

let scope = effectScope();

function candidate(kind: string, result: boolean | Promise<boolean>, extra: Partial<StartupPopupCandidate> = {}) {
  return { kind, evaluate: vi.fn(() => Promise.resolve(result)), show: vi.fn(), ...extra };
}

function deferred() {
  let resolve: (value: boolean) => void = () => {};
  const promise = new Promise<boolean>((done) => { resolve = done; });
  return { promise, resolve };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await nextTick();
    await Promise.resolve();
  }
}

function run(candidates: StartupPopupCandidate[], options: { ready?: boolean; onboarding?: boolean } = {}) {
  const ready = ref(options.ready ?? true);
  const onboarding = ref(options.onboarding ?? false);
  scope.run(() => useStartupPopup({ ready, onboarding, candidates }));
  return { ready, onboarding };
}

beforeEach(() => {
  scope = effectScope();
});

afterEach(() => {
  scope.stop();
});

describe('useStartupPopup', () => {
  it('shows only the highest-priority candidate that wants to show', async () => {
    const upgrade = candidate('forced-upgrade', false);
    const announcement = candidate('desktop-announcement', true);
    const notice = candidate('cli-session-import-notice', true);
    run([upgrade, announcement, notice]);
    await flush();

    expect(announcement.show).toHaveBeenCalledTimes(1);
    expect(notice.show).not.toHaveBeenCalled();
    expect(upgrade.show).not.toHaveBeenCalled();
  });

  it('evaluates every candidate together and waits for higher priorities before deciding', async () => {
    const upgradeResult = deferred();
    const upgrade = candidate('forced-upgrade', upgradeResult.promise);
    const announcement = candidate('desktop-announcement', true);
    run([upgrade, announcement]);
    await flush();

    expect(upgrade.evaluate).toHaveBeenCalledTimes(1);
    expect(announcement.evaluate).toHaveBeenCalledTimes(1);
    expect(announcement.show).not.toHaveBeenCalled();

    upgradeResult.resolve(true);
    await flush();
    expect(upgrade.show).toHaveBeenCalledTimes(1);
    expect(announcement.show).not.toHaveBeenCalled();
  });

  it('shows a higher-priority candidate without waiting for lower ones', async () => {
    const upgrade = candidate('forced-upgrade', true);
    const slow = candidate('desktop-announcement', new Promise<boolean>(() => {}));
    run([upgrade, slow]);
    await flush();

    expect(upgrade.show).toHaveBeenCalledTimes(1);
  });

  it('falls through to the next candidate when one fails to evaluate', async () => {
    const broken = candidate('desktop-announcement', false, { evaluate: vi.fn(() => Promise.reject(new Error('offline'))) });
    const notice = candidate('cli-session-import-notice', true);
    run([broken, notice]);
    await flush();

    expect(notice.show).toHaveBeenCalledTimes(1);
  });

  it('waits until startup is ready and decides once per launch', async () => {
    const announcement = candidate('desktop-announcement', true);
    const { ready } = run([announcement], { ready: false });
    await flush();
    expect(announcement.evaluate).not.toHaveBeenCalled();

    ready.value = true;
    await flush();
    ready.value = false;
    await flush();
    ready.value = true;
    await flush();

    expect(announcement.evaluate).toHaveBeenCalledTimes(1);
    expect(announcement.show).toHaveBeenCalledTimes(1);
  });

  it('only offers candidates allowed during onboarding while the onboarding page is up', async () => {
    const upgrade = candidate('forced-upgrade', true, { showDuringOnboarding: true });
    const announcement = candidate('desktop-announcement', true);
    run([announcement, upgrade], { onboarding: true });
    await flush();

    expect(announcement.evaluate).not.toHaveBeenCalled();
    expect(upgrade.show).toHaveBeenCalledTimes(1);
  });
});
