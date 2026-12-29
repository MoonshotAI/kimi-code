import type { KimiProjectMeta, ProjectRoleModel } from './projectTypes';

/** The configured models of threads whose role lists none; the first entry is the default thread model. */
export function threadModelsOf(project: KimiProjectMeta | undefined): readonly ProjectRoleModel[] {
  if (project === undefined) return [];
  return project.defaultThreadModels.length > 0 ? project.defaultThreadModels : project.coordinatorModels;
}
