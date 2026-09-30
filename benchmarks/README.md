# Local orchestration benchmark

This benchmark measures the time to run sequential typed ClaudeFlow steps with fixed in-memory responses. It exercises actual framework code without calling a model or an external API.

## Reproduce

```bash
npm ci
npm run build
node benchmarks/orchestration.mjs
```

The last command overwrites `benchmarks/results/local-orchestration.json`. To preserve the recorded run, provide a different output filename as the first positional argument:

```bash
node benchmarks/orchestration.mjs benchmarks/results/my-machine.json
```

The receipt records the source commit, SHA-256 hashes of the pipeline/mock/lockfile/benchmark sources, Node version, OS, architecture, CPU model, method, summary statistics and every timed sample. The recorded source commit contains the implementation under test; the benchmark's own SHA-256 identifies the measurement script added alongside this receipt.

## Measurement protocol

For each of 1, 3, 10 and 25 steps, construct one reusable pipeline. Every step validates an input object, interpolates a prompt, receives the fixed `{value:42}` mock response, validates it, updates context and emits a trace.

Run 100 warmups followed by 1,000 timed executions. Create a fresh `MockRuntime` before each timer starts. Use `process.hrtime.bigint()` around `PipelineDef.run()` and convert nanoseconds to microseconds. Validate status, final output, trace count and runtime-call count after the timer stops. A failed fixture aborts the benchmark instead of silently dropping the sample. Percentiles use nearest rank. All cases run sequentially in one process, in the order listed; garbage collection is not forced.

## Recorded observation

September 30, 2026; Apple M3 Pro, macOS arm64, Node v23.11.0. All 4,000 fixed-response fixture runs completed. Consult the JSON for exact values and outliers; the README chart rounds values for readability.

## Limits

This is a microbenchmark of orchestration, not a measure of agent intelligence or end-to-end model latency. It excludes pipeline/runtime construction, CLI startup, network transfer, inference and billable usage. One process on one machine does not estimate performance across hardware or production load. Fixed case order, JIT state, garbage collection and other processes can affect timings. No confidence intervals, framework rankings or speedup claims are inferred.

The 80-test suite is separate evidence about implemented behavior. A successful mock run does not establish that a real model will return valid, truthful or useful output.

## Render the chart

Install matplotlib in a Python environment, then run:

```bash
python benchmarks/render.py
```

The renderer reads the committed JSON and writes `docs/images/local-orchestration.svg` and `.png`. Its axes report microseconds, with separate bars for p50 and p95.
