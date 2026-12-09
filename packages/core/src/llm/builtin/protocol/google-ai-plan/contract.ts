export type GoogleAIPlanContent =
  | { readonly type: 'text'; readonly text: string }
  | {
      readonly type: 'image' | 'audio' | 'video' | 'document';
      readonly data?: string;
      readonly uri?: string;
      readonly mime_type: string;
    };

export type GoogleAIPlanInputStep =
  | {
      readonly type: 'user_input' | 'model_output';
      readonly content: GoogleAIPlanContent[];
    }
  | {
      readonly type: 'thought';
      readonly signature?: string;
      readonly summary?: GoogleAIPlanContent[];
    }
  | {
      readonly type: 'function_call';
      readonly id: string;
      readonly name: string;
      readonly arguments: unknown;
      readonly signature?: string;
    }
  | {
      readonly type: 'function_result';
      readonly call_id: string;
      readonly name: string;
      readonly result: unknown;
      readonly is_error?: boolean;
    };

export interface GoogleAIPlanFunctionTool {
  readonly type: 'function';
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
}

export interface GoogleAIPlanGenerationConfig {
  readonly max_output_tokens?: number;
  readonly temperature?: number;
  readonly top_p?: number;
  readonly seed?: number;
  readonly stop_sequences?: readonly string[];
  readonly thinking_level?: string;
  readonly thinking_summaries?: string;
  readonly tool_choice?:
    | 'auto'
    | 'any'
    | 'none'
    | { readonly allowed_tools: { readonly mode: 'any'; readonly tools: readonly string[] } };
}

export interface GoogleAIPlanRequestBody {
  readonly model: string;
  readonly input: readonly GoogleAIPlanInputStep[];
  readonly stream: true;
  readonly store: boolean;
  readonly system_instruction?: string;
  readonly tools?: readonly GoogleAIPlanFunctionTool[];
  readonly previous_interaction_id?: string;
  readonly continuation_token?: string;
  readonly service_tier?: string;
  readonly generation_config: GoogleAIPlanGenerationConfig;
}

export interface GoogleAIPlanRequest {
  readonly params: GoogleAIPlanRequestBody;
}

export interface GoogleAIPlanExtraParams {
  readonly thinkingLevel?: string;
  readonly thinkingSummaries?: 'auto' | 'none';
  readonly serviceTier?: 'standard' | 'priority' | 'flex' | 'deferred';
  readonly store?: boolean;
  readonly previousInteractionId?: string;
  readonly continuationToken?: string;
}

export interface GoogleAIPlanOptions {
  readonly extras?: GoogleAIPlanExtraParams;
}

export type GoogleAIPlanStreamEvent = Record<string, unknown>;
