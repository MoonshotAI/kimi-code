import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import { type NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';
import { textToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import { toInputJsonSchema } from '#/tool/input-schema';

import { ISessionProjectService } from '../projectSession';
import { IProjectStoreService } from '../projectStore';

export const ListModelsInputSchema = z.object({});

export type ListModelsInput = z.infer<typeof ListModelsInputSchema>;

export interface IListModelsTool extends NativeAgentTool<ListModelsInput> {
  readonly _serviceBrand: undefined;
}

export const IListModelsTool = createDecorator<IListModelsTool>('projectListModelsTool');

const DESCRIPTION =
  'List available LLM models, their display names, providers, capabilities, and supported thinking efforts so you can choose the best model and thinking intensity when creating or configuring Project Threads.';

export class ListModelsTool implements IListModelsTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'ListModels' as const;
  readonly description = DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(ListModelsInputSchema);

  constructor(
    @IProviderCatalogService private readonly providerCatalog: IProviderCatalogService,
    @IAgentLoopService private readonly loop: IAgentLoopService,
    @ISessionProjectService private readonly sessionProject: ISessionProjectService,
    @IProjectStoreService private readonly projectStore: IProjectStoreService,
  ) {}

  prepare(_ctx: ToolPrepareContext<ListModelsInput>): ToolPreparation<AgentToolPrepared> {
    return {
      type: 'execute',
      prepared: {
        description: 'Listing available models',
        concurrencySafe: true,
        approvalRule: this.name,
      },
    };
  }

  async execute(): Promise<ToolReturn> {
    const models = await this.providerCatalog.listModels();
    const projectId = this.sessionProject.projectId;
    const project = projectId !== undefined ? await this.projectStore.get(projectId) : undefined;
    const loopData = this.loop.data();

    const payload = {
      coordinator_model: loopData.modelAlias ?? null,
      coordinator_thinking: loopData.thinkingLevel ?? null,
      project_default_model: project?.defaultThreadModel ?? null,
      project_default_thinking: project?.defaultThreadThinking ?? null,
      models: models.map((item) => ({
        id: item.model,
        display_name: item.display_name ?? item.model,
        provider: item.provider,
        max_context_size: item.max_context_size,
        capabilities: item.capabilities ?? [],
        support_efforts: item.support_efforts ?? [],
        default_effort: item.default_effort ?? null,
      })),
    };
    return textToolReturn(JSON.stringify(payload, null, 2));
  }
}
