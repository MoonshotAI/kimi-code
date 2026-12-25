const { createRequire } = require('node:module');
const [, , from, options] = process.argv;
const pty = createRequire(from)('node-pty');
const { file, args, cwd, env } = JSON.parse(options);
const terminal = pty.spawn(file, args, { name: 'xterm-256color', cols: 120, rows: 40, cwd, env });
terminal.onData((data) => process.send({ data }));
terminal.onExit((exit) => process.send({ exit }));
process.on('message', (text) => terminal.write(text));
process.send({ pid: terminal.pid });
