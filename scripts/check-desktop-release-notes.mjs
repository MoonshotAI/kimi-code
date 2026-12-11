import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const sections = {
  en: ['Features', 'Polish', 'Bug Fixes', 'Other'],
  zh: ['新功能', '优化', '修复', '其他'],
};

function readSections(markdown, locale, errors) {
  const groups = [];
  let current;
  for (const [index, raw] of markdown.replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
    const line = raw.trimEnd();
    if (!line.trim()) continue;
    const location = `changelog.${locale}.md:${index + 1}`;
    if (line.startsWith('### ')) {
      const section = sections[locale].indexOf(line.slice(4));
      if (section === -1 || (current && section <= current.section)) {
        errors.push(`${location}: expected unique section headings in order: ${sections[locale].join(', ')}`);
      }
      current = { section, count: 0 };
      groups.push(current);
      continue;
    }
    if (!current || !/^- \S/.test(line)) {
      errors.push(`${location}: expected a section heading or a nonempty list item under a heading`);
      continue;
    }
    current.count += 1;
    const body = line.slice(2);
    const length = locale === 'en' ? body.split(/\s+/u).length : Array.from(body).length;
    const limit = locale === 'en' ? 15 : 40;
    if (length > limit) errors.push(`${location}: ${length} ${locale === 'en' ? 'words' : 'characters'} exceeds ${limit}`);
  }
  if (groups.some(({ count }) => count === 0)) errors.push(`changelog.${locale}.md: empty section`);
  const total = groups.reduce((sum, group) => sum + group.count, 0);
  if (total < 1 || total > 10) errors.push(`changelog.${locale}.md: expected 1–10 entries, found ${total}`);
  return groups;
}

export function validateNotes(english, chinese) {
  const errors = [];
  const en = readSections(english, 'en', errors);
  const zh = readSections(chinese, 'zh', errors);
  if (en.length !== zh.length || en.some((g, i) => g.section !== zh[i].section || g.count !== zh[i].count)) {
    errors.push('The English and Chinese sections must match in order and entry count');
  }
  return errors;
}

function checkDirectory(directory) {
  try {
    const [en, zh] = ['en', 'zh'].map((locale) => readFileSync(join(directory, `changelog.${locale}.md`), 'utf8'));
    return validateNotes(en, zh).map((message) => `${directory}: ${message}`);
  } catch (error) {
    return [error.message];
  }
}

function changedNoteDirectories(base) {
  const changed = execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', base, '--', 'release-notes/'], { encoding: 'utf8' });
  const directories = new Set();
  for (const file of changed.split('\0')) {
    const directory = /^(release-notes\/[^/]+)\//.exec(file)?.[1];
    if (directory && existsSync(directory)) directories.add(directory);
  }
  return [...directories];
}

function checkArguments(args) {
  if (args.length === 1 && args[0] === '--stdin') {
    const draft = JSON.parse(readFileSync(0, 'utf8'));
    if (typeof draft?.en !== 'string' || typeof draft.zh !== 'string') throw new Error('Expected JSON with en and zh Markdown strings');
    return validateNotes(draft.en, draft.zh);
  }
  if (args.length === 2 && args[0] === '--since') return changedNoteDirectories(args[1]).flatMap(checkDirectory);
  if (!args.length || args.some((dir) => dir.startsWith('-'))) {
    throw new Error('Usage: node scripts/check-desktop-release-notes.mjs <notes-directory>... | --since <git-revision> | --stdin');
  }
  return args.flatMap(checkDirectory);
}

if (import.meta.main) {
  try {
    const errors = checkArguments(process.argv.slice(2));
    if (errors.length) {
      console.error(errors.join('\n'));
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
