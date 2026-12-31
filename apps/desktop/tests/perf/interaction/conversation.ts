import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { KapClient, KapContentPart, LongSessionTurn } from '@moonshot-ai/testkit/kap';
import { batch, grep, read, say, think, type FakeModel } from '@moonshot-ai/testkit/model';

import { screenshot } from './images';

/**
 * A long coding conversation like the ones people have with k3.1-pro and k3.2-flash: the model thinks before every
 * step, reads several files at once, searches, and answers with headings, lists, code and a table. Some prompts carry
 * a screenshot. The thinking is what the service answered when testkit recorded it.
 */
export const turns = 40;
export const lastLine = 'Review complete for exports.';

const recorded = JSON.parse(readFileSync(new URL('../../../../../packages/testkit/test/recordings/kimi-2026-12-30.json', import.meta.url), 'utf8')) as
  { model: string; case: string; deltas: { reasoning_content?: string }[] }[];

function thinking(name: string) {
  const answer = recorded.find(item => item.model === 'k3.1-pro' && item.case === name);
  const text = answer?.deltas.map(delta => delta.reasoning_content ?? '').join('');
  if (!text) throw new Error(`No recorded thinking for ${name}`);
  return text;
}

const beforeReading = thinking('text-then-parallel-calls');
const beforeSearching = thinking('one-call');
export const beforeAnswering = thinking('answer');

const files = ['exports.ts', 'editor.ts', 'session.ts'];

function source(file: string, bytes: number) {
  const lines = [];
  for (let size = 0, i = 1; size < bytes; i++) {
    const line = `export const ${file.replace('.ts', '')}Setting${i} = { name: 'setting ${i}', enabled: ${i % 3 === 0}, order: ${i} };`;
    lines.push(line);
    size += line.length + 1;
  }
  return lines.join('\n');
}

function answer(turn: number) {
  const sections = [1, 2, 3, 4, 5].map(i => [
    `### Component ${turn}.${i}`,
    'Check focus, keyboard input, saved text and error messages. '.repeat(6).trim(),
    `- first \`value${i}\` is read from the file\n- then the **result** is compared`,
    `\`\`\`ts\nexport function check${turn}_${i}(items: readonly string[]): number {\n  // count what is left\n  return items.filter(item => item.length > ${i}).map(item => item.trim()).length;\n}\n\`\`\``,
    `| file | lines | state |\n|---|---|---|\n| src/a${i}.ts | ${turn * 12} | done |\n| src/b${i}.ts | ${turn * 7} | open |`,
  ].join('\n\n'));
  return [...sections, turn === turns ? lastLine : `Part ${turn} is checked.`].join('\n\n');
}

function codingTurn(turn: number): LongSessionTurn {
  return {
    prompt: `Check part ${turn} of the exports`,
    steps: [
      think(beforeReading, batch(say('I will read the three files first.'), ...files.map(path => read({ path })))),
      think(beforeSearching, grep({ pattern: `Setting${turn} ` })),
      think(beforeAnswering, say(answer(turn))),
    ],
  };
}

/** Fills the session until the model holds about `tokens` of its window. */
export async function holdConversation(server: KapClient, model: FakeModel, workspace: string, sessionId: string, tokens = 740_000) {
  const bytes = Math.round(tokens * 4 / turns / files.length * 0.9);
  await Promise.all(files.map(file => writeFile(join(workspace, file), source(file, bytes))));
  const image = screenshot(0);
  for (let turn = 1; turn <= turns; turn++) {
    const { prompt, steps } = codingTurn(turn);
    model.script(...steps);
    const input: KapContentPart[] = [{ type: 'text', text: prompt }];
    if (turn % 8 === 0) input.push({ type: 'image', source: { kind: 'base64', media_type: 'image/png', data: image.toString('base64') } });
    await server.prompt(sessionId, input);
    const end = await server.waitIdle(sessionId);
    if (end.last_turn_outcome !== 'completed') throw new Error(`Turn ${turn} did not complete`);
  }
  const { input, cacheRead } = model.requests('main').at(-1)!.usage!;
  return input + cacheRead;
}
