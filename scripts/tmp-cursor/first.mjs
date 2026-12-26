import { readFileSync } from 'node:fs';
const [side, mode, file] = process.argv.slice(2);
const rows = readFileSync(file, 'utf8').split('\n').filter((l) => l.includes('TMPFIRST {')).map((l) => JSON.parse(l.slice(l.indexOf('TMPFIRST {') + 9)));
const mid = (v) => { const s = v.filter((x) => x !== null).sort((a, b) => a - b); return s.length === 0 ? 'none' : `${(s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2} [${s[0]}-${s.at(-1)}]`; };
for (const kind of ['menu', 'toast']) {
  for (let i = 0; i < 3; i++) {
    const all = rows.map((r) => r[kind][i]);
    const n = (f) => all.filter(f).length;
    console.log(`FIRST ${side} ${mode} ${kind}#${i + 1} n=${all.length} shown=${n((x) => x.ms !== null)} ms=${mid(all.map((x) => x.ms))} pageFocus=${n((x) => x.overlayFocus)} hostFocus=${n((x) => x.hostFocus)} backInEditor=${n((x) => x.after.focus && x.after.inEditor)} hiddenAfter=${n((x) => x.hidden === 'hidden')}`);
  }
}
console.log(`FIRSTRAW ${side} ${mode} loadedAtStart=${rows.map((r) => r.loadedAtStart).join(',')} focus=${[...new Set(rows.map((r) => r.focus.join('>')))].join(' | ')} menu1=${rows.map((r) => r.menu[0].ms).join(',')} toast1=${rows.map((r) => r.toast[0].ms).join(',')}`);
