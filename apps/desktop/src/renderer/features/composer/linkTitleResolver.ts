import { getClientApi } from '../../client/client';
import { createLinkTitleResolver } from '../../editor/features/link';

export const resolveComposerLinkTitle = createLinkTitleResolver(async (href) => {
  const metadata = await getClientApi().getUrlMetadata(href);
  return metadata.title;
});
