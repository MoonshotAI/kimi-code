import { describe, expect, it, vi } from 'vitest';
import {
  decodeURIComponentOrRaw,
  encodeWireComponent,
  escapeLinkDest,
  escapeLinkText,
  unescapeLinkDest,
  unescapeLinkText,
  unescapeRenderedLinkText,
} from '../../src/model/linkCodec';
import { docToText, textToDoc } from '../../src/model/documentCodec';
import { createLinkTitleResolver } from '../../src/features/link/metadata';
import { createLinkAttrs, formatResolvedLinkLabel, serializeLink } from '../../src/features/link/url';

describe('composerLinkCodec', () => {
  it('keeps the canonical destination alphabet and non-ASCII readability', () => {
    expect(encodeWireComponent('a b/(稿).md')).toBe('a%20b%2F%28稿%29.md');
    expect(escapeLinkDest('docs/稿 件.md')).toBe('docs/稿%20件.md');
    expect(escapeLinkDest('//server/share')).toBe('/%2Fserver/share');
  });

  it('keeps a Windows drive-letter colon literal so models receive a usable path', () => {
    expect(escapeLinkDest('C:/docs/a.ts')).toBe('C:/docs/a.ts');
    expect(escapeLinkDest('C:\\docs\\a.ts')).toBe('C:%5Cdocs%5Ca.ts');
    expect(escapeLinkDest('C:/')).toBe('C:/');
    expect(escapeLinkDest('C:')).toBe('C%3A');
    expect(escapeLinkDest('docs/C:/a.ts')).toBe('docs/C%3A/a.ts');
  });

  it('round-trips raw link labels through both escaping layers', () => {
    const label = String.raw`a\[b]&<%0A` + '\n';
    const escaped = escapeLinkText(label);
    expect(unescapeLinkText(escaped)).toBe(label);

    expect(unescapeRenderedLinkText('a\\[b%26c')).toBe('a\\[b&c');
  });

  it('decodes canonical and historical destinations without throwing on malformed input', () => {
    expect(unescapeLinkDest('a%20b', false)).toBe('a b');
    expect(unescapeLinkDest('a\\(b\\)', false)).toBe('a(b)');
    expect(decodeURIComponentOrRaw('bad%')).toBe('bad%');
  });
});

describe('composer link pills', () => {
  it('derives immediate fallback labels for GitHub PRs, issues, and web URLs', () => {
    expect(createLinkAttrs('https://github.com/example-org/example-repo/pull/5501')).toEqual({
      href: 'https://github.com/example-org/example-repo/pull/5501',
      label: '#5501',
      kind: 'github',
      customLabel: undefined,
    });
    expect(createLinkAttrs('https://github.com/example-org/example-repo/issues/2333#issuecomment-99')?.label).toBe('#2333');
    expect(createLinkAttrs('https://www.example.com/docs?a=1&b=2')).toMatchObject({ label: 'example.com', kind: 'web' });
    expect(createLinkAttrs('ftp://example.com/file')).toBeNull();
    expect(createLinkAttrs('https://user:secret@example.com/')).toBeNull();
  });

  it('cleans GitHub PR and issue page titles while keeping the number prefix', () => {
    expect(formatResolvedLinkLabel(
      'https://github.com/example-org/example-repo/pull/5501',
      'Support pasted links by alice · Pull Request #5501 · example-org/example-repo · GitHub',
    )).toBe('#5501 Support pasted links');
    expect(formatResolvedLinkLabel(
      'https://github.com/example-org/example-repo/issues/2333',
      'Allow editing pasted links · Issue #2333 · example-org/example-repo',
    )).toBe('#2333 Allow editing pasted links');
    expect(formatResolvedLinkLabel('https://example.com/', '  Multi\n  line   title ')).toBe('Multi line title');
    expect(formatResolvedLinkLabel('https://example.com/', '   ')).toBeNull();
  });

  it('round-trips http links with query strings and parentheses through the document model', () => {
    const attrs = {
      href: 'https://example.com/wiki/Go_(programming_language)?x=1&y=2',
      label: '#5501 Fix [links] & escaping',
      kind: 'web' as const,
      customLabel: true,
    };
    const wire = serializeLink(attrs);
    expect(wire).toBe('[#5501 Fix \\[links\\] %26 escaping](https://example.com/wiki/Go_\\(programming_language\\)?x=1&y=2)');
    const doc = textToDoc(`see ${wire}`, { reviveMentions: true });
    expect(doc.firstChild?.child(1).type.name).toBe('link');
    expect(doc.firstChild?.child(1).attrs).toMatchObject(attrs);
    expect(docToText(doc)).toBe(`see ${wire}`);
  });

  it('caches resolved titles and deduplicates concurrent lookups', async () => {
    let resolveFetch!: (value: string) => void;
    const fetchTitle = vi.fn(() => new Promise<string>((resolve) => { resolveFetch = resolve; }));
    const resolver = createLinkTitleResolver(fetchTitle);
    const url = 'https://github.com/example-org/example-repo/pull/42';
    const first = resolver(url);
    const second = resolver(url);
    resolveFetch('Add link pills · Pull Request #42 · example-org/example-repo');
    await expect(first).resolves.toBe('#42 Add link pills');
    await expect(second).resolves.toBe('#42 Add link pills');
    await expect(resolver(url)).resolves.toBe('#42 Add link pills');
    expect(fetchTitle).toHaveBeenCalledTimes(1);
  });
});
