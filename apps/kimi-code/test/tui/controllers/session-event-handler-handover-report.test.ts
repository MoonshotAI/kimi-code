import { describe, expect, it, vi } from 'vitest';

import type { WarningEvent } from '@moonshot-ai/kimi-code-sdk';

import { SessionEventHandler } from '#/tui/controllers/session-event-handler';

function makeHarness() {
  const appendTranscriptEntry = vi.fn();
  const showStatus = vi.fn();
  const showNotice = vi.fn();
  const setAppState = vi.fn();
  const patchLivePane = vi.fn();
  const host = {
    appendTranscriptEntry,
    showStatus,
    showNotice,
    setAppState,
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
  return { handler, appendTranscriptEntry, showStatus, showNotice, setAppState, patchLivePane };
}

describe('handover structured report session warning rendering', () => {
  it('renders code-generated handover report as markdown in transcript without Warning prefix', () => {
    const { handler, appendTranscriptEntry, showStatus, setAppState, patchLivePane } = makeHarness();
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
    expect(setAppState).toHaveBeenCalledWith({ towerHandoverActive: false });
  });

  it('renders handover started warning as persistent notice card instead of warning toast', () => {
    const { handler, appendTranscriptEntry, showStatus, showNotice, setAppState } = makeHarness();
    handler.handleSessionWarning({
      type: 'warning',
      code: 'tower.handover_started',
      message: '截止 2031-01-01T08:00:00.000Z（约 8 小时），主控权限已切到 Never Ask。',
    });

    expect(showNotice).toHaveBeenCalledWith(
      '交接状态已开启（Handover active）',
      '截止 2031-01-01T08:00:00.000Z（约 8 小时），主控权限已切到 Never Ask。',
    );
    expect(setAppState).toHaveBeenCalledWith({ towerHandoverActive: true });
    expect(showStatus).not.toHaveBeenCalled();
    expect(appendTranscriptEntry).not.toHaveBeenCalled();
  });

  it('keeps ordinary warnings on the status toast path', () => {
    const { handler, appendTranscriptEntry, showStatus, showNotice, setAppState } = makeHarness();
    handler.handleSessionWarning({ type: 'warning', code: 'other', message: 'some warning' });
    expect(showStatus).toHaveBeenCalledWith('Warning: some warning', 'warning');
    expect(setAppState).not.toHaveBeenCalled();
    expect(showNotice).not.toHaveBeenCalled();
    expect(appendTranscriptEntry).not.toHaveBeenCalled();
  });
});
