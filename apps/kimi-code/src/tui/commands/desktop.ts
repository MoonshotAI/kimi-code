import { kimiCodeOfficialInstallUrl } from '#/constant/region-urls';
import { t } from '#/i18n';
import { openUrl, type OpenUrlDeps } from '#/utils/open-url';

import type { SlashCommandHost } from './dispatch';

export interface DesktopCommandIO {
  readonly stderr?: Pick<NodeJS.WriteStream, 'write'>;
  readonly openUrlDeps?: OpenUrlDeps;
}

export async function handleDesktopCommand(
  host: SlashCommandHost,
  args = '',
  io: DesktopCommandIO = {},
): Promise<void> {
  const trimmed = args.trim().toLowerCase();
  // A first prompt or `/new` may still be assembling the session: wait it out
  // so the handoff opens that session instead of falling back to the install
  // page on a transiently empty `host.session`.
  if (trimmed !== 'install') await host.waitForSessionAssembly();
  const session = host.session;
  if (trimmed === 'install' || session === undefined) {
    const url = kimiCodeOfficialInstallUrl();
    host.showStatus(t('tui.messages.desktopOpenedInBrowser', { url }));
    openUrl(url, undefined, io.openUrlDeps);
    return;
  }

  const deepLink = `kimi-code://sessions/${encodeURIComponent(session.id)}`;
  const stderr = io.stderr ?? process.stderr;
  host.setExitOpenUrl(deepLink);
  host.setExitForegroundTask(async () => {
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = (): void => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const timer = setTimeout(done, 300);
      timer.unref?.();
      openUrl(
        deepLink,
        () => {
          stderr.write(
            `${t('tui.messages.desktopLaunchFailed', {
              sessionId: session.id,
              installUrl: kimiCodeOfficialInstallUrl(),
            })}\n`,
          );
          clearTimeout(timer);
          done();
        },
        io.openUrlDeps,
      );
    });
  });
  await host.stop();
}
