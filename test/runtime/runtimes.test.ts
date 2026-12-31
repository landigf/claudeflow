import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { type RequestListener, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ClaudeApiRuntime,
  ClaudeCliRuntime,
  OpenAICompatibleRuntime,
  type RuntimeProvider,
  createRuntime,
  map,
  pipeline,
  step,
  traceToOtlp,
  z,
} from "../../src/index.js";

const chat = (content: unknown, finish_reason = "stop") => ({
  model: "served-model",
  choices: [{ finish_reason, message: { content } }],
  usage: {
    prompt_tokens: 12,
    completion_tokens: 8,
    prompt_tokens_details: { cached_tokens: 3 },
  },
});

/** Replace the network with one fixed reply and return what was sent. */
function stubFetch(body: unknown, status = 200) {
  const mock = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => new Response(JSON.stringify(body), { status }));
  return () => {
    const [url, init] = mock.mock.calls[0] as [string, RequestInit];
    return {
      url,
      headers: init.headers as Record<string, string>,
      body: JSON.parse(String(init.body)),
    };
  };
}

/** Run a test against a real local server. */
async function withServer(listener: RequestListener, test: (address: string) => Promise<void>) {
  const server = createServer(listener).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    await test(`127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

beforeEach(() => {
  for (const name of ["ANTHROPIC", "OPENAI", "GEMINI", "OLLAMA", "OPENAI_COMPATIBLE"]) {
    vi.stubEnv(`${name}_API_KEY`, undefined);
    vi.stubEnv(`${name}_BASE_URL`, undefined);
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("OpenAICompatibleRuntime", () => {
  it("sends the prompts and the schema, and returns text, JSON and tokens", async () => {
    const sent = stubFetch(chat('Here it is: {"ok":true}'));
    const runtime = new OpenAICompatibleRuntime({ apiKey: "test-key\n", model: "any" });
    const result = await runtime.execute({
      prompt: "Return JSON",
      systemPrompt: "You are precise",
      temperature: 0,
      outputSchema: z.object({ ok: z.boolean() }),
    });

    const { url, headers, body } = sent();
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    expect(headers.Authorization).toBe("Bearer test-key");
    expect(body).toMatchObject({ model: "any", temperature: 0 });
    expect(body.messages[0]).toEqual({ role: "system", content: "You are precise" });
    expect(body.messages[1].content).toMatch(/^Return JSON\n\nRespond with ONLY a JSON object/);
    expect(body.messages[1].content).toContain('"ok"');
    expect(result).toMatchObject({
      text: 'Here it is: {"ok":true}',
      structured: { ok: true },
      usage: { inputTokens: 12, outputTokens: 8, cacheReadTokens: 3 },
      costUsd: null,
      model: "served-model",
    });
  });

  it("applies output transforms exactly once in a pipeline", async () => {
    stubFetch(chat('{"count":1}'));
    const task = step("checked")
      .output(z.object({ count: z.number().transform((value) => value + 1) }))
      .prompt("checked");
    const runtime = new OpenAICompatibleRuntime({ model: "any" });
    const result = await pipeline("transform-once").step(task).run({}, { runtime });
    expect(result.output).toEqual({ count: 2 });
  });

  it("uses the model of the step before its own", async () => {
    const sent = stubFetch(chat("hi"));
    await new OpenAICompatibleRuntime({ model: "own" }).execute({ prompt: "hi", model: "step" });
    expect(sent().body.model).toBe("step");
  });

  it("names the token limit the way each server expects, and only when one is set", async () => {
    const limits = async (options: { baseUrl?: string; maxTokens?: number }) => {
      const sent = stubFetch(chat("hi"));
      await new OpenAICompatibleRuntime({ model: "any", ...options }).execute({ prompt: "hi" });
      const { max_tokens, max_completion_tokens } = sent().body;
      vi.restoreAllMocks();
      return { max_tokens, max_completion_tokens };
    };
    expect(await limits({ maxTokens: 9 })).toEqual({ max_completion_tokens: 9 });
    for (const host of ["eu.api.openai.com", "x.openai.azure.com", "x.services.ai.azure.com"]) {
      expect(await limits({ maxTokens: 9, baseUrl: `https://${host}/v1` })).toEqual({
        max_completion_tokens: 9,
      });
    }
    expect(await limits({ maxTokens: 9, baseUrl: "http://127.0.0.1:1/v1/" })).toEqual({
      max_tokens: 9,
    });
    expect(await limits({})).toEqual({});
  });

  it("joins the text parts some servers return", async () => {
    stubFetch(chat([{ type: "text", text: "hello " }, { type: "thinking" }, { text: "world" }]));
    const runtime = new OpenAICompatibleRuntime({ model: "any" });
    expect((await runtime.execute({ prompt: "hi" })).text).toBe("hello world");
  });

  it("accepts other names for a whole answer, and no reason at all", async () => {
    const runtime = new OpenAICompatibleRuntime({ model: "any" });
    for (const reason of ["eos", "eos_token", null]) {
      stubFetch(chat("whole", reason as string));
      expect((await runtime.execute({ prompt: "hi" })).text).toBe("whole");
    }
  });

  it.each([
    ["cut by the token limit", chat('{"ok":', "length"), "length"],
    ["filtered", chat("partial", "content_filter: RECITATION"), "RECITATION"],
    ["interrupted", chat("partial", "insufficient_system_resource"), "insufficient"],
    ["blank", chat(" \n"), "no text"],
    ["without choices", {}, "no text"],
    ["an error", { error: { message: "Provider overloaded" } }, "Provider overloaded"],
    [
      "a refusal",
      { choices: [{ finish_reason: "stop", message: { content: null, refusal: "I can't help" } }] },
      "I can't help",
    ],
  ])("rejects an answer that is %s, and says why", async (_, body, why) => {
    stubFetch(body);
    const runtime = new OpenAICompatibleRuntime({ model: "any" });
    await expect(runtime.execute({ prompt: "hi" })).rejects.toThrow(why);
  });

  it("finds the JSON after a model's reasoning", async () => {
    stubFetch(chat('<think>They want {a}. Easy.</think>{"ok":true}'));
    const runtime = new OpenAICompatibleRuntime({ model: "any" });
    const outputSchema = z.object({ ok: z.boolean() });
    const { structured } = await runtime.execute({ prompt: "hi", outputSchema });
    expect(structured).toEqual({ ok: true });
  });

  it("keeps the braces inside a list of strings", async () => {
    const list = ["if (x) { return; }", "const a = {};"];
    stubFetch(chat(JSON.stringify(list)));
    const runtime = new OpenAICompatibleRuntime({ model: "any" });
    const task = step("code").prompt("hi").output(z.array(z.string()));
    expect((await pipeline("list").step(task).run({}, { runtime })).output).toEqual(list);
  });

  it("reports HTTP errors, a missing model and steps that need tools", async () => {
    stubFetch({ error: "model not found" }, 404);
    const runtime = new OpenAICompatibleRuntime({ model: "any" });
    await expect(runtime.execute({ prompt: "hi" })).rejects.toThrow("Error 404 from");
    await expect(runtime.execute({ prompt: "hi", tools: ["Read"] })).rejects.toThrow("tools");
    await expect(new OpenAICompatibleRuntime().execute({ prompt: "hi" })).rejects.toThrow("model");
  });
});

describe("HTTP runtimes", () => {
  const both = (options: { baseUrl: string; apiKey?: string; defaultTimeoutMs?: number }) => [
    createRuntime({ provider: "openai-compatible", model: "any", ...options }),
    createRuntime({ provider: "anthropic", apiKey: "test-key", ...options }),
  ];

  it("say why no answer came", async () => {
    let closed = "";
    const silent: RequestListener = () => {};
    await withServer(silent, async (address) => {
      closed = address;
    });
    for (const runtime of both({ baseUrl: `http://${closed}` })) {
      await expect(runtime.execute({ prompt: "hi" })).rejects.toThrow(/No answer.*ECONNREFUSED/);
    }
    await withServer(silent, async (address) => {
      for (const runtime of both({ baseUrl: `http://${address}`, defaultTimeoutMs: 30 })) {
        await expect(runtime.execute({ prompt: "hi" })).rejects.toThrow(/No answer.*timeout/);
      }
      for (const runtime of both({ baseUrl: `http://${address}` })) {
        const request = { prompt: "hi", timeoutMs: 30 };
        await expect(runtime.execute(request)).rejects.toThrow(/No answer.*timeout/);
      }
    });
  });

  it("take 0 as no timeout, and round a fraction", async () => {
    const answer = {
      ...chat("hi"),
      content: [{ type: "text", text: "hi" }],
      stop_reason: "end_turn",
    };
    await withServer(
      (_, res) => void setTimeout(() => res.end(JSON.stringify(answer)), 20),
      async (address) => {
        for (const runtime of both({ baseUrl: `http://${address}` })) {
          for (const timeoutMs of [0, 1500.5]) {
            expect((await runtime.execute({ prompt: "hi", timeoutMs })).text).toBe("hi");
          }
        }
      },
    );
  });

  it("report a reply that is not JSON", async () => {
    await withServer(
      (_, res) => res.end("<html>"),
      async (address) => {
        for (const runtime of both({ baseUrl: `http://${address}` })) {
          await expect(runtime.execute({ prompt: "hi" })).rejects.toThrow(
            "did not answer with JSON",
          );
        }
      },
    );
  });

  it("never show a key that cannot be sent", async () => {
    for (const runtime of both({ baseUrl: "http://127.0.0.1:1", apiKey: "first\nsecond" })) {
      const error = await runtime.execute({ prompt: "hi" }).catch((e: Error) => e);
      expect(String(error)).toContain("API key");
      expect(String(error)).not.toMatch(/first|second/);
    }
  });

  it.each([
    ["localhost:8080/v1", "http://"],
    ["user:s3cret@localhost/v1", "http://"],
    ["https://user:s3cret@localhost/v1", "password"],
  ])("refuse the address %s without repeating it", (baseUrl, message) => {
    expect(() => both({ baseUrl })).toThrow(message);
    expect(() => both({ baseUrl })).not.toThrow(/s3cret/);
  });
});

describe("a rejected answer in a pipeline", () => {
  const replies = (...bodies: unknown[]) => {
    const mock = vi.spyOn(globalThis, "fetch");
    for (const body of bodies) mock.mockResolvedValueOnce(new Response(JSON.stringify(body)));
  };
  const runtime = new OpenAICompatibleRuntime({ model: "any" });
  const task = step("task").prompt("hi").retry({ maxAttempts: 2, baseDelayMs: 1 });

  it("is retried and keeps its text and tokens in the trace", async () => {
    replies(chat("Half a sen", "length"), chat("Whole."));
    const { output, trace } = await pipeline("retried").step(task).run({}, { runtime });
    expect(output).toBe("Whole.");
    expect(trace.steps[0].attempts[0].response).toBe("Half a sen");
    expect(trace.totalTokens).toEqual({ inputTokens: 24, outputTokens: 16 });
  });

  it("leaves its tokens and the reason when every attempt fails", async () => {
    replies(chat("Half a sen", "length"), chat("Half a sen", "length"));
    const { trace } = await pipeline("failed").step(task).run({}, { runtime });
    expect(trace.status).toBe("failed");
    expect(trace.steps[0].error).toContain('"length"');
    expect(trace.totalTokens).toEqual({ inputTokens: 24, outputTokens: 16 });
    // The price is not known, so the export must not say that the calls were free.
    const exported = traceToOtlp(trace).resourceSpans[0].scopeSpans[0].spans[1].attributes;
    expect(exported.map(({ key }) => key)).not.toContain("claudeflow.attempt.0.cost_usd");
  });

  it("is still counted when the fallback answers", async () => {
    replies(chat("Half a sen", "length"), chat("Half a sen", "length"), chat("Whole."));
    const other = task.fallback(step("other").prompt("hi"));
    const { output, trace } = await pipeline("rescued").step(other).run({}, { runtime });
    expect(output).toBe("Whole.");
    expect(trace.steps[0].attempts.map(({ response }) => response)).toEqual([
      ...["Half a sen", "Half a sen", "Whole."],
    ]);

    replies(chat("Half a sen", "length"), chat("Half a sen", "length"));
    const fixed = task.fallback(step("fixed").fn(() => "Default."));
    const second = await pipeline("rescued").step(fixed).run({}, { runtime });
    expect(second.output).toBe("Default.");
    expect(second.trace.totalTokens).toEqual({ inputTokens: 24, outputTokens: 16 });

    replies(chat("Half a sen", "length"), chat("Half a sen", "length"), chat("Half", "length"));
    const none = await pipeline("lost").step(other).run({}, { runtime });
    expect(none.trace.status).toBe("failed");
    expect(none.trace.totalTokens).toEqual({ inputTokens: 36, outputTokens: 24 });

    replies(chat("Half a sen", "length"), chat("Half a sen", "length"));
    const broken = task.fallback(step("broken").fn(() => Promise.reject(new Error("no default"))));
    const last = await pipeline("lost").step(broken).run({}, { runtime });
    expect(last.trace.steps[0].error).toBe("no default");
    expect(last.trace.totalTokens).toEqual({ inputTokens: 24, outputTokens: 16 });
  });

  it("does the same for one item of a map", async () => {
    replies(chat("Whole."), chat("Half a sen", "length"));
    const once = step("once").prompt("{item}");
    const input = { items: ["a", "b"] };
    const { trace } = await pipeline("mapped").map(map("items", once)).run(input, { runtime });
    expect(trace.status).toBe("partial");
    expect(trace.steps[1].error).toContain('"length"');
    expect(trace.totalTokens).toEqual({ inputTokens: 24, outputTokens: 16 });
  });
});

describe("ClaudeApiRuntime", () => {
  const reply = (text: string, stop_reason: string) => ({
    content: [{ type: "thinking", thinking: "" }, ...(text ? [{ type: "text", text }] : [])],
    usage: { input_tokens: 1_000_000, output_tokens: 1_000_000 },
    model: "served-model",
    stop_reason,
  });

  it("sends every option of the step and its own", async () => {
    const sent = stubFetch(reply("hi", "end_turn"));
    const runtime = new ClaudeApiRuntime({ apiKey: "test-key\n", model: "own", maxTokens: 9 });
    await runtime.execute({ prompt: "hi", systemPrompt: "You are precise", temperature: 0 });
    expect(sent().headers["x-api-key"]).toBe("test-key");
    expect(sent().body).toEqual({
      model: "own",
      max_tokens: 9,
      system: "You are precise",
      temperature: 0,
      messages: [{ role: "user", content: "hi" }],
    });
  });

  it("tells the model which fields to return and estimates only known prices", async () => {
    const sent = stubFetch(reply('{"ok":true}', "end_turn"));
    const runtime = new ClaudeApiRuntime({ apiKey: "test-key" });
    const request = { prompt: "Return JSON", outputSchema: z.object({ ok: z.boolean() }) };
    const known = await runtime.execute(request);
    expect(sent().body.model).toBe("claude-opus-5-6");
    expect(sent().body.messages[0].content).toContain('"ok"');
    expect(known).toMatchObject({ structured: { ok: true }, costUsd: 24 });
    const price = async (model: string) => (await runtime.execute({ ...request, model })).costUsd;
    expect(await price("claude-haiku-4-5-20251001")).toBe(6);
    expect(await price("new-model")).toBeNull();
  });

  it.each([
    ["cut", reply("Half a sen", "max_tokens"), '"max_tokens"'],
    ["blank", reply("", "end_turn"), "no text"],
    ["a refusal", { ...reply("", "refusal"), stop_details: { category: "cyber" } }, "cyber"],
  ])("rejects an answer that is %s, says why and counts its cost", async (_, body, why) => {
    stubFetch(body);
    const runtime = new ClaudeApiRuntime({ apiKey: "test-key" });
    const task = step("task").prompt("hi");
    const { trace } = await pipeline("rejected").step(task).run({}, { runtime });
    expect(trace.steps[0].error).toContain(why);
    expect(trace.totalCostUsd).toBe(24);
    await expect(runtime.execute({ prompt: "hi", tools: ["Read"] })).rejects.toThrow("tools");
  });
});

describe("ClaudeCliRuntime", () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), "claudeflow-"));
  afterAll(() => rmSync(folder, { recursive: true }));

  /** A stand-in for the claude command. */
  const command = path.join(folder, "claude.cjs");
  const standIn = (js: string) => {
    writeFileSync(command, `#!/usr/bin/env node\n${js}\n`);
    chmodSync(command, 0o755);
  };
  const reply = (result: string) =>
    standIn(`const prompt = require("fs").readFileSync(0, "utf8");
const args = process.argv.slice(2);
console.log(JSON.stringify({ is_error: false, total_cost_usd: 0.5, ${result} }));`);

  it("sends the schema and the options, and reads the JSON reply", async () => {
    reply('result: "Done: " + JSON.stringify({ prompt, args })');
    const { structured, costUsd } = await createRuntime({ command, maxTurns: 3 }).execute({
      prompt: "Classify",
      outputSchema: z.object({ category: z.string() }),
    });
    const { prompt, args } = structured as { prompt: string; args: string[] };
    expect(prompt).toMatch(/^Classify\n\nRespond with ONLY a JSON object.*"category"/s);
    expect(args.join(" ")).toContain("--permission-mode plan --max-turns 3");
    expect(costUsd).toBe(0.5);
  });

  it("keeps the cost of a run that stopped without a result", async () => {
    reply('subtype: "error_max_turns"');
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const request = { prompt: "Classify", outputSchema: z.object({ category: z.string() }) };
    expect((await createRuntime({ command }).execute(request)).costUsd).toBe(0.5);
  });

  it("says why the command failed, and stops it at the timeout", async () => {
    standIn('console.log("Usage limit reached"); process.exitCode = 1;');
    const run = () => createRuntime({ command, defaultTimeoutMs: 2000 }).execute({ prompt: "hi" });
    await expect(run()).rejects.toThrow("code 1: Usage limit reached");
    standIn("setTimeout(() => {}, 5000);");
    const early = createRuntime({ command, defaultTimeoutMs: 50 });
    await expect(early.execute({ prompt: "hi" })).rejects.toThrow("timed out after 50ms");
  });
});

describe("schema instructions", () => {
  it("never run the caller's own code", async () => {
    stubFetch(chat('{"title":" Hello ","tags":["a"]}'));
    const task = step("clean")
      .prompt("clean")
      .output(
        z.object({
          title: z.preprocess((value) => (value as string).trim(), z.string()),
          tags: z.any().refine((value) => value.length > 0),
        }),
      );
    const runtime = new OpenAICompatibleRuntime({ model: "any" });
    const { output } = await pipeline("clean").step(task).run({}, { runtime });
    expect(output).toEqual({ title: "Hello", tags: ["a"] });
  });

  it("describe the JSON the model has to write", async () => {
    enum Level {
      Low = 0,
      High = 1,
    }
    const sent = stubFetch(chat("{}"));
    await new OpenAICompatibleRuntime({ model: "any" }).execute({
      prompt: "",
      outputSchema: z.object({
        category: z.enum(["bug", "feature"]),
        count: z.number().default(2),
        score: z.number().transform((value) => value * 2),
        note: z.string().optional(),
        tags: z.array(z.string().nullable()),
        extra: z.record(z.unknown()),
        id: z.coerce.string(),
        due: z.coerce.date(),
        kind: z.literal("task"),
        level: z.nativeEnum(Level),
        status: z.nativeEnum({ 200: "ok", 404: "missing" } as const),
        email: z.string().brand("email"),
        size: z.string().pipe(z.coerce.number()),
      }),
    });
    const { content } = sent().body.messages[0];
    expect(JSON.parse(content.slice(content.indexOf("{")))).toEqual({
      type: "object",
      properties: {
        category: { type: "string", enum: ["bug", "feature"] },
        count: { type: "number" },
        score: { type: "number" },
        note: { type: "string" },
        tags: { type: "array", items: { anyOf: [{ type: "string" }, { type: "null" }] } },
        extra: {},
        id: { type: "string" },
        due: { type: "string" },
        kind: { const: "task" },
        level: { enum: [0, 1] },
        status: { enum: ["ok", "missing"] },
        email: { type: "string" },
        size: { type: "string" },
      },
      required: [
        ...["category", "score", "tags", "extra", "id", "due"],
        ...["kind", "level", "status", "email", "size"],
      ],
    });
  });
});

describe("createRuntime", () => {
  it("defaults to the Claude CLI", () => {
    expect(createRuntime()).toBeInstanceOf(ClaudeCliRuntime);
    expect(() => createRuntime({ model: "any" })).toThrow("API provider can use: model");
  });

  it("refuses a limit the provider would ignore", () => {
    const options = { provider: "ollama", model: "any", cwd: undefined } as const;
    expect(createRuntime(options)).toBeInstanceOf(OpenAICompatibleRuntime);
    expect(() => createRuntime({ ...options, maxBudgetUsd: 1 })).toThrow("maxBudgetUsd");
  });

  it.each([
    ["anthropic", "https://gateway.test/v1/messages"],
    ["openai", "https://gateway.test/chat/completions"],
  ] as const)("reads the address of %s from the environment", async (provider, url) => {
    vi.stubEnv(`${provider.toUpperCase()}_BASE_URL`, "https://gateway.test/");
    const sent = stubFetch({});
    const runtime = createRuntime({ provider, model: "any", apiKey: "test-key" });
    await expect(runtime.execute({ prompt: "hi" })).rejects.toThrow("Incomplete answer");
    expect(sent().url).toBe(url);
  });

  it.each([
    ["openai", "https://api.openai.com/v1/chat/completions"],
    ["gemini", "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"],
    ["ollama", "http://127.0.0.1:11434/v1/chat/completions"],
  ] as const)("sends %s requests to its own address with its own key", async (provider, url) => {
    vi.stubEnv(`${provider.toUpperCase()}_API_KEY`, `${provider}-key`);
    const sent = stubFetch(chat("hi"));
    await createRuntime({ provider, model: "any" }).execute({ prompt: "hi" });
    expect(sent().url).toBe(url);
    expect(sent().headers.Authorization).toBe(`Bearer ${provider}-key`);
  });

  it("never sends the OpenAI key to another server", async () => {
    vi.stubEnv("OPENAI_API_KEY", "openai-key");
    for (const provider of ["ollama", "openai-compatible"] as const) {
      const sent = stubFetch(chat("hi"));
      const runtime = createRuntime({ provider, model: "any", baseUrl: "http://127.0.0.1:1/v1" });
      await runtime.execute({ prompt: "hi" });
      expect(sent().headers).not.toHaveProperty("Authorization");
      vi.restoreAllMocks();
    }
  });

  it("explains what is missing", () => {
    expect(() => createRuntime({ provider: "anthropic" })).toThrow("ANTHROPIC_API_KEY");
    expect(() => createRuntime({ provider: "openai" })).toThrow("OPENAI_API_KEY");
    expect(() => createRuntime({ provider: "openai-compatible" })).toThrow("base URL");
    expect(() => createRuntime({ provider: "toString" as RuntimeProvider })).toThrow("Unknown");
  });
});
