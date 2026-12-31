import { readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { until } from '@moonshot-ai/testkit/fixtures';

/** Rewrites the records of the only saved conversation, while the open product still shows it as it was. */
export async function editSavedSession(workspace: { path(path: string): string }, turns: number, edit: (record: string) => readonly string[]): Promise<void> {
  const home = dirname(workspace.path('.'));
  const [saved, ...others] = (await readdir(home, { recursive: true })).filter((path) => path.endsWith(join('agents', 'main', 'wire.jsonl')));
  if (saved === undefined || others.length > 0) throw new Error(`The home folder should hold one saved conversation, found ${JSON.stringify([saved, ...others])}.`);
  const file = join(home, saved);
  const records = await until(`the product to save all ${turns} turns`, async () => {
    const lines = (await readFile(file, 'utf8')).split('\n');
    return lines.filter((line) => line.startsWith('{"type":"turn.ended"')).length === turns ? lines : undefined;
  });
  const edited = records.flatMap(edit);
  if (edited.length === records.length) throw new Error('The edit found nothing to change in the saved conversation.');
  await writeFile(file, edited.join('\n'));
}
