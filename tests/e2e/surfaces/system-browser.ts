import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';

const OPENERS: Readonly<Partial<Record<NodeJS.Platform, string>>> = { darwin: 'open', linux: 'xdg-open' };

export interface StandInBrowser {
  env(path: string): Readonly<Record<string, string>>;
  opened(): readonly string[];
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

export function browserLogOf(root: string): string {
  return join(root, 'browser-opened.txt');
}

export function openedIn(log: string): readonly string[] {
  return existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((line) => line !== '') : [];
}

export async function standInBrowser(root: string): Promise<StandInBrowser | undefined> {
  const opener = OPENERS[process.platform];
  if (opener === undefined) return undefined;
  const bin = join(root, 'browser-bin');
  const log = browserLogOf(root);
  await mkdir(bin, { recursive: true });
  if (!existsSync(log)) await writeFile(log, '');
  await writeFile(join(bin, opener), ['#!/bin/sh', `printf '%s\\n' "$*" >> ${shellQuote(log)}`, ''].join('\n'), { mode: 0o755 });
  return {
    env: (path) => ({ PATH: [bin, path].join(delimiter) }),
    opened: () => openedIn(log),
  };
}

export async function loadSignInPage(url: string): Promise<void> {
  const page = await fetch(url);
  await page.text();
  if (!page.ok) throw new Error(`The sign-in page ${url} answered ${String(page.status)}.`);
}
