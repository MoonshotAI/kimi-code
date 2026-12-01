import type { WorkspaceStatus } from 'shared/types';
import * as vscode from 'vscode';

import { Methods } from '../../shared/bridge';
import type { Handler } from './types';

const INPUT_HISTORY_KEY = 'kimi.inputHistory';
const MAX_HISTORY_SIZE = 100;

// `get` followed by `update` loses an entry when two requests interleave, so
// every read-modify-write of the history runs one at a time.
let historyQueue: Promise<void> = Promise.resolve();

const checkWorkspace: Handler<void, WorkspaceStatus> = async (_, ctx) => {
  return {
    hasWorkspace: ctx.workDir !== null,
    path: ctx.workDir ?? undefined,
    workspaceRoot: ctx.workspaceRoot ?? undefined,
  };
};

const openFolder: Handler<void, { ok: boolean }> = async () => {
  await vscode.commands.executeCommand('vscode.openFolder');
  return { ok: true };
};

const getInputHistory: Handler<void, string[]> = async (_, ctx) => {
  await historyQueue;
  return ctx.workspaceState.get<string[]>(INPUT_HISTORY_KEY, []);
};

const addInputHistory: Handler<{ text: string }, { ok: boolean }> = async ({ text }, ctx) => {
  const run = historyQueue.then(async () => {
    const history = ctx.workspaceState.get<string[]>(INPUT_HISTORY_KEY, []);
    if (history[history.length - 1] === text) return;
    history.push(text);
    if (history.length > MAX_HISTORY_SIZE) {
      history.shift();
    }
    await ctx.workspaceState.update(INPUT_HISTORY_KEY, history);
  });
  historyQueue = run.then(
    () => undefined,
    () => undefined,
  );
  await run;
  return { ok: true };
};

export const workspaceHandlers: Record<string, Handler<any, any>> = {
  [Methods.CheckWorkspace]: checkWorkspace,
  [Methods.OpenFolder]: openFolder,
  [Methods.GetInputHistory]: getInputHistory,
  [Methods.AddInputHistory]: addInputHistory,
};
