import { getClientApi } from '@moonshot-ai/app-client/client';
import { createLinkTitleResolver } from '@moonshot-ai/app-composer/features/link';

export const resolveComposerLinkTitle = createLinkTitleResolver(async (href) => {
  const metadata = await getClientApi().getUrlMetadata(href);
  return metadata.title;
});
