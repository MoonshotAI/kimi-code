import type { AgentInfo } from './agent-record-types';

export interface AgentNode extends AgentInfo {
  children: AgentNode[];
}

export function buildAgentTree(agents: ReadonlyArray<AgentInfo>): AgentNode[] {
  const byId = new Map<string, AgentNode>();
  for (const a of agents) byId.set(a.agentId, { ...a, children: [] });

  // A self-parent, or a parent cycle, would attach every node of the cycle
  // under another node of the same cycle: none of them ever reaches `roots`,
  // so the whole cycle (and everything under it) silently disappears from the
  // tree. Keep only resolvable, non-self parent links, then demote any node
  // that is still part of a cycle to a root.
  const parentOf = new Map<string, string>();
  for (const node of byId.values()) {
    const parent = node.parentAgentId;
    if (parent === null || parent === node.agentId || !byId.has(parent)) continue;
    parentOf.set(node.agentId, parent);
  }

  const roots: AgentNode[] = [];
  for (const node of byId.values()) {
    const parent = parentOf.get(node.agentId);
    if (parent !== undefined && !inParentCycle(node.agentId, parentOf)) {
      byId.get(parent)!.children.push(node);
    } else {
      roots.push(node);
    }
  }
  for (const node of byId.values()) {
    node.children.sort(sortAgents);
  }
  return roots.sort(sortAgents);
}

/** True when `id` is itself a member of a cycle in the parent chain (a node
 *  whose walk up the parents comes back to `id`). A node that merely leads
 *  into a cycle it is not part of is not a member. */
function inParentCycle(id: string, parentOf: Map<string, string>): boolean {
  const seen = new Set<string>([id]);
  let current = parentOf.get(id);
  while (current !== undefined) {
    if (current === id) return true;
    if (seen.has(current)) return false;
    seen.add(current);
    current = parentOf.get(current);
  }
  return false;
}

function sortAgents(a: AgentNode, b: AgentNode): number {
  return compareAgentIds(a.agentId, b.agentId);
}

export function compareAgentIds(a: string, b: string): number {
  if (a === b) return 0;
  if (a === 'main') return -1;
  if (b === 'main') return 1;
  const na = /^agent-(\d+)$/.exec(a);
  const nb = /^agent-(\d+)$/.exec(b);
  if (na && nb) return Number(na[1]) - Number(nb[1]);
  if (na) return -1;
  if (nb) return 1;
  return a.localeCompare(b);
}
