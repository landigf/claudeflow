import { afterEach, describe, expect, it, vi } from "vitest";
import { ClaudeApiRuntime, MockRuntime, pipeline, step, z } from "../../src/index.js";
import type { Runtime, RuntimeResponse } from "../../src/index.js";

const response = (structured: unknown): RuntimeResponse => ({
  text: "not JSON: prefer the parsed structured value",
  structured,
  usage: { inputTokens: 0, outputTokens: 0 },
  costUsd: 0,
  durationMs: 0,
  model: "fixture",
});

afterEach(() => vi.restoreAllMocks());

describe("pipeline schema boundaries", () => {
  it("rejects invalid input before spending a runtime call", async () => {
    const runtime = new MockRuntime({ "*": { ok: true } });
    const task = step("checked").input(z.object({ count: z.number() })).prompt("Count: {count}");
    const result = await pipeline("input").step(task).run({ count: "wrong" }, { runtime });
    expect(result.trace.status).toBe("failed");
    expect(runtime.calls).toHaveLength(0);
  });

  it("uses input defaults and transforms in prompts and input snapshots", async () => {
    const runtime = new MockRuntime({ "*": "done" });
    const task = step("checked")
      .input(z.object({ name: z.string().transform(value => value.toUpperCase()), count: z.number().default(2) }))
      .prompt("{name}: {count}");
    const result = await pipeline("input-transform").step(task).run({ name: "alice" }, { runtime });
    expect(result.trace.status).toBe("completed");
    expect(runtime.calls[0].prompt).toBe("ALICE: 2");
    expect(result.trace.steps[0].inputSnapshot).toEqual({ name: "ALICE", count: 2 });
  });

  it("rejects invalid structured MockRuntime responses and stops downstream steps", async () => {
    const runtime = new MockRuntime({ "*": { count: "wrong" } });
    const task = step("checked").output(z.object({ count: z.number() })).prompt("checked");
    const result = await pipeline("output").step(task).step(step("downstream").prompt("next"))
      .run({}, { runtime });
    expect(result.trace.status).toBe("failed");
    expect(result.output).toBeUndefined();
    expect(runtime.calls).toHaveLength(1);
  });

  it.each([false, 0, null])("validates a structured falsy value: %j", async (value) => {
    const runtime: Runtime = { execute: async () => response(value) };
    const task = step("checked").output(z.union([z.boolean(), z.number(), z.null()])).prompt("checked");
    const result = await pipeline("falsy").step(task).run({}, { runtime });
    expect(result.trace.status).toBe("completed");
    expect(result.output).toBe(value);
  });

  it("retries schema-invalid structured output and records the rejected attempt", async () => {
    let calls = 0;
    const runtime: Runtime = { execute: async () => response({ count: ++calls === 1 ? "wrong" : 7 }) };
    const task = step("checked").output(z.object({ count: z.number() })).prompt("checked")
      .retry({ maxAttempts: 2, baseDelayMs: 0 });
    const result = await pipeline("retry-structured").step(task).run({}, { runtime });
    expect(result.trace.status).toBe("completed");
    expect(result.output).toEqual({ count: 7 });
    expect(calls).toBe(2);
    expect(result.trace.steps[0].attempts[0].error).toContain("schema validation failed");
    expect(result.trace.steps[0].attempts).toHaveLength(2);
  });

  it("uses the declared fallback when structured output never satisfies the schema", async () => {
    const runtime = new MockRuntime({ "*": { count: "wrong" } });
    const fallback = step("fallback").output(z.object({ count: z.number() })).fn(() => ({ count: 0 }));
    const task = step("checked").output(z.object({ count: z.number() })).prompt("checked").fallback(fallback);
    const result = await pipeline("fallback").step(task).run({}, { runtime });
    expect(result.trace.status).toBe("completed");
    expect(result.output).toEqual({ count: 0 });
    expect(result.trace.steps[0].stepId).toBe("fallback");
  });

  it("applies output transforms exactly once with the API runtime", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({
      content: [{ type: "text", text: 'Here is the result: {"count":1}' }],
      usage: { input_tokens: 1, output_tokens: 1 }, model: "fixture", stop_reason: "end_turn",
    }), { status: 200 }));
    const runtime = new ClaudeApiRuntime({ apiKey: "test-fixture" });
    const task = step("checked")
      .output(z.object({ count: z.number().transform(value => value + 1) })).prompt("checked");
    const result = await pipeline("transform-once").step(task).run({}, { runtime });
    expect(result.trace.status).toBe("completed");
    expect(result.output).toEqual({ count: 2 });
  });
});
