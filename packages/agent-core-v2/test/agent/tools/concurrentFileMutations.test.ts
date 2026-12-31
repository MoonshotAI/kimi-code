import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as nativePath from 'node:path';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { EditTool } from '#/features/edit/tools/editTool';
import { WriteTool } from '#/features/files/tools/write/writeTool';
import { FileEditService } from '#/features/edit/app/fileEditService';
import type { Environment } from '#/environment/environment';
import { HostFileSystem } from '#/os/backends/node-local/hostFsService';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';

import { stubAgentEnvironment } from '../../environment/stubs';
import { stubWorkspaceContext } from '../../session/workspaceContext/stub-workspace-context';
import { runNativeTool, startNativeTool } from '../../tools/fixtures/execute-tool';

interface AgentTools {
  readonly edit: EditTool;
  readonly write: WriteTool;
}

describe('file changes from agents working at the same time', () => {
  let dir: string;
  let file: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'concurrent-mutation-'));
    file = join(dir, 'shared.txt');
    await writeFile(file, 'one\ntwo\n');
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  function agent(fs: IHostFileSystem = new HostFileSystem()): AgentTools {
    const environment = stubAgentEnvironment({
      identity: { environmentId: 'local', generation: 'test' },
      capabilities: new Set(['fs'] as const),
      host: {
        osKind: 'Linux',
        shellPath: '/bin/bash',
        pathClass: process.platform === 'win32' ? 'win32' : 'posix',
        homeDir: dir,
        ready: Promise.resolve(),
      },
      path: nativePath,
      workspace: { mapRoots: (roots: unknown) => roots },
      fs,
      status: 'ready',
      onDidChangeStatus: () => ({ dispose: () => {} }),
      dispose: () => {},
    } as unknown as Environment);
    const workspace = stubWorkspaceContext(dir);
    return {
      edit: new EditTool(new FileEditService(fs), environment, workspace),
      write: new WriteTool(environment, workspace),
    };
  }

  function agentHeldBeforeWriting(): { tools: AgentTools; reached: Promise<void>; release: () => void } {
    const fs = new HostFileSystem();
    const writeText = fs.writeText.bind(fs);
    let markReached!: () => void;
    let release!: () => void;
    const reached = new Promise<void>((resolve) => { markReached = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    fs.writeText = async (path, data) => {
      markReached();
      await gate;
      await writeText(path, data);
    };
    return { tools: agent(fs), reached, release };
  }

  function agentReportingItsTurn(): { tools: AgentTools; lookedUpFile: Promise<void> } {
    const fs = new HostFileSystem();
    const realpath = fs.realpath.bind(fs);
    let markLookedUp!: () => void;
    const lookedUpFile = new Promise<void>((resolve) => { markLookedUp = resolve; });
    fs.realpath = async (path) => {
      const resolved = await realpath(path);
      markLookedUp();
      return resolved;
    };
    return { tools: agent(fs), lookedUpFile };
  }

  const editOne = (path: string) => ({ path, old_string: 'one', new_string: 'ONE' });
  const editTwo = (path: string) => ({ path, old_string: 'two', new_string: 'TWO' });

  it.each([
    {
      change: 'an edit of another line',
      run: (tools: AgentTools, path: string) => runNativeTool(tools.edit, { args: editTwo(path) }),
      content: 'ONE\nTWO\n',
    },
    {
      change: 'an append',
      run: (tools: AgentTools, path: string) =>
        runNativeTool(tools.write, { args: { path, content: 'three\n', mode: 'append' as const } }),
      content: 'ONE\ntwo\nthree\n',
    },
    {
      change: 'an overwrite',
      run: (tools: AgentTools, path: string) =>
        runNativeTool(tools.write, { args: { path, content: 'rewritten\n' } }),
      content: 'rewritten\n',
    },
  ])('keeps $change made while another agent is editing the file', async ({ run, content }) => {
    const first = agentHeldBeforeWriting();
    const firstResult = runNativeTool(first.tools.edit, { args: editOne(file) });
    await first.reached;
    const second = agentReportingItsTurn();
    const secondResult = run(second.tools, file);
    await Promise.race([second.lookedUpFile, secondResult]);
    first.release();

    expect((await firstResult).isError).not.toBe(true);
    expect((await secondResult).isError).not.toBe(true);
    expect(await readFile(file, 'utf8')).toBe(content);
  });

  async function expectBothEditsThrough(otherPath: string): Promise<void> {
    const first = agentHeldBeforeWriting();
    const firstResult = runNativeTool(first.tools.edit, { args: editOne(file) });
    await first.reached;
    const second = agentReportingItsTurn();
    const secondResult = runNativeTool(second.tools.edit, { args: editTwo(otherPath) });
    await Promise.race([second.lookedUpFile, secondResult]);
    first.release();
    await Promise.all([firstResult, secondResult]);

    expect(await readFile(file, 'utf8')).toBe('ONE\nTWO\n');
  }

  it('keeps both edits when one agent reaches the file through a link', async () => {
    const link = join(dir, 'link.txt');
    await symlink(file, link);
    await expectBothEditsThrough(link);
  });

  it.runIf(process.platform === 'win32')('keeps both edits when one agent writes the path in another letter case with forward slashes', async () => {
    await expectBothEditsThrough(file.toUpperCase().replaceAll('\\', '/'));
  });

  it('keeps both writes when one agent creates the file through a linked directory', async () => {
    await mkdir(join(dir, 'real'));
    await symlink(join(dir, 'real'), join(dir, 'linked'), 'junction');
    const first = agentHeldBeforeWriting();
    const firstResult = runNativeTool(first.tools.write, {
      args: { path: join(dir, 'linked', 'new.txt'), content: 'one\n' },
    });
    await first.reached;
    const second = agentReportingItsTurn();
    const secondResult = runNativeTool(second.tools.write, {
      args: { path: join(dir, 'real', 'new.txt'), content: 'two\n', mode: 'append' },
    });
    await Promise.race([second.lookedUpFile, secondResult]);
    first.release();
    await Promise.all([firstResult, secondResult]);

    expect(await readFile(join(dir, 'real', 'new.txt'), 'utf8')).toBe('one\ntwo\n');
  });

  it('does not hold up changes to other files', async () => {
    const other = join(dir, 'other.txt');
    await writeFile(other, 'two\n');
    const first = agentHeldBeforeWriting();
    const firstResult = runNativeTool(first.tools.edit, { args: editOne(file) });
    await first.reached;

    await runNativeTool(agent().edit, { args: editTwo(other) });
    expect(await readFile(other, 'utf8')).toBe('TWO\n');

    first.release();
    await firstResult;
  });

  it('drops a waiting edit that is stopped and lets later ones through', async () => {
    const first = agentHeldBeforeWriting();
    const firstResult = runNativeTool(first.tools.edit, { args: editOne(file) });
    await first.reached;
    const controller = new AbortController();
    const second = agentReportingItsTurn();
    const stopped = startNativeTool(second.tools.edit, { args: editTwo(file), signal: controller.signal });
    const stoppedResult = stopped.wait();
    await Promise.race([second.lookedUpFile, stoppedResult]);
    controller.abort();
    await stoppedResult;
    const last = agentReportingItsTurn();
    const third = runNativeTool(last.tools.edit, {
      args: { path: file, old_string: 'ONE', new_string: '1' },
    });
    await Promise.race([last.lookedUpFile, third]);
    first.release();

    expect((await firstResult).isError).not.toBe(true);
    expect((await third).isError).not.toBe(true);
    expect(await readFile(file, 'utf8')).toBe('1\ntwo\n');
  });
});
