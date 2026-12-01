import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { FetchLike } from '#/_base/utils/fetchLike';
import { SuperAgentEngine } from '#/features/superAgent/engine/engine';
import type {
  SuperAgentSourceHost,
  SuperAgentSourcePollRequest,
  SuperAgentSourceSendRequest,
} from '#/features/superAgent/engine/ports';
import type { SourcePollResult, SourceSendResult } from '#/features/superAgent/sources/kind';
import { localInboxSource } from '#/features/superAgent/sources/localInbox';

import {
  FakeClock,
  FakeIds,
  FakeSessions,
  FakeStore,
  SOURCE,
  WORKSPACE,
  makePolicy,
  makeTrigger,
} from './fakes';

const roots: string[] = [];

const noFetch: FetchLike = () => Promise.reject(new Error('local inbox must not fetch'));

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'superagent-outbox-'));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

class InboxSources implements SuperAgentSourceHost {
  constructor(private readonly dir: string) {}

  list() {
    return [{ id: SOURCE, kind: 'local-inbox', config: { dir: this.dir } }];
  }

  poll(_request: SuperAgentSourcePollRequest): Promise<SourcePollResult> {
    return Promise.resolve({ triggers: [], cursor: {}, issues: [], polledAt: 0 });
  }

  send(request: SuperAgentSourceSendRequest): Promise<SourceSendResult> {
    const send = localInboxSource.send;
    if (send === undefined) throw new Error('the local inbox source has no send');
    return send(
      {
        instanceId: request.source.id,
        config: request.source.config,
        now: request.now,
        fetch: noFetch,
      },
      request.message,
    );
  }
}

describe('superagent inbox replies', () => {
  it('writes a ready report to the outbox without a reply health error', async () => {
    const dir = await tempRoot();
    const clock = new FakeClock();
    const engine = new SuperAgentEngine({
      workspaceId: WORKSPACE,
      store: new FakeStore(),
      sessions: new FakeSessions(),
      sources: new InboxSources(dir),
      clock,
      ids: new FakeIds(),
      policy: makePolicy(),
    });
    await engine.start();
    const ticketId = (await engine.intake(makeTrigger())).ticketId as string;
    await engine.drainEffects(clock.now());
    await engine.reportAssignment(ticketId, { state: 'ready', summary: 'The parser is fixed' });
    await engine.drainEffects(clock.now());

    const files = await readdir(join(dir, 'outbox'));
    expect(files).toHaveLength(1);
    const body = await readFile(join(dir, 'outbox', files[0] as string), 'utf8');
    const record = JSON.parse(body) as {
      readonly idempotencyKey: string;
      readonly threadKey: string;
      readonly body: string;
      readonly at: number;
    };
    expect(record.threadKey).toBe('issue#1');
    expect(record.body).toContain('ended as completed');
    expect(record.idempotencyKey.length).toBeGreaterThan(0);
    expect(engine.healthReport().entries.some((entry) => entry.key === 'effect:reply')).toBe(false);
    expect(Object.values(engine.snapshot().effects)).toEqual([]);
    await engine.stop();
  });
});
