export type OpenAIContentPart = {
  type: 'text' | 'image_url' | 'audio_url' | 'video_url';
  text?: string | undefined;
  image_url?: { url: string; id?: string | null } | undefined;
  audio_url?: { url: string; id?: string | null } | undefined;
  video_url?: { url: string; id?: string | null } | undefined;
  [extension: string]: unknown;
};

export type OpenAIWireToolCall = {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
  [extension: string]: unknown;
};

export type OpenAIWireMessage =
  | { role: 'system' | 'user'; content: string | OpenAIContentPart[] }
  | {
      role: 'assistant';
      content: string | OpenAIContentPart[] | null;
      tool_calls?: OpenAIWireToolCall[];
    }
  | { role: 'tool'; tool_call_id: string; content: string | OpenAIContentPart[] };

export type OpenAIRawUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  cached_tokens?: number;
  prompt_cache_hit_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number } | null;
  completion_tokens_details?: { reasoning_tokens?: number } | null;
};

export type OpenAIRawStreamToolCallDelta = {
  index?: number | string;
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string } | null;
  extras?: Record<string, unknown> | null;
  [extension: string]: unknown;
};

export type OpenAIRawChunk = {
  id?: string;
  choices?: {
    delta?: {
      role?: string;
      content?: string | (OpenAIContentPart | null)[] | null;
      reasoning_content?: string | null;
      tool_calls?: OpenAIRawStreamToolCallDelta[];
    };
    finish_reason?: string | null;
    usage?: OpenAIRawUsage | null;
  }[];
  usage?: OpenAIRawUsage | null;
};
