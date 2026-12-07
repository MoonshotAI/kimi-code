import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';
import { registerFeature } from '#/features/featureRegistry';

import { ISessionExportService } from './sessionExport';
import { SessionExportService } from './sessionExportService';

export class SessionExportFeature extends Feature {
  static override readonly name = 'sessionExport';

  constructor() {
    super();
    this.contributeService(
      LifecycleScope.App,
      ISessionExportService,
      SessionExportService,
    );
  }
}

registerFeature(SessionExportFeature);
