import { describe, expect, it, vi } from 'vitest';

import type { WarningEvent } from '@moonshot-ai/kimi-code-sdk';

import { SessionEventHandler } from '#/tui/controllers/session-event-handler';

function makeHarness() {
  const appendTranscriptEntry = vi.fn();
  const showStatus = vi.fn();
  const patchLivePane = vi.fn();
  const host = {
    appendTranscriptEntry,
    showStatus,
    patchLivePane,
    streamingUI: {
      timeline: { outputEnded: vi.fn() },
      flushNow: vi.fn(),
      hasThinkingDraft: () => false,
      finalizeAssistantStream: vi.fn(),
    },
  };
  const handler = Object.create(SessionEventHandler.prototype) as {
    handleSessionWarning(event: WarningEvent): void;
  };
  Object.defineProperty(handler, 'host', { value: host, writable: true });
  return { handler, appendTranscriptEntry, showStatus, patchLivePane };
}

describe('handover structured report session warning rendering', () => {
  it('renders code-generated handover report as markdown in transcript without Warning prefix', () => {
    const { handler, appendTranscriptEntry, showStatus, patchLivePane } = makeHarness();
    handler.handleSessionWarning({
      type: 'warning',
      code: 'tower.handover_report',
      message: '<!-- handover-report -->\n## 交接班报告（代码生成）\n\n- `abc1234` feat: ship\n',
    });

    expect(showStatus).not.toHaveBeenCalled();
    expect(appendTranscriptEntry).toHaveBeenCalledOnce();
    const entry = appendTranscriptEntry.mock.calls[0]![0] as {
      kind: string;
      renderMode: string;
      content: string;
    };
    expect(entry.renderMode).toBe('markdown');
    expect(entry.content).toContain('## 交接班报告（代码生成）');
    expect(entry.content).not.toContain('<!-- handover-report -->');
    expect(entry.content).not.toContain('Warning:');
    expect(patchLivePane).toHaveBeenCalledWith({
      mode: 'idle',
      pendingApproval: null,
      pendingQuestion: null,
    });
  });

  it('keeps ordinary warnings on the status toast path', () => {
    const { handler, appendTranscriptEntry, showStatus } = makeHarness();
    handler.handleSessionWarning({ type: 'warning', code: 'other', message: 'some warning' });
    expect(showStatus).toHaveBeenCalledWith('Warning: some warning', 'warning');
    expect(appendTranscriptEntry).not.toHaveBeenCalled();
  });
});
