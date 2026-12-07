import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';

import { powerShellBrowserStandIn, systemBrowserEnv } from '@moonshot-ai/testkit/fixtures';

const SHELL_OPENERS: Readonly<Partial<Record<NodeJS.Platform, string>>> = { darwin: 'open', linux: 'xdg-open' };

export interface StandInBrowser {
  env(current: Readonly<Record<string, string>>): Readonly<Record<string, string>>;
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

export async function standInBrowser(root: string): Promise<StandInBrowser> {
  const log = browserLogOf(root);
  if (!existsSync(log)) await writeFile(log, '');
  const bin = process.platform === 'win32' ? await powerShellBrowserStandIn() : await shellOpener(root, log);
  return {
    env: (current) => {
      const key = pathKeyOf(current);
      return { [key]: [bin, current[key] ?? ''].join(delimiter), ...systemBrowserEnv(log) };
    },
    opened: () => openedIn(log),
  };
}

async function shellOpener(root: string, log: string): Promise<string> {
  const opener = SHELL_OPENERS[process.platform];
  if (opener === undefined) throw new Error(`The stand-in browser has no opener for ${process.platform}.`);
  const bin = join(root, 'browser-bin');
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, opener), ['#!/bin/sh', `printf '%s\\n' "$*" >> ${shellQuote(log)}`, ''].join('\n'), { mode: 0o755 });
  return bin;
}

function pathKeyOf(env: Readonly<Record<string, string>>): string {
  if (process.platform !== 'win32') return 'PATH';
  return Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
}

export async function loadSignInPage(url: string): Promise<void> {
  const page = await fetch(url);
  await page.text();
  if (!page.ok) throw new Error(`The sign-in page ${url} answered ${String(page.status)}.`);
}
