import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { TestHome } from '#/fixtures/home';

export interface KimiCliSession {
  readonly prompt: string;
  readonly answer: string;
}

export async function installKimiCliSession(home: TestHome, { prompt, answer }: KimiCliSession): Promise<void> {
  const source = join(home.home, '.kimi');
  const bucket = createHash('md5').update(home.workspace).digest('hex');
  const dir = join(source, 'sessions', bucket, randomUUID());
  await mkdir(dir, { recursive: true });
  const context = [
    { role: '_system_prompt', content: 'You are Kimi CLI.' },
    { role: '_checkpoint', id: 0 },
    { role: 'user', content: prompt },
    { role: '_usage', token_count: 12 },
    { role: 'assistant', content: [{ type: 'text', text: answer }] },
  ];
  const state = { version: 1, approval: { yolo: false, auto_approve_actions: [] }, additional_dirs: [], custom_title: prompt, title_generated: false, archived: false };
  await Promise.all([
    writeFile(join(source, 'kimi.json'), JSON.stringify({ work_dirs: [{ path: home.workspace, kaos: 'local' }] })),
    writeFile(join(dir, 'context.jsonl'), `${context.map((line) => JSON.stringify(line)).join('\n')}\n`),
    writeFile(join(dir, 'state.json'), JSON.stringify(state)),
  ]);
}
