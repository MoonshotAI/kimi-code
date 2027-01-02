import { Event } from '#/_base/event';
import { ISessionToolPolicyGate } from './sessionToolPolicyGate';

export class NoopSessionToolPolicyGate implements ISessionToolPolicyGate {
  declare readonly _serviceBrand: undefined;

  readonly disabledTools: readonly string[] = [];
  readonly onDidChange = Event.None as Event<void>;
}
