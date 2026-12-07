import { Feature } from '#/features/feature';
import { registerFeature } from '#/features/featureRegistry';

import { IDraftReviewService } from './draftReview';
import { DraftReviewService } from './draftReviewService';
import './reviewerProfile';

export class DraftReviewFeature extends Feature {
  static override readonly name = 'draftReview';

  constructor() {
    super();
    this.contributeAgentService(IDraftReviewService, DraftReviewService);
  }
}

registerFeature(DraftReviewFeature);