import { describe, expect, it } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import type { Translator } from '@moonshot-ai/app-core/contracts';
import { resolveWorkflowCommand } from '../src/lib/workflowCommand';

function translator(locale: 'en' | 'zh' = 'en'): Translator {
  const i18n = createKimiI18n({ locale });
  return (key, params) => (params === undefined ? i18n.global.t(key) : i18n.global.t(key, params));
}

describe('resolveWorkflowCommand', () => {
  it('shows the usage block with no arguments', () => {
    expect(resolveWorkflowCommand('   ', translator())).toEqual({
      kind: 'usage',
      title: 'Workflow',
      message: [
        'Usage:',
        '  /workflow list              — list available workflows',
        '  /workflow <name> [args...]  — run a workflow by name',
        '  /workflow status <runId>    — check status of a workflow run',
        '  /workflow cancel <runId>    — cancel a running workflow',
        '',
        'Example:',
        '/workflow deep-research "latest advances in RAG"',
      ].join('\n'),
    });
  });

  it('submits the list hint for `list`, case-insensitively', () => {
    for (const args of ['list', 'LIST', ' List ']) {
      expect(resolveWorkflowCommand(args, translator())).toEqual({
        kind: 'submit',
        prompt:
          'Use the Workflow tool to list all available built-in workflows. It will show their names, descriptions, and required parameters.',
      });
    }
  });

  it('submits the status and cancel hints with the run id', () => {
    expect(resolveWorkflowCommand('status run-42', translator())).toEqual({
      kind: 'submit',
      prompt: 'Use the Workflow tool to check the status of workflow run "run-42".',
    });
    expect(resolveWorkflowCommand('CANCEL run-42', translator())).toEqual({
      kind: 'submit',
      prompt: 'Use the Workflow tool to cancel workflow run "run-42".',
    });
  });

  it('treats status or cancel without a run id as a workflow name, like the TUI command', () => {
    expect(resolveWorkflowCommand('status   ', translator())).toEqual({
      kind: 'submit',
      prompt:
        'Use the Workflow tool to run the "status" workflow. Provide all required parameters from the workflow definition.',
    });
    expect(resolveWorkflowCommand('cancel \t', translator())).toEqual({
      kind: 'submit',
      prompt:
        'Use the Workflow tool to run the "cancel" workflow. Provide all required parameters from the workflow definition.',
    });
  });

  it('runs a named workflow and appends its arguments to the hint', () => {
    expect(resolveWorkflowCommand('deep-research', translator())).toEqual({
      kind: 'submit',
      prompt:
        'Use the Workflow tool to run the "deep-research" workflow. Provide all required parameters from the workflow definition.',
    });
    expect(resolveWorkflowCommand('deep-research "latest advances in RAG"  ', translator())).toEqual({
      kind: 'submit',
      prompt:
        'Use the Workflow tool to run the "deep-research" workflow. Provide all required parameters from the workflow definition. "latest advances in RAG"',
    });
  });

  it('renders the Chinese hints when the translator is Chinese', () => {
    expect(resolveWorkflowCommand('list', translator('zh'))).toEqual({
      kind: 'submit',
      prompt: '使用 Workflow 工具列出所有可用的内置工作流。它会显示名称、描述和必需的参数。',
    });
  });
});
