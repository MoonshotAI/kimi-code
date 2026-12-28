import { formatApprovalReviewTitle } from '@moonshot-ai/kimi-code-sdk/lite';
import type {
  ApprovalRequest,
  ApprovalResponse,
  ToolInputDisplay,
} from '@moonshot-ai/kimi-code-sdk';

import {
  FILE_OPERATION_LABEL,
  type ApprovalPanelResponse,
} from '#/tui/components/dialogs/approval-panel';
import { goalStartOptions } from '#/tui/components/dialogs/goal-start-permission-prompt';
import { t, type LocalizedText } from '#/tui/i18n';
import type { ApprovalPanelChoice, ApprovalPanelData, DisplayBlock } from '#/tui/reverse-rpc/types';

const defaultApprovalChoices = (): ApprovalPanelChoice[] => [
  { label: t({ en: 'Approve once', zh: '批准一次' }), response: 'approved' },
  {
    label: t({ en: 'Approve for this session', zh: '本次会话内批准' }),
    response: 'approved_for_session',
  },
  { label: t({ en: 'Reject', zh: '拒绝' }), response: 'rejected' },
  {
    label: t({ en: 'Reject with feedback', zh: '拒绝并说明原因' }),
    response: 'rejected',
    requires_feedback: true,
  },
];

const planRejectChoices = (): ApprovalPanelChoice[] => [
  { label: t({ en: 'Reject', zh: '拒绝' }), response: 'rejected', selected_label: 'Reject' },
  {
    label: t({ en: 'Revise', zh: '要求修改' }),
    response: 'rejected',
    selected_label: 'Revise',
    requires_feedback: true,
  },
];

export function adaptApprovalRequest(event: ApprovalRequest): ApprovalPanelData {
  const resolved = resolveDisplay(event.toolName, event.display, event.action);
  return {
    id: event.toolCallId,
    tool_call_id: event.toolCallId,
    tool_name: event.toolName,
    action: event.action,
    description: resolved.description,
    display: event.approvalDetail === undefined
      ? resolved.blocks
      : [
          {
            type: 'review',
            title: reviewTitle(event.approvalDetail),
            detail: event.approvalDetail.reason,
          },
          ...resolved.blocks,
        ],
    choices: adaptChoices(event.toolName, event.display),
  };
}

function reviewTitle(detail: NonNullable<ApprovalRequest['approvalDetail']>): string | undefined {
  const title = formatApprovalReviewTitle(detail);
  return title === undefined ? undefined : t({ en: title, zh: '工具审批复核未完成' });
}

interface ResolvedDisplay {
  blocks: DisplayBlock[];
  description: string;
}

function resolveDisplay(
  toolName: string,
  display: ToolInputDisplay,
  action: string,
): ResolvedDisplay {
  if (display.kind === 'generic' && isRecord(display.detail)) {
    const extracted = extractFromArgs(toolName, display.detail);
    if (extracted !== null) return extracted;
  }
  return {
    blocks: adaptDisplay(display),
    description: describeApproval(display, action),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringField(detail: Record<string, unknown>, key: string): string | undefined {
  const value = detail[key];
  return typeof value === 'string' ? value : undefined;
}

function extractFromArgs(
  toolName: string,
  detail: Record<string, unknown>,
): ResolvedDisplay | null {
  const command = stringField(detail, 'command');
  if (command !== undefined) {
    const cwd = stringField(detail, 'cwd');
    const toolDescription = stringField(detail, 'description');
    const danger = detectDanger(command);
    const language = stringField(detail, 'language') ?? 'bash';
    return {
      blocks: [
        {
          type: 'shell',
          language,
          command,
          cwd,
          description: toolDescription,
          danger,
        },
      ],
      description: toolDescription ?? '',
    };
  }

  const oldString = stringField(detail, 'old_string');
  const newString = stringField(detail, 'new_string');
  if (oldString !== undefined && newString !== undefined) {
    const path = stringField(detail, 'file_path') ?? stringField(detail, 'path') ?? '';
    return {
      blocks: [{ type: 'diff', path, old_text: oldString, new_text: newString }],
      description: '',
    };
  }

  const filePath = stringField(detail, 'file_path') ?? stringField(detail, 'path');
  const content = stringField(detail, 'content');
  if (filePath !== undefined && content !== undefined) {
    return {
      blocks: [{ type: 'file_content', path: filePath, content }],
      description: '',
    };
  }

  const url = stringField(detail, 'url');
  if (url !== undefined) {
    const method = stringField(detail, 'method');
    return {
      blocks: [{ type: 'url_fetch', url, method }],
      description: '',
    };
  }

  const query = stringField(detail, 'query');
  if (query !== undefined) {
    return {
      blocks: [{ type: 'search', query }],
      description: '',
    };
  }

  const pattern = stringField(detail, 'pattern');
  if (pattern !== undefined) {
    const scope = stringField(detail, 'path');
    return {
      blocks: [{ type: 'search', query: pattern, scope }],
      description: '',
    };
  }

  if (filePath !== undefined) {
    const operation = inferFileOp(toolName);
    return {
      blocks: [{ type: 'file_op', operation, path: filePath }],
      description: '',
    };
  }

  return null;
}

function inferFileOp(toolName: string): 'read' | 'write' | 'edit' | 'glob' | 'grep' {
  const lower = toolName.toLowerCase();
  if (lower.includes('glob')) return 'glob';
  if (lower.includes('grep')) return 'grep';
  if (lower.includes('edit')) return 'edit';
  if (lower.includes('write')) return 'write';
  return 'read';
}

export function adaptPanelResponse(response: ApprovalPanelResponse): ApprovalResponse {
  if (response.response === 'approved_for_session') {
    return {
      decision: 'approved',
      scope: 'session',
      feedback: response.feedback,
      selectedLabel: response.selected_label,
    };
  }
  return {
    decision:
      response.response === 'approved'
        ? 'approved'
        : response.response === 'rejected'
          ? 'rejected'
          : 'cancelled',
    feedback: response.feedback,
    selectedLabel: response.selected_label,
  };
}

function describeApproval(display: ToolInputDisplay, action: string): string {
  switch (display.kind) {
    case 'plan_review':
      return '';
    case 'goal_start':
      return t({ en: 'Start a goal?', zh: '开始一个目标？' });
    case 'generic':
      if (typeof display.detail === 'string' && display.detail.length > 0) {
        return display.detail;
      }
      return display.summary ?? action;
    case 'command':
      return display.description ?? display.command ?? action;
    case 'diff':
      return t({ en: `edit ${display.path ?? ''}`, zh: `编辑 ${display.path ?? ''}` }).trim();
    case 'file_io':
      return t({
        en: `${display.operation ?? 'file'} ${display.path ?? ''}`,
        zh: `${display.operation === undefined ? '文件' : t(FILE_OPERATION_LABEL[display.operation])} ${
          display.path ?? ''
        }`,
      }).trim();
    case 'task_stop':
      return t({
        en: `stop task: ${display.task_description ?? display.task_id ?? ''}`,
        zh: `停止任务：${display.task_description ?? display.task_id ?? ''}`,
      }).trim();
    case 'agent_call':
      return t({
        en: `spawn ${display.agent_name ?? 'agent'}`,
        zh: display.agent_name === undefined ? '启动智能体' : `启动 ${display.agent_name}`,
      });
    case 'skill_call':
      return t({
        en: `invoke skill ${display.skill_name ?? ''}`,
        zh: `调用技能 ${display.skill_name ?? ''}`,
      }).trim();
    case 'url_fetch':
      return t({ en: `fetch ${display.url ?? ''}`, zh: `抓取 ${display.url ?? ''}` }).trim();
    case 'search':
      return t({ en: `search: ${display.query ?? ''}`, zh: `搜索：${display.query ?? ''}` }).trim();
    case 'todo_list':
      return t({
        en: `update todo list (${String(display.items?.length ?? 0)} items)`,
        zh: `更新待办列表（${String(display.items?.length ?? 0)} 项）`,
      });
    case 'task':
      return t({
        en: `${display.status ?? 'background'} task ${display.task_id ?? ''}: ${
          display.description ?? ''
        }`,
        zh: `${display.status === undefined ? '后台' : `${display.status} `}任务 ${
          display.task_id ?? ''
        }：${display.description ?? ''}`,
      }).trim();
    default:
      return action;
  }
}

const DANGER_PATTERNS: Array<{ pattern: RegExp; label: LocalizedText }> = [
  {
    pattern: /\brm\s+(-[a-zA-Z]*[rRfF][a-zA-Z]*|--recursive|--force)/i,
    label: { en: 'recursive delete', zh: '递归或强制删除' },
  },
  {
    pattern: /\bRemove-Item\b[^;|&]*?\s-(?:r|re|rec|recu|recur|recurs|recurse)(?=[\s:]|$)/i,
    label: { en: 'recursive delete', zh: '递归或强制删除' },
  },
  {
    pattern: /\b(?:rd|rmdir|del|erase)\b[^|;&]*?\s\/s(?:\s|$)/i,
    label: { en: 'recursive delete', zh: '递归或强制删除' },
  },
  { pattern: /\bsudo\b/i, label: { en: 'sudo', zh: '以管理员权限运行（sudo）' } },
  {
    pattern: /\b(curl|wget)\b[^|]*\|\s*(sh|bash|zsh)\b/i,
    label: { en: 'pipe to shell', zh: '下载后直接交给 shell 执行' },
  },
  { pattern: /\bdd\b[^|]*\bof=/i, label: { en: 'dd write', zh: '用 dd 写入' } },
  { pattern: /\bmkfs\b/i, label: { en: 'mkfs', zh: '格式化磁盘（mkfs）' } },
  {
    pattern: />\s*\/dev\/(sd|nvme|disk|hd)/i,
    label: { en: 'write to raw device', zh: '直接写入磁盘设备' },
  },
  {
    pattern: /\bchmod\s+-R?\s*777\b/i,
    label: { en: 'chmod 777', zh: '开放全部权限（chmod 777）' },
  },
  { pattern: /:\(\)\s*\{\s*:\|:&\s*\}/i, label: { en: 'fork bomb', zh: 'fork 炸弹' } },
];

function detectDanger(command: string): string | undefined {
  for (const { pattern, label } of DANGER_PATTERNS) {
    if (pattern.test(command)) return t(label);
  }
  return undefined;
}

function adaptDisplay(display: ToolInputDisplay): DisplayBlock[] {
  switch (display.kind) {
    case 'command': {
      const command = display.command ?? '';
      const danger = detectDanger(command);
      return [
        {
          type: 'shell',
          language: display.language ?? 'bash',
          command,
          cwd: display.cwd,
          description: display.description,
          danger,
        },
      ];
    }
    case 'diff':
      return [
        {
          type: 'diff',
          path: display.path ?? '',
          old_text: display.before ?? '',
          new_text: display.after ?? '',
        },
      ];
    case 'file_io': {
      const path = display.path ?? '';
      if (display.operation === 'write' && typeof display.content === 'string') {
        return [{ type: 'file_content', path, content: display.content }];
      }
      if (
        display.operation === 'edit' &&
        typeof display.before === 'string' &&
        typeof display.after === 'string'
      ) {
        return [{ type: 'diff', path, old_text: display.before, new_text: display.after }];
      }
      return [
        {
          type: 'file_op',
          operation: display.operation,
          path,
          detail: display.detail,
        },
      ];
    }
    case 'url_fetch':
      return [
        {
          type: 'url_fetch',
          url: display.url ?? '',
          method: display.method,
        },
      ];
    case 'search':
      return [
        {
          type: 'search',
          query: display.query ?? '',
          scope: display.scope,
        },
      ];
    case 'agent_call':
      return [
        {
          type: 'invocation',
          kind: 'agent',
          name: display.agent_name ?? '',
          description: display.prompt,
        },
      ];
    case 'skill_call':
      return [
        {
          type: 'invocation',
          kind: 'skill',
          name: display.skill_name ?? '',
          description: display.args,
        },
      ];
    case 'task_stop':
      return [
        {
          type: 'brief',
          text: t({
            en: `Stop task ${display.task_id ?? ''}: ${display.task_description ?? ''}`,
            zh: `停止任务 ${display.task_id ?? ''}：${display.task_description ?? ''}`,
          }),
        },
      ];
    case 'plan_review':
      return [];
    case 'goal_start': {
      const lines = [
        t({ en: `Start goal: ${display.objective}`, zh: `开始目标：${display.objective}` }),
      ];
      if (typeof display.completionCriterion === 'string' && display.completionCriterion.length > 0) {
        lines.push(
          t({
            en: `Done when: ${display.completionCriterion}`,
            zh: `完成条件：${display.completionCriterion}`,
          }),
        );
      }
      return [{ type: 'brief', text: lines.join('\n') }];
    }
    case 'generic':
      return [];
    case 'todo_list':
      return [];
    case 'task':
      return [];
    default:
      return [];
  }
}

function adaptChoices(toolName: string, display: ToolInputDisplay): ApprovalPanelChoice[] {
  if (toolName === 'ExitPlanMode' || display.kind === 'plan_review') {
    return adaptPlanReviewChoices(display);
  }
  if (display.kind === 'goal_start') {
    return adaptGoalStartChoices(display);
  }

  return defaultApprovalChoices().map((choice) => cloneChoice(choice));
}

function adaptGoalStartChoices(
  display: Extract<ToolInputDisplay, { kind: 'goal_start' }>,
): ApprovalPanelChoice[] {
  return goalStartOptions(display.mode).map((option) =>
    option.value === 'cancel'
      ? {
          label: option.label,
          response: 'cancelled',
          selected_label: 'cancel',
          description: option.description,
        }
      : {
          label: option.label,
          response: 'approved',
          selected_label: option.value,
          description: option.description,
        },
  );
}

function adaptPlanReviewChoices(display: ToolInputDisplay): ApprovalPanelChoice[] {
  const optionChoices =
    display.kind === 'plan_review' && display.options !== undefined && display.options.length >= 2
      ? display.options.map((option) => ({
          label: option.label,
          response: 'approved' as const,
          selected_label: option.label,
          description: option.description,
        }))
      : [
          {
            label: t({ en: 'Approve', zh: '批准' }),
            response: 'approved' as const,
            selected_label: 'Approve',
          },
        ];
  return [...optionChoices, ...planRejectChoices()].map((choice) => cloneChoice(choice));
}

function cloneChoice(choice: ApprovalPanelChoice): ApprovalPanelChoice {
  return { ...choice };
}
