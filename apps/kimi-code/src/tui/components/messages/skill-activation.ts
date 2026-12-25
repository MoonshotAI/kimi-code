import { t } from '#/tui/i18n';
import type { SkillActivationTrigger } from '#/tui/types';

import { InvocationMessageComponent } from './invocation-message';

export class SkillActivationComponent extends InvocationMessageComponent {
  constructor(
    name: string,
    args: string | undefined,
    readonly trigger?: SkillActivationTrigger,
  ) {
    super(t({ en: 'Activated skill: ', zh: '已激活 Skill：' }), name, args);
  }

  get loadedByModel(): boolean {
    return this.trigger === 'model-tool';
  }
}
