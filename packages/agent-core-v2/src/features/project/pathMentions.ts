import { basename, normalize, resolve } from 'pathe';

import { canonicalPath, isSameOrInsidePath } from './projectPaths';

export interface PathMentionScope {
  readonly homeDir: string;
  readonly osHomeDir: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
}

export async function pointsInto(path: string, dir: string): Promise<boolean> {
  if (isSameOrInsideFolded(path, dir)) return true;
  const [target, root] = await Promise.all([canonicalPath(path), canonicalPath(dir)]);
  return isSameOrInsideFolded(target, root);
}

export async function mentionsPathInto(
  text: string,
  dir: string,
  scope: PathMentionScope,
): Promise<boolean> {
  const marker = basename(dir).toLowerCase();
  const unquoted = text.replaceAll(/["']/g, '');
  const readings = [unquoted.replaceAll('\\', ''), unquoted.replaceAll('\\', '/')].map((reading) =>
    expandVariables(reading, scope)
      .replaceAll(/\/(?:\.?\/)+/g, '/')
      .toLowerCase(),
  );
  if (!readings.some((reading) => reading.includes(marker))) return false;

  const literal = new RegExp(
    `${escapeRegExp(normalize(dir).toLowerCase())}(?![\\w.-])`,
  );
  if (readings.some((reading) => literal.test(reading))) return true;

  const words = splitWords(text, scope);
  const bases = [scope.cwd];
  for (let index = 0; index < words.length - 1; index += 1) {
    if (words[index] === 'cd' || words[index] === 'pushd' || words[index] === '-C') {
      bases.push(resolve(bases.at(-1)!, words[index + 1]!));
    }
  }
  for (const word of words) {
    if (!word.toLowerCase().includes(marker)) continue;
    const candidates = [word, ...word.split(/[=:,]/)].filter((part) =>
      part.toLowerCase().includes(marker),
    );
    for (const base of bases) {
      for (const candidate of candidates) {
        if (await pointsInto(resolve(base, candidate), dir)) return true;
      }
    }
  }
  return false;
}

function splitWords(text: string, scope: PathMentionScope): string[] {
  const words = text.match(/(?:\\.|"(?:\\.|[^"\\])*"|'[^']*'|[^\s;|&<>()`"'\\])+/g) ?? [];
  return words.map((word) =>
    expandVariables(
      word.replaceAll(/\\(.)|["']/g, (_match, escaped: string | undefined) => escaped ?? ''),
      scope,
    ),
  );
}

function expandVariables(text: string, scope: PathMentionScope): string {
  const env: Record<string, string> = {
    ...scope.env,
    HOME: scope.osHomeDir,
    KIMI_CODE_HOME: scope.homeDir,
    PWD: scope.cwd,
  };
  return text
    .replaceAll(
      /\$(?:\{(\w+)\}|(\w+))/g,
      (match, braced: string | undefined, bare: string | undefined) => env[braced ?? bare ?? ''] ?? match,
    )
    .replaceAll(/(^|[\s=:;|&<>(])~(?=\/|$|\s)/g, (_match, before: string) => `${before}${scope.osHomeDir}`);
}

function isSameOrInsideFolded(path: string, root: string): boolean {
  return isSameOrInsidePath(path.toLowerCase(), root.toLowerCase());
}

function escapeRegExp(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}
