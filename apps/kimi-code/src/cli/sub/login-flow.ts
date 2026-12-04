import { createKimiHarness, type ManagedAccountProfile } from '@moonshot-ai/kimi-code-sdk';
import { OAuthAccessDeniedError, type KimiRegion } from '@moonshot-ai/kimi-code-oauth';

import { createKimiCodeHostIdentity } from '#/cli/host-identity';
import { CLI_CLIENT_KIND } from '#/constant/app';
import { formatManagedLoginSuccessLabel } from '#/utils/login-workspace-label';
import { openUrl } from '#/utils/open-url';
import { persistedKimiOAuthRef, regionForBareLogin } from '#/utils/region';

export function parseRegionFlag(value: string): KimiRegion {
  if (value !== 'mainland-cn' && value !== 'global') {
    process.stderr.write(`Invalid --region "${value}" (expected "mainland-cn" or "global").\n`);
    process.exit(1);
  }
  return value;
}

export async function runLoginFlow(options: { region?: KimiRegion } = {}): Promise<never> {
  const region = options.region ?? regionForBareLogin(persistedKimiOAuthRef());
  const identity = createKimiCodeHostIdentity();
  const harness = createKimiHarness({
    identity,
    uiMode: 'cli',
    clientKind: CLI_CLIENT_KIND,
  });
  const controller = new AbortController();
  process.once('SIGINT', () => {
    controller.abort();
  });
  try {
    const result = await harness.auth.login(undefined, {
      signal: controller.signal,
      region,
      onDeviceCode: (data) => {
        const url = data.verificationUriComplete || data.verificationUri;
        process.stderr.write(
          [
            '',
            `Opening browser for Kimi device login: ${url}`,
            `If the browser did not open, paste the URL above and enter code: ${data.userCode}`,
            data.expiresIn !== null && data.expiresIn !== undefined
              ? `Code expires in ${data.expiresIn}s.`
              : undefined,
            'Waiting for authorization to complete…',
            '',
          ]
            .filter((line): line is string => line !== undefined)
            .join('\n'),
        );
        try {
          openUrl(url);
        } catch {}
      },
    });
    let profile: ManagedAccountProfile | undefined;
    if (typeof harness.auth.getAccountProfile === 'function') {
      try {
        const profileRes = await harness.auth.getAccountProfile(result.providerName);
        if (profileRes.kind === 'ok') {
          profile = profileRes.profile;
        }
      } catch {}
    }
    const loginLabel = formatManagedLoginSuccessLabel(
      profile,
      `Logged in to ${result.providerName}.`,
    );
    process.stderr.write(`${loginLabel}\n`);
    process.exit(0);
  } catch (error) {
    if (controller.signal.aborted) {
      process.stderr.write('Login cancelled.\n');
    } else if (error instanceof OAuthAccessDeniedError) {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`Login cancelled: ${message}\n`);
    } else {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`Login failed: ${message}\n`);
    }
    process.exit(1);
  }
}
