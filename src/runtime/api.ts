import { cleanBaseUrl, postJson } from "./http.js";
import { PRICING } from "./pricing.js";
import { jsonInstruction, parseJsonObject } from "./schema.js";
import {
  RejectedAnswerError,
  type Runtime,
  type RuntimeRequest,
  type RuntimeResponse,
} from "./types.js";

export interface ClaudeApiRuntimeOptions {
  /** Anthropic API key */
  apiKey: string;
  /** Model for steps that do not set their own. Default: "claude-opus-5-6" */
  model?: string;
  /** Max output tokens, thinking included. Default: 16000 */
  maxTokens?: number;
  /** Address of the API, without /v1. Default: "https://api.anthropic.com" */
  baseUrl?: string;
  /** Timeout in ms for steps that do not set their own. Default: 300_000 */
  defaultTimeoutMs?: number;
}

interface ClaudeMessage {
  content?: Array<{ type: string; text?: string }>;
  usage?: { input_tokens?: number; output_tokens?: number };
  model?: string;
  stop_reason?: string;
  /** Why the API refused */
  stop_details?: unknown;
}

/**
 * Runtime using the Anthropic API directly via fetch.
 * No SDK dependency — just HTTP calls. Works anywhere.
 *
 * Usage:
 *   const runtime = new ClaudeApiRuntime({ apiKey: process.env.ANTHROPIC_API_KEY! });
 *   const result = await myPipeline.run(input, { runtime });
 */
export class ClaudeApiRuntime implements Runtime {
  readonly #apiKey: string;
  readonly #model: string;
  readonly #maxTokens: number;
  readonly #baseUrl: string;
  readonly #defaultTimeoutMs?: number;

  constructor(options: ClaudeApiRuntimeOptions) {
    if (!options.apiKey) {
      throw new Error("ClaudeApiRuntime requires an apiKey. Set ANTHROPIC_API_KEY env var.");
    }
    this.#apiKey = options.apiKey.trim();
    this.#model = options.model ?? "claude-opus-5-6";
    this.#maxTokens = options.maxTokens ?? 16_000;
    this.#baseUrl = cleanBaseUrl(options.baseUrl ?? "https://api.anthropic.com");
    this.#defaultTimeoutMs = options.defaultTimeoutMs;
  }

  async execute(request: RuntimeRequest): Promise<RuntimeResponse> {
    const model = request.model ?? this.#model;
    if (request.tools?.length) {
      throw new Error("Steps with tools need the claude-cli runtime. This one only sends text.");
    }
    const startMs = Date.now();

    let content = request.prompt;
    if (request.outputSchema) content += jsonInstruction(request.outputSchema);

    const data = await postJson<ClaudeMessage>(
      `${this.#baseUrl}/v1/messages`,
      { "x-api-key": this.#apiKey, "anthropic-version": "2023-06-01" },
      {
        model,
        max_tokens: this.#maxTokens,
        system: request.systemPrompt || undefined,
        temperature: request.temperature,
        messages: [{ role: "user", content }],
      },
      request.timeoutMs ?? this.#defaultTimeoutMs,
    );

    const text = (data.content ?? [])
      .filter((c) => c.type === "text")
      .map((c) => c.text ?? "")
      .join("");
    const usage = {
      inputTokens: data.usage?.input_tokens ?? 0,
      outputTokens: data.usage?.output_tokens ?? 0,
    };
    // Dated names such as claude-haiku-4-5-20251001 cost the same as the short ones.
    const price = PRICING[model.replace(/-\d{8}$/, "")];
    const costUsd = price
      ? (usage.inputTokens * price.input + usage.outputTokens * price.output) / 1_000_000
      : null;

    const cut = data.stop_reason !== "end_turn";
    if (cut || !text.trim()) {
      // Fail instead of passing a cut answer to the next step.
      const why = cut ? (data.stop_details ?? data.stop_reason ?? "no stop_reason") : "no text";
      throw new RejectedAnswerError(
        `Incomplete answer from ${model}: ${JSON.stringify(why).slice(0, 200)}`,
        { text, usage, costUsd },
      );
    }

    return {
      text,
      structured: request.outputSchema ? parseJsonObject(text) : undefined,
      usage,
      costUsd,
      durationMs: Date.now() - startMs,
      model: data.model ?? model,
    };
  }
}
