import type { SpecVerificationItem } from './specVerifier';
import { parseSpecTaskGraph } from './specTaskGraph';

export function attachTaskDataFlow(
  items: readonly SpecVerificationItem[],
  tasksMarkdown: string,
): readonly SpecVerificationItem[] {
  const graph = parseSpecTaskGraph(tasksMarkdown);
  const dataFlow = new Map(
    graph.nodes.map((node) => [node.id, node.dataFlow.join('; ')]),
  );
  return items.map((item) => {
    if (item.kind !== 'task') return item;
    const value = dataFlow.get(item.id);
    return value === undefined || value === '' ? item : { ...item, dataFlow: value };
  });
}
