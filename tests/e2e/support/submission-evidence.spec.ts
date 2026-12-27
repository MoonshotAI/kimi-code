import { solidPng, zipArchive } from '@moonshot-ai/testkit/fixtures';
import type { FileUpload } from '@moonshot-ai/testkit/model';
import { expect, test } from '@playwright/test';

import { feedbackArchive } from './feedback-archive';
import { checkPastedImages, pastesByRequest } from './pasted-image';
import { referencedSession } from './session-reference';

function reference(id: string, logId = id): string {
  return `[East](kimi-code://sessions/east) Locate it.\n\n<referenced_sessions>\n<session id="${id}" title="East" log="/sessions/project/${logId}/agents/main/wire.jsonl" />\n</referenced_sessions>`;
}

test('checks both the linked ID and the exact log for the newly submitted reference', () => {
  expect(referencedSession([reference('east')], 'East', 'Locate it.')).toBe('east');
  expect(() => referencedSession([reference('west')], 'East', 'Locate it.')).toThrow('same session');
  expect(() => referencedSession([reference('east', 'west')], 'East', 'Locate it.')).toThrow('same session');
  expect(() => referencedSession([reference('east'), reference('east')], 'East', 'Locate it.')).toThrow('only the new user message');
});

test('inspects the main transcript and every other entry of the uploaded archive', () => {
  const manifest = JSON.stringify({ sessionId: 'east' });
  const archive = feedbackArchive(zipArchive({
    'manifest.json': manifest,
    'agents/main/wire.jsonl': 'selected reply',
    'logs/extra.log': 'private reply from another conversation',
  }));
  expect(archive.id).toBe('east');
  expect(archive.hasWireText('selected reply')).toBe(true);
  expect(archive.hasWireText('private reply')).toBe(false);
  expect(archive.filesContaining('private reply')).toEqual(['logs/extra.log']);
  expect(() => feedbackArchive(zipArchive({ 'manifest.json': manifest }))).toThrow('non-empty main conversation');
});

function image(...pictures: Buffer[]) {
  return {
    role: 'user' as const, text: '', calls: [],
    parts: pictures.map(png => ({ type: 'image' as const, url: `data:image/png;base64,${png.toString('base64')}` })),
  };
}

test('carries pastes only across interrupted attempts that repeat the unanswered input', () => {
  const a = solidPng(8, 8);
  const b = solidPng(8, 8, [0, 255, 0, 255]);
  const first = { index: 0, source: a, steer: false };
  const next = { index: 1, source: b, steer: true };
  const attempt = (...texts: string[]) => ({
    state: 'aborted' as const,
    view: { messages: [{
      role: 'user' as const, text: texts.join(''), calls: [],
      parts: texts.map(text => ({ type: 'text' as const, text })),
    }] },
  });
  const start = attempt('map');
  const both = attempt('map', 'river');
  const pastes = [first, next];
  expect([...pastesByRequest(pastes, [start, both]).values()]).toEqual([[a], [a, b]]);
  expect(pastesByRequest([first, { ...next, index: 2 }], [start, both, attempt('map', 'river', 'bridge')]).get(2)).toEqual([a, b]);
  expect(pastesByRequest(pastes, [start, attempt('maple', 'river')]).get(1)).toEqual([b]);
  expect(pastesByRequest(pastes, [{ ...start, state: 'finished' }, both]).get(1)).toEqual([b]);
  expect(pastesByRequest([first, { ...next, steer: false }], [start, both]).get(1)).toEqual([b]);
  const reply = { role: 'assistant' as const, text: 'A draft', parts: [], calls: [] };
  const afterReply = { ...both, view: { messages: [...start.view.messages, reply, ...both.view.messages] } };
  expect(pastesByRequest(pastes, [start, afterReply]).get(1)).toEqual([b]);
});

test('a previous correct image cannot hide different pixels of the same size on the next turn', async () => {
  const source = solidPng(13, 8);
  const other = solidPng(13, 8, [0, 255, 0, 255]);
  const past = [image(source), { role: 'assistant' as const, text: 'Noted.', parts: [], calls: [] }];
  const model = { uploads: () => [] };
  await checkPastedImages([source], [...past, image(source)], model);
  await expect(checkPastedImages([source], [...past, image(other)], model)).rejects.toThrow('pixels');
  await expect(checkPastedImages([source], past, model)).rejects.toThrow('one image');
  await expect(checkPastedImages([source], [...past, image(source), image(source)], model)).rejects.toThrow('one image');
});

test('checks every paste in order whether the provider joins the user messages or keeps them separate', async () => {
  const red = solidPng(13, 8, [255, 0, 0, 255]);
  const blue = solidPng(13, 8, [0, 0, 255, 255]);
  const model = { uploads: () => [] };
  await checkPastedImages([red, blue], [image(red), image(blue)], model);
  await checkPastedImages([red, blue], [image(red, blue)], model);
  await checkPastedImages([red, red], [image(red, red)], model);
  await expect(checkPastedImages([red, red], [image(red)], model)).rejects.toThrow('received 1');
  await expect(checkPastedImages([red, blue], [image(red, blue, blue)], model)).rejects.toThrow('received 3');
  await expect(checkPastedImages([red, blue], [image(blue), image(red)], model)).rejects.toThrow('pixels of image 1');
  await expect(checkPastedImages([red, blue], [image(red, red)], model)).rejects.toThrow('pixels of image 2');
});

test('requires the upload referenced by the second paste to have completed', async () => {
  const first = solidPng(13, 8);
  const second = solidPng(13, 8, [0, 255, 0, 255]);
  const message = image(first);
  message.parts.push({ type: 'image', url: 'ms://second' });
  const upload = (state: FileUpload['state']): FileUpload => ({
    id: 'second', state, index: 0, contentType: 'image/png', filename: 'shot.png', purpose: 'vision', rawBody: '', fileBytes: async () => second,
  });
  await checkPastedImages([first, second], [message], { uploads: () => [upload('stored')] });
  await expect(checkPastedImages([first, second], [message], { uploads: () => [] })).rejects.toThrow('completed upload');
  for (const state of ['held', 'aborted', 'rejected'] as const) {
    await expect(checkPastedImages([first, second], [message], { uploads: () => [upload(state)] })).rejects.toThrow('completed upload');
  }
});
