import { IBootstrapService, type Scope } from '@moonshot-ai/agent-core-v2';
import { SESSION_RATING_PREVIEW_ENV, SessionRatingHost } from '@moonshot-ai/kimi-code-product/session-rating/node';
import type { ServerLogger } from './pinoLoggerService';
import { isEnvFlagEnabled, isServerTelemetryDisabled } from './telemetry';

export function createServerSessionRating(
  core: Scope,
  logger: ServerLogger,
): SessionRatingHost {
  const preview = isEnvFlagEnabled(
    core.accessor.get(IBootstrapService).getEnv(SESSION_RATING_PREVIEW_ENV),
  );
  return new SessionRatingHost(core, {
    preview,
    telemetryDisabled: () => isServerTelemetryDisabled(core),
    log: (message, properties) => {
      logger.info(properties, message);
    },
  });
}
