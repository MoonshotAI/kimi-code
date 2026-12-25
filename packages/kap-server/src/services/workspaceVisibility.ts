import {
  IProjectAliases,
  IProjectService,
  isVisibleToClient,
  listedVisibility,
  type Scope,
  type VisibilityClientKind,
} from '@moonshot-ai/agent-core-v2';

export async function loadWorkspaceVisibility(
  core: Scope,
  clientKind?: VisibilityClientKind,
): Promise<{
  readonly roots: ReadonlyMap<string, string>;
  readonly registeredWorkspaceIds: ReadonlySet<string>;
  readonly visibleWorkspaceIds: ReadonlySet<string>;
}> {
  const workspaces = await core.accessor.get(IProjectService).list();
  const registeredWorkspaceIds = new Set(workspaces.map((workspace) => workspace.id));
  const visibleWorkspaceIds = new Set(
    workspaces
      .filter((workspace) => isVisibleToClient(listedVisibility(workspace), clientKind))
      .map((workspace) => workspace.id),
  );
  const aliases = core.accessor.get(IProjectAliases);
  const aliasIds = await Promise.all(
    workspaces.map((workspace) => aliases.resolveAliasIds(workspace.id)),
  );
  const roots = new Map(workspaces.map((workspace) => [workspace.id, workspace.root]));
  for (const [index, ids] of aliasIds.entries()) {
    const workspace = workspaces[index]!;
    for (const id of ids) {
      if (visibleWorkspaceIds.has(workspace.id)) visibleWorkspaceIds.add(id);
      if (!roots.has(id)) roots.set(id, workspace.root);
    }
  }
  return {
    roots,
    registeredWorkspaceIds,
    visibleWorkspaceIds,
  };
}

export async function workspaceRootOf(core: Scope, workspaceId: string): Promise<string | undefined> {
  const registered = await core.accessor.get(IProjectService).get(workspaceId);
  return registered?.root ?? (await loadWorkspaceVisibility(core)).roots.get(workspaceId);
}
