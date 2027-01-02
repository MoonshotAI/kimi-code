import { visibleWidth } from '@moonshot-ai/pi-tui';
import { afterEach, describe, expect, it } from 'vitest';

import { mcpStatusReportParts } from '#/tui/components/messages/mcp-status-panel';
import { styledPanelLine } from '#/tui/components/messages/usage-panel';
import { setLocale } from '#/tui/i18n';

function strip(text: string): string {
  return text.replaceAll(/\[[0-9;]*m/g, '');
}

afterEach(() => {
  setLocale('en');
});

describe('mcpStatusReportParts', () => {
  it('lines the columns up when the titles and states are Chinese', () => {
    setLocale('zh');
    const [, titles, ...rows] = mcpStatusReportParts({
      servers: [
        { name: 'docs', transport: 'http', status: 'connected', toolCount: 3 },
        { name: 'search', transport: 'stdio', status: 'failed', toolCount: 0 },
        { name: 'mail', transport: 'http', status: 'needs-auth', toolCount: 0 },
      ],
    })
      .map(styledPanelLine)
      .map(strip);
    const columns = (line: string, cells: readonly string[]) =>
      cells.map((cell) => visibleWidth(line.slice(0, line.indexOf(cell))));
    const row = (name: string) => rows.find((line) => line.includes(name))!;

    const expected = columns(titles!, ['名称', '状态', '传输方式', '工具']);
    expect(columns(row('search'), ['search', '失败', 'stdio', '0 个工具'])).toEqual(expected);
    expect(columns(row('mail'), ['mail', '需要授权', 'http', '0 个工具'])).toEqual(expected);
    expect(columns(row('docs'), ['docs', '已连接', 'http', '3 个工具'])).toEqual(expected);
  });

  it('folds a multi-line server error onto one row so the panel box stays intact', () => {
    const lines = mcpStatusReportParts({
      servers: [
        {
          name: 'ghidra',
          transport: 'stdio',
          status: 'failed',
          toolCount: 0,
          error:
            'MCP error -32000: Connection closed\nstderr: usage: bridge_mcp_ghidra.py [-h] [--mcp-host MCP_HOST]',
        },
      ],
    }).map(styledPanelLine).map(strip);

    for (const line of lines) {
      expect(line).not.toContain('\n');
    }

    const errorLine = lines.find((line) => line.includes('error:'));
    expect(errorLine).toContain(
      'MCP error -32000: Connection closed stderr: usage: bridge_mcp_ghidra.py [-h] [--mcp-host MCP_HOST]',
    );
  });

  it('trims and keeps a single-line error intact', () => {
    const lines = mcpStatusReportParts({
      servers: [
        {
          name: 'ida',
          transport: 'http',
          status: 'failed',
          toolCount: 0,
          error: '  fetch failed  ',
        },
      ],
    }).map(styledPanelLine).map(strip);

    const errorLine = lines.find((line) => line.includes('error:'));
    expect(errorLine).toContain('error: fetch failed');
  });
});
