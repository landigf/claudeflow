import type { ZodType } from "zod";

/**
 * Runtime is the abstraction over how LLM calls are executed.
 * Implementations: ClaudeCliRuntime (local), ClaudeApiRuntime and OpenAICompatibleRuntime (HTTP),
 * MockRuntime (testing).
 */
export interface Runtime {
  execute(request: RuntimeRequest): Promise<RuntimeResponse>;
}

export interface RuntimeRequest {
  /** The fully interpolated prompt */
  prompt: string;
  /** Optional system prompt */
  systemPrompt?: string;
  /** Zod schema for structured output extraction */
  outputSchema?: ZodType;
  /** Tools the step is allowed to use */
  tools?: string[];
  /** Timeout in ms */
  timeoutMs?: number;
  /** Model override */
  model?: string;
  /** Temperature (0-1) */
  temperature?: number;
}

export interface RuntimeResponse {
  /** Raw text response */
  text: string;
  /** Parsed, unvalidated structured output. Pipeline applies outputSchema exactly once. */
  structured?: unknown;
  /** Token usage */
  usage: TokenUsage;
  /** Estimated cost in USD, or null when the price is not known */
  costUsd: number | null;
  /** Wall-clock duration */
  durationMs: number;
  /** Model that was used */
  model: string;
}

/**
 * A runtime throws this for an answer it received but cannot use: empty, filtered or cut.
 * The attempt fails, and the trace still counts its tokens.
 */
export class RejectedAnswerError extends Error {
  constructor(
    message: string,
    readonly answer: Pick<RuntimeResponse, "text" | "usage" | "costUsd">,
  ) {
    super(message);
  }
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
}
