/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import { Event2 } from '#/app/event/event2';

export class PluginChanged extends Event2<{ readonly payload: Record<string, never> }> {
  static override readonly type = 'event.plugin.changed';
}
export interface PluginChanged {
  readonly payload: Record<string, never>;
}

export interface PluginChangedEvent {
  readonly type: 'event.plugin.changed';
}

export interface PluginModesChangedPayload {
  readonly sessionId: string;
  readonly pluginModes: readonly string[];
}

export class PluginModesChanged extends Event2<{ readonly payload: PluginModesChangedPayload }> {
  static override readonly type = 'event.plugin.modes_changed';
}
export interface PluginModesChanged {
  readonly payload: PluginModesChangedPayload;
}

export interface PluginModesChangedEvent {
  readonly type: 'event.plugin.modes_changed';
}
