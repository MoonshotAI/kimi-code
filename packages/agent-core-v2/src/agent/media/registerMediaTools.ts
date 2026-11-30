import type { ITelemetryService } from '#/app/telemetry/telemetry';
import type { ISessionMediaStore } from './sessionMediaStore';

import type { IDisposable } from '#/_base/di/lifecycle';
import type { WorkspaceConfig } from '#/tool/path-access';
import type { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import type { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { ReadMediaFileTool } from '#/agent/tools/read-media-file/readMediaFileTool';

export interface RegisterMediaToolsDeps {
  readonly attachmentStore: ISessionMediaStore;
  readonly environment: IAgentEnvironmentService;
  readonly workspace: WorkspaceConfig;
  readonly telemetry?: ITelemetryService;
}

export function registerMediaTools(
  toolRegistry: IAgentToolRegistryService,
  deps: RegisterMediaToolsDeps,
): IDisposable {
  return toolRegistry.register(
    new ReadMediaFileTool(deps.environment, deps.workspace, deps.attachmentStore, deps.telemetry),
  );
}
