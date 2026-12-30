import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { getLiveSessionById, ISessionContext } from '@moonshot-ai/agent-core-v2';
import { dataUrl, mp4Video, solidPng, startHttpFixture } from '@moonshot-ai/testkit/fixtures';
import type { KapContentPart } from '@moonshot-ai/testkit/kap';
import { call, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { kapFixtures, type KapFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, onTestFinished, test as base } from 'vitest';

import { ErrorCode } from '../src/protocol/error-codes';
import { type RunningServer, startServer } from '../src/start';
import { PRODUCT_DEFAULT_READ_MODEL } from './helpers/readModel';

const test = base.extend<KapFixtures<RunningServer>>(kapFixtures({
  startServer,
  env: PRODUCT_DEFAULT_READ_MODEL,
  provider: { capabilities: ['tool_use', 'image_in', 'video_in'] },
}));

const AVIF = Buffer.from('\0\0\0\u0018ftypavif\0\0\0\0avif\0\0\0\0', 'latin1');

async function serveImage(bytes: Buffer): Promise<string> {
  const site = await startHttpFixture((_request, response) => {
    response.setHeader('content-type', 'image/png');
    response.end(bytes);
  });
  onTestFinished(() => site.close());
  return `${site.origin}/chart.png`;
}

async function mediaSent(model: FakeModel, request: number, text: string): Promise<readonly string[]> {
  const prompt = model.request(request).view.messages.find((message) => message.role === 'user' && message.text.startsWith(text));
  const urls = (prompt?.parts ?? []).flatMap((part) => ('url' in part && typeof part.url === 'string' ? [part.url] : []));
  return Promise.all(urls.map(async (url) => {
    const upload = model.uploads().find((candidate) => url === `ms://${candidate.id}`);
    return upload === undefined ? url : dataUrl(upload.fileContentType ?? '', await upload.fileBytes());
  }));
}

test('sends a long input excerpt and lets Read recover the omitted text after restart', async ({ kap, model }) => {
  const input = 'x'.repeat(25_000) + '\nonly in the original\n' + 'y'.repeat(25_000);
  model.script(say('Saved.'));
  const session = await kap.createSession();
  const submitted = await kap.prompt(session.id, input);
  await kap.waitIdle(session.id);
  expect(submitted['content']).toEqual([{ type: 'text', text: input }]);
  const excerpt = model.request(0).texts('user')[0]!;
  expect(excerpt).not.toContain('only in the original');
  const path = excerpt.match(/kimi-file:\/\/f_\w+/)?.[0];
  expect(path).toBeDefined();

  await kap.restart();
  model.script(call('Read', { path, line_offset: 2, n_lines: 1 }), say('Read it.'));
  await kap.prompt(session.id, 'Read line 2.', { permissionMode: 'yolo' });
  await kap.waitIdle(session.id);
  expect(model.request(2).texts('tool').join('')).toContain('only in the original');
});

test('sends linked, inline and re-sent media to the model and shows them again after a restart', async ({ kap, model }) => {
  const photo = solidPng(4, 4);
  const clip = Buffer.concat([mp4Video(1), Buffer.alloc(5000, 7)]);
  const chart = solidPng(6, 6);
  const linked = await serveImage(chart);
  const inlineClip = dataUrl('video/mp4', clip);
  model.script(say('seen'), say('seen again'));
  const session = await kap.createSession();

  const first = await kap.prompt(session.id, [
    { type: 'text', text: 'compare these' },
    { type: 'image', source: { kind: 'url', url: linked } },
    { type: 'image', source: { kind: 'base64', media_type: 'image/png', data: photo.toString('base64') }, name: 'photo.png' },
    { type: 'video', source: { kind: 'base64', media_type: 'video/mp4', data: clip.toString('base64') } },
  ]);
  await kap.waitIdle(session.id);
  const content = first['content'] as readonly KapContentPart[];
  expect(content).toEqual([
    { type: 'text', text: 'compare these' },
    { type: 'image', source: { kind: 'url', url: linked } },
    { type: 'image', source: { kind: 'session_media', file_id: expect.any(String) }, name: 'photo.png' },
    { type: 'video', source: { kind: 'base64', media_type: 'video/mp4', data: clip.toString('base64') } },
  ]);
  expect(await mediaSent(model, 0, 'compare these')).toEqual([dataUrl('image/png', chart), dataUrl('image/png', photo), inlineClip]);

  const [turn] = await kap.turns(session.id);
  expect(turn?.items[0]?.['attachments']).toEqual([
    { kind: 'image', url: linked, ordinal: 1 },
    { kind: 'image', file_id: (content[2]!['source'] as { file_id: string }).file_id, name: 'photo.png', ordinal: 2 },
    { kind: 'video', url: inlineClip, media_type: 'video/mp4', ordinal: 3 },
  ]);
  await kap.restart();
  expect((await kap.turns(session.id))[0]?.items[0]).toEqual(turn?.items[0]);

  await kap.prompt(session.id, [{ type: 'text', text: 'and once more' }, content[2]!]);
  await kap.waitIdle(session.id);
  expect(await mediaSent(model, 1, 'and once more')).toEqual([dataUrl('image/png', photo)]);
});

test('gives the model the path of a local picture it cannot see, and refuses one that is not a picture', async ({ kap, model }) => {
  model.script(say('converted'));
  const session = await kap.createSession();
  const picture = join(kap.home.workspace, 'photo.avif');
  await writeFile(picture, AVIF);
  const notes = join(kap.home.workspace, 'notes.txt');
  await writeFile(notes, 'plain text');

  await expect(kap.prompt(session.id, [{ type: 'image', source: { kind: 'path', path: notes } }])).rejects.toMatchObject({
    code: ErrorCode.VALIDATION_FAILED,
    body: { msg: expect.stringMatching(/notes\.txt is .+, not an image$/) },
  });
  expect(model.requests()).toEqual([]);

  await kap.prompt(session.id, [{ type: 'text', text: 'convert this' }, { type: 'image', source: { kind: 'path', path: picture }, name: 'holiday' }]);
  await kap.waitIdle(session.id);
  expect(await mediaSent(model, 0, 'convert this')).toEqual([]);
  expect(model.request(0).texts('user')[0]).toContain(`Attached file "holiday" (image/avif, ${AVIF.length} bytes): ${picture}`);
  expect((await kap.turns(session.id))[0]?.items[0]).toMatchObject({
    text: 'convert this',
    attachments: [{ kind: 'file', name: 'holiday', media_type: 'image/avif', size: AVIF.length }],
  });
  expect(await readFile(picture)).toEqual(AVIF);
});

test('leaves no copy of an uploaded file behind when another part of the same prompt is refused', async ({ kap, model }) => {
  model.script(say('read it'));
  const session = await kap.createSession();
  const uploaded = await kap.uploadFile('report.csv', Buffer.from('a,b\n1,2\n'), 'text/csv');
  const report = { type: 'file', file_id: uploaded.id, name: 'report.csv', media_type: 'text/csv', size: uploaded.size };
  const notes = join(kap.home.workspace, 'notes.txt');
  await writeFile(notes, 'plain text');
  const copies = join(getLiveSessionById(kap.server.core.accessor, session.id)!.accessor.get(ISessionContext).sessionDir, 'attachments');

  await expect(kap.prompt(session.id, [report, { type: 'image', source: { kind: 'path', path: notes } }])).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
  expect(await readdir(copies)).toEqual([]);

  await kap.prompt(session.id, [report]);
  await kap.waitIdle(session.id);
  const [copy] = await readdir(copies);
  expect(await readFile(join(copies, copy!), 'utf8')).toBe('a,b\n1,2\n');
  expect(model.request(0).texts('user')[0]).toContain(join(copies, copy!));
});
