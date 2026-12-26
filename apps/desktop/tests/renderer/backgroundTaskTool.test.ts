import { h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/renderer/markdown', async () => {
  const vue = await import('vue');
  return {
    Markdown: vue.defineComponent({ name: 'Markdown', setup: () => () => vue.h('div') }),
  };
});

vi.mock('vue-i18n', async (importActual) => {
  const actual = await importActual<typeof import('vue-i18n')>();
  return {
    ...actual,
    useI18n: () => ({
      t: (key: string, named?: Record<string, unknown>) => (named ? `${key}(${JSON.stringify(named)})` : key),
      te: (key: string) => !key.endsWith('.mystery'),
    }),
  };
});

import { ToolCall } from '../../src/renderer/features';
import type { ToolCall as ToolCallData } from '../../src/renderer/core/client/types';

function tool(name: string, arg: object, output: string[]): ToolCallData {
  return { id: `call_${name}`, name, arg: JSON.stringify(arg), status: 'ok', output, defaultExpanded: true } as ToolCallData;
}

describe('background task tool strips', () => {
  it('falls back to raw values for unknown statuses and to raw output when unparsed', async () => {
    const stop = await renderToString(
      h(ToolCall as never, { tool: tool('TaskStop', { task_id: 'x' }, ['task_id: x\nstatus: mystery\nreason: r']) }),
    );
    expect(stop).toContain('mystery');
    const failed = await renderToString(
      h(ToolCall as never, { tool: tool('TaskStop', { task_id: 'x' }, ['Task not found: x']) }),
    );
    expect(failed).toContain('Task not found: x');
  });
});
