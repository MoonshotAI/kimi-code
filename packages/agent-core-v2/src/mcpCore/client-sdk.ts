import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  AnnotationsSchema,
  AudioContentSchema,
  CallToolResultSchema,
  EmbeddedResourceSchema,
  ErrorCode,
  ImageContentSchema,
  McpError,
  ResourceLinkSchema,
  TextContentSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

import { isAbortError } from '#/_base/utils/abort';
import { isMcpTransportFailure, McpToolOutcomeUnknownError } from './client-shared';

const REQUEST_TIMEOUT_CODE: number = ErrorCode.RequestTimeout;

let toolResultSchema: typeof CallToolResultSchema | undefined;

// MCP only asks for an ISO 8601 `lastModified`, which may leave out the seconds. The SDK's own
// schema rejects the whole tool result for that since zod 4.4.
function getToolResultSchema(): typeof CallToolResultSchema {
  if (toolResultSchema !== undefined) return toolResultSchema;
  const lastModified = z.union([
    z.iso.datetime({ offset: true }),
    z.iso.datetime({ offset: true, precision: -1 }),
  ]);
  const annotations = AnnotationsSchema.extend({ lastModified: lastModified.optional() }).optional();
  const block = z.union([
    TextContentSchema.extend({ annotations }),
    ImageContentSchema.extend({ annotations }),
    AudioContentSchema.extend({ annotations }),
    ResourceLinkSchema.extend({ annotations }),
    EmbeddedResourceSchema.extend({ annotations }),
  ]);
  toolResultSchema = CallToolResultSchema.extend({
    content: z.array(block).default([]),
  }) as unknown as typeof CallToolResultSchema;
  return toolResultSchema;
}

export class McpSdkClient extends Client {
  override async callTool(
    ...[params, resultSchema, options]: Parameters<Client['callTool']>
  ): ReturnType<Client['callTool']> {
    // The SDK clears transport on close, even for calls already in flight.
    // Only a missing transport at entry proves the SDK could not send the call.
    const transport = this.transport;
    const sessionId = transport?.sessionId;
    try {
      return await super.callTool(params, resultSchema ?? getToolResultSchema(), options);
    } catch (error) {
      if (!transport || options?.signal?.aborted || isAbortError(error)) throw error;
      // An HTTP 404 for an established MCP session explicitly rejects that session.
      if (sessionId && error instanceof StreamableHTTPError && error.code === 404) {
        throw new McpError(ErrorCode.ConnectionClosed, 'MCP session expired');
      }
      const timedOut = error instanceof McpError && error.code === REQUEST_TIMEOUT_CODE;
      if (error instanceof Error && (isMcpTransportFailure(error) || timedOut)) {
        throw new McpToolOutcomeUnknownError(error);
      }
      throw error;
    }
  }
}
