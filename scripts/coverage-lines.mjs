import { readFileSync, writeFileSync } from 'node:fs';
import { relative, sep } from 'node:path';

const [input, output] = process.argv.slice(2);
const lines = {};
for (const [path, entry] of Object.entries(JSON.parse(readFileSync(input, 'utf8')))) {
  const file = relative(process.cwd(), path).split(sep).join('/');
  const counts = {};
  for (const [id, { start }] of Object.entries(entry.statementMap)) counts[start.line] = Math.max(counts[start.line] ?? 0, entry.s[id]);
  const all = Object.keys(counts).map(Number);
  lines[file] = { run: all.filter((line) => counts[line] > 0), missed: all.filter((line) => counts[line] === 0) };
}
writeFileSync(output, JSON.stringify(lines));
console.log(Object.keys(lines).length, 'files');
