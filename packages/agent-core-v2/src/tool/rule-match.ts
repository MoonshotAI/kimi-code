import { isAbsolute, join, parse, relative } from 'pathe';

import picomatch from 'picomatch';

import type { PermissionRuleDecision } from '#/features/permission/agent/permissionRules/permissionRules';

import { canonicalizePath, isWithinDirectory, type PathClass } from './path-access';

export interface LinkedRoot {
  readonly path: string;
  readonly realPath: string;
}

export interface RealPathContext {
  readonly paths: readonly string[];
  readonly linkedRoots: readonly LinkedRoot[];
  readonly unresolved: boolean;
}

export interface PermissionPathMatchOptions {
  readonly real?: RealPathContext;
  readonly cwd?: string;
  readonly pathClass?: PathClass;
  readonly homeDir?: string;
  readonly caseInsensitivePaths?: boolean;
}

interface PathMatchSemantics {
  readonly pathClass: PathClass;
}

export function globMatch(value: string, pattern: string, options?: { nocase?: boolean; dot?: boolean }): boolean {
  if (picomatch.isMatch(value, pattern, options)) return true;

  const normalizedValue = stripLeadingDotSlash(value);
  const normalizedPattern = stripLeadingDotSlash(pattern);
  if (normalizedValue === value && normalizedPattern === pattern) return false;
  return picomatch.isMatch(normalizedValue, normalizedPattern, options);
}

function stripLeadingDotSlash(value: string): string {
  return value.startsWith('./') ? value.slice(2) : value;
}

export function pathGlobMatch(
  value: string,
  pattern: string,
  pathOptions?: PermissionPathMatchOptions,
  dot = false,
): boolean {
  const semantics = pathMatchSemantics(value, pattern, pathOptions);
  const nocase = pathOptions?.caseInsensitivePaths ?? true;

  if (globMatch(value, pattern, { nocase, dot })) return true;

  for (const valueVariant of pathVariants(value, semantics, pathOptions)) {
    for (const patternVariant of pathVariants(pattern, semantics, pathOptions)) {
      if (globMatch(valueVariant, patternVariant, { nocase, dot })) return true;
    }
  }
  return false;
}

function pathVariants(
  value: string,
  semantics: PathMatchSemantics,
  pathOptions: PermissionPathMatchOptions | undefined,
): string[] {
  const variants = new Set<string>();
  addPathVariant(variants, value, semantics.pathClass);
  addPathVariant(variants, stripLeadingDotPath(value, semantics.pathClass), semantics.pathClass);

  const canonical = canonicalizePathPattern(value, semantics, pathOptions);
  if (canonical !== undefined) addPathVariant(variants, canonical, semantics.pathClass);
  return Array.from(variants);
}

function canonicalizePathPattern(
  value: string,
  semantics: PathMatchSemantics,
  pathOptions: PermissionPathMatchOptions | undefined,
): string | undefined {
  const expanded = expandUserPath(value, semantics.pathClass, pathOptions?.homeDir);
  const cwd = pathOptions?.cwd ?? defaultCwdForPath(expanded);
  if (cwd === undefined) return undefined;
  try {
    return canonicalizePath(expanded, cwd, semantics.pathClass);
  } catch {
    return undefined;
  }
}

export function expandUserPath(
  value: string,
  pathClass: PathClass,
  homeDir: string | undefined,
): string {
  if (homeDir === undefined) return value;
  if (value === '~') return homeDir;
  if (value.startsWith('~/') || (pathClass === 'win32' && value.startsWith('~\\'))) {
    return join(homeDir, value.slice(2));
  }
  return value;
}

function defaultCwdForPath(value: string): string | undefined {
  if (!isAbsolute(value)) return undefined;
  return parse(value).root;
}

function pathMatchSemantics(
  value: string,
  pattern: string,
  pathOptions: PermissionPathMatchOptions | undefined,
): PathMatchSemantics {
  const pathClass =
    pathOptions?.pathClass ??
    ([value, pattern].some((candidate) => {
      return (
        /^[A-Za-z]:(?:[\\/]|$)/.test(candidate) ||
        candidate.startsWith('\\\\') ||
        candidate.includes('\\')
      );
    })
      ? 'win32'
      : 'posix');
  return { pathClass };
}

function addPathVariant(variants: Set<string>, value: string, pathClass: PathClass): void {
  variants.add(value);
  if (pathClass === 'win32') variants.add(value.replaceAll('\\', '/'));
}

function stripLeadingDotPath(value: string, pathClass: PathClass): string {
  if (value.startsWith('./')) return value.slice(2);
  if (pathClass === 'win32' && value.startsWith('.\\')) return value.slice(2);
  return value;
}

const GLOB_LITERAL_SPECIAL = /[\\*?[\]{}()!+@|]/g;

export function literalRulePattern(toolName: string, subject: string): string {
  return `${toolName}(${escapeRuleSubjectLiteral(subject)})`;
}

export function escapeRuleSubjectLiteral(subject: string): string {
  return subject.replace(GLOB_LITERAL_SPECIAL, '\\$&');
}

export function matchesGlobRuleSubject(
  ruleArgs: string,
  subject: string | readonly string[],
  decision?: PermissionRuleDecision,
): boolean {
  const subjects = typeof subject === 'string' ? [subject] : subject;
  if (restricts(decision)) return restrictiveMatcher(splitExceptions([ruleArgs]), plainVariants, false)([subjects]);
  return allows(ruleArgs, subjects, (value, pattern, dot) => globMatch(value, pattern, { dot }), () =>
    restrictiveMatcher({ covering: [ruleArgs.slice(1)], exceptions: [] }, plainVariants, false)([subjects]));
}

export function matchesPathRuleSubject(
  ruleArgs: string,
  subject: string,
  options?: PermissionPathMatchOptions,
  decision?: PermissionRuleDecision,
): boolean {
  if (restricts(decision)) return pathMatcher(splitExceptions([ruleArgs]), options, subject)(subject, options?.real);
  return allows(ruleArgs, [subject], (value, pattern, dot) => pathGlobMatch(value, pattern, options, dot), () =>
    pathMatcher({ covering: [ruleArgs.slice(1)], exceptions: [] }, options, subject)(subject));
}

export function restrictivePathMatcher(
  ruleArgs: readonly string[],
  options: PermissionPathMatchOptions,
): (path: string, real?: RealPathContext) => boolean {
  return pathMatcher(splitExceptions(ruleArgs), options);
}

function pathMatcher(
  patterns: RulePatterns,
  options?: PermissionPathMatchOptions,
  subject = '',
): (path: string, real?: RealPathContext) => boolean {
  const semantics = pathMatchSemantics(subject, [...patterns.covering, ...patterns.exceptions][0] ?? '', options);
  const variants = (value: string) => pathVariants(value, semantics, options);
  const matches = restrictiveMatcher(patterns, variants, options?.caseInsensitivePaths ?? true);
  return (path, real) => {
    if (real?.unresolved === true) return true;
    const names = semantics.pathClass === 'win32' ? [path, windowsFileName(path)] : [path];
    return matches(real === undefined ? [names] : [names, namesOfRealPath(real, semantics.pathClass)]);
  };
}

function restricts(decision: PermissionRuleDecision | undefined): boolean {
  return decision === 'deny' || decision === 'ask';
}

function allows(
  ruleArgs: string,
  subjects: readonly string[],
  matches: (value: string, pattern: string, dot: boolean) => boolean,
  excluded: () => boolean,
): boolean {
  if (ruleArgs.length === 0) return true;
  if (ruleArgs.startsWith('!')) return !excluded();
  return [false, true].every((dot) => subjects.some((subject) => matches(subject, ruleArgs, dot)));
}

interface RulePatterns {
  readonly covering: readonly string[];
  readonly exceptions: readonly string[];
}

function splitExceptions(ruleArgs: readonly string[]): RulePatterns {
  return {
    covering: ruleArgs.filter((args) => !args.startsWith('!')),
    exceptions: ruleArgs.filter((args) => args.startsWith('!')).map((args) => args.slice(1)),
  };
}

function restrictiveMatcher(
  { covering: covered, exceptions: excepted }: RulePatterns,
  variants: (value: string) => readonly string[],
  nocase: boolean,
): (groups: readonly (readonly string[])[]) => boolean {
  if (covered.includes('')) return () => true;
  const covering = covered.flatMap(variants);
  const patterns = [...covering, ...covering.map((pattern) => pattern.normalize('NFC'))];
  const covers = [
    globSet(patterns, { nocase, dot: true, lineBreaks: true }),
    globSet(patterns.filter((pattern) => pattern.includes('!') || pattern.includes('^')), { nocase, dot: false, lineBreaks: true }),
  ];
  const exceptions = excepted.map((pattern) => globSet(variants(pattern), { nocase, dot: false, lineBreaks: false }));
  return (groups) => groups.some((group) => {
    const values = group.flatMap(variants);
    const composed = values.map((value) => value.normalize('NFC'));
    return covers.some((matches) => matches(values) || matches(composed))
      || exceptions.some((matches) => !matches(values));
  });
}

const HOST_IS_WINDOWS = process.platform === 'win32';
const MAX_JOINED_PATTERNS = 500;
const NEEDS_OWN_REGEX = /\\[1-9k]|\(\?<[^=!]/;

function globSet(patterns: readonly string[], { lineBreaks, ...options }: { nocase: boolean; dot: boolean; lineBreaks: boolean }): (values: readonly string[]) => boolean {
  const literals = new Set(patterns);
  const sources = [...literals].filter((pattern) => pattern !== '').map((pattern) =>
    picomatch.makeRe(pattern, { ...options, windows: HOST_IS_WINDOWS }).source);
  const joined = sources.filter((source) => !NEEDS_OWN_REGEX.test(source));
  const separate = sources.filter((source) => NEEDS_OWN_REGEX.test(source));
  const regexes = [...joinInGroups(joined), ...separate]
    .map((source) => new RegExp(source, (options.nocase ? 'i' : '') + (lineBreaks ? 's' : '')));
  return (values) => values.some((value) => {
    const slashed = HOST_IS_WINDOWS ? value.replaceAll('\\', '/') : value;
    return value !== '' && (literals.has(value) || regexes.some((regex) => regex.test(slashed)));
  });
}

function joinInGroups(sources: readonly string[]): string[] {
  const groups: string[] = [];
  for (let start = 0; start < sources.length; start += MAX_JOINED_PATTERNS) {
    groups.push(sources.slice(start, start + MAX_JOINED_PATTERNS).map((source) => `(?:${source})`).join('|'));
  }
  return groups;
}

function plainVariants(value: string): string[] {
  return [value, stripLeadingDotSlash(value)];
}

function windowsFileName(path: string): string {
  return path
    .replace(/^[\\/]{2}[?.][\\/](?=[A-Za-z]:)/, '')
    .replaceAll(/(?<=[^\\/]{2}|[\\/][^\\/]):[^\\/]*/g, '')
    .replaceAll(/(?<=[^\\/. ])[. ]+(?=[\\/]|$)/g, '');
}

function namesOfRealPath({ paths, linkedRoots }: RealPathContext, pathClass: PathClass): string[] {
  const names = paths.flatMap((path) => [path, ...linkedRoots
    .filter((root) => isWithinDirectory(path, root.realPath, pathClass))
    .map((root) => join(root.path, relative(root.realPath, path)))]);
  return pathClass === 'win32' ? [...names, ...names.map(windowsFileName)] : names;
}
