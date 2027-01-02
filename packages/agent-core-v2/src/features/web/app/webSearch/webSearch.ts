import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';

import type { WebSearchProvider } from '#/features/web/tools/web-search/web-search';

export type { WebSearchProvider, WebSearchResult } from '#/features/web/tools/web-search/web-search';

export interface IWebSearchProviderService {
  readonly _serviceBrand: undefined;

  getWebSearchProvider(modelAlias?: string): WebSearchProvider | undefined;
  hasWebSearchProvider(modelAlias?: string): boolean;
}

export const IWebSearchProviderService: ServiceIdentifier<IWebSearchProviderService> =
  createDecorator<IWebSearchProviderService>('webSearchProviderService');
