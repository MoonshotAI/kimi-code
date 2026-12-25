import { readFileSync, writeFileSync } from 'node:fs';

const file = 'apps/kimi-code/src/main.ts';
const source = readFileSync(file, 'utf8');
const anchor = 'if (isSshAskpassEnvironment()) {';
if (source.split(anchor).length !== 2) throw new Error(`Expected one entry branch in ${file}`);
const delay = "if (process.env['PERF_INJECT_MS']) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env['PERF_INJECT_MS']));\n\n";
writeFileSync(file, source.replace(anchor, delay + anchor));
