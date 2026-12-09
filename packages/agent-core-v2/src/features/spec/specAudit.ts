import { parseSpecTaskGraph } from './run/specTaskGraph';
import type { SpecReferenceMatrix } from './specReferenceMatrix';

export interface SpecAuditFinding {
  readonly entity: string;
  readonly lifecycle: string;
  readonly exception: string;
  readonly message: string;
}

export interface SpecAuditResult {
  readonly findings: readonly SpecAuditFinding[];
  readonly report: string;
}

export function auditReferenceMatrix(
  matrix: SpecReferenceMatrix,
  tasksMarkdown: string,
): SpecAuditResult {
  const graph = parseSpecTaskGraph(tasksMarkdown);
  const covers = new Map(graph.nodes.map((node) => [node.id, new Set(node.covers)]));
  const findings: SpecAuditFinding[] = [];
  for (const cell of matrix.cells) {
    const label = `${cell.entity}/${cell.lifecycle}/${cell.exception}`;
    if (!cell.covered) {
      findings.push({ ...cell, message: `${label} is marked uncovered` });
      continue;
    }
    if (cell.taskIds.length === 0) {
      findings.push({ ...cell, message: `${label} has no task ids` });
      continue;
    }
    for (const taskId of cell.taskIds) {
      if (!covers.has(taskId)) {
        findings.push({ ...cell, message: `${label} names unknown task ${taskId}` });
        continue;
      }
      if ((covers.get(taskId)?.size ?? 0) === 0) {
        findings.push({ ...cell, message: `${label} task ${taskId} has no Covers:` });
      }
    }
  }
  return { findings, report: renderAudit(findings) };
}

export function mergeReferenceAudit(preflightReport: string, auditReport: string): string {
  if (auditReport.trim() === '') return preflightReport;
  if (preflightReport.includes('## Reference audit')) return preflightReport;
  return `${preflightReport.trimEnd()}\n\n${auditReport.trim()}\n`;
}

function renderAudit(findings: readonly SpecAuditFinding[]): string {
  const lines = ['## Reference audit'];
  if (findings.length === 0) {
    lines.push('', 'All reference cells are covered by task Covers: lines.');
    return lines.join('\n');
  }
  lines.push('');
  for (const finding of findings) {
    lines.push(`- [blocking] ${finding.message}`);
  }
  return lines.join('\n');
}
