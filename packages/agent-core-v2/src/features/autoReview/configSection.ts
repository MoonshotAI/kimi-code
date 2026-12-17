import { registerConfigSection } from '#/app/config/configSectionContributions';

import { AutoReviewConfigSchema } from './autoReviewConfig';

export { AutoReviewConfigSchema, type AutoReviewConfig } from './autoReviewConfig';

export const AUTO_REVIEW_SECTION = 'autoReview';

registerConfigSection(AUTO_REVIEW_SECTION, AutoReviewConfigSchema);
