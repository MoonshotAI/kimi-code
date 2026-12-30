import { describe, expect, it } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { formatMcpCompareMeta, mcpOverwriteItems, summarizeMcpConfig } from '../../../src/renderer/client/composables';
import type { AppMcpEntry } from '../../../src/renderer/core/api';

const existing: AppMcpEntry = {
  name: 'docs',
  source: 'custom',
  scope: 'global',
  transport: 'http',
  summary: 'https://old.example.com/mcp',
  enabled: true,
  editable: true,
  managed: false,
};

describe('mcpPresentation', () => {
  it('summarizes stdio and remote MCP configs for the comparison card', () => {
    expect(summarizeMcpConfig({ command: 'npx', args: ['-y', '@upstash/context7-mcp'] }, 'stdio'))
      .toBe('npx -y @upstash/context7-mcp');
    expect(summarizeMcpConfig({ url: 'https://global.example.com/mcp' }, 'http'))
      .toBe('https://global.example.com/mcp');
  });

  it('formats comparison rows with scope, source, transport, and endpoint in both locales', () => {
    const pairs = [{
      incoming: {
        name: 'docs',
        transport: 'http' as const,
        summary: summarizeMcpConfig({ url: 'https://global.example.com/mcp' }, 'http'),
      },
      existing,
    }];

    const zh = createKimiI18n({ locale: 'zh' }).global.t;
    expect(mcpOverwriteItems(pairs, zh)).toEqual([
      { label: '将添加', name: 'docs', meta: '全局｜自定义｜HTTP｜https://global.example.com/mcp', icon: 'mcp' },
      { label: '将被替换', name: 'docs', meta: '全局｜自定义｜HTTP｜https://old.example.com/mcp', icon: 'mcp' },
    ]);

    const en = createKimiI18n({ locale: 'en' }).global.t;
    expect(mcpOverwriteItems(pairs, en).map((item) => item.meta)).toEqual([
      'Global | Custom | HTTP | https://global.example.com/mcp',
      'Global | Custom | HTTP | https://old.example.com/mcp',
    ]);
  });

  it('falls back to scope and source when the replaced entry is not loaded', () => {
    const zh = createKimiI18n({ locale: 'zh' }).global.t;
    expect(formatMcpCompareMeta({}, zh)).toBe('全局｜自定义');
    expect(mcpOverwriteItems([{ incoming: { name: 'docs', transport: 'stdio', summary: '' } }], zh)[1]).toEqual({
      label: '将被替换',
      name: 'docs',
      meta: '全局｜自定义',
      icon: 'mcp',
    });
  });
});
