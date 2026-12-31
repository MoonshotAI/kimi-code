import { TestkitError } from '#/errors';

export interface GitHubSourceOptions {
  readonly repository: string;
  readonly ref?: string;
  readonly commits: readonly string[];
  readonly releaseTag?: string;
  readonly archive?: Uint8Array;
}

export function createGitHubSource(options: GitHubSourceOptions) {
  const base = `https://github.com/${options.repository}`;
  const feed = `${base}/commits/`;
  const archive = `https://codeload.github.com/${options.repository}/zip/`;
  const commits = [...options.commits];
  const downloads: string[] = [];
  const unexpected: string[] = [];
  let releaseLookups = 0;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    if (method === 'GET' && url === `${base}/releases/latest`) {
      releaseLookups++;
      if (options.releaseTag === undefined) return new Response(null, { status: 404 });
      return new Response(null, { status: 302, headers: { location: `${base}/releases/tag/${options.releaseTag}` } });
    }
    if (method === 'GET' && url.startsWith(feed) && url.endsWith('.atom')
        && (options.ref === undefined || url === `${feed}${options.ref}.atom`)) {
      const sha = commits.shift();
      if (sha) return new Response(`<entry><id>tag:github.com,2008:Grit::Commit/${sha}</id></entry>`);
    }
    if (url.startsWith(archive) && options.archive) {
      if (method === 'HEAD') return new Response(null);
      const revision = url.slice(archive.length);
      const tag = options.releaseTag;
      const isRelease = tag !== undefined && (revision === tag || revision === `refs/tags/${tag}`);
      if (method === 'GET' && (options.commits.includes(revision) || isRelease)) {
        downloads.push(new URL(url).pathname);
        return new Response(new Uint8Array(options.archive));
      }
    }
    unexpected.push(`${method} ${url}`);
    throw new TestkitError(`Unexpected GitHub request: ${method} ${url}`);
  };
  return {
    fetch,
    downloads,
    get releaseLookups() { return releaseLookups; },
    verify() {
      if (unexpected.length) throw new TestkitError(`Unexpected GitHub requests: ${unexpected.join(', ')}`);
      if (commits.length) throw new TestkitError('A scripted GitHub commit was not requested');
      if (options.archive && downloads.length === 0) throw new TestkitError('The GitHub archive was not downloaded');
    },
  };
}
