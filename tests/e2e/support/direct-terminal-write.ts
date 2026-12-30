export const DIRECT_TERMINAL_WRITE =
  process.platform === 'win32'
    ? {
        script: [
          "const fs = require('node:fs');",
          "const fd = fs.openSync('\\\\\\\\.\\\\CONOUT$', 'w');",
          'try {',
          "  fs.writeSync(fd, 'WRITTEN-OVER-KIMI');",
          '} finally {',
          '  fs.closeSync(fd);',
          '}',
          "console.log('terminal=its-own');",
          '',
        ].join('\n'),
        output: 'terminal=its-own',
      }
    : {
        script: [
          "const fs = require('node:fs');",
          "let terminal = 'none';",
          'try {',
          "  const fd = fs.openSync('/dev/tty', 'w');",
          '  try {',
          "    fs.writeSync(fd, 'WRITTEN-OVER-KIMI');",
          '  } finally {',
          '    fs.closeSync(fd);',
          '  }',
          "  terminal = 'its-own';",
          '} catch (error) {',
          "  if (error.code !== 'ENXIO' && error.code !== 'ENOENT') throw error;",
          '}',
          "console.log('terminal=' + terminal);",
          '',
        ].join('\n'),
        output: 'terminal=none',
      };
