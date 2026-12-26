import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createGitRepository, runGit } from '@moonshot-ai/testkit/fixtures';
import type { KapSocket } from '@moonshot-ai/testkit/kap';
import { read, say } from '@moonshot-ai/testkit/model';
import type { Page } from '@playwright/test';
import { expect, it } from 'vitest';

import { input, switchTo, waitForFeedback, withRenderer } from './browser';
import { continueInSession } from './continue';
import { appendTurn, seed, withSession, type Session } from './fixture';
import { budgeted } from './paired';

const marker = 'The inventory is committed.';
const filename = 'inventory.txt';
const inventory = 'Apricots: 23';

interface Checkout {
  id: string;
  worktree: { path: string; branch: string; setup: { purpose: string; status: string; started_at: string } };
}

async function readyCheckout(socket: KapSocket, id: string, purpose: 'create' | 'recreate') {
  const frame = await socket.waitFor(frame => {
    const change = frame['session'] as Checkout | undefined;
    const setup = change?.worktree?.setup;
    return frame.type === 'session' && change?.id === id && setup?.purpose === purpose && setup.status !== 'running';
  });
  const at = performance.now();
  const { worktree } = frame['session'] as Checkout;
  expect(worktree.setup.status).toBe('ready');
  return { at, worktree };
}

async function missingCheckout(session: Session) {
  const { server, home } = session;
  await createGitRepository(home.workspace);
  const socket = await server.connect();
  const { id } = await server.rest.post<{ id: string }>('/api/v1/sessions', {
    workspace_root: home.workspace, title: 'Inventory', worktree: { source_branch: 'main' },
  });
  const { worktree: { path, branch } } = await readyCheckout(socket, id, 'create');
  expect(branch).toBeTruthy();
  expect(branch).not.toBe('main');
  await writeFile(join(path, filename), inventory + '\n');
  await runGit(path, ['add', filename]);
  await runGit(path, ['commit', '-qm', 'Save inventory']);
  const head = await runGit(path, ['rev-parse', 'HEAD']);
  await appendTurn(session, id, 'Prepare the inventory.', marker);
  await seed(session, 'Other tasks', 'Back in the shop.');
  await runGit(home.workspace, ['worktree', 'remove', path]);
  await server.restart();
  return { id, path, branch, head };
}

async function recreate(page: Page, session: Session, id: string) {
  const card = page.getByRole('group', { name: 'Worktree no longer exists', exact: true });
  await card.waitFor();
  const path = `/api/v1/sessions/${id}/worktree:recreate`;
  const gate = await page.evaluateHandle(path => {
    const original = window.fetch;
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    let received = false;
    window.fetch = (...args) => {
      const resource = args[0];
      const url = resource instanceof Request ? resource.url : String(resource);
      const pending = original(...args);
      if (!url.endsWith(path)) return pending;
      return pending.then(async response => {
        received = true;
        await hold;
        return response;
      });
    };
    return {
      held: () => received,
      release() {
        window.fetch = original;
        release();
      },
    };
  }, path);
  try {
    const socket = await session.server.connect();
    const [signal, response] = await Promise.all([
      readyCheckout(socket, id, 'recreate'),
      page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith(path)),
      card.getByRole('button', { name: 'Recreate Worktree', exact: true }).click(),
    ]);
    await page.waitForFunction(g => g.held(), gate);
    await waitForFeedback(page.locator('[data-worktree-invalid]'), 'hidden');
    await waitForFeedback(input(page));
    return { ready: signal.at, released: performance.now(), response, started: signal.worktree.setup.started_at };
  } finally {
    await gate.evaluate(g => g.release());
    await gate.dispose();
  }
}

async function measure(entry: string) {
  return withSession(entry, async session => {
    const { server, model } = session;
    const { id, path, head, branch } = await missingCheckout(session);
    return withRenderer(session, async page => {
      await page.getByText('Back in the shop.', { exact: true }).first().waitFor();
      await switchTo(page, id, marker);
      const answer = 'I read the inventory.';
      model.script(read(filename), say(answer));
      const { ready, released, response, started } = await recreate(page, session, id);
      const sample = await continueInSession(page, session, id, ready, 'check inventory.txt', answer);
      const body = await response.json() as { code: number; data: Checkout };
      expect(response.ok()).toBe(true);
      expect(body.code).toBe(0);
      expect(started).toBeTruthy();
      expect(body.data.id).toBe(id);
      expect(body.data.worktree.setup).toMatchObject({ status: 'running', purpose: 'recreate', started_at: started });
      expect(sample.requests).toHaveLength(2);
      expect(sample.requests[0]!.texts('assistant')).toContain(marker);
      expect(sample.requests[1]!.texts('tool').join(' ')).toContain(inventory);
      expect((await runGit(path, ['branch', '--show-current'])).trim()).toBe(branch);
      expect(await runGit(path, ['rev-parse', 'HEAD'])).toBe(head);
      expect((await server.session(id)).cwd).toBe(path);
      return { durations: sample.durations, details: { ...sample.details, release: released - ready } };
    });
  });
}

it('continues in the restored checkout even if the start reply follows the ready event', async () => {
  await budgeted('worktree', { echo: 500, dispatch: 1_000 }, measure);
});
