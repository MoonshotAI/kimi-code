import { normalize, resolve } from 'pathe';

import { canonicalPath, isSameOrInsidePath } from './projectPaths';

export interface ApprovalsPathScope {
  readonly homeDir: string;
  readonly osHomeDir: string;
  readonly approvalsDir: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
}

const MARKER = 'approvals';

export async function isApprovalsPath(path: string, approvalsDir: string): Promise<boolean> {
  if (isSameOrInsideFolded(path, approvalsDir)) return true;
  const [target, root] = await Promise.all([canonicalPath(path), canonicalPath(approvalsDir)]);
  return isSameOrInsideFolded(target, root);
}

export async function mentionsApprovalsPath(
  text: string,
  scope: ApprovalsPathScope,
): Promise<boolean> {
  const unquoted = text.replaceAll(/["']/g, '');
  const readings = [unquoted.replaceAll('\\', ''), unquoted.replaceAll('\\', '/')].map((reading) =>
    expandVariables(reading, scope)
      .replaceAll(/\/(?:\.?\/)+/g, '/')
      .toLowerCase(),
  );
  if (!readings.some((reading) => reading.includes(MARKER))) return false;

  const literal = new RegExp(
    `${escapeRegExp(normalize(scope.approvalsDir).toLowerCase())}(?![\\w.-])`,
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
    if (!word.toLowerCase().includes(MARKER)) continue;
    const candidates = [word, ...word.split(/[=:,]/)].filter((part) =>
      part.toLowerCase().includes(MARKER),
    );
    for (const base of bases) {
      for (const candidate of candidates) {
        if (await isApprovalsPath(resolve(base, candidate), scope.approvalsDir)) return true;
      }
    }
  }
  return false;
}

function splitWords(text: string, scope: ApprovalsPathScope): string[] {
  const words = text.match(/(?:\\.|"(?:\\.|[^"\\])*"|'[^']*'|[^\s;|&<>()`"'\\])+/g) ?? [];
  return words.map((word) =>
    expandVariables(
      word.replaceAll(/\\(.)|["']/g, (_match, escaped: string | undefined) => escaped ?? ''),
      scope,
    ),
  );
}

function expandVariables(text: string, scope: ApprovalsPathScope): string {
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
