import { cleanBaseUrl, postJson } from "./http.js";
import { jsonInstruction, parseJsonObject } from "./schema.js";
import {
  RejectedAnswerError,
  type Runtime,
  type RuntimeRequest,
  type RuntimeResponse,
} from "./types.js";

export interface OpenAICompatibleRuntimeOptions {
  /** API key. Leave it out for local servers such as Ollama. */
  apiKey?: string;
  /** Model for steps that do not set their own. */
  model?: string;
  /** Max output tokens, reasoning included. Default: the provider's own limit */
  maxTokens?: number;
  /** Address of the API, path included. Default: "https://api.openai.com/v1" */
  baseUrl?: string;
  /** Timeout in ms for steps that do not set their own. Default: 300_000 */
  defaultTimeoutMs?: number;
}

interface ChatCompletion {
  model?: string;
  choices?: Array<{
    finish_reason?: string | null;
    message?: { content?: string | Array<{ text?: string }> | null; refusal?: string | null };
    error?: unknown;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  };
  error?: unknown;
}

/** The reasons that mark a whole answer. Together AI sends "eos", older TGI servers "eos_token". */
const COMPLETE = ["stop", "eos", "eos_token"];

/** Hosts that want max_completion_tokens: OpenAI's reasoning models reject max_tokens. */
const OPENAI_HOSTS =
  /(^|\.)(api\.openai\.com|(openai|services\.ai|cognitiveservices)\.azure\.com)$/;

/**
 * Runtime for OpenAI's Chat Completions API and every server that speaks it:
 * OpenAI, Gemini, Ollama, LM Studio, vLLM.
 *
 * Usage:
 *   const runtime = new OpenAICompatibleRuntime({
 *     baseUrl: "http://127.0.0.1:11434/v1",
 *     model: "qwen3:4b",
 *   });
 *   const result = await myPipeline.run(input, { runtime });
 */
export class OpenAICompatibleRuntime implements Runtime {
  readonly #apiKey?: string;
  readonly #model?: string;
  readonly #maxTokens?: number;
  readonly #baseUrl: string;
  readonly #maxTokensField: string;
  readonly #defaultTimeoutMs?: number;

  constructor(options: OpenAICompatibleRuntimeOptions = {}) {
    this.#apiKey = options.apiKey?.trim();
    this.#model = options.model;
    this.#maxTokens = options.maxTokens;
    this.#defaultTimeoutMs = options.defaultTimeoutMs;
    this.#baseUrl = cleanBaseUrl(options.baseUrl ?? "https://api.openai.com/v1");
    this.#maxTokensField = OPENAI_HOSTS.test(new URL(this.#baseUrl).hostname)
      ? "max_completion_tokens"
      : "max_tokens";
  }

  async execute(request: RuntimeRequest): Promise<RuntimeResponse> {
    const model = request.model ?? this.#model;
    if (!model) {
      throw new Error("No model set. Pass a model to the runtime or set one on the step.");
    }
    if (request.tools?.length) {
      throw new Error("Steps with tools need the claude-cli runtime. This one only sends text.");
    }
    const startMs = Date.now();

    const messages = [{ role: "user", content: request.prompt }];
    if (request.outputSchema) messages[0].content += jsonInstruction(request.outputSchema);
    if (request.systemPrompt) messages.unshift({ role: "system", content: request.systemPrompt });

    const data = await postJson<ChatCompletion>(
      `${this.#baseUrl}/chat/completions`,
      this.#apiKey ? { Authorization: `Bearer ${this.#apiKey}` } : {},
      {
        model,
        messages,
        temperature: request.temperature,
        [this.#maxTokensField]: this.#maxTokens,
      },
      request.timeoutMs ?? this.#defaultTimeoutMs,
    );

    const choice = data.choices?.[0];
    const content = choice?.message?.content;
    const text = Array.isArray(content)
      ? content.map((part) => part.text ?? "").join("")
      : (content ?? "");
    const usage = {
      inputTokens: data.usage?.prompt_tokens ?? 0,
      outputTokens: data.usage?.completion_tokens ?? 0,
      cacheReadTokens: data.usage?.prompt_tokens_details?.cached_tokens,
    };
    // Prices differ by provider and change often, so the trace keeps tokens only.
    const costUsd = null;

    const reason = choice?.finish_reason;
    const cut = reason && !COMPLETE.includes(reason);
    if (cut || !text.trim()) {
      // Fail instead of passing a cut answer to the next step.
      const why =
        data.error ?? choice?.error ?? choice?.message?.refusal ?? (cut ? reason : "no text");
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
