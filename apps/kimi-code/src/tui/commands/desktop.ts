import { kimiCodeOfficialInstallUrl } from '#/constant/app';
import { t } from '#/tui/i18n';
import { openUrl } from '#/utils/open-url';

import type { SlashCommandHost } from './dispatch';

export async function handleDesktopCommand(host: SlashCommandHost): Promise<void> {
  const url = kimiCodeOfficialInstallUrl();
  host.showStatus(t({ en: `${url} — opened in your browser`, zh: `已在浏览器中打开 ${url}` }));
  openUrl(url);
}
