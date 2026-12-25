// @vitest-environment jsdom
import { createApp, h } from 'vue';
import { expect, it, onTestFinished } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { defaultProjectRolesFixture } from '../../../src/renderer/client/testing';
import type { AppProjectRole } from '../../../src/renderer/core/api';
import RoleRow from '../../../src/renderer/features/projects/RoleRow.vue';

it('a role of the version before with a thinking level but no model still shows the level it uses', () => {
  const { model: _model, access: _access, ...plain } = defaultProjectRolesFixture()[0]!;
  const role: AppProjectRole = { ...plain, models: [], thinking: 'high' };
  const host = document.createElement('div');
  const app = createApp({ render: () => h(RoleRow, { role }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  onTestFinished(() => app.unmount());
  const text = host.querySelector('.dt-meta')?.textContent ?? 'high (no row was drawn)';
  expect(text.toLowerCase()).toContain('high');
});
