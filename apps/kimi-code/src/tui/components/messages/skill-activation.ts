import type { SkillActivationTrigger } from '#/tui/types';
import { ActivationInvocationContainer } from './marker-row-dom';

export class SkillActivationComponent extends ActivationInvocationContainer {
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
