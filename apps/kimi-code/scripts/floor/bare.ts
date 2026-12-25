import { Editor, ProcessTerminal, TuiMainScreen, type Component } from '@moonshot-ai/pi-tui';

const terminal = new ProcessTerminal();
const ui = new TuiMainScreen(terminal);
const plain = (text: string): string => text;
const editor = new Editor(ui, {
  borderColor: plain,
  selectList: { selectedPrefix: plain, selectedText: plain, description: plain, scrollInfo: plain, noMatch: plain },
});
const label: Component = { render: () => ['startup-cache-model testkit-model'], invalidate: () => {} };
const prompt: Component = {
  render: (width) => editor.render(width - 2).map((line, index) => (index === 1 ? `> ${line}` : `  ${line}`)),
  invalidate: () => { editor.invalidate(); },
  handleInput: (data) => {
    if (data === '\u0003') editor.setText('');
    else editor.handleInput(data);
  },
};
editor.onSubmit = (text) => {
  if (text !== '/exit') return;
  ui.stop();
  process.exit(0);
};
ui.addChild(label);
ui.addChild(prompt);
ui.setFocus(prompt);
ui.start();
