import { createDecorator } from '#/_base/di/instantiation';
import { Service } from '#/_base/di/service';
import { AgentToolContribution, type AgentToolContribution as AgentToolContributionRecord } from './toolContribution';

export interface IBuiltinToolAssemblyService {
  readonly _serviceBrand: undefined;
}

export const IBuiltinToolAssemblyService = createDecorator<IBuiltinToolAssemblyService>(
  'builtinToolAssemblyService',
);

export class BuiltinToolAssemblyService extends Service implements IBuiltinToolAssemblyService {
  declare readonly _serviceBrand: undefined;

  constructor(records: readonly AgentToolContributionRecord[] = []) {
    super();
    for (const record of records) {
      this.provide(AgentToolContribution, record);
    }
  }
}
