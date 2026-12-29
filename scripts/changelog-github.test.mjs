import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CHANGELOG_MAX_IN_FLIGHT, createChangelogFunctions } from './changelog-github.mjs';

function fakeGitHub(overrides = {}) {
  let active = 0;
  let peak = 0;
  const commitCalls = [];
  const pullCalls = [];
  const delay = () => new Promise((resolve) => queueMicrotask(() => queueMicrotask(resolve)));
  return {
    commitCalls,
    pullCalls,
    get peak() {
      return peak;
    },
    async getCommitInfo({ repo, commit }) {
      commitCalls.push(commit);
      active += 1;
      peak = Math.max(peak, active);
      await delay();
      active -= 1;
      return overrides[commit] ?? {
        user: 'octo',
        pull: 101,
        links: {
          commit: `[\`${commit.slice(0, 7)}\`](https://github.com/${repo}/commit/${commit})`,
          pull: '[#101](https://github.com/octo/repo/pull/101)',
          user: '[@octo](https://github.com/octo)',
        },
      };
    },
    async getPullInfo({ repo, pull }) {
      pullCalls.push(pull);
      active += 1;
      peak = Math.max(peak, active);
      await delay();
      active -= 1;
      return {
        user: 'reviewer',
        commit: 'pullsha1',
        links: {
          commit: '[`pullsha`](https://github.com/octo/repo/commit/pullsha1)',
          pull: `[#${pull}](https://github.com/${repo}/pull/${pull})`,
          user: '[@reviewer](https://github.com/reviewer)',
        },
      };
    },
  };
}

const options = { repo: 'octo/repo' };

await test('bounds concurrent GitHub lookups and keeps release and dependency formats', async () => {
  const github = fakeGitHub();
  const changelog = createChangelogFunctions({
    getCommitInfo: (request) => github.getCommitInfo(request),
    getPullInfo: (request) => github.getPullInfo(request),
  });

  const bulk = Array.from({ length: 120 }, (_, i) => ({ summary: `Entry ${i}`, commit: `commit-sha-${i}` }));
  const lines = await Promise.all([
    ...bulk.map((changeset) => changelog.getReleaseLine(changeset, 'patch', options)),
    changelog.getReleaseLine({ summary: 'pr: #55\ncommit: abcdef123456\nauthor: @override\nFix #42\nSecond line', commit: 'ignored' }, 'patch', options),
    changelog.getDependencyReleaseLine([{ commit: 'commit-sha-1' }, { commit: 'commit-sha-1' }, {}], [{ name: 'dep-a', newVersion: '1.2.3' }], options),
  ]);

  assert.ok(github.peak > 1 && github.peak <= CHANGELOG_MAX_IN_FLIGHT, `peak in-flight lookups was ${github.peak}`);
  assert.equal(github.commitCalls.filter((commit) => commit === 'commit-sha-1').length, 1);
  assert.deepEqual(github.pullCalls, [55]);
  assert.equal(
    lines[0],
    '\n\n- [#101](https://github.com/octo/repo/pull/101) [`commit-`](https://github.com/octo/repo/commit/commit-sha-0) Thanks [@octo](https://github.com/octo)! - Entry 0\n',
  );
  assert.equal(
    lines[120],
    '\n\n- [#55](https://github.com/octo/repo/pull/55) [`abcdef1`](https://github.com/octo/repo/commit/abcdef123456) Thanks [@override](https://github.com/override)! - Fix [#42](https://github.com/octo/repo/issues/42)\n  Second line',
  );
  assert.equal(
    lines[121],
    '- Updated dependencies [[`commit-`](https://github.com/octo/repo/commit/commit-sha-1), [`commit-`](https://github.com/octo/repo/commit/commit-sha-1)]:\n  - dep-a@1.2.3',
  );
});

await test('propagates failed GitHub lookups without swallowing errors', async () => {
  const getCommitInfo = async ({ commit }) => {
    await new Promise((resolve) => queueMicrotask(resolve));
    if (commit === 'bad-sha') throw new Error('Failed to parse data from GitHub');
    return { links: { commit, pull: null, user: null } };
  };
  const changelog = createChangelogFunctions({
    getCommitInfo,
    getPullInfo: async ({ repo, pull }) => ({ links: { commit: null, pull: `#${pull}`, user: null }, repo }),
  });

  await assert.rejects(
    Promise.all(Array.from({ length: 50 }, (_, i) => changelog.getReleaseLine({ summary: `e${i}`, commit: i === 49 ? 'bad-sha' : `ok-${i}` }, 'patch', options))),
    /Failed to parse data from GitHub/,
  );
  await assert.rejects(
    changelog.getDependencyReleaseLine([{ commit: 'bad-sha' }], [{ name: 'dep-a', newVersion: '1.0.1' }], options),
    /Failed to parse data from GitHub/,
  );
});
