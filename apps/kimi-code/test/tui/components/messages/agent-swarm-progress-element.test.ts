import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentSwarmProgressComponent } from '#/tui/components/messages/agent-swarm-progress';
import { setRenderCacheEnabled } from '#/tui/utils/render-cache';

import { copyRows, settle } from '../../../helpers/element-parity';
import { expectMessagesDrawnAsLines, findOnScreen, withMessages } from '../../../helpers/message-parity';

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

const FRAME_MS = 80;
const PROMPT = 'Read {{item}} and list every caller that still uses the old order of the arguments.';

interface SwarmOptions {
  readonly gridHeight?: number;
  readonly requestRender?: () => void;
}

function swarm(items: number, { gridHeight, requestRender }: SwarmOptions = {}): AgentSwarmProgressComponent {
  const component = new AgentSwarmProgressComponent({
    description: 'Review changed files',
    ...(gridHeight === undefined ? {} : { availableGridHeight: () => gridHeight }),
    requestRender,
  });
  component.updateArgs({
    description: 'Review changed files',
    prompt_template: PROMPT,
    items: Array.from({ length: items }, (_, index) => `packages/core/src/module-${String(index + 1)}.ts`),
  });
  return component;
}

function started(items: number, options?: SwarmOptions): AgentSwarmProgressComponent {
  const component = swarm(items, options);
  component.markInputComplete();
  for (let index = 1; index <= items; index++) {
    component.registerSubagent({ agentId: `agent-${String(index)}`, swarmIndex: index });
    component.markStarted(`agent-${String(index)}`);
  }
  return component;
}

function work(component: AgentSwarmProgressComponent, agent: number, tools: number): void {
  const agentId = `agent-${String(agent)}`;
  for (let tool = 0; tool < tools; tool++) {
    component.recordToolCall({ agentId, toolCallId: `${agentId}-tool-${String(tool)}` });
  }
  component.appendModelDelta({ agentId, delta: `Reading the callers of module ${String(agent)}, 读取中\n` });
}

function pass(ms: number) {
  return (messages: readonly AgentSwarmProgressComponent[]) => {
    if (messages.length > 0) vi.advanceTimersByTime(ms / 2);
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  setRenderCacheEnabled(true);
  copies.length = 0;
});

describe('agent swarm progress element', () => {
  it('looks like its rendered lines while the call is still being written', async () => {
    await expectMessagesDrawnAsLines(
      () => {
        const empty = new AgentSwarmProgressComponent({ description: '' });
        const spinning = new AgentSwarmProgressComponent({ description: 'Review' });
        spinning.setActivitySpinnerText(() => '⠋ ');
        const streaming = new AgentSwarmProgressComponent({ description: 'Review' });
        const named = swarm(5);
        named.setModelDisplay('a-model-with-a-long-display-name');
        named.setEffortDisplay('high');
        return [empty, spinning, streaming, swarm(2), named];
      },
      {
        'with a part of the prompt': ([, , streaming]) => {
          streaming!.updateArgs({}, { streamingArguments: `{"description":"Review","prompt_template":"${PROMPT}` });
        },
        'with a part of the items': ([, , streaming]) => {
          streaming!.updateArgs(
            {},
            { streamingArguments: `{"prompt_template":"${PROMPT}","items":["src/first.ts","src/second.ts","src/th` },
          );
        },
        'with all input': (messages) => {
          for (const message of messages) message.markInputComplete();
        },
      },
    );
  }, 30_000);

  it.each([true, false])('looks like its rendered lines while agents work, render cache %s', async (cached) => {
    setRenderCacheEnabled(cached);
    await expectMessagesDrawnAsLines(
      () => [
        started(5),
        started(24, { gridHeight: 4 }),
        started(60, { gridHeight: 3 }),
        started(1),
        started(3, { gridHeight: 0 }),
      ],
      {
        'some work later': (messages) => {
          for (const message of messages) work(message, 1, 6);
          work(messages[0]!, 2, 14);
        },
        'one frame later': pass(FRAME_MS),
        'one second later': pass(1000),
        'with every outcome': (messages) => {
          for (const message of messages) message.markCompleted('agent-1', 'Two callers use the old order.\nSecond line');
          const [first, second] = messages;
          first!.markFailed('agent-2', 'The model did not answer in time, and the retry limit was reached');
          first!.markSuspended({ agentId: 'agent-3', reason: 'rate limit' });
          first!.markCancelled('agent-4');
          first!.markCompleted('agent-5');
          second!.markFailed('agent-2');
          second!.markCancelled('agent-3');
        },
        'while the bars fill': pass(200),
        'after the bars filled': pass(1000),
        'interrupted or failed': ([first, second, third, ...others]) => {
          first!.markActiveCancelled();
          second!.markSwarmFailed('Connection lost');
          for (const message of [third!, ...others]) message.markToolCallEnded();
        },
        'long after the end': pass(5000),
      },
    );
  }, 30_000);

  it('follows the spinner of the activity line and the height left for the grid', async () => {
    let frame = '⠋ ';
    let gridHeight = 30;
    const component = new AgentSwarmProgressComponent({
      description: 'Review',
      availableGridHeight: () => gridHeight,
    });
    component.updateArgs({ prompt_template: PROMPT, items: Array.from({ length: 12 }, String) });
    component.setActivitySpinnerText(() => frame);
    component.markInputComplete();
    await withMessages([component], async (screen) => {
      const show = async (): Promise<string> => {
        screen.state.ui.requestRender();
        await settle(screen);
        return screen.vt.getViewport().join('\n');
      };
      expect(await show()).toContain('⠋  Working');
      frame = '⠙ ';
      expect(await show()).toContain('⠙  Working');
      expect(await show()).toContain('012 Queued');
      gridHeight = 2;
      expect(await show()).not.toContain('012 Queued');
    });
  });

  it('settles in one frame although the clock moves on while the frame is laid out', async () => {
    const component = started(3);
    await withMessages([component], async (screen) => {
      let now = Date.now();
      vi.spyOn(Date, 'now').mockImplementation(() => (now += 5));
      for (let agent = 1; agent <= 3; agent++) component.markCompleted(`agent-${String(agent)}`, 'done');
      screen.state.ui.requestRender();
      await settle(screen);
      expect(screen.vt.getViewport().join('\n')).toContain('✓ done');
    });
  });

  it('copies the header, the item texts and the results without rules, bars and marks', async () => {
    const component = started(2);
    component.markCompleted('agent-1', 'Two callers use the old order.');
    component.markFailed('agent-2', 'No answer');
    component.markToolCallEnded();
    await withMessages(
      [component],
      async (screen) => {
        expect(await copyRows(screen, copies, 'Agent Swarm', 'Completed.')).toBe(
          'Agent Swarm ─ Review changed files\n\n001 Two callers use the old order.\t002 No answer\n\nCompleted.',
        );
        expect(await findOnScreen(screen, 'old order')).toBe('1/1');
      },
      { width: 120 },
    );
  });
});
