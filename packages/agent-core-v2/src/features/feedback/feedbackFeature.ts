import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';
import { registerFeature } from '#/features/featureRegistry';

import { IFeedbackService } from './feedback';
import { FeedbackService } from './feedbackService';

export class FeedbackFeature extends Feature {
  static override readonly name = 'feedback';

  constructor() {
    super();
    this.contributeService(LifecycleScope.App, IFeedbackService, FeedbackService);
  }
}

registerFeature(FeedbackFeature);
