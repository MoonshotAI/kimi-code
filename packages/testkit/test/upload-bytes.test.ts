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

it('reads only the file field and refuses ambiguous or missing files', async () => {
  const model = createFakeModel();
  try {
    for (const count of [1, 2, 0]) {
      const form = new FormData();
      form.set('purpose', 'assistants');
      form.set('preview', new File(['preview'], 'same.bin'));
      for (let i = 0; i < count; i++) form.append('file', new File(['chosen'], 'same.bin'));
      const response = await model.fetch('http://testkit.invalid/v1/files', {
        method: 'POST', headers: { authorization: 'Bearer sk-test' }, body: form,
      });
      expect(response.status).toBe(200);
    }
    const [chosen, duplicate, missing] = model.uploads();
    expect(await chosen!.fileBytes()).toEqual(new TextEncoder().encode('chosen'));
    await expect(duplicate!.fileBytes()).rejects.toThrow('exactly one file');
    await expect(missing!.fileBytes()).rejects.toThrow('exactly one file');
    model.verify();
  } finally {
    await model.close();
  }
});
