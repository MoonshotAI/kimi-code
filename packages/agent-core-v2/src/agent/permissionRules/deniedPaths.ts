import picomatch from 'picomatch';
import { dirname, join, relative, resolve } from 'pathe';

import type { Environment } from '#/environment/environment';
import { isHostFsNotFound } from '#/os/interface/hostFsErrors';
import type { HostFileStat, IHostFileSystem } from '#/os/interface/hostFileSystem';
import type { PathClass } from '#/tool/path-access';
import { expandUserPath, restrictivePathMatcher, type RealPathContext } from '#/tool/rule-match';

import { matchPermissionRule } from './matchesRule';
import type { PermissionRule, PermissionRuleDecision } from './permissionRules';

const MACOS_DATA_VOLUME = '/System/Volumes/Data';

export interface PathRuleScope {
  readonly workspaceDir: string;
  readonly homeDir?: string;
  readonly pathClass: PathClass;
}

export function pathRuleArgs(
  rules: readonly PermissionRule[] | undefined,
  toolNames: readonly string[],
  decisions: readonly PermissionRuleDecision[],
): string[] {
  const found = new Set<string>();
  const execution = { matchesRule: (args: string) => found.add(args).size > 0 };
  for (const rule of rules ?? []) {
    if (!decisions.includes(rule.decision)) continue;
    for (const toolName of toolNames) matchPermissionRule({ rule, toolName, execution });
  }
  return [...found];
}

export async function realPathContext(
  environment: Environment,
  path: string,
  scope: PathRuleScope,
  ruleArgs: readonly string[],
): Promise<RealPathContext | undefined> {
  if (environment.fs === undefined || ruleArgs.length === 0) return undefined;
  const files = new FileNames(environment.fs, scope.pathClass);
  const [file, anchors] = await Promise.all([
    files.namesOf(path),
    Promise.all(anchorPaths(ruleArgs, scope).map(async (anchor) => ({ path: anchor, realPath: await files.realPath(anchor) }))),
  ]);
  const linked = await Promise.all(anchors.map(async (anchor) => [
    ...(anchor.path === anchor.realPath ? [] : [anchor]),
    ...(await files.otherNames(anchor, file.paths)),
  ]));
  return { ...file, linkedRoots: linked.flat() };
}

export async function deniedSearchResults(
  environment: Environment,
  rules: readonly PermissionRule[] | undefined,
  toolNames: readonly string[],
  root: string,
  scope: PathRuleScope,
): Promise<((path: string) => boolean) | undefined> {
  const ruleArgs = pathRuleArgs(rules, toolNames, ['deny']);
  if (ruleArgs.length === 0) return undefined;
  return deniedPathMatcher(ruleArgs, root, scope, await realPathContext(environment, root, scope, ruleArgs));
}

export function deniedPathMatcher(
  ruleArgs: readonly string[],
  root: string,
  { workspaceDir, homeDir, pathClass }: PathRuleScope,
  real?: RealPathContext,
): (path: string) => boolean {
  const matches = restrictivePathMatcher(ruleArgs, { cwd: workspaceDir, homeDir, pathClass });
  const results = new Map<string, boolean>();
  return (path) => {
    let result = results.get(path);
    if (result === undefined) {
      const inside = relative(root, path);
      result = matches(path, real && { ...real, paths: real.paths.map((name) => join(name, inside)) });
      results.set(path, result);
    }
    return result;
  };
}

function anchorPaths(ruleArgs: readonly string[], { workspaceDir, homeDir, pathClass }: PathRuleScope): string[] {
  const anchors = new Set([workspaceDir, ...(homeDir === undefined ? [] : [homeDir])]);
  for (const args of ruleArgs) {
    const pattern = args.replace(/^!/, '');
    const slashed = pathClass === 'win32' ? pattern.replaceAll('\\', '/') : pattern;
    const { base } = picomatch.scan(expandUserPath(slashed, pathClass, homeDir));
    anchors.add(resolve(workspaceDir, base.replaceAll(/\\(.)/g, '$1')));
  }
  return [...anchors];
}

class FileNames {
  private readonly stats = new Map<string, Promise<HostFileStat | 'missing' | undefined>>();

  constructor(private readonly fs: IHostFileSystem, private readonly pathClass: PathClass) {}

  async namesOf(path: string): Promise<{ readonly paths: readonly string[]; readonly unresolved: boolean }> {
    const existing = await this.nearestExisting(path);
    if (existing === undefined) return { paths: [path], unresolved: false };
    if (existing === 'broken link') return { paths: [path], unresolved: true };
    const real = await this.fs.realpath(existing).catch(() => existing);
    const names = new Set([real]);
    for (const shorter of await this.sameFiles(existing, suffixes(real))) {
      names.add(shorter);
      names.add(await this.fs.realpath(shorter).catch(() => shorter));
    }
    const reachable = await Promise.all([...names].map((name) => this.hasEveryFolder(name)));
    const unresolved = this.pathClass !== 'win32' && !reachable.includes(true);
    const rest = relative(existing, path);
    return { paths: [...names].map((name) => join(name, rest)), unresolved };
  }

  async realPath(path: string): Promise<string> {
    const existing = await this.nearestExisting(path);
    if (existing === undefined || existing === 'broken link') return path;
    return join(await this.fs.realpath(existing).catch(() => existing), relative(existing, path));
  }

  async otherNames(anchor: { readonly path: string; readonly realPath: string }, paths: readonly string[]) {
    const names = [...paths, ...(paths.some((path) => ancestors(MACOS_DATA_VOLUME).includes(path)) ? [MACOS_DATA_VOLUME] : [])]
      .flatMap((path) => [...ancestors(path), path, join(path, anchor.path), join(path, anchor.realPath)])
      .filter((name) => name !== anchor.path && name !== anchor.realPath);
    return (await this.sameFiles(anchor.path, names)).map((realPath) => ({ path: anchor.path, realPath }));
  }

  private async hasEveryFolder(path: string): Promise<boolean> {
    return !(await Promise.all(ancestors(path).map((folder) => this.stat(folder)))).includes('missing');
  }

  private async sameFiles(path: string, others: readonly string[]): Promise<string[]> {
    if (this.pathClass === 'win32' || await this.sharesFolderNumber(path)) return [];
    const same = await Promise.all(others.map(async (other) =>
      await this.sameNumber(path, other) && !(await this.sharesFolderNumber(other))));
    return others.filter((_, index) => same[index]);
  }

  private async sharesFolderNumber(path: string): Promise<boolean> {
    return dirname(path) !== path && await this.sameNumber(path, dirname(path));
  }

  private async sameNumber(path: string, other: string): Promise<boolean> {
    const [one, two] = await Promise.all([this.stat(path), this.stat(other)]);
    return typeof one === 'object' && typeof two === 'object' && one.ino !== undefined && one.ino === two.ino && one.dev === two.dev;
  }

  private async nearestExisting(path: string): Promise<string | undefined> {
    for (const current of [path, ...ancestors(path)]) {
      const stat = await this.stat(current);
      if (stat === undefined) return undefined;
      if (stat !== 'missing') return current;
      const link = await this.fs.lstat(current).catch(() => undefined);
      if (link?.isSymbolicLink === true) return 'broken link';
    }
    return undefined;
  }

  private stat(path: string): Promise<HostFileStat | 'missing' | undefined> {
    let stat = this.stats.get(path);
    if (stat === undefined) {
      stat = this.fs.stat(path).catch((error: unknown) => (isHostFsNotFound(error) ? 'missing' : undefined));
      this.stats.set(path, stat);
    }
    return stat;
  }
}

function ancestors(path: string): string[] {
  const found: string[] = [];
  for (let current = path; dirname(current) !== current; ) found.push(current = dirname(current));
  return found;
}

function suffixes(path: string): string[] {
  return [...path.matchAll(/\/(?=[^/])/g)].slice(1).map(({ index }) => path.slice(index));
}
