import { describe, expect, it, vi } from 'vitest';
import { BrowserControlOwnershipState, browserControlOwnership, browserUserTakeoverError } from '../../../src/main/browser/browser-control-ownership';
import { runHeldBrowserTool, type DesktopBrowserToolResult } from '../../../src/main/browser/browser-tool';
import type { BrowserControlPresentation } from '../../../src/shared/browser-control';

const sessionId = 'project-session';
const page = (agentId: string, patch: Partial<BrowserControlPresentation> = {}): BrowserControlPresentation => ({
  browserId: `page-${agentId}`, sessionId, agentId, turnId: `turn-${agentId}`, status: 'running', ...patch,
});
const everyone = [page('main'), page('t1'), page('t2')];
const allowed = (state: BrowserControlOwnershipState, agentId: string, revision?: number): boolean => {
  try {
    state.assertAllowed(sessionId, revision, undefined, false, agentId);
    return true;
  } catch {
    return false;
  }
};
const live = (): AbortSignal => new AbortController().signal;

describe('one page per agent', () => {
  it('takes over one agent and leaves the coordinator and the other thread in control', () => {
    const state = new BrowserControlOwnershipState();
    state.sync(everyone);
    expect(state.takeOver('page-t1')).toBe(true);
    expect(['main', 't1', 't2'].map(id => allowed(state, id))).toEqual([true, false, true]);
    expect(state.snapshot()).toEqual({ sessionIds: [], runs: [], browserIds: [], held: [{ browserId: 'page-t1', sessionId, agentId: 't1' }] });
    expect(state.controlKey('page-main')).not.toBe(state.controlKey('page-t2'));
  });

  it('ignores a page the agent no longer controls', () => {
    const state = new BrowserControlOwnershipState();
    state.sync([page('t1'), page('t1', { browserId: 'old-page', status: 'idle' })]);
    expect(state.takeOver('old-page')).toBe(false);
    expect(allowed(state, 't1')).toBe(true);
  });

  it('keeps a takeover when another agent starts a turn', () => {
    const state = new BrowserControlOwnershipState();
    for (const id of ['main', 't1', 't2']) state.observeTurn(sessionId, 1, id);
    state.sync(everyone);
    state.takeOver('page-t1');
    expect(state.observeTurn(sessionId, 2, 'main')).toBe(false);
    expect(state.observeTurn(sessionId, 2, 't2')).toBe(false);
    expect(allowed(state, 't1')).toBe(false);
    expect(state.isHeld('page-t1')).toBe(true);
    expect(state.observeTurn(sessionId, 2, 't1')).toBe(true);
    expect(allowed(state, 't1')).toBe(true);
    expect(state.isHeld('page-t1')).toBe(false);
  });

  it('gives control back to the same agent and refuses input queued before the takeover', async () => {
    const state = new BrowserControlOwnershipState();
    state.sync(everyone);
    const queued = state.revision(sessionId, undefined, 't1');
    state.takeOver('page-t1');
    const waits = [state.waitForHandBack(sessionId, undefined, 't1', live()), state.waitForHandBack(sessionId, undefined, 't1', live())];
    expect(state.handBack('page-t2')).toBe(false);
    expect(state.handBack('page-t1')).toBe(true);
    expect(await Promise.all(waits)).toEqual(['handed_back', 'handed_back']);
    expect(allowed(state, 't1', queued)).toBe(false);
    expect(allowed(state, 't1', state.revision(sessionId, undefined, 't1'))).toBe(true);
    expect(state.handBack('page-t1')).toBe(false);
  });

  it('holds two pages at once and hands them back separately', async () => {
    const state = new BrowserControlOwnershipState();
    state.sync(everyone);
    expect([state.takeOver('page-t1'), state.takeOver('page-t2'), state.takeOver('page-t1')]).toEqual([true, true, false]);
    const second = state.waitForHandBack(sessionId, undefined, 't2', live());
    state.handBack('page-t1');
    expect([allowed(state, 't1'), allowed(state, 't2')]).toEqual([true, false]);
    state.handBack('page-t2');
    await expect(second).resolves.toBe('handed_back');
  });

  it('keeps the hold while the thread is paused and across a repeated sync', () => {
    const state = new BrowserControlOwnershipState();
    state.sync(everyone);
    state.takeOver('page-t1');
    state.sync([page('t1', { status: 'paused' })]);
    state.sync([page('t1', { status: 'unknown' })]);
    expect(state.isHeld('page-t1')).toBe(true);
  });

  for (const [how, end] of [
    ['its page disappears', (state: BrowserControlOwnershipState) => state.sync([page('main')])],
    ['the turn ends or the thread is deleted', (state: BrowserControlOwnershipState) => { state.finishAgentTurn(sessionId, 't1'); }],
    ['the window closes', (state: BrowserControlOwnershipState) => state.reset()],
  ] as const) {
    it(`lets a waiting call go when ${how}`, async () => {
      const state = new BrowserControlOwnershipState();
      state.sync(everyone);
      state.takeOver('page-t1');
      const wait = state.waitForHandBack(sessionId, undefined, 't1', live());
      end(state);
      await expect(wait).resolves.toBe('released');
      expect(allowed(state, 't1')).toBe(true);
      expect(state.handBack('page-t1')).toBe(false);
      expect(state.snapshot().held).toBeUndefined();
    });
  }

  it('blocks the thread for the rest of the turn when the user closes its page', async () => {
    const state = new BrowserControlOwnershipState();
    state.observeTurn(sessionId, 1, 't1');
    state.sync(everyone);
    state.takeOver('page-t1');
    const wait = state.waitForHandBack(sessionId, undefined, 't1', live());
    expect(state.takeOver('page-t1', false)).toBe(true);
    await expect(wait).resolves.toBe('released');
    state.sync([page('main'), page('t2')]);
    expect([allowed(state, 't1'), allowed(state, 't2')]).toEqual([false, true]);
    expect(state.snapshot().agents).toEqual([{ sessionId, agentId: 't1' }]);
    await expect(state.waitForHandBack(sessionId, undefined, 't1', live())).resolves.toBe('blocked');
    state.observeTurn(sessionId, 2, 't1');
    expect(allowed(state, 't1')).toBe(true);
  });

  it('stops waiting when the thread is stopped', async () => {
    const state = new BrowserControlOwnershipState();
    state.sync(everyone);
    state.takeOver('page-t1');
    const stop = new AbortController();
    const wait = state.waitForHandBack(sessionId, undefined, 't1', stop.signal);
    stop.abort(new Error('stopped'));
    await expect(wait).rejects.toThrow('stopped');
    expect(state.handBack('page-t1')).toBe(true);
  });

  it('holds the page of a thread’s subagent and lets it go when the run ends', async () => {
    const state = new BrowserControlOwnershipState();
    const run = { agentId: 'helper', generation: 1, turnId: 3 };
    state.sync([page('main'), page('t1', { controller: { run } })]);
    state.takeOver('page-t1');
    expect(state.snapshot().runs).toEqual([]);
    const wait = state.waitForHandBack(sessionId, run, 't1', live());
    expect(state.revoke(sessionId, run)).toBe(true);
    await expect(wait).resolves.toBe('released');
    expect(state.snapshot()).toMatchObject({ runs: [{ sessionId, run }] });
    expect(state.snapshot().held).toBeUndefined();
  });
});

describe('a browser call while the user is in control', () => {
  const ok: DesktopBrowserToolResult = { content: [{ type: 'text', text: 'done' }], isError: false };
  const request = (operation: string) => ({ sessionId, agentId: 't1', args: { operation }, signal: live(), imageMaxEdgePx: 1 });
  const hold = (): void => {
    browserControlOwnership.reset();
    browserControlOwnership.sync(everyone);
    browserControlOwnership.takeOver('page-t1');
  };
  const text = (result: DesktopBrowserToolResult): string => result.content.map(part => part.type === 'text' ? part.text : '').join('');

  it('waits, then reads the page', async () => {
    hold();
    const run = vi.fn(async () => ok);
    const call = runHeldBrowserTool(request('page.text.snapshot'), run);
    await Promise.resolve();
    expect(run).not.toHaveBeenCalled();
    browserControlOwnership.handBack('page-t1');
    await expect(call).resolves.toBe(ok);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('does not click on a page the user may have changed', async () => {
    hold();
    const run = vi.fn(async () => ok);
    const call = runHeldBrowserTool(request('page.visual.click'), run);
    browserControlOwnership.handBack('page-t1');
    const result = await call;
    expect(run).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(text(result)).toContain('BROWSER_HANDED_BACK');
    expect(text(result)).toContain('not carried out');
  });

  for (const early of [false, true]) {
    it(`reports an operation cut off by the takeover, with Hand back ${early ? 'before' : 'after'} it fails`, async () => {
      browserControlOwnership.reset();
      browserControlOwnership.sync(everyone);
      const refused = { content: [{ type: 'text' as const, text: browserUserTakeoverError().message }], isError: true, takenOver: true };
      const call = runHeldBrowserTool(request('page.visual.click'), async () => {
        browserControlOwnership.takeOver('page-t1');
        if (early) browserControlOwnership.handBack('page-t1');
        return refused;
      });
      if (!early) {
        await vi.waitFor(() => expect(browserControlOwnership.isHeld('page-t1')).toBe(true));
        browserControlOwnership.handBack('page-t1');
      }
      expect(text(await call)).toContain('may have been carried out');
    });
  }

  it('tells the thread to stop when the user closed the page', async () => {
    hold();
    browserControlOwnership.takeOver('page-t1', false);
    const refused = { content: [{ type: 'text' as const, text: 'taken over' }], isError: true, takenOver: true };
    await expect(runHeldBrowserTool(request('page.visual.click'), async () => refused)).resolves.toEqual({ content: refused.content, isError: true });
  });
});
