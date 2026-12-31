import { ScopeActivation } from '#/_base/di/instantiation';
import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';

import { IFileEditService } from './app/fileEdit';
import { FileEditService } from './app/fileEditService';
import { IEditTool } from './tools/edit';
import { EditTool } from './tools/editTool';

export class EditFeature extends Feature {
  static override readonly name = 'edit';

  constructor() {
    super();
    this.contributeService(LifecycleScope.App, IFileEditService, FileEditService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeTool(IEditTool, EditTool, {
      name: 'Edit',
      domain: 'edit',
      requiredEnvironmentCapabilities: ['fs'],
    });
  }
}
