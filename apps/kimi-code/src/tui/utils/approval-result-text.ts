import type { ApprovalResponse } from '@moonshot-ai/kimi-code-sdk';

import { t } from '#/tui/i18n';

export function approvalResultText(
  action: string,
  result: Pick<ApprovalResponse, 'decision' | 'scope' | 'feedback'>,
): string {
  const parts: string[] = [];
  switch (result.decision) {
    case 'approved':
      parts.push(
        result.scope === 'session'
          ? t({ en: 'Approved for session: ', zh: '已在本次会话内批准：' })
          : t({ en: 'Approved: ', zh: '已批准：' }),
      );
      break;
    case 'rejected':
      parts.push(t({ en: 'Rejected: ', zh: '已拒绝：' }));
      break;
    case 'cancelled':
      parts.push(t({ en: 'Cancelled: ', zh: '已取消：' }));
      break;
  }
  parts.push(action);
  if (result.feedback !== undefined && result.feedback.length > 0) {
    parts.push(t({ en: ` — "${result.feedback}"`, zh: `（反馈：${result.feedback}）` }));
  }
  return parts.join('');
}
