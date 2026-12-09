import { parseSpecTaskGraph } from './specTaskGraph';

export interface SpecAcceptanceIssue {
  readonly taskId: string;
  readonly message: string;
}

export interface SpecAcceptanceOptions {
  readonly ledgerV1?: boolean;
}

const TASK_HEADING = /^###\s+(T[0-9][\w.-]*)\b/;
const REQUIREMENT_HEADING = /^###\s+(R[0-9][\w.-]*)\b/;
const ANY_HEADING = /^#{1,3}\s+/;
const FIELD = /^\s*(?:[-*]\s*)?(verify|pass|evidence|report|covers)\s*:\s*(.*)$/i;
const GENERIC = new Set([
  'correct',
  'works',
  'work',
  'looks good',
  'tests pass',
  'test passes',
  'ok',
  'done',
  '正常',
  '没问题',
  '可以',
  '正确',
]);

interface TaskSection {
  readonly id: string;
  readonly body: string;
}

export function validateSpecAcceptance(
  tasksMarkdown: string,
  requirementsMarkdown?: string,
  options: SpecAcceptanceOptions = {},
): readonly SpecAcceptanceIssue[] {
  const issues: SpecAcceptanceIssue[] = [];
  const sections = taskSections(tasksMarkdown);
  if (sections.length === 0) {
    return [{ taskId: '(tasks)', message: 'tasks.md must contain at least one "### T..." task heading' }];
  }

  const covered = new Set<string>();
  for (const section of sections) {
    const fields = parseFields(section.body);
    for (const required of ['covers', 'verify', 'pass', 'evidence', 'report'] as const) {
      const value = fields.get(required);
      if (value === undefined || value.trim().length === 0) {
        issues.push({ taskId: section.id, message: `missing or empty ${fieldLabel(required)}: line` });
        continue;
      }
      if (required !== 'covers' && isGeneric(value)) {
        issues.push({
          taskId: section.id,
          message: `${fieldLabel(required)}: is too vague to verify`,
        });
      }
    }
    const covers = fields.get('covers')?.trim() ?? '';
    const coverIds = covers.match(/R[0-9][\w.-]*/g) ?? [];
    for (const id of coverIds) covered.add(id);
    if (/^none\b/i.test(covers)) {
      const reason = covers.replace(/^none\b/i, '').trim();
      if (reason.length === 0) {
        issues.push({
          taskId: section.id,
          message: 'Covers: none needs a reason',
        });
      }
    }
    const verify = fields.get('verify')?.trim() ?? '';
    if (/^manual\b/i.test(verify) && !hasInspectableTarget(verify)) {
      issues.push({
        taskId: section.id,
        message: 'Verify: manual needs a concrete artifact path or inspection step',
      });
    }
  }

  if (requirementsMarkdown !== undefined) {
    const requirementIds = new Set(
      requirementsMarkdown
        .split('\n')
        .map((line) => REQUIREMENT_HEADING.exec(line)?.[1])
        .filter((id): id is string => id !== undefined),
    );
    for (const id of requirementIds) {
      if (!covered.has(id)) {
        issues.push({ taskId: '(tasks)', message: `requirement ${id} is not covered by any task Covers: line` });
      }
    }
  }

  const graph = parseSpecTaskGraph(tasksMarkdown, { ledgerV1: options.ledgerV1 });
  for (const message of graph.errors) {
    issues.push({ taskId: taskIdFromMessage(message), message });
  }

  return issues;
}

function taskIdFromMessage(message: string): string {
  return /^(T[0-9][\w.-]*):/.exec(message)?.[1] ?? '(tasks)';
}

function taskSections(markdown: string): readonly TaskSection[] {
  const lines = markdown.split('\n');
  const sections: TaskSection[] = [];
  let current: { id: string; lines: string[] } | undefined;
  for (const line of lines) {
    const task = TASK_HEADING.exec(line);
    if (task?.[1] !== undefined) {
      if (current !== undefined) sections.push({ id: current.id, body: current.lines.join('\n') });
      current = { id: task[1], lines: [] };
      continue;
    }
    if (current !== undefined && ANY_HEADING.test(line)) {
      sections.push({ id: current.id, body: current.lines.join('\n') });
      current = undefined;
      continue;
    }
    current?.lines.push(line);
  }
  if (current !== undefined) sections.push({ id: current.id, body: current.lines.join('\n') });
  return sections;
}

function parseFields(body: string): ReadonlyMap<string, string> {
  const fields = new Map<string, string>();
  for (const line of body.split('\n')) {
    const match = FIELD.exec(line);
    if (match?.[1] !== undefined) {
      fields.set(match[1].toLowerCase(), match[2] ?? '');
    }
  }
  return fields;
}

function isGeneric(value: string): boolean {
  const normalized = value.trim().toLowerCase().replace(/[.!。！]+$/, '');
  return normalized.length < 4 || GENERIC.has(normalized);
}

function hasInspectableTarget(value: string): boolean {
  return /[/\\.:]|screenshot|png|jpe?g|log|报告|截图|文件|路径/i.test(value);
}

function fieldLabel(field: string): string {
  switch (field) {
    case 'covers':
      return 'Covers:';
    case 'verify':
      return 'Verify:';
    case 'pass':
      return 'Pass:';
    case 'evidence':
      return 'Evidence:';
    case 'report':
      return 'Report:';
    default:
      return field;
  }
}