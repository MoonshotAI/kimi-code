import {
  createKimiHarness,
  loadRuntimeConfigSafe,
  type ManagedAccountProfile,
} from '@moonshot-ai/kimi-code-sdk';
import { OAuthAccessDeniedError } from '@moonshot-ai/kimi-code-account';
import {
  KIMI_REGION_PROFILES,
  type KimiRegion,
} from '@moonshot-ai/agent-core-v2/features/serviceRegion/profile';
import {
  flushTelemetry,
  initializeTelemetry,
  setTelemetryContext,
  setTelemetryIdentity,
  track,
  withTelemetryContext,
} from '@moonshot-ai/kimi-telemetry';

import { finalizeHeadlessRun } from '#/cli/headless-exit';
import { createKimiCodeHostIdentity } from '#/cli/host-identity';
import { createCliTelemetryBootstrap } from '#/cli/telemetry';
import {
  CLI_CLIENT_KIND,
  CLI_SHUTDOWN_TIMEOUT_MS,
  CLI_USER_AGENT_PRODUCT,
} from '#/constant/app';
import { formatManagedLoginSuccessLabel } from '#/utils/login-workspace-label';
import { openUrl } from '#/utils/open-url';
import {
  currentKimiRegionResolution,
  persistedKimiOAuthRef,
  regionForBareLogin,
} from '#/utils/region';

export function parseRegionFlag(value: string): KimiRegion {
  if (value !== 'mainland-cn' && value !== 'global') {
    process.stderr.write(`Invalid --region "${value}" (expected "mainland-cn" or "global").\n`);
    process.exit(1);
  }
  return value;
}

export async function runLoginFlow(options: { region?: KimiRegion } = {}): Promise<void> {
  const region = options.region ?? regionForBareLogin(persistedKimiOAuthRef());
  const identity = createKimiCodeHostIdentity();
  const bootstrap = createCliTelemetryBootstrap();
  const harness = createKimiHarness({
    homeDir: bootstrap.homeDir,
    identity,
    uiMode: 'cli',
    clientKind: CLI_CLIENT_KIND,
    telemetry: {
      track,
      withContext: withTelemetryContext,
      setContext: setTelemetryContext,
      setIdentity: setTelemetryIdentity,
      flush: () => flushTelemetry(),
    },
  });
  const { config } = loadRuntimeConfigSafe(harness.configPath);
  const resolution = currentKimiRegionResolution();
  const telemetryRegion = region ?? resolution.region;
  const telemetryRegionSource = region === undefined ? resolution.source : 'login';
  initializeTelemetry({
    homeDir: bootstrap.homeDir,
    deviceId: bootstrap.deviceId,
    enabled: config.telemetry !== false,
    appName: CLI_USER_AGENT_PRODUCT,
    version: identity.version,
    uiMode: 'cli',
    region: telemetryRegion,
    regionSource: telemetryRegionSource,
    resolveRegion: () => ({ region: telemetryRegion, source: telemetryRegionSource }),
    endpoint: () => KIMI_REGION_PROFILES[telemetryRegion].telemetryEndpoint,
    getAccessToken: async () => (await harness.auth.getCachedAccessToken()) ?? null,
    getIdentity: () => harness.auth.resolveIdentity(),
  });
  const controller = new AbortController();
  process.once('SIGINT', () => {
    controller.abort();
  });
  let exitCode = 1;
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
    exitCode = 0;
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
  }
  await flushTelemetry({ timeoutMs: CLI_SHUTDOWN_TIMEOUT_MS });
  process.exitCode = exitCode;
  await finalizeHeadlessRun(process, [process.stdout, process.stderr], () => exitCode);
}
