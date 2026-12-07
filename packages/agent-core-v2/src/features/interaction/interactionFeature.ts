import { Feature } from '#/features/feature';
import { registerFeature } from '#/features/featureRegistry';

import { IAskUserQuestionTool } from './tools/ask-user-question/ask-user-question';
import { AskUserQuestionTool } from './tools/ask-user-question/askUserQuestionTool';

export class InteractionFeature extends Feature {
  static override readonly name = 'interaction';

  constructor() {
    super();
    this.contributeTool(IAskUserQuestionTool, AskUserQuestionTool, {
      name: 'AskUserQuestion',
      domain: 'questionTools',
    });
  }
}

registerFeature(InteractionFeature);
