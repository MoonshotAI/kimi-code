import base from './tsdown.native.config';

const entry = process.env['FLOOR_ENTRY'];
if (entry === undefined || typeof base === 'function' || Array.isArray(base)) throw new Error('Set FLOOR_ENTRY');

export default {
  ...base,
  entry: [`./scripts/floor/${entry}.ts`],
  outDir: `dist-floor/${entry}`,
  outputOptions: { codeSplitting: false, entryFileNames: 'main.cjs' },
};
