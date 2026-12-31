import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';

const TEST_DIRECTORY = /(^|\/)(?:tests?|__tests__|__snapshots__|test-fixtures|test-utils)(?:\/|$)/;
const TEST_FILE = /\.(?:test|spec|integration|e2e|perf)\.[cm]?[jt]sx?$|\.snap$/;
const RUNNER_CONFIG = /(^|\/)(?:vitest|playwright)(?:\.[\w-]+)*\.[cm]?[jt]s$/;
const TEST_SCRIPT = /^scripts\/(?:test-infra\/|release-smoke\/|(?:checks\/)?(?:e2e-|vitest-|nightly-|unit-coverage-|select-vitest-|test-preset\.|test-doubles\.))/;
const WORKFLOW = /^\.github\/workflows\/(?:ci|desktop-ci|test-infra|e2e|unit-tests|unit-coverage|mutation|release-artifacts)\.ya?ml$/;
const COVERAGE_BATCH = '.github/actions/e2e-coverage-batch/';

function testInput(path) {
  if (/\.mdx?$/i.test(path)) {
    return /^tests\/e2e\/scenarios\/[^/]+\/README\.md$/.test(path)
      || (TEST_DIRECTORY.test(path) && /\/(?:fixtures|test-fixtures|__snapshots__|recordings)\//.test(path) && !path.endsWith('/README.md'));
  }
  return TEST_DIRECTORY.test(path) || TEST_FILE.test(path) || RUNNER_CONFIG.test(path)
    || TEST_SCRIPT.test(path) || WORKFLOW.test(path)
    || path.startsWith(COVERAGE_BATCH) || path.startsWith('.github/actions/setup-windows-test-bash/') || path.startsWith('packages/testkit/');
}

export function select(changed) {
  const paths = changed.filter(testInput);
  if (!paths.length) return null;
  const matches = pattern => paths.some(path => pattern.test(path));
  const shared = matches(/^scripts\/vitest-ci-evidence\.mjs$|^scripts\/test-infra\/|^\.github\/workflows\/test-infra\./);
  const drivers = shared || paths.some(path => path.startsWith(COVERAGE_BATCH)) || matches(/^tests\/e2e\/|^packages\/testkit\/src\/(?:model|fixtures)\/|^scripts\/(?:checks\/)?e2e-|^\.github\/workflows\/e2e\.|(?:^|\/)playwright\./);
  const probes = shared || matches(/^tests\/e2e\/(?:probes\/|support\/|surfaces\/|playwright\.|self-test\/(?:expect-(?:sessions|tool|reply|transcript)|wait-idle)\.)|^packages\/testkit\/src\/fixtures\/(?:wait|timeouts)\./);
  const fixtures = shared || matches(/^apps\/kimi-code\/test\/(?:cli\/(?:run-shell|login)\.test|helpers\/process\.)/) || matches(/^packages\/testkit\/|^packages\/agent-core-v2\/test\/(?:session|wire|harness)\/|^apps\/kimi-code\/test\/tui\/(?:kimi-tui-startup|signal-handlers|helpers|components\/editor\/image-preview\.test\.ts$)/);
  const model = shared || matches(/^packages\/testkit\/|^packages\/agent-core-v2\/test\/integration\/conversation\/randomSequences\//);
  const native = fixtures || matches(/^tests\/e2e\/surfaces\/|^\.github\/workflows\/unit-tests\./);
  return { drivers, fixtures, model, native, probes, matched: paths.length };
}

export function pullRequestFiles(head, root = process.cwd()) {
  if (!/^[a-f0-9]{40}$/.test(head)) throw new Error('Missing PR head SHA');
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (git('rev-parse', '--verify', 'HEAD^2').trim() !== head) throw new Error('Checkout is not the expected PR merge');
  return git('diff', '--name-only', '--no-renames', '-z', 'HEAD^1', 'HEAD').split('\0').filter(Boolean);
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const selected = select(pullRequestFiles(process.env.PR_HEAD_SHA));
  const output = selected ? JSON.stringify(selected) : '';
  const summary = selected
    ? `Matched ${selected.matched} test inputs. Checks: report integrity${['drivers', 'fixtures', 'model', 'native', 'probes'].filter(group => selected[group]).map(group => `, ${group}`).join('')}.`
    : 'No test input changed. No test infrastructure runner requested.';
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Test infrastructure\n\n${summary}\n`);
  appendFileSync(process.env.GITHUB_OUTPUT, `selection=${output}\n`);
}
