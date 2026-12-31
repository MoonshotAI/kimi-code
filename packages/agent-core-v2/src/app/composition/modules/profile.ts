import { ScopeActivation } from '#/_base/di/scope';
import type { CompositionModule } from '#/app/composition/module';
import { IFileEditService } from '#/app/edit/fileEdit';
import { FileEditService } from '#/app/edit/fileEditService';
import { IFileService } from '#/app/file/fileService';
import { FileServiceImpl } from '#/app/file/fileServiceImpl';

export function profileModule(): CompositionModule {
  return {
    name: 'profile',
    app: (add) => {
      add(IFileService, FileServiceImpl, ScopeActivation.OnScopeCreated, 'file');
      add(IFileEditService, FileEditService, ScopeActivation.OnScopeCreated, 'edit');
    },
  };
}
