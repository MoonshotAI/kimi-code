import { StateRegistry } from '#/_base/state/stateRegistry';

import { IAppStateService } from './appState';

export class AppStateService extends StateRegistry implements IAppStateService {
  declare readonly _serviceBrand: undefined;
  protected override readonly inspectScope = 'app';
}
