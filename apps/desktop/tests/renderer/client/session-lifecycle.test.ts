import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetObservationScopes, sessionReadScope, workspaceReadScope } from '../../../src/renderer/client/client/observationScope';
import {
  notifySessionDeleted,
  notifySessionDestroyed,
  notifySessionForked,
  notifyWorkspaceDestroyed,
  setSessionLifecycleHandlers,
} from '../../../src/renderer/client/client/sessionLifecycle';
import { onPanelContextDestroyed, onPanelWorkspaceDestroyed } from '../../../src/renderer/client/panel/panelPersistence';

afterEach(() => {
  setSessionLifecycleHandlers(null);
  resetObservationScopes();
  vi.restoreAllMocks();
});

describe('sessionLifecycle', () => {
  it('aborts the session read scope and destroys panel context before running onSessionDestroyed', () => {
    const target = sessionReadScope.offscreenOptions('s1');
    const other = sessionReadScope.offscreenOptions('s2');
    const order: string[] = [];
    const offPanel = onPanelContextDestroyed((key) => {
      order.push(`panel:${key}`);
      expect(target.signal?.aborted).toBe(true);
    });
    setSessionLifecycleHandlers({
      onSessionDestroyed: (sessionId) => {
        order.push(`handler:${sessionId}`);
        expect(target.signal?.aborted).toBe(true);
      },
    });

    try {
      notifySessionDestroyed('s1');
    } finally {
      offPanel();
    }

    expect(order).toEqual(['panel:s1', 'handler:s1']);
    expect(target.signal?.aborted).toBe(true);
    expect(other.signal?.aborted).toBe(false);
  });

  it('aborts workspace and member session scopes and destroys panels before running onWorkspaceDestroyed', () => {
    const workspace = workspaceReadScope.offscreenOptions('w1');
    const s1 = sessionReadScope.offscreenOptions('s1');
    const s2 = sessionReadScope.offscreenOptions('s2');
    const untouched = sessionReadScope.offscreenOptions('s3');
    const order: string[] = [];
    const offWorkspace = onPanelWorkspaceDestroyed((workspaceId) => {
      order.push(`workspace-panel:${workspaceId}`);
      expect(workspace.signal?.aborted).toBe(true);
    });
    const offPanel = onPanelContextDestroyed((key) => order.push(`panel:${key}`));
    setSessionLifecycleHandlers({
      onWorkspaceDestroyed: (workspaceId, root, sessionIds) => {
        order.push(`handler:${workspaceId}`);
        expect(root).toBe('/repo');
        expect(sessionIds).toEqual(['s1', 's2']);
        expect(workspace.signal?.aborted).toBe(true);
        expect(s1.signal?.aborted).toBe(true);
        expect(s2.signal?.aborted).toBe(true);
      },
    });

    try {
      notifyWorkspaceDestroyed('w1', '/repo', ['s1', 's2']);
    } finally {
      offWorkspace();
      offPanel();
    }

    expect(order).toEqual(['panel:__draft__:w1', 'workspace-panel:w1', 'panel:s1', 'panel:s2', 'handler:w1']);
    expect(untouched.signal?.aborted).toBe(false);
  });

  it('only invokes onSessionDeleted for notifySessionDeleted without aborting scopes or panels', () => {
    const active = sessionReadScope.offscreenOptions('s1');
    const panelListener = vi.fn();
    const offPanel = onPanelContextDestroyed(panelListener);
    const onSessionDeleted = vi.fn();
    setSessionLifecycleHandlers({ onSessionDeleted });

    try {
      notifySessionDeleted('s1');
    } finally {
      offPanel();
    }

    expect(onSessionDeleted).toHaveBeenCalledWith('s1');
    expect(panelListener).not.toHaveBeenCalled();
    expect(active.signal?.aborted).toBe(false);
  });

  it('awaits onSessionForked and propagates handler failures to the caller', async () => {
    let finish!: () => void;
    const started = vi.fn();
    setSessionLifecycleHandlers({
      onSessionForked: async (source, target) => {
        started(source, target);
        await new Promise<void>((resolve) => { finish = resolve; });
      },
    });

    let settled = false;
    const pending = notifySessionForked('src', 'dst').then(() => { settled = true; });
    expect(started).toHaveBeenCalledWith('src', 'dst');
    await Promise.resolve();
    expect(settled).toBe(false);
    finish();
    await pending;
    expect(settled).toBe(true);

    setSessionLifecycleHandlers({
      onSessionForked: async () => { throw new Error('tab closed'); },
    });
    await expect(notifySessionForked('src', 'dst2')).rejects.toThrow('tab closed');
  });

  it('still runs internal cleanup when no handlers are registered', async () => {
    const s1 = sessionReadScope.offscreenOptions('s1');
    const w1 = workspaceReadScope.offscreenOptions('w1');

    expect(() => notifySessionDestroyed('s1')).not.toThrow();
    expect(s1.signal?.aborted).toBe(true);
    expect(() => notifyWorkspaceDestroyed('w1', '/repo', [])).not.toThrow();
    expect(w1.signal?.aborted).toBe(true);
    expect(() => notifySessionDeleted('s1')).not.toThrow();
    await expect(notifySessionForked('s1', 's2')).resolves.toBeUndefined();
  });
});
