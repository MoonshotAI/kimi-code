import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { changes } from './changes.mjs';
import { digest, git, read, sha } from './inventory.mjs';

export function expectedTree(queue, stage) {
  if (stage === 'A' || !queue.freeze.length) return git('rev-parse', (stage === 'A' ? queue.base : queue.checkout) + '^{tree}').trim();
  const dir = mkdtempSync(join(tmpdir(), 'old-test-index-'));
  const env = { ...process.env, GIT_INDEX_FILE: join(dir, 'index') };
  const run = (args, input) => execFileSync('git', ['--literal-pathspecs', ...args], { env, input, encoding: 'utf8' }).trim();
  try {
    run(['read-tree', queue.checkout]);
    run(['restore', '--staged', '--source=' + queue.base, '--pathspec-from-file=-', '--pathspec-file-nul'], queue.freeze.join('\0') + '\0');
    return run(['write-tree']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function checkoutStage(queue, stage, sandbox) {
  const { digest: signature, ...body } = queue;
  if (!['A', 'B', 'C'].includes(stage) || signature !== digest(body)) throw new Error('Unknown stage or corrupted plan');
  if (realpathSync(sandbox) !== realpathSync(git('rev-parse', '--show-toplevel').trim())) throw new Error('Use an isolated checkout');
  if (git('status', '--porcelain', '--untracked-files=normal').length) throw new Error('Only clean checkouts are allowed');
  const commit = sha('HEAD');
  if (commit !== (stage === 'A' ? queue.base : queue.checkout)) throw new Error('Wrong checkout');
  if (stage === 'B') {
    const diff = changes(queue);
    if (diff.fingerprint !== queue.fingerprint || digest(diff.freeze) !== digest(queue.freeze)) throw new Error('Untrusted inputs');
    if (diff.freeze.length) {
      execFileSync('git', ['--literal-pathspecs', 'restore', '--source=' + queue.base, '--staged', '--worktree',
        '--pathspec-from-file=-', '--pathspec-file-nul'], { input: diff.freeze.join('\0') + '\0' });
    }
    const frozen = new Set(diff.freeze);
    const applied = git('diff', '--cached', '--name-only', '--no-renames', '-z', queue.base, '--').split('\0').filter(Boolean);
    if (digest(applied) !== digest(diff.paths.filter(p => !frozen.has(p)))) throw new Error('Unexpected changes to the old suite');
    git('diff', '--quiet');
  }
  return { commit, stage, tree: git('write-tree').trim(), inventory: queue.inventory, plan: signature };
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [input, stage] = process.argv.slice(2);
  console.log(JSON.stringify(checkoutStage(read(input), stage, process.env.RECEIPT_SANDBOX)));
}
