import { describe, expect, it, vi } from 'vitest';
import {
  decodeURIComponentOrRaw,
  encodeWireComponent,
  escapeLinkDest,
  escapeLinkText,
  unescapeLinkDest,
  unescapeLinkText,
  unescapeRenderedLinkText,
} from '../../../../src/renderer/editor/model/linkCodec';
import { docToText, textToDoc } from '../../../../src/renderer/editor/model/documentCodec';
import { createLinkTitleResolver } from '../../../../src/renderer/editor/features/link/metadata';
import { boundLinkLabel, createLinkAttrs, formatResolvedLinkLabel, linkKindForUrl, MAX_LINK_HREF_LENGTH, MAX_LINK_LABEL_LENGTH, serializeLink } from '../../../../src/renderer/editor/features/link/url';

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
    expect(createLinkAttrs('https://www.example.com/docs?a=1&b=2')).toMatchObject({ label: 'https://www.example.com/docs?a=1&b=2', kind: 'web' });
    expect(createLinkAttrs('ftp://example.com/file')).toBeNull();
    expect(createLinkAttrs('https://user:secret@example.com/')).toBeNull();
  });

  it('maps common site domains and short links to their brand icons without suffix spoofing', () => {
    const cases: Array<[string, string]> = [
      ['https://www.kimi.com/chat/123', 'kimi'],
      ['https://kimi.ai/', 'kimi'],
      ['https://platform.moonshot.cn/docs', 'kimi'],
      ['https://gist.github.com/user/abc', 'github'],
      ['https://gitlab.com/group/repo/-/merge_requests/1', 'gitlab'],
      ['https://team.atlassian.net/browse/ENG-42', 'jira'],
      ['https://www.notion.so/workspace/Page-abc', 'notion'],
      ['https://www.figma.com/design/abc', 'figma'],
      ['https://stackoverflow.com/questions/1', 'stackoverflow'],
      ['https://huggingface.co/org/model', 'huggingface'],
      ['https://www.npmjs.com/package/zod', 'npm'],
      ['https://hub.docker.com/_/node', 'docker'],
      ['https://my-app.vercel.app/', 'vercel'],
      ['https://x.com/user/status/1', 'x'],
      ['https://youtu.be/abc', 'youtube'],
      ['https://redd.it/abc', 'reddit'],
      ['https://medium.com/@user/post', 'medium'],
      ['https://www.zhihu.com/question/1', 'zhihu'],
      ['https://b23.tv/abc', 'bilibili'],
      ['https://weibo.cn/detail/1', 'weibo'],
      ['https://www.google.com.hk/search?q=kimi', 'google'],
      ['https://workspace.slack.com/archives/C1', 'slack'],
      ['https://discord.gg/invite', 'discord'],
      ['https://notkimi.com/', 'web'],
      ['https://github.com.evil.test/pull/1', 'web'],
      ['https://example.com/', 'web'],
    ];
    for (const [href, expected] of cases) {
      expect(linkKindForUrl(new URL(href)), href).toBe(expected);
    }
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

  it('bounds labels without splitting surrogate pairs and leaves oversized markdown links literal', () => {
    const exact = 'a'.repeat(MAX_LINK_LABEL_LENGTH);
    expect(boundLinkLabel(exact)).toBe(exact);
    const surrogateBoundary = `${'a'.repeat(MAX_LINK_LABEL_LENGTH - 2)}\u{1F680}tail`;
    const bounded = boundLinkLabel(surrogateBoundary);
    expect(bounded.length).toBeLessThanOrEqual(MAX_LINK_LABEL_LENGTH);
    expect(bounded).toBe(`${'a'.repeat(MAX_LINK_LABEL_LENGTH - 2)}…`);

    const overLabel = `[${'x'.repeat(MAX_LINK_LABEL_LENGTH + 1)}](https://example.com)`;
    const overHref = `[label](https://example.com/${'x'.repeat(MAX_LINK_HREF_LENGTH)})`;
    for (const raw of [overLabel, overHref]) {
      const doc = textToDoc(raw, { reviveMentions: true });
      expect(doc.firstChild?.childCount).toBe(1);
      expect(doc.firstChild?.firstChild?.isText).toBe(true);
    }
  });
});
