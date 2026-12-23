import { solidPng, zipArchive } from '@moonshot-ai/testkit/fixtures';
import { expect, test } from '@playwright/test';

import { feedbackArchive } from './feedback-archive';
import { checkPastedImage } from './pasted-image';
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

test('a previous correct image cannot hide different pixels of the same size on the next turn', async () => {
  const image = (png: Buffer) => ({
    role: 'user' as const, text: '', calls: [],
    parts: [{ type: 'image' as const, url: `data:image/png;base64,${png.toString('base64')}` }],
  });
  const source = solidPng(13, 8);
  const other = solidPng(13, 8, [0, 255, 0, 255]);
  const past = [image(source), { role: 'assistant' as const, text: 'Noted.', parts: [], calls: [] }];
  const model = { uploads: () => [] };
  await checkPastedImage(source, [...past, image(source)], model);
  await expect(checkPastedImage(source, [...past, image(other)], model)).rejects.toThrow('pixels');
  await expect(checkPastedImage(source, past, model)).rejects.toThrow('one image');
  await expect(checkPastedImage(source, [...past, image(source), image(source)], model)).rejects.toThrow('one image');
});
