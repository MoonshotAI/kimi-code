import { getInfo, getInfoFromPullRequest } from '@changesets/get-github-info';

export const CHANGELOG_MAX_IN_FLIGHT = 40;

const MISSING_REPO_MESSAGE = 'Please provide a repo to this changelog generator like this:\n"changelog": ["@changesets/changelog-github", { "repo": "org/repo" }]';

function createLimiter(maxInFlight) {
  let active = 0;
  const pending = [];

  async function runNext() {
    const entry = pending.shift();
    active += 1;
    try {
      entry.resolve(await entry.task());
    } catch (error) {
      entry.reject(error);
    } finally {
      active -= 1;
      drain();
    }
  }

  function drain() {
    while (active < maxInFlight && pending.length > 0) {
      void runNext();
    }
  }

  return (task) => new Promise((resolve, reject) => {
    pending.push({ task, resolve, reject });
    drain();
  });
}

function linkifyIssueRefs(line, serverUrl, repo) {
  return line.replace(/\[.*?\]\(.*?\)|\B#([1-9]\d*)\b/g, (match, issue) =>
    issue ? `[#${issue}](${serverUrl}/${repo}/issues/${issue})` : match);
}

export function createChangelogFunctions({
  getCommitInfo = getInfo,
  getPullInfo = getInfoFromPullRequest,
  maxInFlight = CHANGELOG_MAX_IN_FLIGHT,
} = {}) {
  const limit = createLimiter(maxInFlight);
  const commitCache = new Map();
  const pullCache = new Map();

  const fetchCommit = (repo, commit) => {
    const key = `${repo}\n${commit}`;
    if (!commitCache.has(key)) {
      commitCache.set(key, limit(() => getCommitInfo({ repo, commit })));
    }
    return commitCache.get(key);
  };

  const fetchPull = (repo, pull) => {
    const key = `${repo}\n${pull}`;
    if (!pullCache.has(key)) {
      pullCache.set(key, limit(() => getPullInfo({ repo, pull })));
    }
    return pullCache.get(key);
  };

  return {
    getDependencyReleaseLine: async (changesets, dependenciesUpdated, options) => {
      if (!options?.repo) throw new Error(MISSING_REPO_MESSAGE);
      if (dependenciesUpdated.length === 0) return '';
      const commitLinks = (await Promise.all(changesets.map(async (changeset) => {
        if (!changeset.commit) return undefined;
        const { links } = await fetchCommit(options.repo, changeset.commit);
        return links.commit;
      }))).filter(Boolean).join(', ');
      const dependencyLines = dependenciesUpdated.map((dependency) => `  - ${dependency.name}@${dependency.newVersion}`);
      return [`- Updated dependencies [${commitLinks}]:`, ...dependencyLines].join('\n');
    },
    getReleaseLine: async (changeset, type, options) => {
      if (!options?.repo) throw new Error(MISSING_REPO_MESSAGE);
      const serverUrl = process.env.GITHUB_SERVER_URL || 'https://github.com';
      /** @type {number | undefined} */
      let prFromSummary;
      /** @type {string | undefined} */
      let commitFromSummary;
      const usersFromSummary = [];
      const replacedChangelog = changeset.summary
        .replace(/^\s*(?:pr|pull|pull\s+request):\s*#?(\d+)/im, (_match, pr) => {
          prFromSummary = Number(pr);
          return '';
        })
        .replace(/^\s*commit:\s*([^\s]+)/im, (_match, commit) => {
          commitFromSummary = commit;
          return '';
        })
        .replace(/^\s*(?:author|user):\s*@?([^\s]+)/gim, (_match, user) => {
          usersFromSummary.push(user);
          return '';
        })
        .trim();
      const [firstLine, ...futureLines] = replacedChangelog.split('\n').map((line) => line.trimEnd());
      let links;
      if (prFromSummary !== undefined) {
        links = (await fetchPull(options.repo, prFromSummary)).links;
        if (typeof commitFromSummary === 'string') {
          const overrideCommit = commitFromSummary;
          links = { ...links, commit: `[\`${overrideCommit.slice(0, 7)}\`](${serverUrl}/${options.repo}/commit/${overrideCommit})` };
        }
      } else {
        const commit = commitFromSummary || changeset.commit;
        links = commit ? (await fetchCommit(options.repo, commit)).links : { commit: null, pull: null, user: null };
      }
      const users = options.disableThanks
        ? null
        : usersFromSummary.length > 0
          ? usersFromSummary.map((user) => `[@${user}](${serverUrl}/${user})`).join(', ')
          : links.user;
      const prefix = [
        links.pull === null ? '' : ` ${links.pull}`,
        links.commit === null ? '' : ` ${links.commit}`,
        users === null ? '' : ` Thanks ${users}!`,
      ].join('');
      return `\n\n-${prefix ? `${prefix} -` : ''} ${linkifyIssueRefs(firstLine, serverUrl, options.repo)}\n${futureLines.map((line) => `  ${linkifyIssueRefs(line, serverUrl, options.repo)}`).join('\n')}`;
    },
  };
}

export default createChangelogFunctions();
