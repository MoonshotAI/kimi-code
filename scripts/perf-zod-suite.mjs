import { execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const patched = dirname(createRequire(resolve('packages/klient/package.json')).resolve('zod/package.json'));
const work = resolve('packages/klient/.zod-suite');
mkdirSync(work, { recursive: true });
execFileSync('npm', ['pack', 'zod@4.3.6', '--silent'], { cwd: work });
execFileSync('tar', ['xzf', 'zod-4.3.6.tgz'], { cwd: work });
const original = join(work, 'package');
if (readFileSync(join(patched, 'v4/classic/schemas.js'), 'utf8') === readFileSync(join(original, 'v4/classic/schemas.js'), 'utf8')) throw new Error('zod is not patched');
cpSync(join(patched, 'src/v4/classic/tests'), join(work, 'tests'), { recursive: true });

const run = (name, dir) => new Promise((done) => {
  const config = join(work, `${name}.config.mjs`);
  const alias = [['zod', 'index.js'], ['zod/v4', 'v4/index.js'], ['zod/v4/core', 'v4/core/index.js']]
    .map(([find, file]) => `{ find: /^${find.replaceAll('/', '\\/')}$/, replacement: ${JSON.stringify(join(dir, file))} }`);
  writeFileSync(config, `export default { resolve: { alias: [${alias}] }, test: { root: ${JSON.stringify(work)}, include: ['tests/**/*.test.ts'], server: { deps: { inline: [/zod/] } } } };\n`);
  const report = join(work, `${name}.json`);
  spawn('pnpm', ['exec', 'vitest', 'run', '--config', config, '--reporter=json', `--outputFile=${report}`], { stdio: 'inherit' })
    .on('close', () => {
      const { testResults } = JSON.parse(readFileSync(report, 'utf8'));
      const passed = new Set();
      const failed = new Set();
      for (const file of testResults) {
        if (file.assertionResults.length === 0) failed.add(file.name);
        for (const test of file.assertionResults) (test.status === 'passed' ? passed : failed).add(`${file.name} > ${test.fullName}`);
      }
      done({ passed, failed });
    });
});

const [before, after] = await Promise.all([run('original', original), run('patched', patched)]);
console.log(`original: ${before.passed.size} passed, ${before.failed.size} failed; patched: ${after.passed.size} passed, ${after.failed.size} failed`);
console.log('failed on both:', [...after.failed].filter((name) => before.failed.has(name)));
const broken = [...before.passed].filter((name) => !after.passed.has(name));
if (before.passed.size < 500 || broken.length > 0) {
  console.error('No longer passing:', broken);
  process.exit(1);
}
