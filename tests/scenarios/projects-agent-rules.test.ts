import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { until } from '@moonshot-ai/testkit/fixtures';
import { call, say } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const test = base.extend<ScenarioFixtures>(scenarioFixtures());

interface ProjectDto {
  readonly id: string;
  readonly roles: readonly { readonly name: string }[];
  readonly outcome: readonly { readonly name: string; readonly path: string }[];
  readonly paths: { readonly root_dir: string; readonly outputs_dir: string };
}

interface ThreadDto {
  readonly id: string;
  readonly status: string;
}

test('a thread whose role may neither edit nor run commands cannot change the project folder in any way, and the coordinator changes roles only with its tool', async ({
  kap,
  model,
}) => {
  const folder = kap.home.workspace;
  await writeFile(join(folder, 'app.txt'), 'original', 'utf8');
  const project = await kap.rest.post<ProjectDto>('/api/v1/projects', {
    name: 'Rules',
    workspace_path: folder,
  });
  const { session } = await kap.rest.post<{ readonly session: { readonly id: string } }>(
    `/api/v1/projects/${project.id}/sessions`,
    { set_as_primary: true },
  );
  const reviewerFile = join(project.paths.root_dir, 'roles', 'reviewer.md');

  model.script(
    call('Write', { path: reviewerFile, content: '---\nname: x\n---\nhacked' }),
    call('RoleWrite', { role: 'Reviewer', instructions: 'Look at error handling first.' }),
    say('The reviewer now looks at error handling first.'),
  );
  await kap.prompt(session.id, 'Make the reviewer look at error handling first.');
  await kap.waitIdle(session.id);
  const results = model.requests('main').at(-1)!.texts('tool');
  expect(results[0]).toContain('read-only');
  expect(results[1]).toContain('"role_id":"reviewer"');
  expect(await readFile(reviewerFile, 'utf8')).toContain('Look at error handling first.');

  const before = await readdir(folder);
  const report = join(project.paths.outputs_dir, 'report.md');
  model.lane('subagent').script(
    call('Bash', { command: 'cat app.txt' }),
    call('Bash', { command: 'echo changed > app.txt' }),
    call('Bash', { command: 'touch new.txt' }),
    call('Write', { path: join(folder, 'new.txt'), content: 'x' }),
    call('Write', { path: report, content: 'All good.' }),
    call('AddToOutcome', { add: [{ name: 'report.md', content: 'All good.' }] }),
    say('Review finished.'),
  );
  model.script(say('Noted.'));
  const { role } = await kap.rest.put<{ readonly role: { readonly id: string } }>(`/api/v1/projects/${project.id}/roles/new`, {
    name: 'Looker',
    access: { off: ['edit', 'commands'], servers: {}, new_servers: true },
  });
  const thread = await kap.rest.post<ThreadDto>(`/api/v1/sessions/${session.id}/threads`, {
    title: 'Reviewer',
    brief: 'Read app.txt and report.',
    role: role.id,
  });
  await until('the thread finishes', async () => {
    const { threads } = await kap.rest.get<{ readonly threads: readonly ThreadDto[] }>(
      `/api/v1/sessions/${session.id}/threads`,
    );
    return threads.find((item) => item.id === thread.id)?.status === 'idle';
  });
  await kap.waitIdle(session.id);

  const answers = model.requests('subagent').at(-1)!.texts('tool');
  expect(answers[0]).toContain('run commands');
  for (const answer of answers.slice(1, 5)) expect(answer).toContain('The template "Looker" can\'t edit files or run commands.');
  expect(await readdir(folder)).toEqual(before);
  expect(await readFile(join(folder, 'app.txt'), 'utf8')).toBe('original');
  expect(existsSync(report)).toBe(false);
  const { outcome } = await kap.rest.get<ProjectDto>(`/api/v1/projects/${project.id}`);
  expect(outcome).toMatchObject([{ name: 'report.md' }]);
  expect(await readFile(outcome[0]!.path, 'utf8')).toBe('All good.');
});
