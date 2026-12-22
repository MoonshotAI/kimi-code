import type { GoalChange, GoalSnapshot } from '@moonshot-ai/kimi-code-sdk';
import { TuiDomScreen, type Component } from '@moonshot-ai/pi-tui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BannerComponent } from '#/tui/components/chrome/banner';
import { DeviceCodeBoxComponent } from '#/tui/components/chrome/device-code-box';
import { WelcomeComponent } from '#/tui/components/chrome/welcome';
import { CompactionComponent } from '#/tui/components/dialogs/compaction';
import { AgentSwarmProgressComponent } from '#/tui/components/messages/agent-swarm-progress';
import { BackgroundAgentStatusComponent } from '#/tui/components/messages/background-agent-status';
import { CronMessageComponent } from '#/tui/components/messages/cron-message';
import { buildGoalMarker } from '#/tui/components/messages/goal-markers';
import { GoalSetMessageComponent, GoalStatusMessageComponent } from '#/tui/components/messages/goal-panel';
import { PlanBoxComponent } from '#/tui/components/messages/plan-box';
import { SkillActivationComponent } from '#/tui/components/messages/skill-activation';
import { NoticeMessageComponent, StatusMessageComponent } from '#/tui/components/messages/status-message';
import { UserMessageComponent } from '#/tui/components/messages/user-message';
import { WorktreeProgressComponent } from '#/tui/components/messages/worktree-progress';
import { createMarkdownTheme } from '#/tui/theme/pi-tui-theme';
import { markTranscriptComponent } from '#/tui/utils/transcript-component-metadata';

import { parityAppState } from '../../../helpers/element-parity';
import { withMessages, type MessageScreen } from '../../../helpers/message-parity';

const TEXT = 'Move the report generator to the new storage API, 保持公开的输出不变, and remove the old client.';
const WIDTHS = Array.from({ length: 58 }, (_, index) => 5 + index);
const HEIGHTS = [10, 18];
const SCROLLED_WIDTHS = [26, 27, 44, 62];
const GOAL = {
  goalId: 'goal',
  objective: TEXT,
  completionCriterion: TEXT,
  status: 'active',
  turnsUsed: 3,
  tokensUsed: 1200,
  wallClockMs: 60_000,
  budget: { turnBudget: null, tokenBudget: null, wallClockBudgetMs: null },
} as GoalSnapshot;

function question(content: string): UserMessageComponent {
  const message = new UserMessageComponent(content);
  markTranscriptComponent(message, { id: content, kind: 'user', content, renderMode: 'plain' });
  return message;
}

function runningSwarm(): AgentSwarmProgressComponent {
  const swarm = new AgentSwarmProgressComponent({ description: 'Review', availableGridHeight: () => 6 });
  swarm.updateArgs({ description: 'Review', prompt_template: TEXT, items: ['first.ts', 'second.ts', 'third.ts'] });
  swarm.markInputComplete();
  swarm.registerSubagent({ agentId: 'agent', swarmIndex: 1 });
  swarm.markStarted('agent');
  return swarm;
}

function worktree(): WorktreeProgressComponent {
  const message = new WorktreeProgressComponent(() => {});
  message.update({ phase: 'entered', name: 'fix-login', sourceDir: '/srv/repo', sourceDirty: true });
  return message;
}

function compaction(): CompactionComponent {
  const message = new CompactionComponent(undefined, TEXT);
  message.markDone(120_000, 8_000, TEXT);
  return message;
}

function everyMessage(): Component[] {
  const blocked = { kind: 'lifecycle', status: 'blocked', reason: TEXT } as GoalChange;
  return [
    question('What changed?'),
    new WelcomeComponent(parityAppState()),
    new BannerComponent({ key: 'news', display: 'always', tag: 'New', mainText: TEXT, subText: TEXT }),
    new DeviceCodeBoxComponent({ title: 'Sign in', url: 'https://example.com/device', code: 'ABCD-EFGH' }),
    new StatusMessageComponent(TEXT),
    new NoticeMessageComponent('Session moved', TEXT),
    new SkillActivationComponent('review', TEXT),
    new CronMessageComponent(TEXT, { jobId: 'a1b2', cron: '0 9 * * *' }),
    new BackgroundAgentStatusComponent({ phase: 'failed', headline: 'coder agent failed', detail: TEXT }),
    worktree(),
    question('And the goal?'),
    new GoalSetMessageComponent(),
    new GoalStatusMessageComponent(GOAL),
    buildGoalMarker(blocked, false)!,
    compaction(),
    new PlanBoxComponent(`# Plan\n\n${TEXT}`, createMarkdownTheme(), '#4EC87E', '/srv/plan.md'),
    runningSwarm(),
  ];
}

async function shown({ state, vt }: MessageScreen): Promise<string> {
  state.ui.renderNow();
  await vt.flush();
  return vt.getViewport().join('\n');
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('messages in the transcript', () => {
  it('settle at every size, and stay as they are in the next frame', async () => {
    await withMessages(everyMessage(), async (screen) => {
      const { state, vt } = screen;
      const changed: string[] = [];
      for (const height of HEIGHTS) {
        for (const width of WIDTHS) {
          vt.resize(width, height);
          const first = await shown(screen);
          state.ui.requestRender();
          if ((await shown(screen)) !== first) changed.push(`${String(width)}x${String(height)}`);
        }
      }
      expect(changed).toEqual([]);
    });
  });

  it.each(SCROLLED_WIDTHS)('look the same on the way down and on the way up, %d columns', async (width) => {
    await withMessages(
      everyMessage(),
      async (screen) => {
        const { ui } = screen.state;
        if (!(ui instanceof TuiDomScreen)) throw new Error('not the new fullscreen');
        ui.scrollToTop();
        const down = [await shown(screen)];
        for (;;) {
          ui.scrollBy(1);
          const next = await shown(screen);
          if (next === down.at(-1)) break;
          down.push(next);
        }
        expect(down.length).toBeGreaterThan(50);
        const up: string[] = [];
        while (up.length < down.length) {
          up.push(await shown(screen));
          ui.scrollBy(-1);
        }
        expect(up.toReversed()).toEqual(down);
      },
      { width, height: 14 },
    );
  });
});
