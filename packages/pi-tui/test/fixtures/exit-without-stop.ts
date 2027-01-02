import { ProcessTerminal } from "../../src/terminal.ts";
import { TuiAltScreen } from "../../src/tui-alt-screen.ts";
import { TuiDomScreen } from "../../src/tui-dom-screen.ts";

const terminal = new ProcessTerminal();
const tui =
	process.argv[3] === "dom"
		? new TuiDomScreen(terminal)
		: new TuiAltScreen(terminal, false, undefined, { mouse: true });
tui.start();
terminal.setProgramStatus({ state: "working", app: "kimi-code" });
terminal.setProgramStatus({ state: "working", id: "agent-demo", title: "Explore agent" });
if (process.argv[2] === "stop") tui.stop({ preserveScreen: true });
process.exit(0);
