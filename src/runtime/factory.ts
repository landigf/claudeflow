import { ClaudeApiRuntime } from "./api.js";
import { ClaudeCliRuntime, type ClaudeCliRuntimeOptions } from "./cli.js";
import { OpenAICompatibleRuntime } from "./openai.js";
import type { Runtime } from "./types.js";

/** Each API provider reads <env>_API_KEY and <env>_BASE_URL. */
const API_PROVIDERS = {
  anthropic: { env: "ANTHROPIC", baseUrl: "https://api.anthropic.com", needsKey: true },
  openai: { env: "OPENAI", baseUrl: "https://api.openai.com/v1", needsKey: true },
  gemini: {
    env: "GEMINI",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    needsKey: true,
  },
  ollama: { env: "OLLAMA", baseUrl: "http://127.0.0.1:11434/v1", needsKey: false },
  "openai-compatible": { env: "OPENAI_COMPATIBLE", baseUrl: undefined, needsKey: false },
};

export type RuntimeProvider = "claude-cli" | keyof typeof API_PROVIDERS;

/** The options of ClaudeCliRuntime, plus the ones below. Only defaultTimeoutMs works everywhere. */
export interface RuntimeFactoryOptions extends ClaudeCliRuntimeOptions {
  /** Default: "claude-cli" */
  provider?: RuntimeProvider;
  /** API providers only: model for steps that do not set their own */
  model?: string;
  /** API providers only: max output tokens per call */
  maxTokens?: number;
  /** API providers only. Default: <env>_BASE_URL, then the provider's own address */
  baseUrl?: string;
  /** API providers only. Default: <env>_API_KEY */
  apiKey?: string;
}

/** Create a runtime from a provider name. An option the provider cannot use is an error. */
export function createRuntime(options: RuntimeFactoryOptions = {}): Runtime {
  const { provider = "claude-cli", defaultTimeoutMs, ...rest } = options;
  const { model, maxTokens, baseUrl, apiKey, ...cliOptions } = rest;

  if (provider === "claude-cli") {
    rejectUnused({ model, maxTokens, baseUrl, apiKey }, "an API provider");
    return new ClaudeCliRuntime({ ...cliOptions, defaultTimeoutMs });
  }
  if (!Object.hasOwn(API_PROVIDERS, provider)) {
    const known = ["claude-cli", ...Object.keys(API_PROVIDERS)].join(", ");
    throw new Error(`Unknown runtime "${provider}". Use one of: ${known}`);
  }
  rejectUnused(cliOptions, "claude-cli");

  const preset = API_PROVIDERS[provider];
  const url = baseUrl || process.env[`${preset.env}_BASE_URL`] || preset.baseUrl;
  if (!url) {
    throw new Error(`${provider} needs a base URL. Pass one or set ${preset.env}_BASE_URL.`);
  }
  const key = apiKey || process.env[`${preset.env}_API_KEY`] || "";
  if (preset.needsKey && !key) {
    throw new Error(`${provider} needs an API key. Set ${preset.env}_API_KEY.`);
  }
  const Api = provider === "anthropic" ? ClaudeApiRuntime : OpenAICompatibleRuntime;
  return new Api({ apiKey: key, model, maxTokens, baseUrl: url, defaultTimeoutMs });
}

/** Stop on options that would be ignored, such as a spending limit. */
function rejectUnused(options: object, owner: string): void {
  const unused = Object.entries(options)
    .filter(([, value]) => value !== undefined)
    .map(([name]) => name);
  if (unused.length > 0) {
    throw new Error(`Only ${owner} can use: ${unused.join(", ")}`);
  }
}
