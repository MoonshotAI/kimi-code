export const SPEC_TASK_FIELDS = [
  'covers',
  'verify',
  'pass',
  'evidence',
  'report',
  'target-files',
  'target-tests',
  'test-command',
  'data-flow',
  'target-symbol',
  'state-transitions',
  'edge-cases',
  'depends',
] as const;

const TASK_HEADING = /^###\s+(T[0-9][\w.-]*)\b/;
const ANY_HEADING = /^#{1,3}\s+/;
const FIELD = new RegExp(
  `^\\s*(?:[-*]\\s*)?(${SPEC_TASK_FIELDS.join('|')})\\s*:\\s*(.*)$`,
  'i',
);

export interface SpecTaskNode {
  readonly id: string;
  readonly covers: readonly string[];
  readonly targetFiles: readonly string[];
  readonly targetTests: readonly string[];
  readonly testCommand?: string;
  readonly dataFlow: readonly string[];
  readonly targetSymbol?: string;
  readonly stateTransitions: readonly string[];
  readonly edgeCases: readonly string[];
  readonly depends: readonly string[];
  readonly order: number;
}

export interface SpecTaskGraph {
  readonly nodes: readonly SpecTaskNode[];
  readonly order: readonly string[];
  readonly batches: readonly (readonly string[])[];
  readonly errors: readonly string[];
}

export interface SpecTaskGraphOptions {
  readonly ledgerV1?: boolean;
}

export function parseSpecTaskGraph(
  tasksMarkdown: string,
  options: SpecTaskGraphOptions = {},
): SpecTaskGraph {
  const sections = taskSections(tasksMarkdown);
  const errors: string[] = [];
  if (sections.length === 0) {
    return { nodes: [], order: [], batches: [], errors: ['tasks.md must contain at least one "### T..." task heading'] };
  }
  const seen = new Set<string>();
  const nodes: SpecTaskNode[] = [];
  for (const [index, section] of sections.entries()) {
    if (seen.has(section.id)) {
      errors.push(`${section.id}: duplicate task id`);
      continue;
    }
    seen.add(section.id);
    const fields = parseFields(section.body);
    const node: SpecTaskNode = {
      id: section.id,
      covers: list(fields.get('covers')),
      targetFiles: list(fields.get('target-files')),
      targetTests: list(fields.get('target-tests')),
      testCommand: nonEmpty(fields.get('test-command')),
      dataFlow: list(fields.get('data-flow')),
      targetSymbol: nonEmpty(fields.get('target-symbol')),
      stateTransitions: list(fields.get('state-transitions')),
      edgeCases: list(fields.get('edge-cases')),
      depends: list(fields.get('depends')).filter((id) => /^T[0-9][\w.-]*$/.test(id)),
      order: index,
    };
    if (options.ledgerV1 === true) {
      requireList(errors, node.id, 'Target-Files:', node.targetFiles);
      requireList(errors, node.id, 'Target-Tests:', node.targetTests);
      requireText(errors, node.id, 'Test-Command:', node.testCommand);
      requireList(errors, node.id, 'Data-Flow:', node.dataFlow);
      requireText(errors, node.id, 'Target-Symbol:', node.targetSymbol);
      requireList(errors, node.id, 'State-Transitions:', node.stateTransitions);
      if (node.edgeCases.length < 2) {
        errors.push(`${node.id}: Edge-Cases: needs at least two items`);
      }
    }
    nodes.push(node);
  }

  const ids = new Set(nodes.map((node) => node.id));
  for (const node of nodes) {
    for (const dependency of node.depends) {
      if (!ids.has(dependency)) errors.push(`${node.id}: Depends: references unknown ${dependency}`);
    }
  }

  const order = topologicalOrder(nodes, errors);
  const batches = batchOrder(nodes, order);
  return { nodes, order, batches, errors };
}

function taskSections(markdown: string): readonly { id: string; body: string }[] {
  const sections: { id: string; body: string }[] = [];
  let current: { id: string; lines: string[] } | undefined;
  for (const line of markdown.split('\n')) {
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
    if (match?.[1] !== undefined) fields.set(match[1].toLowerCase(), match[2] ?? '');
  }
  return fields;
}

function list(value: string | undefined): string[] {
  if (value === undefined) return [];
  return value
    .split(/[,;]/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed;
}

function requireList(errors: string[], id: string, label: string, values: readonly string[]): void {
  if (values.length === 0) errors.push(`${id}: missing or empty ${label}`);
}

function requireText(errors: string[], id: string, label: string, value: string | undefined): void {
  if (value === undefined) errors.push(`${id}: missing or empty ${label}`);
}

function topologicalOrder(nodes: readonly SpecTaskNode[], errors: string[]): string[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const indegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const node of nodes) {
    indegree.set(node.id, 0);
    dependents.set(node.id, []);
  }
  for (const node of nodes) {
    for (const dependency of node.depends) {
      if (!byId.has(dependency)) continue;
      indegree.set(node.id, (indegree.get(node.id) ?? 0) + 1);
      dependents.get(dependency)?.push(node.id);
    }
  }
  let ready = nodes
    .filter((node) => (indegree.get(node.id) ?? 0) === 0)
    .toSorted((a, b) => a.order - b.order);
  const order: string[] = [];
  while (ready.length > 0) {
    const node = ready.shift();
    if (node === undefined) break;
    order.push(node.id);
    for (const dependent of dependents.get(node.id) ?? []) {
      const next = (indegree.get(dependent) ?? 1) - 1;
      indegree.set(dependent, next);
      if (next === 0) {
        const target = byId.get(dependent);
        if (target !== undefined) {
          ready.push(target);
          ready = ready.toSorted((a, b) => a.order - b.order);
        }
      }
    }
  }
  if (order.length !== nodes.length) {
    const remaining = nodes.filter((node) => !order.includes(node.id)).map((node) => node.id);
    errors.push(`(tasks): Depends cycle detected: ${remaining.join(', ')}`);
  }
  return order;
}

function batchOrder(nodes: readonly SpecTaskNode[], order: readonly string[]): string[][] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const depth = new Map<string, number>();
  for (const id of order) {
    const node = byId.get(id);
    if (node === undefined) continue;
    let value = 0;
    for (const dependency of node.depends) {
      value = Math.max(value, (depth.get(dependency) ?? 0) + 1);
    }
    depth.set(id, value);
  }
  const layers = new Map<number, string[]>();
  for (const id of order) {
    const level = depth.get(id) ?? 0;
    const layer = layers.get(level) ?? [];
    layer.push(id);
    layers.set(level, layer);
  }
  const batches: string[][] = [];
  for (const level of [...layers.keys()].toSorted((a, b) => a - b)) {
    const layer = layers.get(level) ?? [];
    for (let index = 0; index < layer.length; index += 4) {
      batches.push(layer.slice(index, index + 4));
    }
  }
  return batches;
}
