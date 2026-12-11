import { readFileSync } from 'node:fs';

const changesetPrefix = /^(?:(?:\[#\d+\]|\[`[a-f\d]+`\])\([^\s)]+\)\s+)+(?:Thanks (?:\[@[^\]]+\]\([^\s)]+\)(?:(?:,\s*(?:and\s+)?|\s+and\s+)(?=\[@))?)+!\s+)?-\s*/i;

export function versionEntries(markdown, version) {
  const lines = markdown.replace(/^\uFEFF/, '').split(/\r?\n/);
  const start = lines.findIndex((line) => line.trimEnd() === `## ${version}`);
  if (start < 0) throw new Error(`Version ${version} is missing from the changelog`);
  const entries = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('## ')) break;
    if (line.startsWith('### ')) continue;
    if (!line.trim()) {
      if (entries.length) entries[entries.length - 1] += '\n';
      continue;
    }
    if (line.startsWith('- ')) {
      entries.push(line.slice(2).replace(changesetPrefix, '').trim());
    } else if (/^\s/.test(line) && entries.length) {
      entries[entries.length - 1] += '\n' + line.trimEnd();
    } else {
      throw new Error(`Unexpected changelog content in ${version}: ${line}`);
    }
  }
  if (!entries.length || entries.some((entry) => !entry.trim())) throw new Error(`Version ${version} has an empty entry or section`);
  return entries.map((entry) => entry.trimEnd());
}

if (import.meta.main) {
  try {
    const [file, version] = process.argv.slice(2);
    if (!file || !version || process.argv.length !== 4) throw new Error('Usage: node scripts/read-changelog-entries.mjs <CHANGELOG.md or -> <version>');
    console.log(JSON.stringify(versionEntries(readFileSync(file === '-' ? 0 : file, 'utf8'), version), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
