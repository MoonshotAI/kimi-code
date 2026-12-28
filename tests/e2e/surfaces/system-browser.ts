import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';

import { FAKE_MCP_OAUTH_APPROVE, powerShellBrowserStandIn, systemBrowserEnv } from '@moonshot-ai/testkit/fixtures';

import { pathKeyOf } from './environment';

const SHELL_OPENERS: Readonly<Partial<Record<NodeJS.Platform, string>>> = { darwin: 'open', linux: 'xdg-open' };

export interface StandInBrowser {
  env(current: Readonly<Record<string, string>>): Readonly<Record<string, string>>;
  opened(): readonly string[];
  outcomeOf(url: string): { readonly problem?: string } | undefined;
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
    outcomeOf: (url) => {
      const lines = openedIn(log);
      if (lines.includes(url)) return {};
      const problem = lines.find((line) => !URL.canParse(line));
      return problem === undefined ? undefined : { problem };
    },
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

export async function loadSignInPage(url: string): Promise<void> {
  const page = await fetch(url);
  await page.text();
  if (!page.ok) throw new Error(`The sign-in page ${url} answered ${String(page.status)}.`);
}

const PAGE_TITLE = /<title>([^<]*)<\/title>/u;
const APPROVE_FORM = /<form method="post" action="([^"]+)">([\s\S]*?)<\/form>/u;
const HIDDEN_FIELD = /<input type="hidden" name="([^"]+)" value="([^"]*)">/gu;

export async function authorizationPageTitle(url: string): Promise<string> {
  const page = await fetch(url);
  const html = await page.text();
  if (!page.ok) throw new Error(`The authorization page ${url} answered ${String(page.status)}: ${html}`);
  return PAGE_TITLE.exec(html)?.[1] ?? '';
}

export async function approveAuthorizationPage(url: string): Promise<void> {
  const page = await fetch(url);
  const html = await page.text();
  if (!page.ok) throw new Error(`The authorization page ${url} answered ${String(page.status)}: ${html}`);
  const form = APPROVE_FORM.exec(html);
  if (form === null || !form[2]!.includes(`>${FAKE_MCP_OAUTH_APPROVE}</button>`)) throw new Error(`The authorization page ${url} has no ${FAKE_MCP_OAUTH_APPROVE} button: ${html}`);
  const fields = new URLSearchParams([...form[2]!.matchAll(HIDDEN_FIELD)].map(([, name, value]): [string, string] => [name!, value!]));
  const landed = await fetch(new URL(form[1]!, url), { method: 'POST', body: fields });
  const answer = await landed.text();
  if (!landed.ok) throw new Error(`Approving ${url} ended on ${landed.url}, which answered ${String(landed.status)}: ${answer}`);
}
