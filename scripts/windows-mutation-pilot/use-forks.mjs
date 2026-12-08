import { readFileSync, writeFileSync } from 'node:fs';

const runner = 'node_modules/@stryker-mutator/vitest-runner/dist/src/vitest-test-runner.js';
const source = readFileSync(runner, 'utf8');
const patched = source.replace("pool: 'threads',", "pool: 'forks',");
if (patched === source) throw new Error(`${runner} no longer sets pool: 'threads'; check the Stryker Vitest runner before running the pilot`);
writeFileSync(runner, patched);
process.stdout.write(`${runner} now runs tests in forks\n`);
