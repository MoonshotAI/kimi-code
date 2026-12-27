import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { kapFixtures, type KapFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import { startServer, type RunningServer } from '../src/start';
import { PRODUCT_DEFAULT_READ_MODEL } from './helpers/readModel';

const test = base.extend<KapFixtures<RunningServer>>(kapFixtures({ startServer, env: PRODUCT_DEFAULT_READ_MODEL }));
const endpoint = '/api/v1/hosts:ssh-hosts';

test('distinguishes a missing SSH config from a file with no importable hosts', async ({ kap }) => {
  const ssh = join(kap.home.home, '.ssh');
  const path = join(ssh, 'config');
  expect(await kap.rest.get(endpoint)).toEqual({ config_path: path, exists: false, hosts: [] });

  await mkdir(ssh, { recursive: true });
  await writeFile(path, 'Host * build-? !private\n  User shared\n');
  expect(await kap.rest.get(endpoint)).toEqual({ config_path: path, exists: true, hosts: [] });
});

test('lists concrete aliases and keeps Match settings out of the preceding host', async ({ kap }) => {
  const ssh = join(kap.home.home, '.ssh');
  await mkdir(ssh, { recursive: true });
  const path = join(ssh, 'config');
  await writeFile(path, [
    '# Local aliases',
    'Host dev staging *.example.test !excluded # other names',
    '  HostName = build.example.test',
    '  User "builder"',
    '  Port 2222',
    'Host docs',
    'Match all',
    '  User fallback',
    '  Port 2200',
  ].join('\r\n'));

  expect(await kap.rest.get(endpoint)).toEqual({
    config_path: path,
    exists: true,
    hosts: [
      { alias: 'dev', host_name: 'build.example.test', user: 'builder', port: 2222 },
      { alias: 'staging', host_name: 'build.example.test', user: 'builder', port: 2222 },
      { alias: 'docs' },
    ],
  });
});

test('merges repeated aliases in include order, keeping the first value of each field', async ({ kap }) => {
  const ssh = join(kap.home.home, '.ssh');
  const parts = join(ssh, 'conf.d');
  await mkdir(parts, { recursive: true });
  await writeFile(join(ssh, 'config'), 'Include conf.d/*.conf\nHost dev\n  User later\n');
  await writeFile(join(parts, '20-team.conf'), 'Host dev\n  HostName later.example.test\n  Port 2022\n');
  await writeFile(join(parts, '10-local.conf'), 'Include "~/.ssh/local hosts"\nHost dev\n  HostName first.example.test\n');
  await writeFile(join(ssh, 'local hosts'), 'Host dev\n  User local\n');
  await writeFile(join(parts, 'unused.txt'), 'Host ignored\n');

  expect(await kap.rest.get(endpoint)).toEqual({
    config_path: join(ssh, 'config'),
    exists: true,
    hosts: [{ alias: 'dev', host_name: 'first.example.test', user: 'local', port: 2022 }],
  });
});
