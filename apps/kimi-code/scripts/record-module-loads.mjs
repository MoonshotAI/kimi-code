import { writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

const target = process.env.KIMI_CODE_SMOKE_LOADS_FILE;
const requested = new Set();
const loaded = [];
const natives = [];

registerHooks({
  resolve(specifier, context, nextResolve) {
    requested.add(specifier);
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    loaded.push(url);
    return nextLoad(url, context);
  },
});

const dlopen = process.dlopen;
process.dlopen = function recordNativeAddon(module, filename, ...rest) {
  natives.push(filename);
  return dlopen.call(this, module, filename, ...rest);
};

process.on('exit', () => {
  if (target !== undefined) writeFileSync(target, JSON.stringify({ requested: [...requested], loaded, natives }));
});
