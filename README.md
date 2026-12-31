# ClaudeFlow

**Composable AI task pipelines — typed steps, explicit control flow, inspectable traces.**

ClaudeFlow is a TypeScript workflow library for turning multi-step AI tasks into reusable programs. Define input and output contracts with Zod, compose steps with loops, branches and maps, and run them on the Claude CLI, the Claude API, OpenAI, Gemini, a local Ollama model or a deterministic mock.

[Quick start](#quick-start) · [Runtimes](#runtimes) · [Measured results](#measured-results) · [Cookbook](docs/COOKBOOK.md) · [Benchmark method](benchmarks/README.md)

## What it does

- **Schema boundaries:** validate step input before a runtime call and validate output before advancing; retry invalid model output according to the step's retry policy.
- **Explicit control flow:** sequential steps, conditional branches, bounded loops and concurrent maps.
- **Inspectable execution:** per-step traces, token and cost fields, checkpoints and context snapshots.
- **Local development:** use `MockRuntime` to exercise workflow logic without network calls or API credentials.
- **Portable definitions:** author TypeScript or YAML and switch runtimes through one interface.

This is an early-stage library. Mock tests verify framework behavior; they do not establish model accuracy or production reliability. The `claude-cli` runtime requires an installed, authenticated Claude CLI and is subject to that service's plan and limits.

## Quick start

Node.js 22 or newer. Install from source:

```bash
git clone https://github.com/landigf/claudeflow.git
cd claudeflow
npm ci
npm run build
```

Run this as `demo.mjs` from the repository root:

```javascript
import { step, pipeline, z, MockRuntime } from "./dist/index.js";

const summarize = step("summarize")
  .input(z.object({ text: z.string() }))
  .output(z.object({ summary: z.string() }))
  .prompt("Summarize: {text}")
  .retry({ maxAttempts: 2 });

const classify = step("classify")
  .output(z.object({ category: z.enum(["bug", "feature", "question"]) }))
  .prompt("Classify: {summarize.summary}");

const runtime = new MockRuntime({
  "Summarize:": { summary: "The export button crashes." },
  "Classify:": { category: "bug" },
});
const result = await pipeline("triage")
  .step(summarize)
  .step(classify)
  .run({ text: "Clicking export closes the application." }, { runtime });

console.log(result.output);       // { category: "bug" }
console.log(result.trace.status); // completed
```

```bash
node demo.mjs
```

Replace the mock with one of the runtimes below when you want real model execution.

## Runtimes

The same pipeline runs on any of these providers:

| Provider | Runs steps on | Needs |
|---|---|---|
| `claude-cli` (default) | The local Claude CLI | An installed, authenticated `claude` |
| `anthropic` | The Claude API | `ANTHROPIC_API_KEY` |
| `openai` | The OpenAI Chat Completions API | `OPENAI_API_KEY`, a model |
| `gemini` | Gemini's OpenAI-compatible API | `GEMINI_API_KEY`, a model |
| `ollama` | Ollama on `127.0.0.1:11434` | A running Ollama, an installed model |
| `openai-compatible` | Any other server with the same API | A base URL, a model, `OPENAI_COMPATIBLE_API_KEY` if the server asks for one |

```javascript
import { createRuntime } from "./dist/index.js";
const runtime = createRuntime({ provider: "ollama", model: "qwen3:4b" });
```

```bash
node dist/cli.js run pipelines/my-pipeline.yaml --runtime ollama --model qwen3:4b
```

The command saves a trace with the prompts and the answers in a `traces` folder next to `pipelines`.

- `model` is the default for steps that do not set their own.
- Keys come from the environment or the `apiKey` option, never from a flag. Keep them outside source control. The address can come from `--base-url`, the `baseUrl` option or a variable such as `OLLAMA_BASE_URL`.
- Steps that list `tools` need `claude-cli`. On the other providers they fail with an error.
- Current Claude models and some OpenAI models reject `temperature`: leave it out of steps that run on them.
- Except on `claude-cli`, an empty, filtered or cut answer counts as a failed attempt: the step's retry policy applies, and the trace keeps the text and the tokens.
- Except on `claude-cli`, a call stops after 300 seconds unless the step sets its own timeout. A server that sends nothing for 300 seconds is given up in any case.
- `totalCostUsd` counts only the calls whose price is known. When a loop or an `optimize` step fails, the trace keeps only the step that failed, not the calls before it.
- On the command line, a run that fails after some steps is resumed by the next run of the same pipeline, with the old input and the answers it already has, even on another provider. Delete the `.claudeflow/checkpoints` folder next to `pipelines` to start over.

The `ollama` provider was checked against a real server (Ollama 0.33.3, a Qwen3 4B model) on December 31, 2026. `openai`, `gemini` and `anthropic` are covered by tests with a stubbed network, not by live calls.

## Measured results

![Local orchestration benchmark: median and 95th percentile elapsed time for 1, 3, 10 and 25 typed mock steps](docs/images/local-orchestration.svg)

The September 30, 2026 local run measures **framework orchestration only**: schema validation, prompt interpolation, context updates, runtime dispatch and trace generation. Each case has 100 warmups and 1,000 measured runs on an Apple M3 Pro with Node v23.11.0.

| Sequential typed steps | Median | 95th percentile |
|---|---:|---:|
| 1 | 3.2 µs | 5.5 µs |
| 3 | 5.8 µs | 8.6 µs |
| 10 | 16.3 µs | 21.0 µs |
| 25 | 48.1 µs | 109.8 µs |

All 4,000 fixed-response fixture runs completed. These numbers exclude model inference, CLI startup and network latency; they are observations from one local process, not a comparison with other frameworks or a model-success benchmark.

```bash
npm run build
node benchmarks/orchestration.mjs
```

[Raw samples and environment](benchmarks/results/local-orchestration.json) · [Runnable method](benchmarks/orchestration.mjs) · [Limitations](benchmarks/README.md)

The older [Claude CLI comparison](docs/BENCHMARK.md) is retained as a three-task case study with its methodological limits made explicit.

## Core primitives

| Primitive | Purpose |
|---|---|
| `step()` | Model call or deterministic function, with optional Zod contracts |
| `pipeline()` | Ordered composition and trace collection |
| `loop()` | Repeat a step until a condition or iteration bound |
| `branch()` | Select a step using a predicate |
| `map()` | Apply a step to array items with configurable concurrency |
| `optimize()` | Mutate, evaluate and retain improvements against a metric |

`optimize()` enables Git isolation by default and can commit or reset changes in the working directory. Use a disposable checkout for experiments, or set `gitIsolation: false` when evaluating mock workflows.

## YAML workflows

```yaml
name: investigate-bug
steps:
  - id: parse-error
    prompt: "Parse this error: {error_log}"
    output: { module: string, error_type: string }
  - id: diagnose
    prompt: "Find a possible cause in {parse-error.module}"
    output: { root_cause: string, fix: string }
    retry: { maxAttempts: 3 }
```

```javascript
import { loadYaml, ClaudeCliRuntime } from "./dist/index.js";
const result = await loadYaml("investigate-bug.yaml").run(
  { error_log: "..." },
  { runtime: new ClaudeCliRuntime() },
);
```

## Validation and development

```bash
npm test            # 135 tests in the December 31, 2026 verification
npm run check       # TypeScript check
npm run build
```

Regression tests cover invalid input before runtime dispatch, invalid structured output, retry and fallback behavior, falsy structured values, applying schema transforms once, what each HTTP runtime sends and rejects, and the options of the command line. The runtime interface carries parsed output; the pipeline owns validation. Schemas prove shape and constraints, not the truth of model-generated content.

`analyze()` produces heuristic token/cost/time estimates; `validate()` checks pipeline definitions without executing them. Treat estimates and runtime cost fields as approximations, especially for subscription-based CLI usage.

## Explore the implementation

```text
src/core/           Step, Pipeline, Context, Schema
src/control/        Loop, Branch, Map, Optimize, agent roles
src/runtime/        Claude CLI, Claude API, OpenAI-compatible and mock adapters
src/observability/  Execution traces and OTLP export
src/memory/         Memory and checkpoints
src/loader/         YAML parsing and prompt interpolation
src/analyzer/       Token/cost/time estimates
src/testing/        Definition checks and benchmark helpers
benchmarks/         Runnable local benchmark and raw samples
```

- [Cookbook](docs/COOKBOOK.md): practical workflow recipes.
- [Pipeline ideas](docs/PIPELINE_IDEAS.md): examples and possible extensions.
- [Historical execution traces](traces/): recorded development runs.
- [Contributor instructions](AGENTS.md): development conventions.

## License

MIT, as declared in [package.json](package.json).
