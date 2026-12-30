import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { posix } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { darkColors, lightColors } from '../../apps/kimi-code/src/tui/theme/colors.ts';
import { contrastRatio } from '../../apps/kimi-code/src/tui/theme/color-mix.ts';

const root = new URL('../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const docs = new URL('docs/', root);
const { createMarkdownRenderer } = await import(pathToFileURL(createRequire(new URL('package.json', docs)).resolve('vitepress')).href);
const markdown = await createMarkdownRenderer(fileURLToPath(docs));
const parsePage = (page, source) => markdown.parse(source, { path: fileURLToPath(new URL(page, docs)), relativePath: page });

function anchorsAndLinks(page, source) {
  const ids = new Set();
  const links = [];
  let line = 1;
  const visit = (tokens) => {
    for (const token of tokens) {
      if (token.map) line = token.map[0] + 1;
      const id = token.attrGet('id');
      if (id) ids.add(id);
      if (token.type.startsWith('html_')) for (const [, value] of token.content.matchAll(/\bid="([^"]+)"/g)) ids.add(value);
      if (token.type === 'link_open') links.push({ href: decodeURIComponent(token.attrGet('href')), line });
      if (token.children) visit(token.children);
    }
  };
  visit(parsePage(page, source));
  return { ids, links };
}

function linkProblems(sources) {
  const pages = new Map([...sources].map(([page, source]) => [page, anchorsAndLinks(page, source)]));
  const letters = (text) => text.replaceAll(/[^\p{L}\p{N}]/gu, '').toLowerCase();
  const problems = [];
  for (const [page, { links }] of pages) {
    for (const { href, line } of links) {
      if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href)) continue;
      const [path, anchor] = href.split('#');
      const joined = path.startsWith('/') ? path.slice(1) : posix.join(posix.dirname(page), path);
      const target = path === '' ? page : joined.replace(/\/$/, '/index').replace(/(?:\.html|\.md)?$/, '.md');
      const where = `docs/${page}:${line}: link to ${href}`;
      if (!pages.has(target)) {
        problems.push(`${where}: docs/${target} does not exist. Fix the path or link to another page.`);
      } else if (anchor && !pages.get(target).ids.has(anchor)) {
        const closest = [...pages.get(target).ids].find((id) => letters(id) === letters(anchor));
        const fix = closest ? `Use #${closest}, the id VitePress gives that heading.` : 'Find the section on that page and use the id VitePress gives its heading.';
        problems.push(`${where}: docs/${target} has no anchor #${anchor}. ${fix}`);
      }
    }
  }
  return problems;
}

await test('every published Markdown page has a counterpart at the same path in both locales', () => {
  const pages = (locale) => globSync('**/*.md', { cwd: new URL(`docs/${locale}/`, root) }).toSorted();
  const english = pages('en');
  assert.deepEqual(english, pages('zh'));
  for (const page of english) assert.match(page.split(/[\\/]/).at(-1), /^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/, page);
});

await test('the custom theme schema, built-in skill and localized references expose the palette', () => {
  const byName = (a, b) => a.localeCompare(b);
  const tokens = Object.keys(darkColors).toSorted(byName);
  const schema = JSON.parse(read('apps/kimi-code/src/tui/theme/theme-schema.json'));
  assert.deepEqual(Object.keys(schema.properties.colors.properties).toSorted(byName), tokens);
  const skill = read('packages/agent-core-v2/src/features/skill/catalog/builtin/custom-theme.md');
  const listed = [...skill.matchAll(/^\|\s*`(\w+)`\s*\|/gm)].map((match) => match[1]);
  assert.deepEqual(listed.toSorted(byName), tokens, 'custom-theme skill token table');
  for (const locale of ['en', 'zh']) {
    const reference = read(`docs/${locale}/customization/themes.md`);
    const rows = [...reference.matchAll(/^\|\s*`(\w+)`\s*\|\s*`(#[\da-f]+)`\s*\|\s*`(#[\da-f]+)`\s*\|/gim)];
    assert.deepEqual(rows.map((row) => row[1]).toSorted(byName), tokens, locale);
    for (const [, token, dark, light] of rows) {
      assert.equal(dark.toUpperCase(), darkColors[token].toUpperCase(), `${locale}: dark ${token}`);
      assert.equal(light.toUpperCase(), lightColors[token].toUpperCase(), `${locale}: light ${token}`);
    }
  }
});

await test('light palette text and borders remain legible on white', () => {
  for (const [token, color] of Object.entries(lightColors)) {
    const minimum = token === 'border' || token === 'borderFocus' ? 3 : 4.5;
    assert.ok(contrastRatio(color, '#ffffff') >= minimum, `${token} must have ${minimum}:1 contrast on white`);
  }
});

await test('localized CLI changelogs publish the same versions, dates, sections and entry counts', () => {
  const englishSection = new Map([
    ['新功能', 'Features'], ['功能', 'Features'], ['优化', 'Polish'],
    ['修复', 'Bug Fixes'], ['重构', 'Refactors'], ['其他', 'Other'],
  ]);
  function structure(locale) {
    const releases = [];
    for (const line of read(`docs/${locale}/release-notes/changelog.md`).split(/\r?\n/)) {
      if (line.startsWith('## ')) {
        const heading = locale === 'en'
          ? /^## (\S+) \((\d{4}-\d{2}-\d{2})\)/.exec(line)
          : /^## (\S+?)（(\d{4}-\d{2}-\d{2})）/.exec(line);
        assert.ok(heading, line);
        releases.push({ version: heading[1], date: heading[2], sections: [] });
      } else if (line.startsWith('### ')) {
        const title = line.slice(4);
        const section = locale === 'en' ? title : englishSection.get(title);
        assert.ok(section && releases.length, line);
        releases.at(-1).sections.push({ title: section, entries: 0 });
      } else if (line.startsWith('- ')) {
        const section = releases.at(-1)?.sections.at(-1);
        assert.ok(section, line);
        section.entries += 1;
      }
    }
    assert.ok(releases.length > 0);
    return releases;
  }
  assert.deepEqual(structure('zh'), structure('en'));
});

await test('localized documentation keeps the same rendered heading hierarchy', () => {
  function headings(path) {
    const source = read('docs/' + path).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
    return parsePage(path, source)
      .filter((token) => token.type === 'heading_open')
      .map((token) => token.tag);
  }
  for (const page of globSync('**/*.md', { cwd: new URL('en/', docs) })) {
    assert.deepEqual(headings('zh/' + page), headings('en/' + page), page);
  }
});

await test('every link between documentation pages reaches an existing page and anchor', () => {
  const pages = globSync('{en,zh}/**/*.md', { cwd: docs }).map((page) => page.replaceAll('\\', '/')).toSorted();
  assert.deepEqual(linkProblems(new Map(pages.map((page) => [page, read(`docs/${page}`)]))), []);
});

await test('a broken anchor or page is reported with the line and the fix', () => {
  const problems = linkProblems(new Map([
    ['zh/a.md', '# 甲\n\n见 [配置](./b.md#tuitoml)、[配置](./b.md#tui-toml) 和 [开关](./b.md#gone)。\n\n[丙](./c.md)\n'],
    ['zh/b.md', '# 乙\n\n## `tui.toml`\n'],
  ]));
  assert.deepEqual(problems, [
    'docs/zh/a.md:3: link to ./b.md#tuitoml: docs/zh/b.md has no anchor #tuitoml. Use #tui-toml, the id VitePress gives that heading.',
    'docs/zh/a.md:3: link to ./b.md#gone: docs/zh/b.md has no anchor #gone. Find the section on that page and use the id VitePress gives its heading.',
    'docs/zh/a.md:5: link to ./c.md: docs/zh/c.md does not exist. Fix the path or link to another page.',
  ]);
});
