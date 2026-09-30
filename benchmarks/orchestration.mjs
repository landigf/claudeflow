#!/usr/bin/env node
/** Local orchestration microbenchmark. Never calls a model, CLI, or network. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { cpus, platform, arch } from 'node:os';
import { fileURLToPath } from 'node:url';
import { MockRuntime, pipeline, step, z } from '../dist/index.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = resolve(root, process.argv[2] ?? 'benchmarks/results/local-orchestration.json');
const warmup = 100;
const runs = 1000;
const stepCounts = [1, 3, 10, 25];
const percentile = (sorted, fraction) => sorted[Math.ceil(sorted.length * fraction) - 1];
const sha256 = path => createHash('sha256').update(readFileSync(resolve(root, path))).digest('hex');
const result = {
  schema_version: 1,
  recorded_at: new Date().toISOString(),
  source_repository: 'https://github.com/landigf/claudeflow',
  source_commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  source_sha256: Object.fromEntries(['src/core/pipeline.ts', 'src/runtime/mock.ts', 'package-lock.json', 'benchmarks/orchestration.mjs'].map(path => [path, sha256(path)])),
  environment: { node: process.version, platform: platform(), arch: arch(), cpu: cpus()[0]?.model },
  method: {
    runtime: 'MockRuntime (fixed {value:42} response)',
    timer: 'process.hrtime.bigint; entire PipelineDef.run, converted to microseconds',
    warmup_runs_per_case: warmup,
    timed_runs_per_case: runs,
    input: '{seed:7}',
    schemas: 'Input z.object({seed:z.number()}).passthrough(); output z.object({value:z.number()}) per step',
    setup: 'Pipeline and schemas built before timing. A fresh MockRuntime is constructed before each timed run. Fixed case order: 1,3,10,25 steps; sequential execution. No forced garbage collection.',
    includes: 'Input/output validation, prompt interpolation, context updates, runtime dispatch, trace construction',
    excludes: 'Model inference, CLI startup, API/network latency, billable tokens, runtime construction, pipeline construction',
    percentiles: 'Nearest rank over 1,000 individual elapsed-time observations per case',
  },
  limitations: [
    'One machine, one process, one measured session; timings depend on JIT, GC and concurrent system load.',
    'Synthetic fixed outputs measure framework orchestration, not LLM quality, reliability or deployment throughput.',
    'No comparison with other workflow frameworks or raw Claude CLI.',
    'Raw samples are descriptive observations; no confidence interval or speedup claim.'
  ],
  results: [],
};
for (const count of stepCounts) {
  let task = pipeline(`mock-${count}-steps`);
  for (let i = 0; i < count; i++) {
    task = task.step(step(`step-${i}`)
      .input(z.object({ seed: z.number() }).passthrough())
      .output(z.object({ value: z.number() }))
      .prompt(`mock-step-${i} {seed}`));
  }
  const samples = [];
  let successful = 0;
  for (let index = -warmup; index < runs; index++) {
    const runtime = new MockRuntime({ '*': { value: 42 } });
    const start = process.hrtime.bigint();
    const run = await task.run({ seed: 7 }, { runtime });
    const elapsedUs = Number(process.hrtime.bigint() - start) / 1000;
    assert.equal(run.trace.status, 'completed');
    assert.deepEqual(run.output, { value: 42 });
    assert.equal(run.trace.steps.length, count);
    assert.equal(runtime.calls.length, count);
    if (index >= 0) { samples.push(elapsedUs); successful++; }
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const summary = {
    sequential_steps: count,
    runs,
    successful_fixture_runs: successful,
    runtime_calls: runs * count,
    p50_us: percentile(sorted, 0.5),
    p95_us: percentile(sorted, 0.95),
    min_us: sorted[0],
    max_us: sorted.at(-1),
    mean_us: samples.reduce((sum, value) => sum + value, 0) / samples.length,
    samples_us: samples,
  };
  result.results.push(summary);
  console.log(`${count} steps: p50 ${summary.p50_us.toFixed(2)} µs, p95 ${summary.p95_us.toFixed(2)} µs; ${successful}/${runs} fixtures completed`);
}
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, `${JSON.stringify(result, null, 2)}\n`);
console.log(`Wrote ${output}`);
