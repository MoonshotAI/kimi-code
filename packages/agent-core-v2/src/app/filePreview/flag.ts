import { type FlagDefinitionInput, registerFlagDefinition } from '#/app/flag/flagRegistry';

export const DOCUMENT_PREVIEW_FLAG_ID = 'document_preview';
export const DOCUMENT_PREVIEW_FLAG_ENV = 'KIMI_CODE_EXPERIMENTAL_DOCUMENT_PREVIEW';

export const documentPreviewFlag: FlagDefinitionInput = {
  id: DOCUMENT_PREVIEW_FLAG_ID,
  title: 'Document preview',
  description: 'Keep file tabs and preview Office documents, PDF, CSV, images, audio, and video.',
  env: DOCUMENT_PREVIEW_FLAG_ENV,
  stages: {
    desktop: 'experimental',
    web: 'experimental',
  },
  effectTiming: 'immediate',
};

registerFlagDefinition(documentPreviewFlag);
