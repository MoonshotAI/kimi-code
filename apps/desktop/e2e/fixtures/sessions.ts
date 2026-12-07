import type { Locator } from '@playwright/test';

import type { DesktopApp } from './app';

export const sidebarOf = (app: DesktopApp): Locator => 
  app.window.getByRole('complementary').filter({ has: app.window.getByRole('button', { name: /^(New Session|新建会话)/ }) });

export const sessionRowById = (app: DesktopApp, id: string): Locator => sidebarOf(app).locator(`[data-session-id="${id}"]`);
