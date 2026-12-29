import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { ClientOptions } from '@modelcontextprotocol/sdk/client/index.js';
import type { AnySchema, SchemaOutput } from '@modelcontextprotocol/sdk/server/zod-compat.js';
import type { RequestOptions } from '@modelcontextprotocol/sdk/shared/protocol.js';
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
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import type {
  JsonSchemaType,
  JsonSchemaValidator,
  jsonSchemaValidator,
} from '@modelcontextprotocol/sdk/validation/types.js';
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

// The SDK compiles the output schema of every tool each time it lists them, which blocks the
// thread for seconds on a server with many tools. A schema is compiled here the first time its
// tool returns structured content. One that cannot be compiled is not checked against, so the
// tool's result is still returned.
class OnDemandSchemaValidator implements jsonSchemaValidator {
  private compiler: AjvJsonSchemaValidator | undefined;

  getValidator<T>(schema: JsonSchemaType): JsonSchemaValidator<T> {
    let validate: JsonSchemaValidator<T> | undefined;
    return (input) => {
      validate ??= this.compile<T>(schema);
      return validate(input);
    };
  }

  private compile<T>(schema: JsonSchemaType): JsonSchemaValidator<T> {
    this.compiler ??= new AjvJsonSchemaValidator();
    try {
      return this.compiler.getValidator<T>(schema);
    } catch {
      return (input) => ({ valid: true, data: input as T, errorMessage: undefined });
    }
  }
}

export class McpSdkClient extends Client {
  constructor(clientInfo: ConstructorParameters<typeof Client>[0], options?: ClientOptions) {
    super(clientInfo, { jsonSchemaValidator: new OnDemandSchemaValidator(), ...options });
  }

  override request<T extends AnySchema>(
    request: Parameters<Client['request']>[0],
    resultSchema: T,
    options?: RequestOptions,
  ): Promise<SchemaOutput<T>> {
    const isToolResult = (resultSchema as AnySchema) === CallToolResultSchema;
    return super.request(request, isToolResult ? (getToolResultSchema() as AnySchema as T) : resultSchema, options);
  }

  override async callTool(
    ...[params, resultSchema, options]: Parameters<Client['callTool']>
  ): ReturnType<Client['callTool']> {
    // The SDK clears transport on close, even for calls already in flight.
    // Only a missing transport at entry proves the SDK could not send the call.
    const transport = this.transport;
    const sessionId = transport?.sessionId;
    try {
      return await super.callTool(params, resultSchema, options);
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
