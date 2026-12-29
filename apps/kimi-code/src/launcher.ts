import { getVersion } from './cli/version';
import { startCompileCache } from './native/compile-cache';

try {
  startCompileCache(getVersion());
} catch {}
void import(new URL('app.mjs', import.meta.url).href);
