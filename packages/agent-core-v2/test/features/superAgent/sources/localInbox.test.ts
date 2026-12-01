import { afterEach, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { FetchLike } from '#/_base/utils/fetchLike';
import {
  SourceConfigError,
  SourceSendError,
  type SourceContext,
  type SourceCursor,
} from '#/features/superAgent/sources/kind';
import { localInboxSource, parseLocalInboxRequest } from '#/features/superAgent/sources/localInbox';

const roots: string[] = [];

const noFetch: FetchLike = () => Promise.reject(new Error('local inbox must not fetch'));

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'superagent-inbox-'));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function context(
  dir: string,
  options: { cursor?: SourceCursor; now?: number } = {},
): SourceContext {
  return {
    instanceId: 'inbox',
    config: { dir },
    cursor: options.cursor,
    now: options.now ?? 1_000,
    fetch: noFetch,
  };
}

function request(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    actor: { id: 'alice', name: 'Alice' },
    text: 'fix the parser',
    ...overrides,
  });
}

describe('local inbox polling', () => {
  it('emits the documented trigger shape and moves the file to processed', async () => {
    const root = await tempRoot();
    const dir = join(root, 'superagent');
    const inbox = join(dir, 'inbox');
    const processed = join(dir, 'processed');
    await mkdir(inbox, { recursive: true });
    await writeFile(
      join(inbox, 'request.json'),
      request({ threadKey: 'inbox:thread-1', externalId: 'ext-1' }),
    );

    const result = await localInboxSource.poll(context(dir, { now: 42 }));

    expect(result.triggers).toEqual([
      {
        id: 'inbox:ext-1',
        source: 'inbox',
        externalId: 'ext-1',
        threadKey: 'inbox:thread-1',
        actor: { source: 'inbox', id: 'alice', name: 'Alice' },
        human: true,
        addressed: 'direct',
        body: 'fix the parser',
        receivedAt: 42,
        meta: { file: 'request.json' },
      },
    ]);
    expect(result.issues).toEqual([]);
    expect(result.cursor).toEqual({ seen: ['ext-1'] });
    expect(result.polledAt).toBe(42);
    expect(await readdir(inbox)).toEqual(['request.json']);
    expect(await readdir(processed)).toEqual([]);

    const ack = result.ack;
    if (ack === undefined) throw new Error('missing ack');
    await ack();

    expect(await readdir(processed)).toEqual(['request.json']);
    expect(await readdir(inbox)).toEqual([]);
  });

  it('does not emit a seen request again but defers its file until the ack runs', async () => {
    const dir = join(await tempRoot(), 'superagent');
    const inbox = join(dir, 'inbox');
    const processed = join(dir, 'processed');
    await mkdir(inbox, { recursive: true });
    await writeFile(join(inbox, 'request.json'), request({ externalId: 'ext-1' }));

    const first = await localInboxSource.poll(context(dir));
    expect(first.triggers).toHaveLength(1);

    const second = await localInboxSource.poll(context(dir, { cursor: first.cursor }));
    expect(second.triggers).toEqual([]);
    expect(second.cursor).toEqual({ seen: ['ext-1'] });
    expect(await readdir(inbox)).toEqual(['request.json']);

    const ack = second.ack;
    if (ack === undefined) throw new Error('missing ack');
    await ack();

    expect(await readdir(processed)).toEqual(['request.json']);
    expect(await readdir(inbox)).toEqual([]);
  });

  it('rejects the ack and keeps the file when processed is not a directory', async () => {
    const dir = join(await tempRoot(), 'superagent');
    const inbox = join(dir, 'inbox');
    const processed = join(dir, 'processed');
    await mkdir(inbox, { recursive: true });
    await writeFile(join(inbox, 'request.json'), request());

    const result = await localInboxSource.poll(context(dir));
    await rm(processed, { recursive: true, force: true });
    await writeFile(processed, 'blocked');

    const ack = result.ack;
    if (ack === undefined) throw new Error('missing ack');
    let failure: unknown;
    try {
      await ack();
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain('could not move');
    expect(await readdir(inbox)).toEqual(['request.json']);
  });

  it('derives the external id and thread key from the file name', async () => {
    const dir = join(await tempRoot(), 'superagent');
    const inbox = join(dir, 'inbox');
    await mkdir(inbox, { recursive: true });
    await writeFile(join(inbox, 'note.json'), JSON.stringify({ actor: { id: 'bob' }, text: 'hi' }));

    const result = await localInboxSource.poll(context(dir));

    const trigger = result.triggers[0];
    expect(trigger?.externalId).toBe('inbox:note.json');
    expect(trigger?.threadKey).toBe('inbox:note.json');
    expect(trigger?.actor).toEqual({ source: 'inbox', id: 'bob' });
    expect(trigger?.addressed).toBe('direct');
    expect(trigger?.meta).toEqual({ file: 'note.json' });
  });

  it('honours an explicit addressed value', async () => {
    const dir = join(await tempRoot(), 'superagent');
    const inbox = join(dir, 'inbox');
    await mkdir(inbox, { recursive: true });
    await writeFile(join(inbox, 'm.json'), request({ addressed: 'mention' }));

    const result = await localInboxSource.poll(context(dir));

    expect(result.triggers[0]?.addressed).toBe('mention');
  });

  it('never emits the same external id twice, even from a new file', async () => {
    const dir = join(await tempRoot(), 'superagent');
    const inbox = join(dir, 'inbox');
    const processed = join(dir, 'processed');
    await mkdir(inbox, { recursive: true });
    await writeFile(join(inbox, 'a.json'), request({ externalId: 'same', text: 'one' }));

    const first = await localInboxSource.poll(context(dir));
    expect(first.triggers).toHaveLength(1);
    await first.ack?.();

    await writeFile(join(inbox, 'b.json'), request({ externalId: 'same', text: 'two' }));
    const second = await localInboxSource.poll(context(dir, { cursor: first.cursor }));

    expect(second.triggers).toEqual([]);
    expect(second.cursor).toEqual({ seen: ['same'] });
    await second.ack?.();
    expect((await readdir(processed)).toSorted()).toEqual(['a.json', 'b.json']);
  });

  it('reports malformed files as health issues and moves them to failed', async () => {
    const dir = join(await tempRoot(), 'superagent');
    const inbox = join(dir, 'inbox');
    const failed = join(dir, 'failed');
    await mkdir(inbox, { recursive: true });
    await writeFile(join(inbox, 'broken.json'), '{ not json');
    await writeFile(join(inbox, 'missing-text.json'), JSON.stringify({ actor: { id: 'alice' } }));
    await writeFile(join(inbox, 'bad-addressed.json'), request({ addressed: 'maybe' }));

    const result = await localInboxSource.poll(context(dir));

    expect(result.triggers).toEqual([]);
    expect(result.cursor).toEqual({ seen: [] });
    expect(result.issues.map((issue) => issue.key).toSorted()).toEqual([
      'local-inbox:malformed:bad-addressed.json',
      'local-inbox:malformed:broken.json',
      'local-inbox:malformed:missing-text.json',
    ]);
    const broken = result.issues.find((issue) => issue.key.endsWith('broken.json'));
    expect(broken?.detail).toContain('invalid JSON');
    expect((await readdir(failed)).toSorted()).toEqual([
      'bad-addressed.json',
      'broken.json',
      'missing-text.json',
    ]);
    expect(await readdir(inbox)).toEqual([]);
  });

  it('ignores non-JSON files', async () => {
    const dir = join(await tempRoot(), 'superagent');
    const inbox = join(dir, 'inbox');
    await mkdir(inbox, { recursive: true });
    await writeFile(join(inbox, 'notes.txt'), 'hello');
    await writeFile(join(inbox, 'state.json.bak'), '{}');

    const result = await localInboxSource.poll(context(dir));

    expect(result.triggers).toEqual([]);
    expect(result.issues).toEqual([]);
    expect(await readdir(inbox)).toEqual(['notes.txt', 'state.json.bak']);
  });

  it('never overwrites an earlier processed file with the same name', async () => {
    const dir = join(await tempRoot(), 'superagent');
    const inbox = join(dir, 'inbox');
    const processed = join(dir, 'processed');
    await mkdir(inbox, { recursive: true });
    await mkdir(processed, { recursive: true });
    await writeFile(join(processed, 'request.json'), '{"kept":true}');
    await writeFile(join(inbox, 'request.json'), request());

    const result = await localInboxSource.poll(context(dir, { now: 2_000 }));

    expect(result.triggers).toHaveLength(1);
    const ack = result.ack;
    if (ack === undefined) throw new Error('missing ack');
    await ack();

    expect((await readdir(processed)).toSorted()).toEqual(['request.2000.json', 'request.json']);
    expect(await readFile(join(processed, 'request.json'), 'utf8')).toBe('{"kept":true}');
  });

  it('creates the inbox directories when they are missing', async () => {
    const dir = join(await tempRoot(), 'nested', 'superagent');

    const result = await localInboxSource.poll(context(dir));

    expect(result.triggers).toEqual([]);
    for (const sub of ['inbox', 'processed', 'failed']) {
      expect(await readdir(join(dir, sub))).toEqual([]);
    }
  });
});

describe('local inbox replies', () => {
  const message = {
    threadKey: 'inbox:request.json',
    body: 'the parser is fixed',
    idempotencyKey: 'reply-1',
  };

  function sendOf(): NonNullable<typeof localInboxSource.send> {
    const send = localInboxSource.send;
    if (send === undefined) throw new Error('the local inbox source has no send');
    return send;
  }

  it('writes one outbox record per idempotency key', async () => {
    const dir = join(await tempRoot(), 'superagent');

    const first = await sendOf()(context(dir), message);

    expect(first.duplicate).toBe(false);
    expect(first.at).toBe(1_000);
    expect(first.externalId).toStartWith('outbox:');
    const files = await readdir(join(dir, 'outbox'));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^[0-9a-f]{64}\.json$/);
    const record = JSON.parse(await readFile(join(dir, 'outbox', files[0] as string), 'utf8'));
    expect(record).toEqual({
      idempotencyKey: 'reply-1',
      threadKey: 'inbox:request.json',
      body: 'the parser is fixed',
      at: 1_000,
    });
  });

  it('reports a repeated idempotency key as a duplicate without overwriting the record', async () => {
    const dir = join(await tempRoot(), 'superagent');

    const first = await sendOf()(context(dir), message);
    const second = await sendOf()(context(dir, { now: 2_000 }), { ...message, body: 'changed' });

    expect(second.duplicate).toBe(true);
    expect(second.externalId).toBe(first.externalId);
    const files = await readdir(join(dir, 'outbox'));
    expect(files).toHaveLength(1);
    const record = JSON.parse(await readFile(join(dir, 'outbox', files[0] as string), 'utf8'));
    expect(record.body).toBe('the parser is fixed');
    expect(record.at).toBe(1_000);
  });

  it('rejects an empty reply body without writing a record', async () => {
    const dir = join(await tempRoot(), 'superagent');

    let failure: unknown;
    try {
      await sendOf()(context(dir), { ...message, body: '   ' });
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeInstanceOf(SourceSendError);
    expect((failure as SourceSendError).retryable).toBe(false);
    const entries = await readdir(dir).catch(() => [] as string[]);
    expect(entries).toEqual([]);
  });
});

describe('local inbox config and request parsing', () => {
  it('requires a directory and a positive seen limit', () => {
    expect(() => localInboxSource.parseConfig({})).toThrow(SourceConfigError);
    expect(() => localInboxSource.parseConfig({ dir: 42 })).toThrow(SourceConfigError);
    expect(() => localInboxSource.parseConfig({ dir: '/tmp/x', seenLimit: 0 })).toThrow(
      SourceConfigError,
    );
    expect(localInboxSource.parseConfig({ dir: '  /tmp/x  ', seenLimit: 5 })).toEqual({
      dir: '/tmp/x',
      seenLimit: 5,
    });
  });

  it('rejects requests without an actor or text', () => {
    expect(() => parseLocalInboxRequest({ text: 'hi' })).toThrow('"actor" must be an object');
    expect(() => parseLocalInboxRequest({ actor: {}, text: 'hi' })).toThrow('"actor.id"');
    expect(() => parseLocalInboxRequest({ actor: { id: 'a' } })).toThrow('"text"');
    expect(() =>
      parseLocalInboxRequest({ actor: { id: 'a' }, text: 'hi', externalId: '' }),
    ).toThrow('"externalId"');
  });

  it('trims identifiers and keeps an optional name', () => {
    const parsed = parseLocalInboxRequest({
      actor: { id: ' alice ', name: ' Alice ' },
      text: 'fix it',
      externalId: ' e-1 ',
      threadKey: ' t-1 ',
    });
    expect(parsed).toEqual({
      actor: { id: 'alice', name: 'Alice' },
      text: 'fix it',
      externalId: 'e-1',
      threadKey: 't-1',
    });
  });
});
