import { ProcessTerminal, type Component } from '@moonshot-ai/pi-tui';

import { CustomEditor } from '#/tui/components/editor/custom-editor';
import { TuiRendererSession } from '#/tui/tui-renderer';

const session = new TuiRendererSession({ terminal: new ProcessTerminal(), initialMode: 'regular', copyOnSelect: true });
const { ui } = session;
const editor = new CustomEditor(ui, {});
const label: Component = { render: () => ['startup-cache-model testkit-model'], invalidate: () => {} };
editor.onCtrlC = () => { editor.setText(''); };
editor.onSubmit = (text) => {
  if (text !== '/exit') return;
  ui.stop();
  process.exit(0);
};
ui.addChild(label);
ui.addChild(editor);
ui.setFocus(editor);
ui.start();
