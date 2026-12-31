import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

const folder = path.join(mkdtempSync(path.join(os.tmpdir(), "claudeflow-")), "pipelines");
const file = path.join(folder, "hello.yaml");
mkdirSync(folder);
writeFileSync(file, "name: hello\nsteps:\n  - id: greet\n    prompt: Greet {name}\n");
afterAll(() => rmSync(path.dirname(folder), { recursive: true }));

/** Run the command line in this process and return what it prints. */
async function claudeflow(...args: string[]): Promise<string> {
  const lines: string[] = [];
  const print = (line = "") => void lines.push(String(line));
  vi.spyOn(console, "log").mockImplementation(print);
  vi.spyOn(console, "error").mockImplementation(print);
  vi.spyOn(process, "exit").mockImplementation((code) => {
    throw new Error(`exit ${code}`);
  });
  vi.spyOn(process, "argv", "get").mockReturnValue(["node", "claudeflow", ...args]);
  vi.resetModules();
  await import("../src/cli.js").catch((error: Error) => print(error.message));
  return lines.join("\n");
}

const stubFetch = (body: unknown) =>
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(body)));

const api = ["--runtime", "openai-compatible", "--base-url", "http://127.0.0.1:1/v1"];

afterEach(() => vi.restoreAllMocks());

describe("claudeflow run", () => {
  it("sends each step to the runtime, the model and the limit it was given", async () => {
    const mock = stubFetch({ choices: [{ finish_reason: "stop", message: { content: "Hello" } }] });
    const options = ["--model", "any", "--max-tokens", "9", "--input", '{"name":"Ada"}'];
    const printed = await claudeflow("run", file, ...api, ...options, "--verbose");
    const [url, init] = mock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:1/v1/chat/completions");
    expect(JSON.parse(String(init.body))).toEqual({
      model: "any",
      max_tokens: 9,
      messages: [{ role: "user", content: "Greet Ada" }],
    });
    expect(printed).toContain("Trace saved");
    expect(printed).toContain("Status: completed");
    expect(printed).toContain("price not known for 1 of 1 calls");
  });

  it("says why a run failed", async () => {
    const printed = await claudeflow("run", file, ...api);
    expect(printed).toContain("Status: failed");
    expect(printed).toMatch(/Reason: .*No model set/);
    expect(printed).toContain("exit 1");
  });

  it("passes on every option, also when written with =", async () => {
    const createRuntime = vi.fn(() => {
      throw new Error("not needed here");
    });
    vi.doMock("../src/runtime/factory.js", () => ({ createRuntime }));
    await claudeflow(
      ...["run", file, "--runtime=ollama", "--model=any", "--base-url=http://127.0.0.1:1/v1"],
      ...["--max-tokens=9", "--cwd=/work", "--permission", "plan", "--max-turns", "3"],
    );
    vi.doUnmock("../src/runtime/factory.js");
    expect(createRuntime).toHaveBeenCalledWith({
      provider: "ollama",
      model: "any",
      baseUrl: "http://127.0.0.1:1/v1",
      maxTokens: 9,
      cwd: "/work",
      permissionMode: "plan",
      maxTurns: 3,
      defaultTimeoutMs: 300_000,
    });
  });

  it.each([
    [["--runtime"], "argument missing"],
    [["--runtme", "ollama"], "Unknown option '--runtme'"],
    [[...api, "--max-tokens", "4k"], '--max-tokens needs a whole number above 0, not "4k"'],
    [[...api, "--max-turns", "3"], "Only claude-cli can use: maxTurns"],
  ])("stops before the first call on %j", async (args, message) => {
    const mock = stubFetch({});
    const printed = await claudeflow("run", file, ...args);
    expect(printed).toContain(message);
    expect(printed).not.toContain("Status");
    expect(mock).not.toHaveBeenCalled();
  });
});
