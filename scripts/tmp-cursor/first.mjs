import { readFileSync } from 'node:fs';
const [side, mode, file] = process.argv.slice(2);
const rows = readFileSync(file, 'utf8').split('\n').filter((l) => l.includes('TMPFIRST {')).map((l) => JSON.parse(l.slice(l.indexOf('TMPFIRST {') + 9)));
const mid = (v) => { const s = v.filter((x) => x !== null).sort((a, b) => a - b); return s.length === 0 ? 'none' : `${(s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2} [${s[0]}-${s.at(-1)}]`; };
const count = (v) => Object.entries(v.reduce((o, x) => ({ ...o, [x]: (o[x] ?? 0) + 1 }), {})).map(([k, n]) => `${k}:${n}`).join('/');
for (const kind of ['menu', 'toast']) for (let i = 0; i < 3; i++) {
  const all = rows.map((r) => r[kind][i]);
  console.log(`FIRST ${side} ${mode} ${kind}#${i + 1} n=${all.length} shown=${all.filter((x) => x.ms !== null && x.visible).length} ms=${mid(all.map((x) => x.ms))} focusWhileShown=${count(all.map((x) => x.focused))} hiddenAfter=${all.filter((x) => !x.after).length} focusAfter=${count(all.map((x) => x.afterFocused))}`);
}
console.log(`FIRSTRAW ${side} ${mode} loadedAtStart=${rows.map((r) => r.loadedAtStart).join(',')} attachedAtStart=${rows.map((r) => Number(r.initial.menu.attached) + Number(r.initial.toast.attached)).join(',')} focus=${count(rows.map((r) => r.focus))} menu1=${rows.map((r) => r.menu[0].ms).join(',')} toast1=${rows.map((r) => r.toast[0].ms).join(',')}`);
