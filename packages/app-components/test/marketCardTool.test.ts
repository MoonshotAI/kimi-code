// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OpenMarketCardKey } from '@moonshot-ai/app-client/contracts';
import type { ChatTurn, ToolCall } from '@moonshot-ai/app-core/client/types';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import { resolveToolRenderer } from '../src/chat/tool-calls/toolRegistry';
import GenericTool from '../src/chat/tool-calls/GenericTool.vue';
import MarketCardTool from '../src/chat/tool-calls/MarketCardTool.vue';
import MarketCardArtifacts from '../src/chat/MarketCardArtifacts.vue';
import { iconStub } from './helpers/dom';

vi.mock('@moonshot-ai/app-markdown', () => ({ Markdown: {} }));

const reference = { kind: 'market_card', schema_version: 1, workspace_id: 'ws', card_id: '00000000-0000-4000-8000-000000000001', run_id: '00000000-0000-4000-8000-000000000002', title: 'Example' };

function tool(overrides: Partial<ToolCall> = {}): ToolCall {
  return { id: 'call', arg: '{}', name: 'CreateMarketCard', output: [JSON.stringify(reference)], status: 'ok', ...overrides };
}

function turn(overrides: Partial<ChatTurn> = {}): ChatTurn {
  return { id: 'turn', role: 'assistant', no: 1, text: '', ...overrides };
}

let app: App | undefined;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host.remove();
});

function mount(turns: ChatTurn[], open?: (workspaceId: string, cardId: string) => void): void {
  app = createApp({ render: () => h(MarketCardArtifacts, { turns }) });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.provide(IconResolverKey, iconStub);
  if (open) app.provide(OpenMarketCardKey, open);
  app.mount(host);
}

it.each(['CreateMarketCard', 'RefreshMarketCard'])('keeps failed and malformed restored %s output visible in the generic tool', (name) => {
  const value = tool({ name });
  expect(resolveToolRenderer(value)).toBe(MarketCardTool);
  expect(resolveToolRenderer({ ...value, status: 'error' })).toBe(GenericTool);
  expect(resolveToolRenderer({ ...value, output: ['rejected'] })).toBe(GenericTool);
});

it('summarizes saved cards across assistant turns and opens the last reference for each project and card', async () => {
  const open = vi.fn();
  mount([
    turn({ id: 'created', tools: [tool()] }),
    turn({ id: 'other-project', blocks: [{ kind: 'tool', tool: tool({ id: 'other', output: [JSON.stringify({ ...reference, workspace_id: 'other', title: 'Other project' })] }) }] }),
    turn({ id: 'refreshed', blocks: [{ kind: 'tool', tool: tool({ id: 'refresh', name: 'RefreshMarketCard', output: [JSON.stringify({ ...reference, run_id: '00000000-0000-4000-8000-000000000003', title: 'Latest title' })] }) }] }),
  ], open);
  await nextTick();

  const articles = [...host.querySelectorAll('article')];
  expect(articles.map((article) => article.getAttribute('aria-label'))).toEqual(['Other project', 'Latest title']);
  expect(articles.every((article) => article.textContent?.includes('行情卡'))).toBe(true);
  articles[0]!.querySelector<HTMLElement>('.ui-card')!.click();
  expect(open).not.toHaveBeenCalled();
  const buttons = [...host.querySelectorAll('button')];
  expect(buttons.map((button) => button.textContent?.trim())).toEqual(['在侧边打开', '在侧边打开']);
  buttons[0]!.click();
  buttons[1]!.click();
  expect(open.mock.calls).toEqual([['other', reference.card_id], ['ws', reference.card_id]]);
});

it('does not infer saved cards from prose, nonassistant turns, failed tools or noncanonical outputs', async () => {
  mount([
    turn({ id: 'prose', text: JSON.stringify(reference) }),
    turn({ id: 'user', role: 'user', tools: [tool()] }),
    turn({ id: 'failed', tools: [
      ...(['running', 'error', 'cancelled'] as const).map((status) => tool({ id: status, status })),
      tool({ id: 'spoofed', name: 'mcp__RefreshMarketCard' }),
      tool({ id: 'malformed', output: ['rejected'] }),
      tool({ id: 'incomplete', output: [JSON.stringify({ ...reference, run_id: null })] }),
    ] }),
  ], vi.fn());
  await nextTick();
  expect(host.querySelector('article')).toBeNull();
});

it('retains the saved card with a disabled action when no panel opener is available', async () => {
  mount([turn({ tools: [tool()] })]);
  await nextTick();
  expect(host.querySelector('article')?.textContent).toContain('Example');
  expect(host.querySelector('button')?.disabled).toBe(true);
});
