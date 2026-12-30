// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import { initClientApi, resetClientApi } from '../../src/renderer/client/client';
import { clientPinia, projectsStore } from '../../src/renderer/client/stores';
import { createFakeKimiWebApi } from '../../src/renderer/client/testing';
import { createKimiI18n } from '../../src/renderer/i18n';
import ArchivedProjects from '../../src/renderer/components/settings/ArchivedProjects.vue';
import { projectActions } from '../../src/renderer/client/composables/projectActions';

let app: App | undefined;

beforeEach(async () => {
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  initClientApi(createFakeKimiWebApi({}, { projects: true }));
  await projectActions().loadProjects();
});

afterEach(() => {
  app?.unmount();
  document.body.replaceChildren();
  projectActions().resetProjects();
  resetClientApi();
  vi.unstubAllGlobals();
});

it('restores an archived project to the sidebar, and asks before it deletes one', async () => {
  const project = projectsStore().projects[0]!;
  await projectActions().archiveProject(project.id, true);
  const inSidebar = () => projectsStore().sidebarProjects.some((item) => item.id === project.id && !item.archived);
  expect(inSidebar()).toBe(false);

  const host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () => h(ArchivedProjects, {
      projects: projectsStore().projects.filter((item) => item.archivedAt !== undefined),
      formatTime: () => '2026-12-24 09:00',
    }),
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.use(clientPinia);
  app.mount(host);

  const row = host.querySelector<HTMLElement>(`[data-archived-project="${project.id}"]`)!;
  expect(row.textContent).toContain(project.name);
  expect(row.textContent).toContain('Archived 2026-12-24 09:00');

  row.querySelector<HTMLButtonElement>('[data-project-delete]')!.click();
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"], [role="alertdialog"]')).not.toBeNull());
  expect(projectsStore().projects.some((item) => item.id === project.id)).toBe(true);
  [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button, [role="alertdialog"] button')]
    .find((button) => button.textContent?.trim() === 'Cancel')!.click();
  await nextTick();

  row.querySelector<HTMLButtonElement>('[data-project-restore]')!.click();
  await vi.waitFor(() => expect(inSidebar()).toBe(true));
  expect(host.querySelector(`[data-archived-project="${project.id}"]`)).toBeNull();
});
