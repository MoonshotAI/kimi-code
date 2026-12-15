#!/usr/bin/env node

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { Writable } from 'node:stream';
import { format } from 'node:util';

import { trackedFiles } from './ratchet.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const ROOT_CONFIG = 'vitest.config.ts';
const EXCEPTIONS_FILE = 'scripts/checks/test-preset.json';
const CONFIG_FILE = /(?:^|\/)vitest(?:\.[\w-]+)?\.config\.[cm]?[jt]s$/;
const PRESET_ENTRY = '@moonshot-ai/testkit/vitest/preset';
const PRESET_IMPORT = /import\s*\{[^}]*\buseIsolatedTestProcess\b[^}]*\}\s*from\s*['"](?:@moonshot-ai\/testkit\/vitest\/preset|#\/vitest\/preset)['"]/;
const FULL_ENTRY_IMPORT = /^\s*import\s+(?!type\s)[^'";]*?['"](?:@moonshot-ai\/testkit\/vitest|#\/vitest\/index)['"]/m;
const PRESET_CALL = /^useIsolatedTestProcess\(/m;

export function loadsPreset(text) {
  return PRESET_IMPORT.test(text) && PRESET_CALL.test(text);
}

export function presetProblems(projects, exceptions, readText) {
  const problems = new Set();
  const names = new Set(projects.map((project) => project.name));
  for (const project of projects) {
    const excepted = exceptions.some((exception) => exception.project === project.name);
    const loads = project.setupFiles.some((file) => {
      const text = readText(file);
      return text !== undefined && loadsPreset(text);
    });
    const fullEntry = project.setupFiles.filter((file) => FULL_ENTRY_IMPORT.test(readText(file) ?? ''));
    if (fullEntry.length > 0) {
      problems.add(
        `${project.name} (${project.root}) imports the full @moonshot-ai/testkit/vitest entry in ${fullEntry.join(', ')}; a setup file runs before every test file, so import useIsolatedTestProcess from ${PRESET_ENTRY} (#/vitest/preset inside testkit) and leave the full entry, which also loads the KAP harness, the fake model and their dependencies, to the test files that use them`,
      );
    }
    if (loads && excepted) {
      problems.add(`${project.name} loads the preset now; remove its entry from ${EXCEPTIONS_FILE}`);
    } else if (!loads && !excepted && fullEntry.length === 0) {
      problems.add(
        project.setupFiles.length === 0
          ? `${project.name} (${project.root}) has no setupFiles, so nothing calls useIsolatedTestProcess()`
          : `${project.name} (${project.root}) has setupFiles ${project.setupFiles.join(', ')}, but none of them imports useIsolatedTestProcess from ${PRESET_ENTRY} and calls it`,
      );
    }
  }
  for (const exception of exceptions) {
    if (!names.has(exception.project)) problems.add(`${EXCEPTIONS_FILE} lists ${exception.project}, which no Vitest config defines; remove the entry`);
    if (typeof exception.reason !== 'string' || exception.reason.trim() === '') problems.add(`${EXCEPTIONS_FILE} lists ${exception.project} without a reason`);
  }
  return [...problems];
}

function repoRelative(path) {
  return relative(ROOT, path).split('\\').join('/');
}

async function projectsOf(createVitest, config) {
  const output = [];
  const held = new Writable({
    write(chunk, _encoding, done) {
      output.push(String(chunk));
      done();
    },
  });
  const { warn } = console;
  console.warn = (...parts) => output.push(`${format(...parts)}\n`);
  try {
    const vitest = await createVitest('test', { root: dirname(join(ROOT, config)), config: join(ROOT, config), watch: false }, { logLevel: 'silent' }, { stdout: held, stderr: held });
    try {
      return vitest.projects.map((project) => ({
        name: project.name,
        root: repoRelative(project.config.root) || '.',
        configFile: project.vite.config.configFile === undefined ? undefined : repoRelative(project.vite.config.configFile),
        setupFiles: project.config.setupFiles.map(repoRelative),
      }));
    } finally {
      await vitest.close();
    }
  } catch (error) {
    process.stderr.write(output.join(''));
    throw error;
  } finally {
    console.warn = warn;
  }
}

async function vitestProjects() {
  const { createVitest } = await import('vitest/node');
  const configs = [ROOT_CONFIG, ...trackedFiles(ROOT, (file) => CONFIG_FILE.test(file) && !file.includes('node_modules/') && file !== ROOT_CONFIG)];
  const resolved = new Set();
  const projects = [];
  for (const config of configs) {
    if (resolved.has(config)) continue;
    for (const project of await projectsOf(createVitest, config)) {
      if (project.configFile !== undefined) resolved.add(project.configFile);
      projects.push(project);
    }
  }
  return projects;
}

function readOptional(file) {
  const path = join(ROOT, file);
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
}

export async function main(args) {
  if (args.length > 0) {
    process.stderr.write(`✗ test-preset: unsupported arguments ${args.join(' ')}\n`);
    return 2;
  }
  const { exceptions } = JSON.parse(readFileSync(join(ROOT, EXCEPTIONS_FILE), 'utf8'));
  const projects = await vitestProjects();
  const problems = presetProblems(projects, exceptions, readOptional);
  if (problems.length > 0) {
    process.stderr.write(
      [
        `✗ test-preset: ${problems.length} problem(s) with the testkit test-process preset`,
        '  Why: a Vitest project without useIsolatedTestProcess() reads the developer\'s home, git config and KIMI_* variables and can reach the network, so its tests pass or fail depending on the machine.',
        ...problems.map((problem) => `  - ${problem}`),
        `  What to do: add a setup file that calls useIsolatedTestProcess() and list it in the project's setupFiles (see packages/testkit/docs/fixtures.md). A project that cannot use the preset goes into ${EXCEPTIONS_FILE} with the reason, and the PR says why.`,
      ].join('\n') + '\n',
    );
    return 1;
  }
  const names = new Set(projects.map((project) => project.name));
  process.stdout.write(`✓ test-preset: ${names.size - exceptions.length} Vitest projects load the testkit test-process preset; ${exceptions.length} listed exception(s)\n`);
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = await main(process.argv.slice(2));
}
