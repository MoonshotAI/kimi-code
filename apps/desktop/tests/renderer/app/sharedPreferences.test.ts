// @vitest-environment jsdom
import { writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import type { KapProcess, KapSession } from '@moonshot-ai/testkit/kap';
import { held, read, say } from '@moonshot-ai/testkit/model';
import { expect, it, vi } from 'vitest';

import { placeholderText } from '../../../src/renderer/core/lib/placeholderHtml';
import { msg } from '../features/helpers/dom';
import { conversation, eventually, messageField, sendMessage, sidebar, typeMessage, useApp } from './support/app';
import { label } from './support/labels';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 180_000 });

async function saveFromPeer(kap: KapProcess, values: Record<string, string | string[] | boolean>): Promise<void> {
  await kap.rest.patch('/api/v1/ui-preferences', {
    client_id: 'other-window',
    ops: Object.entries(values).map(([key, value]) => ({ op: 'set', key, value })),
  });
}

const title = 'Ferry crossing';
let session: KapSession;

const running = useApp({
  before: async (kap, model, { home }) => {
    await writeFile(join(home.workspace, 'itinerary.txt'), 'Ferry at noon');
    session = await kap.createSession();
    model.script(say('Booked the ferry.'));
    await kap.prompt(session.id, title);
    await kap.waitIdle(session.id);
    await saveFromPeer(kap, {
      'sidebar.pinned_workspaces': [session.workspace_id],
      'sidebar.pinned_sessions': [session.id],
      'sidebar.pinned_order': [`ws:${session.workspace_id}`, `session:${session.id}`],
      'composer.running_send_mode': 'steer',
      'notice.running_send_steer_tip_dismissed': true,
    });
  },
  ready: () => conversation().getByText('Booked the ferry.'),
});

function expectPinnedOrder(first: string, second: string): void {
  const list = sidebar();
  list.getByRole('button', { name: label.unpin });
  const projects = list.getByRole('button', { name: msg('sidebar.collapseProjectsSection') });
  const top = list.getByText(first);
  const bottom = list.getByText(second);
  expect(top.compareDocumentPosition(bottom), `${first} above ${second}`).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(bottom.compareDocumentPosition(projects), `${second} still pinned`).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
}

it('moves a pinned conversation above its project when another client changes only their order', async () => {
  const { home, kap } = running();
  const project = basename(home.workspace);
  await eventually(() => expectPinnedOrder(project, title));
  await saveFromPeer(kap, { 'sidebar.pinned_order': [`session:${session.id}`, `ws:${session.workspace_id}`] });
  await eventually(() => expectPinnedOrder(title, project));
});

it('queues the next message on Enter when another client changes the send mode during a turn', async () => {
  const { model, kap } = running();
  const before = model.requests('main').length;
  const question = 'What should I bring?';
  model.script(held('read', read('itinerary.txt')), say('The ferry leaves at noon.'), say('Pack a jacket.'));
  await sendMessage('Read the itinerary');
  try {
    await model.hold('read').reached();
    await eventually(() => conversation().getByRole('button', { name: label.interrupt }));
    const queueHint = placeholderText(msg('composer.placeholderRunning'));
    expect(messageField().getAttribute('aria-placeholder')).not.toBe(queueHint);
    await saveFromPeer(kap, { 'composer.running_send_mode': 'queue' });
    await eventually(() => expect(messageField().getAttribute('aria-placeholder')).toBe(queueHint));
    await typeMessage(question);
    messageField().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await eventually(() => conversation().getByRole('button', { name: label.steerQueued }));
  } finally {
    model.hold('read').release();
    await kap.waitIdle(session.id);
  }

  await eventually(() => conversation().getByText('Pack a jacket.'));
  const requests = model.requests('main').slice(before);
  expect(requests[1]?.texts('tool').join('\n')).toContain('Ferry at noon');
  expect(requests.map(request => request.userTextsSinceReply)).toEqual([
    ['Read the itinerary'],
    [],
    [question],
  ]);
});
