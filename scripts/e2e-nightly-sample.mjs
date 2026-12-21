import { createHash } from 'node:crypto';
import { appendFileSync, globSync } from 'node:fs';
import { resolve } from 'node:path';

function slot(day, period) {
  if (!Number.isSafeInteger(day) || day < 0) throw new Error('Expected a UTC day number from the E2E gate');
  return day % period;
}

export function repeatFiles(files, day) {
  const today = slot(day, 7);
  return files.filter(file => createHash('sha256').update(file).digest().readUInt32BE(0) % 7 === today).toSorted((a, b) => a.localeCompare(b));
}

export function variantParts(day) {
  const first = 1 + slot(day, 10);
  return [first, first + 10];
}

export function filePattern(file) {
  if (/[\r\n]/.test(file)) throw new Error('Scenario file names must fit on one line');
  return `/${RegExp.escape(file)}$`;
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [mode, value] = process.argv.slice(2);
  const day = value?.trim() ? Number(value) : NaN;
  if (mode === 'repeat') {
    const files = repeatFiles(globSync('scenarios/**/*.spec.ts', { cwd: new URL('../tests/e2e/', import.meta.url) }), day);
    if (!files.length) throw new Error('No scenario files selected for repetition');
    if (process.env.GITHUB_STEP_SUMMARY) {
      const lines = [`Repeating ${files.length} scenario files three times (UTC day ${day})`, '', ...files.map(file => `- \`${file}\``)];
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
    }
    console.log(files.map(filePattern).join('\n'));
  } else if (mode === 'coverage') {
    console.log(variantParts(day).join(' '));
  } else {
    throw new Error('Expected repeat or coverage');
  }
}
