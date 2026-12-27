import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { removeDirectory } from '@moonshot-ai/testkit/fixtures';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { getAgentProfileContributions } from '#/app/agentProfileCatalog/contribution';
import '#/features/plan/profile/plan';
import { HostProcessService } from '#/os/backends/node-local/hostProcessService';
import '#/session/agentLifecycle/profile/profiles';

import { installGitInProject } from '../../../environment/projectGit';

function profile(name: string) {
  const found = getAgentProfileContributions().find((p) => p.name === name);
  expect(found, `builtin profile "${name}" is registered`).toBeDefined();
  return found!;
}

describe('builtin agent profiles', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('allows TowerExec and its sandbox ops to execute under the default profile', () => {
    const agent = profile('agent');
    expect(agent.tools).toContain('TowerExec');
    for (const name of ['TowerInit', 'TowerPlan', 'TowerSpawn', 'TowerMerge', 'TowerRebase', 'TowerTeardown']) {
      expect(agent.tools).toContain(name);
    }
    expect(agent.tools).not.toContain('TowerComplete');
  });

  it('caps the default profile delegation at non-spawning profiles', () => {
    const agent = profile('agent');
    expect(agent.subagents).toEqual(['coder', 'explore', 'plan']);
  });

  it('keeps plan mode entry out of every builtin profile and plan review on the default one', () => {
    for (const builtin of getAgentProfileContributions()) {
      expect(builtin.tools ?? []).not.toContain('EnterPlanMode');
    }
    expect(profile('agent').tools).toContain('ExitPlanMode');
    expect(profile('coder').tools).not.toContain('ExitPlanMode');
  });

  it('uses read-only prompts for explore and plan without dynamic runtime sections', () => {
    const context = { cwd: '/work', agentsMd: 'SENTINEL_AGENTS_BODY' };
    const coderPrompt = profile('coder').renderSystemPrompt(context).text;
    expect(coderPrompt).toContain('# Coding');
    expect(coderPrompt).toContain('Before you call a change done');
    expect(coderPrompt).not.toContain('# Project information');
    expect(coderPrompt).not.toContain('SENTINEL_AGENTS_BODY');

    for (const name of ['explore', 'plan']) {
      const prompt = profile(name).renderSystemPrompt(context).text;
      expect(prompt).not.toContain('# Coding');
      expect(prompt).not.toContain('Before you call a change done');
      expect(prompt).toContain('distinguish confirmed findings from hypotheses');
      expect(prompt).not.toContain('# Project information');
      expect(prompt).not.toContain('SENTINEL_AGENTS_BODY');
    }
  });

  it('describes the repository to explore with the installed Git, even when the folder holds its own git.exe', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'explore-git-'));
    onTestFinished(() => removeDirectory(repo));
    execFileSync('git', ['init', '-q', '-b', 'review'], { cwd: repo });
    if (process.platform === 'win32') copyFileSync(join(process.env['SystemRoot']!, 'System32', 'hostname.exe'), join(repo, 'git.exe'));

    const prefix = await profile('explore').promptPrefix!({ cwd: repo, process: new HostProcessService(), environmentId: 'local' });

    expect(prefix).toContain('Branch: review');
  });

  it('describes the repository to explore with a Git that is installed inside it', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'explore-git-'));
    onTestFinished(() => removeDirectory(repo));
    execFileSync('git', ['init', '-q', '-b', 'review'], { cwd: repo });
    vi.stubEnv('PATH', installGitInProject(repo));

    const prefix = await profile('explore').promptPrefix!({ cwd: repo, process: new HostProcessService(), environmentId: 'local' });

    expect(prefix).toContain('Branch: review');
  });

  it('renders the explore subagent role once', () => {
    const prompt = profile('explore').renderSystemPrompt({}).text;

    expect(prompt.split('You are a subagent;')).toHaveLength(2);
  });
});
