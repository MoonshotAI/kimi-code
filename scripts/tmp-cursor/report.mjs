import { readFileSync } from 'node:fs';
const [side, file] = process.argv.slice(2);
const rows = readFileSync(file, 'utf8').split('\n').filter((l) => l.includes('TMPPROBE {')).map((l) => JSON.parse(l.slice(l.indexOf('TMPPROBE {') + 9)));
const letters = (t) => t.replace(/[^a-z]/gi, '').length;
let complete = 0;
let loadedWhileTyping = 0;
let recovered = 0;
let toastComplete = 0;
let toastVisible = 0;
for (const r of rows) {
  const first = letters(r.typed.text);
  const second = letters(r.afterClick.text) - first;
  const during = r.navigations.filter((n) => { const at = Number(n.split(' ')[0]); return at > r.typed.from && at < r.typed.to; });
  const downs = r.log.filter((l) => l.includes('keydown')).length;
  if (first === 100) complete++;
  if (during.length > 0) loadedWhileTyping++;
  if (second === 26) recovered++;
  const third = letters(r.withToast.text) - first - second;
  if (third === 100) toastComplete++;
  if (r.toastShown === 'visible:true') toastVisible++;
  console.log(`KEYS ${side} got=${first}/100 afterClick=${second}/26 loads=${during.map((n) => `${Number(n.split(' ')[0]) - r.typed.from}ms:${n.includes('toast') ? 'toast' : n.includes('overlay') ? 'menu' : n.split(' ')[1]}`).join(',')} early=${r.early} newPages=${r.overlays.map((t) => t - r.typed.from).join(',')} keydowns=${downs} withToast=${third}/100 toast=${r.toastShown}`);
}
console.log(`KEYSUM ${side} runs=${rows.length} complete=${complete} loadedWhileTyping=${loadedWhileTyping} recoveredByClick=${recovered} completeWithToast=${toastComplete} toastVisible=${toastVisible}`);
