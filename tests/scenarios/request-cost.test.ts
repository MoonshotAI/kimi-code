import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { REFRESH_ENV, stableJson } from '@moonshot-ai/testkit/fixtures';
import { agent, read, requestCost, say, type FakeModel, type FakeProviderType, type RequestCost } from '@moonshot-ai/testkit/model';
import { afterAll, expect, test as base } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

type Harness = ScenarioFixtures['kap'];
type Baseline = Record<string, Record<string, readonly RequestCost[]>>;

const BASELINE = fileURLToPath(new URL('./request-cost.json', import.meta.url));
const REFRESH_KIND = 'request-cost';
const REFRESH_COMMAND = 'pnpm qa:refresh request-cost';
const onWindows = process.platform === 'win32';
// Windows requests also carry about 700 bytes of notes on Git Bash and path styles that the baseline lacks.
const BYTE_TOLERANCE = onWindows ? 1_536 : 512;
const BYTE_FIELDS = ['bytes', 'systemBytes', 'toolBytes', 'messageBytes'] as const;
const COUNT_FIELDS = ['toolCount', 'messageCount'] as const;
const NOTES = 'Notes from the release meeting.\nShip on Friday.\n';

interface Journey {
  readonly providers: readonly FakeProviderType[];
  run(kap: Harness, model: FakeModel): Promise<void>;
}

const ALL_PROVIDERS: readonly FakeProviderType[] = ['kimi', 'openai', 'openai_responses', 'anthropic', 'google-genai'];

const JOURNEYS: Readonly<Record<string, Journey>> = {
  'a first turn': {
    providers: ALL_PROVIDERS,
    async run(kap, model) {
      model.script(say('Hello.'));
      await turn(kap, 'hi');
    },
  },
  'a turn that reads a file': {
    providers: ['kimi'],
    async run(kap, model) {
      await writeFile(join(kap.home.workspace, 'notes.md'), NOTES);
      model.script(read('notes.md'), say('The notes say to ship on Friday.'));
      await turn(kap, 'What do my notes say?');
    },
  },
  'a turn with a subagent': {
    providers: ['kimi'],
    async run(kap, model) {
      model.script(agent({ prompt: 'Look around the workspace.', description: 'scout' }), say('The scout found nothing unusual.'));
      model.lane('subagent').script(say('Nothing unusual.'));
      await turn(kap, 'Send a scout.');
    },
  },
  'a compaction and the turn after it': {
    providers: ['kimi'],
    async run(kap, model) {
      model.script(say('First answer.'), say('Second answer.'));
      model.lane('compaction').script(say('Summary: the user asked a question and got the first answer.'));
      const { id } = await kap.createSession();
      await kap.prompt(id, 'First question.');
      await kap.waitIdle(id);
      await kap.compact(id);
      await kap.waitIdle(id);
      await kap.prompt(id, 'Second question.');
      await kap.waitIdle(id);
    },
  },
};

const refreshing = process.env[REFRESH_ENV] === REFRESH_KIND;
const committed = await readBaseline();
const measured: Baseline = {};

async function readBaseline(): Promise<Baseline> {
  try {
    return JSON.parse(await readFile(BASELINE, 'utf8')) as Baseline;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' && refreshing) return {};
    throw error;
  }
}

async function turn(kap: Harness, text: string): Promise<void> {
  const { id } = await kap.createSession();
  await kap.prompt(id, text);
  await kap.waitIdle(id);
}

function costProblems(expected: readonly RequestCost[] | undefined, actual: readonly RequestCost[]): string[] {
  if (expected === undefined) return ['the baseline has no entry for it'];
  const lanes = (costs: readonly RequestCost[]): string => `[${costs.map((cost) => cost.lane).join(', ')}]`;
  if (lanes(expected) !== lanes(actual)) {
    return [`it sent ${actual.length} request(s) on lanes ${lanes(actual)}; the baseline has ${expected.length} on ${lanes(expected)}`];
  }
  return actual.flatMap((cost, index) => {
    const before = expected[index]!;
    const where = `request ${index + 1} (${cost.lane})`;
    return [
      ...COUNT_FIELDS.filter((field) => cost[field] !== before[field]).map((field) => `${where}: ${field} is ${cost[field]}, the baseline has ${before[field]}`),
      ...BYTE_FIELDS.filter((field) => Math.abs(cost[field] - before[field]) > BYTE_TOLERANCE).map(
        (field) => `${where}: ${field} is ${cost[field]}, the baseline has ${before[field]} (${signed(cost[field] - before[field])} bytes)`,
      ),
    ];
  });
}

function signed(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

afterAll(async () => {
  if (!refreshing) return;
  if (process.env['CI']) throw new Error(`CI only checks the committed request cost baseline; refresh it locally with: ${REFRESH_COMMAND}`);
  if (onWindows) throw new Error('The request cost baseline has no Windows notes; refresh it on macOS or Linux.');
  const merged: Baseline = { ...committed };
  for (const [provider, journeys] of Object.entries(measured)) merged[provider] = { ...merged[provider], ...journeys };
  await writeFile(BASELINE, stableJson(merged));
});

for (const provider of ALL_PROVIDERS) {
  const test = base.extend<ScenarioFixtures>(scenarioFixtures({ provider }));
  for (const [journey, { providers, run }] of Object.entries(JOURNEYS)) {
    if (!providers.includes(provider)) continue;
    test(`${journey} on ${provider} sends requests of the size the baseline records`, async ({ kap, model }) => {
      await run(kap, model);
      const costs = model.requests().map(requestCost);
      if (refreshing) {
        measured[provider] = { ...measured[provider], [journey]: costs };
        return;
      }
      const problems = costProblems(committed[provider]?.[journey], costs);
      expect(
        problems,
        [
          `The requests of "${journey}" on ${provider} differ from tests/scenarios/request-cost.json by more than ${BYTE_TOLERANCE} bytes or in their counts.`,
          'Every request is paid for by every user on every turn, so growth needs a reviewer to accept it.',
          `If the change is intended, run ${REFRESH_COMMAND} and commit the new baseline.`,
        ].join(' '),
      ).toEqual([]);
    });
  }
}
