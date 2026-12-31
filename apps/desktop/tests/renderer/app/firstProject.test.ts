// @vitest-environment jsdom
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { say } from '@moonshot-ai/testkit/model';
import { expect, it, vi } from 'vitest';

import { conversation, eventually, messageField, press, screen, sendMessage, sidebar, useApp, within } from './support/app';
import { label, starts } from './support/labels';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 180_000 });

const running = useApp({ askForWorkspaceTrust: true });

it('keeps the first draft through a cancelled folder pick and sends it once in the trusted project', async () => {
  const { home, model } = running();
  const directory = join(home.home, 'lighthouse');
  const instructions = 'Use Gull Point as the project name.';
  await mkdir(directory);
  await writeFile(join(directory, 'AGENTS.md'), instructions);
  const question = 'What is this project called?';
  model.script(say('The project is called Gull Point.'));
  sidebar().getByText(label.noProject);
  await sendMessage(question);
  const required = await eventually(() => screen.getByRole('dialog', { name: label.chooseProjectFirst }));
  expect(messageField().textContent).toBe(question);
  expect(model.requests('main')).toHaveLength(0);
  await press(() => within(required).getByRole('button', { name: label.newProjectDialog }));
  const project = await eventually(() => screen.getByRole('dialog', { name: label.newProjectDialog }));
  const pick = () => within(project).getByRole('button', { name: label.pickFolders });
  const showOpenDialog = vi.fn()
    .mockResolvedValueOnce({ canceled: true, filePaths: [] })
    .mockResolvedValueOnce({ canceled: false, filePaths: [directory] });
  vi.stubGlobal('kimiDesktop', { showOpenDialog });
  try {
    await press(pick);
    expect(showOpenDialog).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog', { name: label.addProject })).toBeNull();
    expect(model.requests('main')).toHaveLength(0);
    await press(pick);
    expect(showOpenDialog).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
  await press(() => within(project).getByRole('button', { name: label.createProject }));
  const { workspacesStore } = await import('../../../src/renderer/client/stores/workspaces');
  await eventually(() => {
    expect(Object.values(workspacesStore().trustByWorkspaceId)).toContain(false);
    expect(messageField().textContent).toBe(question);
  });
  expect(model.requests('main')).toHaveLength(0);
  await press(() => conversation().getByRole('button', { name: label.send }));
  const trust = await eventually(() => screen.getByRole('dialog', { name: label.trustProject }));
  await press(() => within(trust).getByRole('button', { name: new RegExp(label.trustAction) }));
  await eventually(() => {
    expect(screen.queryByRole('dialog', { name: label.trustProject })).toBeNull();
    expect(screen.queryByRole('status', { name: label.checkingTrust })).toBeNull();
    expect(messageField().textContent).toBe(question);
  });
  expect(model.requests('main')).toHaveLength(0);
  await press(() => conversation().getByRole('button', { name: label.send }));
  await eventually(() => conversation().getByText('The project is called Gull Point.'));
  conversation().getByRole('listitem', { name: starts(question) });
  expect(model.requests('main').map((request) => request.userTextsSinceReply)).toEqual([[question]]);
  expect(model.requests('main')[0]?.remindersSinceReply.join('\n')).toContain(instructions);
  expect(messageField().textContent).toBe('');
});
