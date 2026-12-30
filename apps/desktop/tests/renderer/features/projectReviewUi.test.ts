// @vitest-environment jsdom
import { createApp, h, nextTick, reactive, ref, type Component } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppProjectRole, KimiWebApi } from '../../../src/renderer/core/api';
import type { ChatTurn } from '../../../src/renderer/core/client/types';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client';
import { resetProjectPanes } from '../../../src/renderer/client/composables';
import { projectsStore } from '../../../src/renderer/client/stores';
import { createFakeKimiWebApi, PROJECT_FIXTURE_ID } from '../../../src/renderer/client/testing';
import { createKimiI18n } from '../../../src/renderer/i18n';

vi.mock('../../../src/renderer/markdown', () => ({ Markdown: { props: ['text'], template: '<div>{{ text }}</div>' } }));

import QuestionStrip from '../../../src/renderer/features/chat/QuestionStrip.vue';
import type { WaitingThreadQuestion } from '../../../src/renderer/features/chat/threadInteraction';
import { assistantRenderBlocks } from '../../../src/renderer/features/chatTurnRendering';
import MemoryEditor from '../../../src/renderer/features/projects/MemoryEditor.vue';
import InstructionsSection from '../../../src/renderer/features/projects/InstructionsSection.vue';
import ProjectDetailsPane from '../../../src/renderer/features/projects/ProjectDetailsPane.vue';
import ProjectSettings from '../../../src/renderer/features/projects/ProjectSettings.vue';
import { clearProjectDrafts } from '../../../src/renderer/features/projects/settings/drafts';
import { projectActions } from '../../../src/renderer/client/composables/projectActions';

const cleanups: (() => void)[] = [];
let api: KimiWebApi;

function mount(component: Component, initial: Record<string, unknown>) {
  const host = document.createElement('div');
  document.body.append(host);
  const props = reactive({ ...initial });
  const exposed = ref<Record<string, (...args: never[]) => unknown> | null>(null);
  const app = createApp({ setup: () => () => h(component, { ref: exposed, ...props }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  const unmount = (): void => {
    app.unmount();
    host.remove();
  };
  cleanups.push(unmount);
  return { host, props, exposed };
}

async function settle(rounds = 12): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

function type(el: HTMLElement, value: string): void {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) el.value = value;
  else el.textContent = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function button(name: string, scope: ParentNode = document): HTMLButtonElement {
  const found = [...scope.querySelectorAll<HTMLButtonElement>('button')].find(
    (item) => item.textContent?.trim() === name || item.getAttribute('aria-label') === name,
  );
  if (found === undefined) throw new Error(`no button "${name}"`);
  return found;
}

beforeEach(() => {
  api = createFakeKimiWebApi({}, { projects: true });
  initClientApi(api);
  localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  vi.stubGlobal('CSS', { escape: (value: string) => value.replaceAll('.', '\\.') });
});

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
  clearProjectDrafts(PROJECT_FIXTURE_ID);
  projectActions().resetProjects();
  resetProjectPanes();
  resetClientApi();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('review: notes and instructions', () => {
  it('saves a note into the note it was typed in, also when another note is opened meanwhile', async () => {
    await api.putProjectMemory(PROJECT_FIXTURE_ID, 'first.md', 'first text');
    await api.putProjectMemory(PROJECT_FIXTURE_ID, 'second.md', 'second text');
    mount(ProjectSettings, { projectId: PROJECT_FIXTURE_ID, tab: 'memory' });
    await settle(20);
    document.querySelector<HTMLElement>('[data-note="first.md"]')!.click();
    await settle();
    type(document.querySelector<HTMLTextAreaElement>('.editor textarea, textarea.editor')!, 'changed first');
    await settle();

    const read = api.getProjectMemory.bind(api);
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let waited = false;
    api.getProjectMemory = async (projectId, file, ...rest) => {
      if (file === 'first.md' && !waited) {
        waited = true;
        await held;
      }
      return read(projectId, file, ...rest);
    };
    const put = vi.spyOn(api, 'putProjectMemory');
    button('Save').click();
    await settle();
    document.querySelector<HTMLElement>('.back')!.click();
    await settle();
    document.querySelector<HTMLElement>('[data-note="second.md"]')!.click();
    await settle();
    release();
    await settle(20);

    expect(put.mock.calls.map(([, file, text]) => [file, text])).toEqual([['first.md', 'changed first']]);
  });

  it('does not overwrite a note that changed while it was being edited in the panel', async () => {
    await api.putProjectMemory(PROJECT_FIXTURE_ID, 'plan.md', 'old');
    mount(MemoryEditor, { projectId: PROJECT_FIXTURE_ID, file: 'plan.md' });
    await vi.waitFor(() => expect(document.querySelector('textarea')).not.toBeNull());
    type(document.querySelector('textarea')!, 'old plus mine');
    await api.putProjectMemory(PROJECT_FIXTURE_ID, 'plan.md', 'written by the coordinator');
    await settle();
    button('Save').click();
    await settle(20);
    expect((await api.getProjectMemory(PROJECT_FIXTURE_ID, 'plan.md')).content).toBe('written by the coordinator');
  });

  it('does not overwrite instructions that changed while they were being edited in the panel', async () => {
    const { host, props } = mount(InstructionsSection, { projectId: PROJECT_FIXTURE_ID, instructions: 'old' });
    host.querySelector<HTMLElement>('[data-edit]')!.click();
    await settle();
    type(host.querySelector<HTMLElement>('[role="textbox"]')!, 'old plus mine');
    await api.updateProjectInstructions(PROJECT_FIXTURE_ID, 'changed in another window');
    props['instructions'] = 'changed in another window';
    await settle();
    button('Save', host).click();
    await settle();
    expect((await api.getProject(PROJECT_FIXTURE_ID)).instructions).toBe('changed in another window');
  });

  it('sends instructions that were not edited, but not a text changed meanwhile or an empty one', async () => {
    await api.updateProjectInstructions(PROJECT_FIXTURE_ID, 'as in the file');
    const { host, props } = mount(InstructionsSection, { projectId: PROJECT_FIXTURE_ID, instructions: 'as in the file' });
    const put = vi.spyOn(api, 'updateProjectInstructions');
    button('Edit instructions', host).click();
    await settle();
    button('Save', host).click();
    await settle(20);
    expect(put.mock.calls).toEqual([[PROJECT_FIXTURE_ID, 'as in the file']]);
    expect(host.querySelector('[data-edit]')).not.toBeNull();

    await api.updateProjectInstructions(PROJECT_FIXTURE_ID, 'changed outside');
    put.mockClear();
    button('Edit instructions', host).click();
    await settle();
    button('Save', host).click();
    await settle(20);
    expect(put).not.toHaveBeenCalled();
    expect(host.querySelector('[role="textbox"]')!.textContent).toBe('changed outside');
    button('Save', host).click();
    await settle(20);
    expect(put.mock.calls).toEqual([[PROJECT_FIXTURE_ID, 'changed outside']]);

    await api.updateProjectInstructions(PROJECT_FIXTURE_ID, '');
    props['instructions'] = '';
    put.mockClear();
    await settle();
    button('Write instructions', host).click();
    await settle();
    button('Save', host).click();
    await settle(20);
    expect(put).not.toHaveBeenCalled();
    expect(button('Write instructions', host)).toBeDefined();
  });

  it('keeps instructions being typed when the panel shows Threads and comes back', async () => {
    const first = mount(ProjectDetailsPane, { projectId: PROJECT_FIXTURE_ID });
    await vi.waitFor(() => expect(first.host.querySelector('.ds')).not.toBeNull());
    button('Edit instructions', first.host).click();
    await settle();
    type(first.host.querySelector<HTMLElement>('[role="textbox"]')!, 'half a page of new instructions');
    await settle();
    cleanups.pop()!();
    const second = mount(ProjectDetailsPane, { projectId: PROJECT_FIXTURE_ID });
    await vi.waitFor(() => expect(second.host.querySelector('.ds')).not.toBeNull());
    if (second.host.querySelector('[role="textbox"]') === null) button('Edit instructions', second.host).click();
    await settle();
    expect(second.host.querySelector('[role="textbox"]')!.textContent).toBe('half a page of new instructions');
  });
});

describe('review: sub-session templates', () => {
  it('saves only what the user changed, so a newer prompt written by the coordinator survives', async () => {
    const { props } = mount(ProjectSettings, { projectId: PROJECT_FIXTURE_ID, tab: 'subSessions' });
    await vi.waitFor(() => expect(document.querySelector('.templates .dt-row')).not.toBeNull());
    const role: AppProjectRole = projectsStore().detailById[PROJECT_FIXTURE_ID]!.roles[0]!;
    props.roleId = role.id;
    await settle();
    await projectActions().putRole(PROJECT_FIXTURE_ID, role.id, { name: role.name, prompt: 'newer prompt from the coordinator' });
    await settle();
    type(document.querySelector<HTMLInputElement>('.role-name-input input, input.role-name-input')!, 'Renamed');
    await settle();
    button('Save', document.querySelector('.role-dialog')!).click();
    await settle(20);
    const saved = (await api.getProject(PROJECT_FIXTURE_ID)).roles.find((item) => item.id === role.id)!;
    expect(saved.name).toBe('Renamed');
    expect(saved.prompt).toBe('newer prompt from the coordinator');
  });
});

describe('review: text being typed in a dialog', () => {
  it('is not thrown away by one press of Escape', async () => {
    mount(ProjectSettings, { projectId: PROJECT_FIXTURE_ID, tab: 'subSessions' });
    await vi.waitFor(() => expect(document.querySelector('.templates')).not.toBeNull());
    const newRole = async (): Promise<void> => {
      button('Add a template', document.querySelector('.project-settings')!).click();
      await vi.waitFor(() => button('Create it yourself', document.querySelector('.more-menu')!).click());
      await settle();
    };
    await newRole();
    type(document.querySelector<HTMLTextAreaElement>('.role-text textarea, textarea.role-text')!, 'a page of instructions for a new role');
    await settle();
    document.querySelector('.role-dialog')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await settle();
    await newRole();
    expect(document.querySelector<HTMLTextAreaElement>('.role-text textarea, textarea.role-text')!.value).toBe('a page of instructions for a new role');
  });
});

const waiting = (id: string): WaitingThreadQuestion => ({
  threadId: `thread-${id}`,
  title: `Thread ${id}`,
  interaction: {
    kind: 'question',
    question: {
      questionId: `question-${id}`,
      sessionId: 's1',
      agentId: `thread-${id}`,
      questions: [{ id: 'q', question: `Delete the data of ${id}?`, options: [{ id: `yes-${id}`, label: 'Yes' }, { id: `no-${id}`, label: 'No' }] }],
    } as never,
  },
});

describe('review: questions of threads above the chat', () => {
  it('keeps showing the question being read when an earlier one is answered elsewhere', async () => {
    const answers: string[] = [];
    const { host, props } = mount(QuestionStrip, {
      questions: [waiting('a'), waiting('b'), waiting('c')],
      index: 0,
      onAnswer: (id: string) => answers.push(id),
    });
    props['onUpdate:index'] = (next: number) => { props['index'] = next; };
    button('Next sub-session that asks', host).click();
    await settle();
    expect(host.textContent).toContain('Delete the data of b?');
    props['questions'] = [waiting('b'), waiting('c')];
    await settle();
    host.querySelector<HTMLElement>('.pq-option')!.click();
    expect(answers).toEqual(['question-b']);
  });
});

describe('review: ordinary sessions', () => {
  it('shows a file written under ~/projects/<repo>/outputs/ as an ordinary Write call', () => {
    const turn = {
      id: 't1', sessionId: 's1', role: 'assistant', no: 1, text: '',
      blocks: [{
        kind: 'tool',
        tool: {
          id: 'w1', name: 'Write', status: 'ok',
          arg: JSON.stringify({ file_path: '/Users/me/projects/model/outputs/metrics.json', content: '{}' }),
        },
      }],
    } as unknown as ChatTurn;
    const kinds = (project?: { outputsDir?: string }) => assistantRenderBlocks(turn, { project }).map((block) => block.kind);
    expect(kinds()).toEqual(['tool']);
    expect(kinds({})).toEqual(['tool']);
    expect(kinds({ outputsDir: '/Users/me/.kimi-code/projects/atlas/outputs' })).toEqual(['tool']);
    expect(kinds({ outputsDir: '/Users/me/projects/model/outputs' })).toEqual(['project']);
  });
});
