import { uiPreferences } from './core/lib';
import { uiPreferencesServerKey } from './api/config';

uiPreferences.bind(uiPreferencesServerKey());
