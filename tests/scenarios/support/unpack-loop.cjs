const { createHash, randomBytes } = require('node:crypto');
const { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } = require('node:fs');
const { dirname, extname, join } = require('node:path');
const [, , root, label] = process.argv;
const WANT = { '.html': 40, '.js': 60, '.css': 20, '.wasm': 10, '.node': 6, '.exe': 3 };
const found = Object.fromEntries(Object.keys(WANT).map((ext) => [ext, []]));
const walk = (dir, depth) => {
  if (depth > 9) return;
  let entries; try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (Object.keys(WANT).every((ext) => found[ext].length >= WANT[ext])) return;
    const path = join(dir, entry.name); const ext = extname(entry.name).toLowerCase();
    if (entry.isDirectory()) walk(path, depth + 1);
    else if (entry.isFile() && found[ext] && found[ext].length < WANT[ext] && statSync(path).size < 90e6) found[ext].push(path);
  }
};
walk(join(process.cwd(), 'node_modules', '.pnpm'), 0);
const files = Object.entries(found).flatMap(([ext, paths]) => paths.map((path) => ({ ext, bytes: readFileSync(path) })));
console.log(`PROBE ${label} files ${JSON.stringify(Object.fromEntries(Object.entries(found).map(([ext, p]) => [ext, p.length])))}`);
const stats = {};
const sha = (b) => createHash('sha256').update(b).digest('hex');
const read = (p) => { try { return sha(readFileSync(p)); } catch { return null; } };
let slowest = 0;
function ensureFile(path, bytes, ext) {
  const s = (stats[ext] ??= { files: 0, firstRename: 0, failed: 0, codes: {} }); s.files += 1;
  const expected = sha(bytes);
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temp, bytes, { mode: 0o644 });
  const began = performance.now();
  try { renameSync(temp, path); slowest = Math.max(slowest, performance.now() - began); return; }
  catch (error) { s.firstRename += 1; s.codes[error.code] = (s.codes[error.code] ?? 0) + 1; if (read(path) === expected) return; }
  try { rmSync(path, { force: true }); renameSync(temp, path); } catch (error) { s.failed += 1; s.codes[`2:${error.code}`] = (s.codes[`2:${error.code}`] ?? 0) + 1; }
}
const until = Date.now() + 60_000; let rounds = 0;
while (Date.now() < until) {
  const dir = join(root, String(rounds));
  for (const [index, file] of files.entries()) {
    if (Date.now() >= until) break;
    ensureFile(join(dir, `${index}${file.ext}`), Buffer.concat([file.bytes, randomBytes(16)]), file.ext);
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); rounds += 1;
}
console.log(`PROBE ${label} rounds=${rounds} slowestRenameMs=${slowest.toFixed(1)} ${JSON.stringify(stats)}`);
