import { readFileSync, writeFileSync } from 'node:fs';
const side = process.argv[2];
const T = 'apps/desktop/src/main/browser/browser-toast.ts'; const O = 'apps/desktop/src/main/browser/browser-overlay.ts';
const swap = (f, a, b) => { const s = readFileSync(f, 'utf8'); if (s.split(a).length !== 2) throw new Error(`not once: ${a}`); writeFileSync(f, s.replace(a, b)); };
if (side === 'attached') {
  swap(O, '  const entry: BrowserOverlayEntry = {\n    host,', '  windowViewStack(host).setOverlayView(browserOverlayView);\n  const entry: BrowserOverlayEntry = {\n    host,');
  swap(T, '    attached: false,', '    attached: true,'); swap(T, '  entries.push(entry);\n', '  entries.push(entry);\n  syncRegisteredViews(host);\n'); swap(T, '      focusOnNavigation: false,\n', '');
}
if (side === 'late-restore') swap(T, '    if (shouldRestore) restoreFocusFromToast(entry);\n    entry.view.setVisible(false);\n', '    entry.view.setVisible(false);\n    if (shouldRestore) restoreFocusFromToast(entry);\n');
