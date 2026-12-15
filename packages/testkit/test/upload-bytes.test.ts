import OpenAI from 'openai';
import { expect, it } from 'vitest';

import { createFakeModel } from '#/model/fake-model';

it('reads binary file bodies by upload ID even when the names, lengths and UTF-8 text agree', async () => {
  const model = createFakeModel();
  try {
    const client = new OpenAI({ apiKey: 'sk-test', baseURL: 'http://testkit.invalid/v1', fetch: model.fetch, maxRetries: 0 });
    const contents = [Uint8Array.of(0, 255, 13, 10), Uint8Array.of(0, 254, 13, 10)];
    const uploaded = [];
    for (const bytes of contents) {
      uploaded.push(await client.files.create({ file: new File([bytes], 'same.bin'), purpose: 'assistants' }));
    }
    const byId = new Map(model.uploads().map(upload => [upload.id, upload]));
    expect(byId.size).toBe(2);
    for (const [i, result] of uploaded.entries()) {
      const record = byId.get(result.id)!;
      expect(record.filename).toBe('same.bin');
      const bytes = await record.fileBytes();
      expect(bytes).toEqual(contents[i]);
      bytes.fill(0);
      expect(await record.fileBytes()).toEqual(contents[i]);
    }
    model.verify();
  } finally {
    await model.close();
  }
});
