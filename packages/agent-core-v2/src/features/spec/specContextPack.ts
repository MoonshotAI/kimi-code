import type { SpecTaskNode } from './run/specTaskGraph';

export interface SpecTaskVerdict {
  readonly ok: boolean;
  readonly reason: string;
  readonly missing: readonly string[];
}

export interface SpecTaskCardInput {
  readonly task: SpecTaskNode;
  readonly conventions?: string;
  readonly contracts?: string;
  readonly lastVerdict?: SpecTaskVerdict;
}

export function buildSpecTaskCard(input: SpecTaskCardInput): string {
  const { task } = input;
  const lines = [
    `# Task card ${task.id}`,
    '',
    `Covers: ${task.covers.join(', ') || 'none'}`,
    'Verify: required command and observed result',
    'Pass: task-specific acceptance conditions',
    'Evidence: command, exit code, file:line',
    'Report: verification.md section for this task',
    '',
    `Target-Files: ${task.targetFiles.join(', ') || 'none'}`,
    `Target-Tests: ${task.targetTests.join(', ') || 'none'}`,
    `Test-Command: ${task.testCommand ?? 'none'}`,
    `Data-Flow: ${task.dataFlow.join('; ') || 'none'}`,
    `Target-Symbol: ${task.targetSymbol ?? 'none'}`,
    `State-Transitions: ${task.stateTransitions.join('; ') || 'none'}`,
    `Edge-Cases: ${task.edgeCases.join('; ') || 'none'}`,
    `Depends: ${task.depends.join(', ') || 'none'}`,
  ];
  if (input.contracts !== undefined && input.contracts.trim() !== '') {
    lines.push('', '## Shared contracts', input.contracts.trim());
  }
  if (input.conventions !== undefined && input.conventions.trim() !== '') {
    lines.push('', '## Conventions', input.conventions.trim());
  }
  if (input.lastVerdict !== undefined && !input.lastVerdict.ok) {
    lines.push(
      '',
      '## Last verdict',
      input.lastVerdict.reason,
      ...input.lastVerdict.missing.map((item) => `- ${item}`),
    );
  }
  return lines.join('\n');
}
