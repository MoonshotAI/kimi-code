import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = 'node_modules/.pnpm';
const before = 'emitUnexpectedExit = () => {\n\t\tconst error = /* @__PURE__ */ new Error("Worker exited unexpectedly");';
const after =
  'emitUnexpectedExit = (code, signal) => {\n\t\tconst error = /* @__PURE__ */ new Error(`Worker exited unexpectedly code=${code} signal=${signal} pid=${this.worker?.fork?.pid}`);';
let patched = 0;
for (const entry of readdirSync(root)) {
  if (!entry.startsWith('vitest@')) continue;
  const chunks = join(root, entry, 'node_modules/vitest/dist/chunks');
  for (const file of readdirSync(chunks)) {
    if (!file.startsWith('cli-api.')) continue;
    const path = join(chunks, file);
    const source = readFileSync(path, 'utf8');
    if (!source.includes(before)) continue;
    rmSync(path);
    writeFileSync(path, source.replace(before, after));
    patched += 1;
  }
}
console.log(`patched ${patched} vitest chunk(s)`);
if (patched === 0) process.exit(1);
