#!/usr/bin/env node
/**
 * ClaudeFlow CLI — run, analyze, and validate pipelines from the terminal.
 *
 * Usage:
 *   npx claudeflow run pipeline.yaml [--input '{"key": "value"}'] [--verbose]
 *   npx claudeflow analyze pipeline.yaml
 *   npx claudeflow validate pipeline.yaml
 */
import { writeFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { loadYaml } from "./loader/yaml.js";
import { analyze, formatAnalysis } from "./analyzer/index.js";
import { validate } from "./testing/validate.js";
import { createRuntime, type RuntimeProvider } from "./runtime/factory.js";
import type { Runtime } from "./runtime/types.js";
import { MemoryStore } from "./memory/store.js";
import { CheckpointManager } from "./memory/checkpoint.js";
import { createToolRegistry } from "./tools/index.js";

const args = process.argv.slice(2);
const command = args[0];
const pipelinePath = args[1];

if (!command || !pipelinePath) {
  console.log("ClaudeFlow — Composable AI task pipelines\n");
  console.log("Usage:");
  console.log("  claudeflow run <pipeline.yaml> [options]");
  console.log("  claudeflow analyze <pipeline.yaml>");
  console.log("  claudeflow validate <pipeline.yaml>\n");
  console.log("Options:");
  console.log("  --input '{...}'    Pipeline input as JSON");
  console.log("  --verbose          Show step-by-step progress");
  console.log("  --runtime <name>   claude-cli (default), anthropic, openai, gemini, ollama");
  console.log("                     or openai-compatible\n");
  console.log("With claude-cli:");
  console.log("  --cwd <dir>        Working directory for Claude");
  console.log("  --permission <m>   Permission mode (plan|bypassPermissions)");
  console.log("  --max-turns <n>    Max turns per Claude invocation\n");
  console.log("With the other runtimes:");
  console.log("  --model <id>       Model for steps that do not set their own");
  console.log("  --max-tokens <n>   Max output tokens per call");
  console.log("  --base-url <url>   API address with its path, such as http://127.0.0.1:8000/v1");
  console.log("                     (for anthropic, without /v1)\n");
  console.log("API keys come from <NAME>_API_KEY, addresses also from <NAME>_BASE_URL.");
  console.log("NAME is ANTHROPIC, OPENAI, GEMINI, OLLAMA or OPENAI_COMPATIBLE.");
  process.exit(1);
}

if (!existsSync(pipelinePath)) {
  console.error(`File not found: ${pipelinePath}`);
  process.exit(1);
}

const p = loadYaml(pipelinePath);

/** Read the options of `run`. A name it does not know is an error, never ignored. */
function readOptions() {
  return parseArgs({
    args: args.slice(2),
    options: {
      input: { type: "string" },
      verbose: { type: "boolean" },
      runtime: { type: "string" },
      cwd: { type: "string" },
      permission: { type: "string" },
      "max-turns": { type: "string" },
      model: { type: "string" },
      "max-tokens": { type: "string" },
      "base-url": { type: "string" },
    },
  }).values;
}

function toCount(name: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^[1-9]\d*$/.test(value)) {
    throw new Error(`${name} needs a whole number above 0, not "${value}"`);
  }
  return Number(value);
}

switch (command) {
  case "analyze": {
    console.log(formatAnalysis(analyze(p)));
    break;
  }

  case "validate": {
    const errors = validate(p);
    if (errors.length === 0) {
      console.log("✓ Pipeline is valid — no issues found.");
    } else {
      const errCount = errors.filter((e) => e.severity === "error").length;
      const warnCount = errors.filter((e) => e.severity === "warning").length;
      for (const e of errors) {
        const icon = e.severity === "error" ? "✗" : "⚠";
        console.log(`${icon} [${e.stepId}] ${e.message}`);
      }
      console.log(`\n${errCount} error(s), ${warnCount} warning(s)`);
      if (errCount > 0) process.exit(1);
    }
    break;
  }

  case "run": {
    let options: ReturnType<typeof readOptions>;
    let runtime: Runtime;
    try {
      options = readOptions();
      runtime = createRuntime({
        provider: options.runtime as RuntimeProvider | undefined,
        model: options.model,
        baseUrl: options["base-url"],
        maxTokens: toCount("--max-tokens", options["max-tokens"]),
        cwd: options.cwd,
        permissionMode: options.permission as "plan" | "bypassPermissions" | undefined,
        defaultTimeoutMs: 300_000,
        maxTurns: toCount("--max-turns", options["max-turns"]),
      });
    } catch (error) {
      console.error((error as Error).message);
      process.exit(1);
    }
    const input = options.input ? JSON.parse(options.input) : {};
    const verbose = options.verbose ?? false;

    const tracesDir = path.join(path.dirname(pipelinePath), "..", "traces");
    if (!existsSync(tracesDir)) mkdirSync(tracesDir, { recursive: true });

    const memory = new MemoryStore(path.join(path.dirname(pipelinePath), "..", ".claudeflow", "memory"));
    const checkpoint = new CheckpointManager(path.join(path.dirname(pipelinePath), "..", ".claudeflow", "checkpoints"));
    const tools = createToolRegistry();

    // Pre-analysis
    if (verbose) {
      console.log("=== Pre-execution Analysis ===\n");
      console.log(formatAnalysis(analyze(p)));
      console.log("");
      console.log("=== Executing Pipeline ===\n");
    }

    const result = await p.run(input, { runtime, verbose, memory, checkpoint, tools });

    // Save trace
    const traceName = `${p.name}-${new Date().toISOString().slice(0, 19).replace(/:/g, "-")}.json`;
    const tracePath = path.join(tracesDir, traceName);
    writeFileSync(
      tracePath,
      JSON.stringify(
        { ...result.trace, startedAt: result.trace.startedAt.toISOString(), finishedAt: result.trace.finishedAt.toISOString() },
        null,
        2,
      ),
    );

    if (verbose) {
      console.log(`\nTrace saved: ${tracePath}`);
    }

    console.log(`\nStatus: ${result.trace.status}`);
    for (const reason of new Set(result.trace.steps.flatMap((s) => s.error ?? []))) {
      console.error(`Reason: ${reason}`);
    }
    console.log(`Duration: ${(result.trace.totalDurationMs / 1000).toFixed(1)}s`);
    const calls = result.trace.steps.flatMap((s) => s.attempts);
    const unpriced = calls.filter((a) => a.costUsd === null).length;
    const note = unpriced > 0 ? ` (price not known for ${unpriced} of ${calls.length} calls)` : "";
    console.log(`Cost: $${result.trace.totalCostUsd.toFixed(4)}${note}`);

    if (result.trace.status === "failed") process.exit(1);
    break;
  }

  default:
    console.error(`Unknown command: ${command}. Use: run, analyze, validate`);
    process.exit(1);
}
