export const WIRE_MANIFEST = 'packages/agent-core-v2/docs/wire-manifest.d.ts';
export const CONFIG_MANIFEST = 'packages/agent-core-v2/docs/config-manifest.toml';
export const COMMAND_TABLES = [
  { file: 'apps/kimi-code/src/tui/commands/registry.ts', table: 'BUILTIN_SLASH_COMMANDS', surface: 'TUI' },
  { file: 'apps/desktop/src/renderer/core/lib/slashCommands.ts', table: 'SLASH_COMMANDS', surface: 'Desktop and Web' },
  { file: 'packages/acp-server/src/builtin-commands.ts', table: 'ACP_BUILTIN_SLASH_COMMANDS', surface: 'ACP' },
  { file: 'apps/vscode/src/handlers/slash-command.ts', table: 'HOST_COMMANDS', surface: 'VS Code' },
];

const PRODUCT_CODE = /^(packages|apps)\/[^/]+\/src\/.+\.(ts|mts|cts|tsx)$/;
const NOT_PRODUCT = /\.(test|spec)\.[cm]?tsx?$|\.d\.ts$/;
const POLICY_CALL = /\b(addResolver|addRecovery)\s*\(/g;
const REBUILDS = ['decode1xRecords', 'decode1xEntries', 'initializeHistory', 'replaceHistory'];
const REBUILD_CALL = new RegExp(`\\b(${REBUILDS.join('|')})\\s*\\(`, 'g');
const DECLARATION_PREFIX = /^(?:.*[;{}])?[ \t]*(?:(?:export|default|async|function|private|protected|public|static|override|readonly)\s+)*$/;
const CLOSERS = { '(': ')', '[': ']', '{': '}' };

export const isProductCode = (file) => PRODUCT_CODE.test(file) && !NOT_PRODUCT.test(file);

export const sourceKey = ({ kind, name, file }) => `${kind} ${name}${file === undefined ? '' : ` in ${file}`}`;

export function findSources(files, readText) {
  const problems = [];
  const code = codeBase(files, readText);
  const found = [
    ...policySources(code, problems),
    ...rebuildSources(code, problems),
    ...recordSources(readText(WIRE_MANIFEST), problems),
    ...configSources(readText(CONFIG_MANIFEST), problems),
    ...commandSources(readText, problems),
  ];
  return { found, problems };
}

function codeBase(files, readText) {
  const texts = new Map();
  for (const file of files.filter(isProductCode)) {
    const text = readText(file);
    if (text !== undefined) texts.set(file, text);
  }
  const masks = new Map();
  const mask = (file) => {
    if (!masks.has(file)) masks.set(file, masked(texts.get(file)));
    return masks.get(file);
  };
  const containing = (word) => [...texts.keys()].filter((file) => texts.get(file).includes(word));
  return { texts, mask, containing };
}

function policySources(code, problems) {
  const found = new Map();
  for (const file of code.containing('addRe')) {
    const text = code.texts.get(file);
    for (const match of code.mask(file).matchAll(POLICY_CALL)) {
      const kind = match[1] === 'addResolver' ? 'resolver' : 'recovery';
      const where = `${file}:${lineOf(text, match.index)}`;
      const argument = partsOf(code.mask(file), match.index + match[0].length - 1)?.[0];
      if (argument === undefined) {
        problems.push(`cannot read the ${kind} added at ${where}`);
        continue;
      }
      const start = argument[0] + text.slice(...argument).search(/\S/);
      const written = text.slice(start, argument[1]).trim();
      if (/^[\w$]+\??\s*:/.test(written)) continue;
      const name = kind === 'resolver' ? resolverId(code, file, start, written) : recoveryName(code, file, match.index, written);
      if (name === undefined) {
        problems.push(
          kind === 'resolver'
            ? `cannot read the id of the resolver added at ${where}; pass an object with an id string, or a call to a function that returns one`
            : `cannot name the recovery added at ${where}; pass a named constant, a call to a named factory, or add it inside a named function`,
        );
        continue;
      }
      if (!found.has(`${kind} ${name}`)) found.set(`${kind} ${name}`, { kind, name, where });
    }
  }
  return [...found.values()];
}

function resolverId(code, file, start, written) {
  if (written.startsWith('{')) return stringProperty(code.texts.get(file), code.mask(file), start, 'id');
  const factory = /^(?:[\w$]+\.)*([\w$]+)\s*\(/.exec(written)?.[1];
  const ids = factory === undefined ? [] : returnedIds(code, factory);
  return ids.length === 1 ? ids[0] : undefined;
}

function returnedIds(code, factory) {
  const declaration = new RegExp(`\\bfunction\\s+${factory.replaceAll('$', '\\$')}\\s*\\(`);
  const ids = new Set();
  for (const file of code.containing(factory)) {
    const text = code.texts.get(file);
    const mask = code.mask(file);
    const match = declaration.exec(mask);
    const parameters = match === null ? -1 : closing(mask, match.index + match[0].length - 1);
    const body = parameters === -1 ? -1 : mask.indexOf('{', parameters);
    const end = body === -1 ? -1 : closing(mask, body);
    if (end === -1) continue;
    for (const returned of mask.slice(body, end).matchAll(/\breturn\s*\{/g)) {
      const id = stringProperty(text, mask, body + returned.index + returned[0].length - 1, 'id');
      if (id !== undefined) ids.add(id);
    }
  }
  return [...ids];
}

function recoveryName(code, file, position, written) {
  if (!written.startsWith('{')) return /^(?:[\w$]+\.)*([\w$]+)\s*(?:\(|$)/.exec(written)?.[1];
  return [...code.mask(file).slice(0, position).matchAll(/\bfunction\s+([\w$]+)\s*\(/g)].at(-1)?.[1];
}

function rebuildSources(code, problems) {
  const found = new Map();
  for (const file of [...code.texts.keys()].filter((candidate) => REBUILDS.some((name) => code.texts.get(candidate).includes(name)))) {
    const text = code.texts.get(file);
    const mask = code.mask(file);
    for (const match of mask.matchAll(REBUILD_CALL)) {
      const open = match.index + match[0].length - 1;
      const close = closing(mask, open);
      const where = `${file}:${lineOf(text, match.index)}`;
      if (close === -1) {
        problems.push(`cannot read the call at ${where}`);
        continue;
      }
      const prefix = mask.slice(mask.lastIndexOf('\n', match.index - 1) + 1, match.index);
      if (DECLARATION_PREFIX.test(prefix) && /^\s*[:{]/.test(mask.slice(close + 1))) continue;
      let name = match[1];
      if (name === 'replaceHistory') {
        const reason = partsOf(mask, open)?.[1];
        const literal = reason === undefined ? undefined : /^\s*(['"])([^'"\\]*)\1\s*$/.exec(text.slice(...reason))?.[2];
        if (literal === undefined) {
          problems.push(`cannot read why replaceHistory() is called at ${where}; pass the reason as a string literal`);
          continue;
        }
        name = `replaceHistory ${literal}`;
      }
      const source = { kind: 'rebuild', name, file, where };
      if (!found.has(sourceKey(source))) found.set(sourceKey(source), source);
    }
  }
  return [...found.values()];
}

function recordSources(text, problems) {
  const index = indexRows(text, WIRE_MANIFEST, /^\/\/ Index \((\d+) record types\)$/, '//   ', problems);
  if (index === undefined) return [];
  const names = index.rows.map(([name]) => name);
  if (names.length !== index.count) problems.push(`${WIRE_MANIFEST}: the index says ${index.count} record types but lists ${names.length}`);
  return names.map((name) => ({ kind: 'record', name, where: WIRE_MANIFEST }));
}

export function configSources(text, problems) {
  const index = indexRows(text, CONFIG_MANIFEST, /^# Index \((\d+) sections\b/, '#   ', problems);
  if (index === undefined) return [];
  const names = index.rows.filter(([first]) => first !== '(overlay)').map(([name]) => name);
  if (names.length !== index.count) problems.push(`${CONFIG_MANIFEST}: the index says ${index.count} sections but lists ${names.length}`);
  return names.map((name) => ({ kind: 'config', name, where: CONFIG_MANIFEST }));
}

function indexRows(text, file, header, prefix, problems) {
  const lines = text?.split(/\r?\n/) ?? [];
  const start = lines.findIndex((line) => header.test(line));
  if (start === -1) {
    problems.push(`cannot find the index of ${file}`);
    return undefined;
  }
  const rows = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith(prefix)) break;
    rows.push(line.slice(prefix.length).trim().split(/\s+/));
  }
  return { count: Number(header.exec(lines[start])[1]), rows };
}

function commandSources(readText, problems) {
  const surfaces = new Map();
  for (const { file, table, surface } of COMMAND_TABLES) {
    const names = tableNames(readText(file), table);
    if (names === undefined) {
      problems.push(`cannot read the slash commands of ${surface} from ${table} in ${file}`);
      continue;
    }
    for (const name of names) surfaces.set(name, [...(surfaces.get(name) ?? []), surface]);
  }
  return [...surfaces].map(([name, on]) => ({ kind: 'command', name, where: `on ${on.join(', ')}` }));
}

export function tableNames(text, table, key = 'name') {
  const elements = tableElements(text, table);
  if (elements === undefined || elements.length === 0) return undefined;
  const names = elements.map((element) => (element.raw.startsWith('{') ? element.property(key) : element.string));
  return names.includes(undefined) ? undefined : names.map((name) => name.replace(/^\//, ''));
}

export function tableElements(text, table) {
  if (text === undefined) return undefined;
  const mask = masked(text);
  const match = new RegExp(`\\bconst ${table}\\b[^=]*=[^[;]*\\[`).exec(mask);
  const parts = match === null ? undefined : partsOf(mask, match.index + match[0].length - 1);
  return parts?.map(([start, end]) => {
    const offset = start + text.slice(start, end).search(/\S/);
    const raw = text.slice(start, end).trim();
    return {
      raw,
      string: /^(['"])([^'"\\]+)\1$/.exec(raw)?.[2],
      identifier: /^[A-Za-z_$][\w$]*$/.test(raw) ? raw : undefined,
      property: (name) => stringProperty(text, mask, offset, name),
    };
  });
}

function stringProperty(text, mask, open, key) {
  for (const part of partsOf(mask, open) ?? []) {
    const property = /^\s*(['"]?)([\w$]+)\1\s*:\s*(['"])([^'"\\]*)\3\s*$/.exec(text.slice(...part));
    if (property?.[2] === key) return property[4];
  }
  return undefined;
}

function partsOf(mask, open) {
  const close = closing(mask, open);
  if (close === -1) return undefined;
  const parts = [];
  let depth = 0;
  let start = open + 1;
  for (let index = open + 1; index < close; index += 1) {
    const char = mask[index];
    if (CLOSERS[char] !== undefined) depth += 1;
    else if (char === ')' || char === ']' || char === '}') depth -= 1;
    else if (char === ',' && depth === 0) {
      parts.push([start, index]);
      start = index + 1;
    }
  }
  if (mask.slice(start, close).trim() !== '') parts.push([start, close]);
  return parts;
}

function closing(mask, open) {
  if (CLOSERS[mask[open]] === undefined) return -1;
  const expected = [];
  for (let index = open; index < mask.length; index += 1) {
    const char = mask[index];
    if (CLOSERS[char] !== undefined) expected.push(CLOSERS[char]);
    else if (char === ')' || char === ']' || char === '}') {
      if (expected.pop() !== char) return -1;
      if (expected.length === 0) return index;
    }
  }
  return -1;
}

export function masked(text) {
  let output = '';
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    const comment = char === '/' && (text[index + 1] === '/' || text[index + 1] === '*');
    if (!comment && char !== "'" && char !== '"' && char !== '`') {
      output += char;
      index += 1;
      continue;
    }
    const end = comment ? endOfComment(text, index) : endOfQuoted(text, index);
    output += comment ? text.slice(index, end).replaceAll(/[^\n]/g, ' ') : `${char}${text.slice(index + 1, end - 1).replaceAll(/[^\n]/g, ' ')}${char}`;
    index = end;
  }
  return output;
}

function endOfComment(text, start) {
  const end = text[start + 1] === '/' ? text.indexOf('\n', start) : text.indexOf('*/', start + 2);
  if (end === -1) return text.length;
  return text[start + 1] === '/' ? end : end + 2;
}

function endOfQuoted(text, start) {
  const quote = text[start];
  for (let index = start + 1; index < text.length; index += 1) {
    const char = text[index];
    if (char === '\\') index += 1;
    else if (char === quote) return index + 1;
    else if (quote === '`' && char === '$' && text[index + 1] === '{') index = endOfInterpolation(text, index + 1) - 1;
    else if (quote !== '`' && char === '\n') return index;
  }
  return text.length;
}

function endOfInterpolation(text, open) {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    const char = text[index];
    if (char === "'" || char === '"' || char === '`') index = endOfQuoted(text, index) - 1;
    else if (char === '{') depth += 1;
    else if (char === '}' && (depth -= 1) === 0) return index + 1;
  }
  return text.length;
}

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}
