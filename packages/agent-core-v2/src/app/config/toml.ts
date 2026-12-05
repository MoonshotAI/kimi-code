import { TomlError } from 'smol-toml';
import { z } from 'zod';

import type { IConfigRegistry } from './config';
import { describeUnknownError, isPlainObject } from './configPure';

export { TomlError };
export { isPlainObject } from './configPure';

export function snakeToCamel(str: string): string {
  return str.replaceAll(/_([a-z])/g, (_, ch: string) => ch.toUpperCase());
}

export function camelToSnake(str: string): string {
  return str.replaceAll(/[A-Z]/g, (ch: string) => `_${ch.toLowerCase()}`);
}

export function transformPlainObject(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    out[snakeToCamel(key)] = value;
  }
  return out;
}

export function plainObjectToToml(
  value: Record<string, unknown>,
  raw: unknown,
): Record<string, unknown> {
  const out = cloneRecord(raw);
  for (const [key, entry] of Object.entries(value)) {
    setDefined(out, camelToSnake(key), entry);
  }
  return out;
}

function defaultFromToml(value: unknown): unknown {
  return isPlainObject(value) ? transformPlainObject(value) : value;
}

export function transformTomlData(
  data: Record<string, unknown>,
  registry: IConfigRegistry,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    const domain = snakeToCamel(key);
    const fromToml = registry.getSection(domain)?.fromToml;
    result[domain] = fromToml === undefined ? defaultFromToml(value) : fromToml(value);
  }
  return result;
}

export function applySectionToToml(
  rawSnake: Record<string, unknown>,
  domain: string,
  value: unknown,
  registry: IConfigRegistry,
): void {
  const snakeKey = camelToSnake(domain);
  const toToml = registry.getSection(domain)?.toToml;

  if (value === undefined) {
    delete rawSnake[snakeKey];
    return;
  }

  if (toToml !== undefined) {
    const rawSub = cloneRecord(rawSnake[snakeKey]);
    const converted = toToml(value, rawSub);
    if (converted === undefined || converted === null) {
      delete rawSnake[snakeKey];
    } else if (isPlainObject(converted) && Object.keys(converted).length === 0) {
      delete rawSnake[snakeKey];
    } else {
      rawSnake[snakeKey] = converted;
    }
    return;
  }

  if (!isPlainObject(value)) {
    setDefined(rawSnake, snakeKey, value);
    return;
  }
  const rawSub = cloneRecord(rawSnake[snakeKey]);
  const converted = plainObjectToToml(value, rawSub);
  if (Object.keys(converted).length > 0) {
    rawSnake[snakeKey] = converted;
  } else {
    delete rawSnake[snakeKey];
  }
}

export function describeInvalidSection(domain: string, rawSection: unknown, error: unknown): string {
  const key = tomlKeyText(camelToSnake(domain));
  const name = isPlainObject(rawSection) ? `[${key}]` : key;
  return `Ignored invalid config section ${name}: ${describeSectionIssues(rawSection, error)}`;
}

function describeSectionIssues(rawSection: unknown, error: unknown): string {
  if (!(error instanceof z.ZodError) || error.issues.length === 0) {
    return describeUnknownError(error);
  }
  return error.issues
    .map((issue) => {
      const path = tomlKeyPath(rawSection, issue.path);
      return path === '' ? issue.message : `${path}: ${issue.message}`;
    })
    .join('; ');
}

function tomlKeyPath(rawSection: unknown, path: readonly PropertyKey[]): string {
  let node = rawSection;
  let text = '';
  for (const segment of path) {
    if (typeof segment === 'number') {
      text += `[${String(segment)}]`;
      node = Array.isArray(node) ? node[segment] : undefined;
      continue;
    }
    const key = tomlKeyIn(node, String(segment));
    text += text === '' ? tomlKeyText(key) : `.${tomlKeyText(key)}`;
    node = isPlainObject(node) ? node[key] : undefined;
  }
  return text;
}

function tomlKeyIn(node: unknown, key: string): string {
  return isPlainObject(node) && Object.hasOwn(node, key) ? key : camelToSnake(key);
}

function tomlKeyText(key: string): string {
  return /^[\w-]+$/.test(key) ? key : JSON.stringify(key);
}

export function describeTomlSyntaxError(error: unknown): string {
  const firstLine = describeUnknownError(error).split('\n', 1)[0] ?? '';
  if (error instanceof TomlError) {
    return `${firstLine} (line ${error.line}, column ${error.column})`;
  }
  return firstLine;
}

export function cloneRecord(value: unknown): Record<string, unknown> {
  if (!isPlainObject(value)) return {};
  return cloneTomlData(value);
}

export function cloneTomlData<T>(value: T): T {
  if (value === null || typeof value !== 'object' || value instanceof Date) return value;
  if (Array.isArray(value)) {
    const items: unknown[] = value;
    return items.map((entry) => cloneTomlData(entry)) as T;
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .map(([key, entry]) => [key, cloneTomlData(entry)]),
  ) as T;
}

export function setDefined(target: Record<string, unknown>, key: string, value: unknown): void {
  if (value !== undefined) {
    target[key] = value;
  } else {
    delete target[key];
  }
}
