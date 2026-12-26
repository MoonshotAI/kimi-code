import { readFileSync } from 'node:fs';
const [side, file] = process.argv.slice(2);
const rows = readFileSync(file, 'utf8').split('\n').filter((l) => l.includes('TMPPROBE {')).map((l) => JSON.parse(l.slice(l.indexOf('TMPPROBE {') + 9)));
const letters = (t) => t.replace(/[^a-z]/gi, '').length;
for (const r of rows) console.log(`EARLY ${side} got=${letters(r.typed.text)}/100 loadedAtStart=${r.early} newPages=${r.overlays.map((t) => t - r.typed.from).join(',')} toastShown=${r.toastState.shown} focused=${r.toastState.focused.slice(0, 60)}`);
console.log(`EARLYSUM ${side} runs=${rows.length} complete=${rows.filter((r) => letters(r.typed.text) === 100).length} toastShown=${rows.filter((r) => r.toastState.shown).length}`);
