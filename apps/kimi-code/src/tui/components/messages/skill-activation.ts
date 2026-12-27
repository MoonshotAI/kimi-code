import type { SkillActivationTrigger } from '#/tui/types';

import { InvocationMessageComponent } from './invocation-message';

export class SkillActivationComponent extends InvocationMessageComponent {
  constructor(
    name: string,
    args: string | undefined,
    readonly trigger?: SkillActivationTrigger,
  ) {
    super('Activated skill: ', name, args);
  }

  get loadedByModel(): boolean {
    return this.trigger === 'model-tool';
  }
}
