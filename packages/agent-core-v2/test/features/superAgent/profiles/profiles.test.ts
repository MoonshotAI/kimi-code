import { describe, expect, it } from 'bun:test';

import {
  ROUTER_PROFILE,
  SUPERAGENT_ROUTER_TOOLS,
} from '#/features/superAgent/profiles/routerProfile';
import {
  SUPERAGENT_WORKER_EXCLUDED_TOOLS,
  SUPERAGENT_WORKER_TOOLS,
  WORKER_PROFILE,
} from '#/features/superAgent/profiles/workerProfile';

const ROUTER_SIGNATURES = ['superagent router', 'SuperAgentRoute', 'mandate'];
const WORKER_SIGNATURES = ['superagent worker', 'mandate', 'SuperAgentReport', 'worktree'];

function render(profile: typeof ROUTER_PROFILE | typeof WORKER_PROFILE, context = {}) {
  return profile.renderSystemPrompt(context);
}

describe('superagent router profile', () => {
  it('carries only the routing tools', () => {
    expect(ROUTER_PROFILE.name).toBe('superagent-router');
    expect([...(ROUTER_PROFILE.tools ?? [])]).toEqual([...SUPERAGENT_ROUTER_TOOLS]);
    expect(SUPERAGENT_ROUTER_TOOLS).toEqual([
      'SuperAgentRoute',
      'SuperAgentStop',
      'SuperAgentRead',
      'TaskList',
      'NotifyUser',
    ]);
  });

  it('renders a read-only routing prompt', () => {
    const rendered = render(ROUTER_PROFILE, { cwd: '/repo' });
    expect(rendered.warnings).toBeUndefined();
    for (const signature of ROUTER_SIGNATURES) {
      expect(rendered.text.toLowerCase()).toContain(signature.toLowerCase());
    }
    expect(rendered.text).not.toContain('${');
  });

  it('keeps the routing-only and no-waiting rules in the prompt', () => {
    const text = render(ROUTER_PROFILE).text;
    expect(text).toContain('Your single responsibility');
    expect(text).toContain('How the work is done');
    expect(text).toContain('Do not wait for a person');
    expect(text).toContain('at most 30 words');
  });
});

describe('superagent worker profile', () => {
  const tools: readonly string[] = SUPERAGENT_WORKER_TOOLS;
  const excluded: readonly string[] = SUPERAGENT_WORKER_EXCLUDED_TOOLS;

  it('carries the coding tools plus the worker coordination tools', () => {
    expect(WORKER_PROFILE.name).toBe('superagent-worker');
    for (const tool of [
      'Bash',
      'Edit',
      'Read',
      'Write',
      'Grep',
      'TodoList',
      'SuperAgentReport',
      'SuperAgentReply',
      'SuperAgentHandback',
      'SuperAgentRead',
    ]) {
      expect(tools).toContain(tool);
    }
  });

  it('excludes every interactive, delegation and goal tool', () => {
    for (const tool of ['AskUserQuestion', 'ExitPlanMode', 'Agent', 'AgentSwarm', 'NotifyUser']) {
      expect(excluded).toContain(tool);
    }
    for (const tool of excluded) {
      expect(tools).not.toContain(tool);
    }
  });

  it('renders the mandate, report and delivery rules', () => {
    const rendered = render(WORKER_PROFILE, { cwd: '/repo/worktrees/x' });
    expect(rendered.warnings).toBeUndefined();
    for (const signature of WORKER_SIGNATURES) {
      expect(rendered.text.toLowerCase()).toContain(signature.toLowerCase());
    }
    expect(rendered.text).toContain('exactly one concrete question');
    expect(rendered.text).toContain('Do not merge');
    expect(rendered.text).toContain('SuperAgentHandback');
  });

  it('describes itself as owned by the superagent rather than spawnable', () => {
    expect(ROUTER_PROFILE.description ?? '').toContain('never spawned as a subagent');
    expect(WORKER_PROFILE.description ?? '').toContain('never spawned as a subagent');
  });
});
