import { Editor, ProcessTerminal, TuiMainScreen, type Component } from '@moonshot-ai/pi-tui';

const PASTE_START = '\u001B[200~';
const terminal = new ProcessTerminal();
const ui = new TuiMainScreen(terminal);
const plain = (text: string): string => text;
const editor = new Editor(ui, {
  borderColor: plain,
  selectList: { selectedPrefix: plain, selectedText: plain, description: plain, scrollInfo: plain, noMatch: plain },
});
const held: string[] = [];
const label: Component = { render: () => ['startup-cache-model testkit-model'], invalidate: () => {} };
const prompt: Component = {
  render: (width) => editor.render(width - 2).map((line, index) => (index === 1 ? `> ${line}` : `  ${line}`)),
  invalidate: () => { editor.invalidate(); },
  handleInput: (data) => { editor.handleInput(data); },
};

function editsText(data: string): boolean {
  return data.startsWith(PASTE_START) || data === '\u007F' || !/^[\u0000-\u001F]/u.test(data);
}

ui.addInputListener((data) => {
  if (data === '\u0003' && held.length === 0 && editor.getText() !== '') {
    editor.setText('');
    return { consume: true };
  }
  if (data === '\u0003') {
    ui.stop();
    process.exit(130);
  }
  if (held.length === 0 && editsText(data)) return undefined;
  held.push(data);
  return { consume: true };
});
ui.addChild(label);
ui.addChild(prompt);
ui.setFocus(prompt);
ui.start();

(globalThis as { __kimiEarly?: unknown }).__kimiEarly = {
  drawn: new Promise<void>((resolve) => {
    const render = prompt.render.bind(prompt);
    prompt.render = (width) => {
      setImmediate(resolve);
      prompt.render = render;
      return render(width);
    };
  }),
  release: () => {
    const rows = 1 + editor.render(terminal.columns - 2).length;
    ui.stop();
    process.stdout.write(`\u001B[${rows}A\r\u001B[J`);
    return { text: editor.getExpandedText(), held };
  },
};
