import { clearCredential, initServerAuth } from '../core/lib';

export function clearEmbeddedServerCredential(search: string): boolean {
  if (new URLSearchParams(search).get('kimi_embedded') !== '1') return false;
  initServerAuth();
  clearCredential();
  return true;
}
