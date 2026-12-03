import { afterEach, beforeEach, describe, expect, it } from 'bun:test';

import { stripTerminalSequences } from '@moonshot-ai/pi-tui';

import { getLocale, setLocale } from '#/i18n';
import { buildAdvisorHeader } from '#/tui/components/messages/tool-renderers/advisor';
import type { ToolCallBlockData, ToolResultBlockData } from '#/tui/types';

function makeCall(description?: string): ToolCallBlockData {
  return {
    id: 'tc-1',
    name: 'advisor',
    args: {},
    description,
  };
}

describe('buildAdvisorHeader', () => {
  const previousLocale = getLocale();
  beforeEach(() => {
    setLocale('en');
  });
  afterEach(() => {
    setLocale(previousLocale);
  });

  it('ignores non-advisor tool calls', () => {
    expect(
      buildAdvisorHeader({
        toolCall: { id: '1', name: 'Read', args: {} },
        result: undefined,
        bullet: '• ',
        chip: '',
      }),
    ).toBeUndefined();
  });

  it('renders consulting header with extracted model alias while running', () => {
    const header = buildAdvisorHeader({
      toolCall: makeCall('Consulting advisor (opus)'),
      result: undefined,
      bullet: '• ',
      chip: '',
    });
    expect(header).toBeDefined();
    expect(stripTerminalSequences(header!)).toBe('• Consulting advisor (opus)');
  });

  it('renders consulted and failed headers once result arrives', () => {
    const doneResult: ToolResultBlockData = {
      tool_call_id: 'tc-1',
      output: '1. Keep changes minimal.',
    };
    const doneHeader = buildAdvisorHeader({
      toolCall: makeCall('Consulting advisor (opus)'),
      result: doneResult,
      bullet: '• ',
      chip: '',
    });
    expect(stripTerminalSequences(doneHeader!)).toBe('• Consulted advisor (opus)');

    const errorResult: ToolResultBlockData = {
      tool_call_id: 'tc-1',
      output: 'unavailable',
      is_error: true,
    };
    const errHeader = buildAdvisorHeader({
      toolCall: makeCall('Consulting advisor (opus)'),
      result: errorResult,
      bullet: '• ',
      chip: '',
    });
    expect(stripTerminalSequences(errHeader!)).toBe('• Advisor consultation failed (opus)');
  });
});
