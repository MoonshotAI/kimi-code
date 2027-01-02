import type { BackgroundTaskInfo, BackgroundTaskStatus } from '@moonshot-ai/kimi-code-sdk';

import type { BackgroundAgentStatusData, BackgroundAgentStatusPhase } from '@/tui/types';

import { t, type LocalizedText } from '#/tui/i18n';

const MAX_DETAIL_LENGTH = 240;

export const USER_STOP_REASON = 'User initiated stop';

const SUBJECT: Record<BackgroundTaskInfo['kind'], LocalizedText> = {
  agent: { en: 'agent task', zh: '智能体任务' },
  question: { en: 'question task', zh: '提问任务' },
  process: { en: 'bash task', zh: 'Bash 任务' },
};

const PREDICATE: Record<BackgroundTaskStatus, LocalizedText> = {
  running: { en: ' started in background', zh: '已在后台启动' },
  completed: { en: ' completed in background', zh: '已在后台完成' },
  failed: { en: ' failed in background', zh: '在后台运行失败' },
  timed_out: { en: ' timed out', zh: '已超时' },
  killed: { en: ' stopped', zh: '已停止' },
  lost: { en: ' lost', zh: '已丢失' },
};

export function isBackgroundTaskStatus(value: unknown): value is BackgroundTaskStatus {
  return typeof value === 'string' && Object.hasOwn(PREDICATE, value);
}

export function stopReasonText(reason: string): string {
  return reason === USER_STOP_REASON ? t({ en: reason, zh: '手动停止' }) : reason;
}

function truncate(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const collapsed = value.trim().replaceAll(/\s+/g, ' ');
  if (collapsed.length === 0) return undefined;
  if (collapsed.length <= MAX_DETAIL_LENGTH) return collapsed;
  return `${collapsed.slice(0, MAX_DETAIL_LENGTH - 1)}…`;
}

export type BackgroundTaskTranscriptPhase = 'started' | 'updated' | 'terminal';

function phaseFromStatus(status: BackgroundTaskStatus): BackgroundAgentStatusPhase {
  switch (status) {
    case 'running':
      return 'started';
    case 'completed':
      return 'completed';
    case 'failed':
    case 'timed_out':
    case 'killed':
    case 'lost':
      return 'failed';
  }
}

function headlineFor(info: BackgroundTaskInfo): string {
  return `${t(SUBJECT[info.kind])}${t(PREDICATE[info.status])}`;
}

function detailFor(info: BackgroundTaskInfo): string | undefined {
  const parts: string[] = [];
  const description = truncate(info.description);
  if (description !== undefined) parts.push(description);

  if (info.status === 'completed' || info.status === 'failed') {
    if (info.kind === 'process' && info.exitCode !== null) {
      parts.push(t({ en: `exit ${info.exitCode}`, zh: `退出码 ${info.exitCode}` }));
    }
  }
  if (info.status === 'killed') {
    const reason = truncate(info.stopReason);
    parts.push(
      reason !== undefined
        ? t({ en: `stopped — ${reason}`, zh: `已停止：${stopReasonText(reason)}` })
        : t({ en: 'stopped', zh: '已停止' }),
    );
  }
  if (info.status === 'failed') {
    const reason = truncate(info.stopReason);
    if (reason !== undefined) parts.push(reason);
  }
  if (info.status === 'timed_out') parts.push(t({ en: 'timed out', zh: '超时' }));
  if (info.status === 'lost') {
    parts.push(t({ en: 'session restarted before completion', zh: '任务完成前会话已重启' }));
  }

  return parts.length > 0 ? parts.join(' · ') : undefined;
}

export function formatBackgroundTaskTranscript(
  info: BackgroundTaskInfo,
): BackgroundAgentStatusData {
  return {
    phase: phaseFromStatus(info.status),
    headline: headlineFor(info),
    detail: detailFor(info),
  };
}
